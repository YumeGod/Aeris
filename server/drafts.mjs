import { createHash } from 'node:crypto'
import { folderIndex } from './folders.mjs'
import { composeDraftMime, describeParts, MailError, maxBytes, readDraftMime } from './mime.mjs'

const byUid = { uid: true }
const details = { uid: true, flags: true, envelope: true, internalDate: true, size: true,
  bodyStructure: true, headers: ['X-Aeris-Draft'] }
const maxDrafts = 500
const failure = (code, message, status = 409) => Object.assign(new MailError(code, message), { status })
const unsupported = () => failure('DRAFT_UNSUPPORTED', '原邮箱不支持安全写入草稿，请先保存在 Aeris。')
const stale = () => failure('DRAFT_STALE', '这封草稿已在其他客户端变动，请刷新草稿箱后核对。')
const uncertain = () => failure('DRAFT_UNKNOWN', '无法确认原邮箱的草稿变动，请先刷新草稿箱核对。', 502)
const tooLarge = () => failure('TOO_LARGE', '草稿超过 30 MiB，请在原邮箱中继续编辑。', 413)
const number = n => /^[1-9]\d{0,9}$/.test(String(n)) && Number(n) <= 4294967295
const draftKey = /^d:[a-f0-9]{24}:([1-9]\d{0,9}):([1-9]\d{0,9})$/
const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
const recipients = values => (values || []).map(value => clean(value.address)).filter(Boolean).join(', ')
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 24)

export function validDraftId(value) {
  const match = typeof value === 'string' && draftKey.exec(value)
  return !!match && number(match[1]) && number(match[2])
}

export function validDraftVersion({ id, date } = {}) {
  return typeof id === 'string' && /^[a-z0-9:-]{1,128}$/i.test(id) &&
    Number.isSafeInteger(date) && date >= 0 && date <= 8640000000000000
}

// A local editor hint only. Other clients may retain or copy this header.
// Never use it to select, replace or delete a message.
function localVersion(headers) {
  const field = headers?.toString('utf8').replace(/\r?\n[ \t]+/g, ' ')
    .match(/^X-Aeris-Draft:[ \t]*([a-z0-9:-]{1,128})\.(\d{1,16})[ \t]*$/im)
  if (!field) return
  const version = { id: field[1], date: Number(field[2]) }
  return validDraftVersion(version) ? version : undefined
}

function permits(box, flag) {
  return !box.permanentFlags || box.permanentFlags.has('\\*') || box.permanentFlags.has(flag)
}

function isDraft(meta, email) {
  if (!meta?.envelope || !Number.isSafeInteger(meta.uid) || !number(meta.uid)) return false
  const flags = new Set(Array.from(meta.flags ?? [], flag => flag.toLowerCase()))
  if (!flags.has('\\draft') || flags.has('\\deleted')) return false
  const from = meta.envelope.from ?? []
  return !from.length || (from.length === 1 && clean(from[0].address).toLowerCase() === email.toLowerCase())
}

// UIDs are meaningful only for this account, endpoint, selected path and
// generation. Never accept an IMAP path or a bare UID from the browser.
function describe(context, row) {
  const { scope, validity } = context
  const env = row.envelope
  const key = digest([scope, row.uid, env.messageId, row.size])
  const when = new Date(env.date ?? row.internalDate).getTime()
  const cc = recipients(env.cc), bcc = recipients(env.bcc)
  return {
    remoteId: 'd:' + key + ':' + validity + ':' + row.uid,
    date: Number.isFinite(when) && when >= 0 ? when : 0, ...localVersion(row.headers),
    to: recipients(env.to), ...(cc && { cc }), ...(bcc && { bcc }),
    subject: clean(env.subject), hasFiles: describeParts(row.bodyStructure).hasFiles, size: row.size ?? 0,
  }
}

async function select(client, config, canExpungeUid, writing, listing = false) {
  const index = await folderIndex(client, config.email)
  const path = index.draftPath
  if (!path) {
    if (listing) return
    throw unsupported()
  }
  let readOnly = index.draftReadOnly || !canExpungeUid(client)
  if (writing && readOnly) throw unsupported()
  let box
  try {
    // SELECT reports the actual account permissions. EXAMINE can mask those
    // with READ-ONLY and an empty PERMANENTFLAGS even for writable folders.
    box = await client.mailboxOpen(path, { readOnly: readOnly || !(writing || listing) })
  } catch (err) {
    if (err?.responseStatus !== 'NO' || err.code === 'ETHROTTLE') throw err
    if (!listing) throw unsupported()
    if (readOnly) return
    readOnly = true
    try {
      box = await client.mailboxOpen(path, { readOnly: true })
    } catch (err) {
      if (err?.responseStatus === 'NO' && err.code !== 'ETHROTTLE') return
      throw err
    }
  }
  if (!box || (box.path && box.path !== path) || !number(box.uidValidity)) throw stale()
  readOnly ||= box.readOnly || !permits(box, '\\Draft') || !permits(box, '\\Deleted')
  if (writing && readOnly) throw unsupported()
  const validity = String(box.uidValidity)
  // A complete list for a new IMAP endpoint, renamed folder or generation
  // says nothing about drafts cached for the previous one.
  const scope = digest([config.email.toLowerCase(), config.imapServername || config.imapHost,
    config.imapPort, path, validity])
  return { client, config, path, box, validity, readOnly, scope }
}

async function current(context, remoteId) {
  const match = validDraftId(remoteId) && draftKey.exec(remoteId)
  if (!match || match[1] !== context.validity) throw stale()
  const uid = Number(match[2])
  const row = await context.client.fetchOne(uid, details, byUid)
  if (row?.uid !== uid || !isDraft(row, context.config.email) ||
      describe(context, row).remoteId !== remoteId) throw stale()
  return row
}

async function remove(context, remoteId) {
  const { client } = context
  const { uid } = await current(context, remoteId)
  try {
    if (await client.messageDelete(uid, byUid)) {
      const found = await client.search({ uid }, { uid: true, strict: true })
      if (Array.isArray(found) && found.length === 0) return { deleted: true }
    }
  } catch { /* The server may have processed STORE before disconnecting. */ }
  throw uncertain()
}

export function draftOperations(config, withConnection, canExpungeUid) {
  const open = (client, writing = false, listing = false) =>
    select(client, config, canExpungeUid, writing, listing)
  return {
    listDrafts() {
      return withConnection(async client => {
        const ctx = await open(client, false, true)
        if (!ctx) return { supported: false, drafts: [] }
        const { exists } = ctx.box
        if (!Number.isSafeInteger(exists) || exists < 0) throw stale()
        const start = Math.max(1, exists - maxDrafts + 1)
        const rows = exists ? await client.fetchAll(start + ':' + exists, details) : []
        // Do not present a partial FETCH as a complete snapshot: the client
        // reconciles *only* complete snapshots against acknowledged drafts.
        if (rows.length !== Math.min(exists, maxDrafts) || new Set(rows.map(row => row.uid)).size !== rows.length ||
            rows.some(row => !Number.isSafeInteger(row.uid) || !number(row.uid) || !row.flags || !row.envelope))
          throw new MailError('INCOMPLETE', '草稿列表不完整，请重新同步。')
        const drafts = rows.filter(row => isDraft(row, config.email)).map(row => describe(ctx, row))
        drafts.sort((a, b) => b.date - a.date)
        return { supported: true, scope: ctx.scope, drafts, ...(ctx.readOnly && { readOnly: true }),
          ...(start > 1 && { truncated: true }) }
      }, true)
    },
    checkDraft(remoteId) {
      return withConnection(async client => {
        await current(await open(client), remoteId)
        return { current: true }
      }, true)
    },
    readDraft(remoteId) {
      return withConnection(async client => {
        const ctx = await open(client)
        const meta = await current(ctx, remoteId)
        if (meta.size > maxBytes) throw tooLarge()
        const row = await client.fetchOne(meta.uid, { uid: true, source: { start: 0, maxLength: maxBytes + 1 } }, byUid)
        if (row?.uid !== meta.uid || !row.source) throw stale()
        if (row.source.length > maxBytes) throw tooLarge()
        if (row.source.length < meta.size) throw new MailError('INCOMPLETE', '草稿下载不完整，请重新打开。')
        const data = await readDraftMime(row.source)
        const draft = { ...describe(ctx, meta), ...data, hasFiles: !!data.files.length }
        if (draft.subject.length > 4096 || [draft.to, draft.cc, draft.bcc].some(value => value?.length > 50000))
          throw failure('TOO_LARGE', '这封草稿的地址或主题过长，请在原邮箱中继续编辑。', 413)
        return { draft }
      }, true)
    },
    deleteDraft(remoteId) {
      return withConnection(async client => remove(await open(client, true), remoteId))
    },
    saveDraft(draft, remoteId) {
      return withConnection(async client => {
        if (!validDraftVersion(draft)) throw failure('INVALID', '请检查这封草稿。', 400)
        const version = draft.id + '.' + draft.date
        const mail = await composeDraftMime(config, draft, version)
        const ctx = await open(client, true)
        if (remoteId !== undefined) await current(ctx, remoteId)
        // IMAP messages are immutable. Commit and verify the new UID before
        // considering removal of the old one. Never replay a write on failure.
        let result
        try {
          const flags = permits(ctx.box, '\\Seen') ? ['\\Draft', '\\Seen'] : ['\\Draft']
          result = await client.append(ctx.path, mail.sentRaw ?? mail.raw, flags)
        } catch (err) {
          if (err?.serverResponseCode === 'APPENDLIMIT')
            throw failure('TOO_LARGE', '草稿超过原邮箱允许写入的大小，请缩减附件后重试。', 413)
          if (err?.responseStatus === 'NO') throw failure('DRAFT_REJECTED', '原邮箱拒绝保存草稿，请检查邮箱容量和写入权限。')
          throw uncertain()
        }
        if (!Number.isSafeInteger(result?.uid) || !number(result.uid) || String(result.uidValidity) !== ctx.validity)
          throw uncertain()
        try {
          const updated = await open(client, true)
          if (updated.scope !== ctx.scope) throw uncertain()
          const copy = await client.fetchOne(result.uid, details, byUid)
          if (copy?.uid !== result.uid || !isDraft(copy, config.email) ||
              copy.envelope.messageId !== mail.internetId) throw uncertain()
          const next = describe(updated, copy).remoteId
          if (remoteId !== undefined) {
            if (Number(remoteId.split(':').at(-1)) === result.uid) throw uncertain()
            await remove(updated, remoteId)
          }
          return { remoteId: next, scope: updated.scope }
        } catch { throw uncertain() }
      })
    },
  }
}
