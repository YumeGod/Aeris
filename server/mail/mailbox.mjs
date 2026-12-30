import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { draftOperations } from './drafts.mjs'
import {
  MailError, composeMime, describeParts, maxBytes, preview, readLargePreview, readMime, summary,
} from './mime.mjs'
import { searchCriteria, searchPage, searchScope } from './search.mjs'
import { countOf, folderUnread, historyUids, readStatus } from './history.mjs'
import {
  customFolder, folderIndex, gmailArchiveFilter, manageFolders, syncFolders, systemFolders, validFolder,
} from './folders.mjs'

export { validFolder }

const details = {
  uid: true, envelope: true, flags: true, internalDate: true, size: true,
  bodyStructure: true, threadId: true, headers: ['References'],
}
const byUid = { uid: true }
const stale = () => new MailError('STALE', '这封邮件已变动，请同步邮箱后重试。')
const disconnected = () => new MailError('DISCONNECTED', '邮箱已断开，请重新连接。')
const oauthExpired = () => new MailError('DISCONNECTED', '邮箱授权已失效，请重新授权。')
const oauthUnavailable = () => new MailError('UNAVAILABLE', '邮箱授权服务暂时不可用，请稍后重试。')
const validNumber = value => /^[1-9]\d{0,9}$/.test(String(value)) && Number(value) <= 4294967295
const messageId = (folder, validity, uid) => `${folder}:${validity}:${uid}`

export function validMessageId(id) {
  if (typeof id !== 'string' || id.length > 80) return false
  const [folder, validity, uid, extra] = id.split(':')
  return extra === undefined && validFolder(folder) && validNumber(validity) && validNumber(uid)
}

export function validHistory(before) {
  if (!before || typeof before !== 'object' || Array.isArray(before)) return false
  const keys = Object.keys(before)
  return keys.length > 0 && keys.length <= 13 &&
    keys.every(folder => validMessageId(before[folder]) && before[folder].split(':')[0] === folder)
}

const staleHistory = () => Object.assign(new MailError('HISTORY_STALE', '文件夹已变动，请重新同步后查看。'), { status: 409 })

function parseId(id) {
  if (!validMessageId(id)) throw stale()
  const [folder, validity, uid] = id.split(':')
  return { id, folder, validity, uid: Number(uid) }
}

function safeError(err, service) {
  if (err instanceof MailError) return err
  if (err?.authenticationFailed || err?.code === 'EAUTH') {
    return new MailError('AUTH', `${service} 登录失败，请检查授权码及邮箱服务是否已开启。`)
  }
  if (err?.code === 'LiteralTooLarge' || err?.code === 'ResponseTooLarge') {
    return new MailError('TOO_LARGE', '邮件超过 30 MiB 的读取限制。')
  }
  return new MailError('UNAVAILABLE', `${service} 连接或操作失败，请检查服务器设置和网络。`)
}

async function destination(client, paths, folder) {
  if (!validFolder(folder)) throw stale()
  if (!paths[folder]) {
    if (customFolder(folder)) throw stale()
    // CREATE only in response to an explicit move or a successfully sent mail.
    const created = await client.mailboxCreate(systemFolders[folder])
    // ALREADYEXISTS does not mean the folder is a usable destination. It
    // may be a hidden, non-selectable folder or have another special role.
    if (!created?.path || created.created === false) throw new MailError('FOLDER', '无法创建目标邮件夹。')
    paths[folder] = created.path
  }
  return paths[folder]
}

async function openMessage(client, paths, key, writing, query = details) {
  const path = paths[key.folder]
  if (!path) throw stale()
  const box = await client.mailboxOpen(path, { readOnly: !writing })
  if (!box || String(box.uidValidity) !== key.validity) throw stale()
  if (writing && box.readOnly) throw new MailError('READ_ONLY', '这个邮件夹是只读的。')
  const fields = writing ? { uid: true, flags: true, ...(query.labels && { labels: true }) } : query
  const gmail = key.folder === 'archive' && client.capabilities.has('X-GM-EXT-1')
  const meta = await client.fetchOne(key.uid, gmail ? { ...fields, labels: true } : fields, byUid)
  if (meta?.uid !== key.uid || meta.flags?.has('\\Deleted')) throw stale()
  if (gmail && (!(meta.labels instanceof Set) || meta.flags?.has('\\Draft') ||
    [...meta.labels].some(label => /^\\(?:drafts?|inbox|sent|spam|trash)$/i.test(label)))) throw stale()
  return meta
}

// Keep export byte-for-byte. Do not recompose decoded MIME or write a Seen
// flag when someone views the source. Limit even a misreported RFC822.SIZE.
async function rawMessage(client, key, size) {
  const tooLarge = () => new MailError('TOO_LARGE', '邮件超过 30 MiB，请在原邮箱下载原始邮件。')
  if (size > maxBytes) throw tooLarge()
  const row = await client.fetchOne(key.uid, { uid: true, source: { start: 0, maxLength: maxBytes + 1 } }, byUid)
  if (row?.uid !== key.uid || !row.source) throw stale()
  if (row.source.length > maxBytes) throw tooLarge()
  if (row.source.length < size) throw new MailError('INCOMPLETE', '正文下载不完整，请重新打开邮件。')
  return row.source
}

async function loadFolder(client, path, folder, owner, limit, { optional, before, status, filter }) {
  let box
  try {
    box = await client.mailboxOpen(path, { readOnly: true })
  } catch (err) {
    // A shared folder can appear in LIST even if EXAMINE is denied. Keep its
    // cached rows during a background sync, but report an explicit open error.
    if (optional && err?.responseStatus === 'NO' && err.code !== 'ETHROTTLE') return
    throw err
  }
  if (!box || !validNumber(box.uidValidity)) throw stale()
  const generation = String(box.uidValidity)
  if (before && before.validity !== generation) throw staleHistory()
  const cursor = validNumber(box.uidNext) ? generation + ':' + box.uidNext : undefined
  if (box.exists === 0) return { messages: [], generation, unread: 0, cursor }
  if (!validNumber(box.exists)) throw stale()

  let expected = box.exists
  let rows, more, oldest
  if (!before && !filter) {
    // Ordinary refreshes fetch just the tail, regardless of browsing depth.
    const start = Math.max(1, box.exists - limit + 1)
    rows = await client.fetchAll(`${start}:${box.exists}`, details)
    more = start > 1
  }
  if (!rows || (more && !rows.some(visibleRow))) {
    // A tail of entirely deleted rows, a Gmail virtual folder or a request
    // for earlier mail needs a UID search before loading the page.
    const page = await historyUids(client, box.exists, limit, before?.uid, filter)
    expected = page.uids.length
    oldest = page.uids.at(-1)
    more = page.hasMore
    rows = page.uids.length ? await client.fetchAll(page.uids, details, byUid) : []
    const requested = new Set(page.uids)
    rows = rows.filter(row => requested.has(row.uid))
  }
  const messages = await summaries(client, box, folder, owner, rows)
  // When a concurrent expunge hides this whole page, keep advancing by
  // the previously confirmed SEARCH result, never by a sequence number.
  if (messages.length) oldest = Math.min(...rows.filter(visibleRow).map(row => row.uid))
  const next = more && oldest > 1 ? messageId(folder, generation, oldest) : undefined
  const complete = !before && !more && rows.length === expected &&
    rows.every(row => row.flags instanceof Set && (row.flags.has('\\Deleted') || visibleRow(row)))
  const unread = complete ? messages.filter(m => m.unread).length :
    await folderUnread(client, path, status, generation, filter)
  return { messages, next, generation, unread, cursor }
}

const visibleRow = row => row.envelope && validNumber(row.uid) && !row.flags?.has('\\Deleted')

async function summaries(client, box, folder, owner, rows, cancelled) {
  const messages = new Map()
  const groups = new Map()
  for (const row of rows) {
    if (!visibleRow(row)) continue
    const id = messageId(folder, box.uidValidity, row.uid)
    const message = summary(row, folder, id, owner)
    messages.set(row.uid, message)
    // Group identical MIME part numbers to fetch one short BODY.PEEK range
    // for many UIDs at once. Never download attachment bytes for list rows.
    const { part } = describeParts(row.bodyStructure)
    if (!part) continue
    const key = part.part || '1'
    if (!/^\d+(?:\.\d+)*$/.test(key)) continue
    if (!groups.has(key)) groups.set(key, new Map())
    groups.get(key).set(row.uid, part)
  }
  // Bound round trips even for a folder with hundreds of unusual MIME trees.
  const groupsByUse = [...groups].sort((a, b) => b[1].size - a[1].size)
  for (const [key, parts] of groupsByUse.slice(0, 6)) {
    if (cancelled?.()) break
    const query = { uid: true, bodyParts: [{ key, start: 0, maxLength: 2048 }] }
    const snippets = await client.fetchAll([...parts.keys()], query, byUid)
    for (const item of snippets) {
      if (parts.has(item.uid)) {
        messages.get(item.uid).body = await preview(parts.get(item.uid), item.bodyParts?.get(key))
      }
    }
  }
  return [...messages.values()]
}

// A large attachment must not make a short text part unreadable. Request an
// explicit range of that part only, never the raw message or a file part.
async function largePreview(client, meta, message) {
  const { part } = describeParts(meta.bodyStructure)
  const key = part?.part || '1'
  if (!Number.isSafeInteger(part?.size) || part.size <= 0 || !/^\d+(?:\.\d+)*$/.test(key))
    throw new MailError('TOO_LARGE', '邮件超过 30 MiB，无法预览正文，请在原邮箱查看。')
  const maxLength = Math.min(part.size, 256 * 1024)
  const row = await client.fetchOne(meta.uid, { uid: true, bodyParts: [{ key, start: 0, maxLength }] }, byUid)
  if (row?.uid !== meta.uid) throw stale()
  const bytes = row.bodyParts?.get(key)?.subarray(0, maxLength)
  return readLargePreview(message, part, bytes)
}

// Match ImapFlow's UID EXPUNGE capability check. MOVE alone is insufficient:
// otherwise messageDelete can fall back to expunging every marked message.
function canExpungeUid(client) {
  const caps = client.capabilities
  return caps.has('UIDPLUS') || client.enabled.has('IMAP4REV2') ||
    (caps.has('IMAP4rev2') && !caps.has('IMAP4rev1'))
}

async function purgeTrash(client, paths, key, owner) {
  // Recheck the current Trash mapping before opening the requested generation.
  if (!paths.trash || paths.trash !== (await folderIndex(client, owner)).paths.trash) throw stale()
  await openMessage(client, paths, key, true)
  if (!canExpungeUid(client)) {
    throw new MailError('DELETE_UNSUPPORTED', '邮件服务器不支持安全地单独删除这封邮件，请在原邮箱操作。')
  }
  try {
    if (await client.messageDelete(key.uid, byUid)) {
      // A successful command alone cannot prove that the UID disappeared.
      const remaining = await client.search({ uid: key.uid }, byUid)
      if (Array.isArray(remaining) && remaining.length === 0) return { id: null, purged: true }
    }
  } catch {
    // Once STORE has started, a lost acknowledgement must not trigger a retry.
  }
  throw new MailError('DELETE_UNKNOWN', '无法确认永久删除结果，请先同步邮箱并核对回收站。')
}

// In Gmail the same message has different UIDs under different labels.
// Resolve the new key by X-GM-MSGID, never by the non-unique Message-ID header.
async function changeGmailLabel(client, paths, key, target, meta) {
  const adding = key.folder === 'archive'
  const labels = adding ? [target === 'inbox' ? '\\Inbox' : paths[target]]
    : key.folder === 'trash' ? ['\\Trash'] : key.folder === 'junk' ? ['\\Spam']
    : customFolder(key.folder) ? [paths[key.folder], '\\Inbox'] : ['\\Inbox']
  const method = adding ? 'messageFlagsAdd' : 'messageFlagsRemove'
  if (!await client[method](key.uid, labels, { uid: true, useLabels: true }))
    throw new MailError('MOVE', '无法确认 Gmail 标签变动，请同步邮箱后核对。')
  // A failed lookup must never cause another STORE. A null key schedules a refresh.
  if (meta.emailId) {
    try {
      const box = await client.mailboxOpen(paths[target], { readOnly: true })
      const ids = await client.search({ emailId: meta.emailId, deleted: false,
        ...(target === 'archive' && gmailArchiveFilter) }, { uid: true, strict: true })
      if (ids?.length === 1 && validNumber(ids[0]) && validNumber(box?.uidValidity))
        return { id: messageId(target, box.uidValidity, ids[0]) }
    } catch { /* refresh using the normal IMAP sync */ }
  }
  return { id: null }
}

async function change(client, index, key, patch, owner) {
  const { paths, entries } = index
  if (Object.hasOwn(patch, 'purge')) {
    if (patch.purge !== true || Object.keys(patch).length !== 1 || key.folder !== 'trash') throw stale()
    return purgeTrash(client, paths, key, owner)
  }
  if (patch.folder !== undefined && (!validFolder(patch.folder) || (customFolder(patch.folder) && !paths[patch.folder])))
    throw stale()
  if (entries.get(key.folder)?.readOnly || entries.get(patch.folder)?.readOnly)
    throw new MailError('READ_ONLY', '这个邮件夹是只读的。')
  const moving = patch.folder !== undefined && patch.folder !== key.folder
  const labelMove = moving && index.gmailArchive && (patch.folder === 'archive' ||
    (key.folder === 'archive' && (patch.folder === 'inbox' || customFolder(patch.folder))))
  const meta = await openMessage(client, paths, key, true, { labels: labelMove })
  if (moving && patch.folder === 'archive' && client.capabilities.has('X-GM-EXT-1')) {
    if (!paths.archive) throw new MailError('FOLDER', '请先在 Gmail 的 IMAP 设置中显示「所有邮件」。')
    if (index.gmailArchive && (key.folder === 'sent' || meta.flags?.has('\\Draft') ||
      !(meta.labels instanceof Set) || [...meta.labels].some(label => /^\\(?:drafts?|sent)$/i.test(label) ||
        (key.folder !== 'trash' && /^\\trash$/i.test(label)) || (key.folder !== 'junk' && /^\\spam$/i.test(label)))))
      throw new MailError('MOVE_UNSUPPORTED', '无法确认这封邮件可归档，请在 Gmail 中检查草稿和已发送标签。')
  }
  if (moving && !labelMove) {
    // ImapFlow emulates MOVE using COPY + STORE + EXPUNGE. Without UIDPLUS
    // that last command could expunge unrelated mail marked by another client.
    if (!client.capabilities.has('MOVE') && !canExpungeUid(client)) {
      throw new MailError('MOVE_UNSUPPORTED', '邮件服务器不支持安全移动，请在原邮箱操作。')
    }
  }
  for (const [flag, enabled] of [['\\Seen', patch.unread === undefined ? undefined : !patch.unread], ['\\Flagged', patch.starred]]) {
    if (enabled === undefined) continue
    const update = enabled ? 'messageFlagsAdd' : 'messageFlagsRemove'
    if (!await client[update](key.uid, [flag], byUid)) throw new MailError('FLAGS', '邮件状态未能保存，请重新同步。')
  }
  if (!moving) return { id: key.id }
  if (labelMove) return changeGmailLabel(client, paths, key, patch.folder, meta)
  const path = await destination(client, paths, patch.folder)
  if (path === paths[key.folder]) throw stale()
  const result = await client.messageMove(key.uid, path, byUid)
  if (!result) throw new MailError('MOVE', '无法确认移动结果，请重新同步邮箱。')
  const uid = result.uidMap?.get(key.uid)
  return { id: validNumber(uid) && validNumber(result.uidValidity) ? messageId(patch.folder, result.uidValidity, uid) : null }
}

async function saveSent(client, paths, mail) {
  // Gmail automatically files messages submitted over its SMTP service.
  if (client.capabilities.has('X-GM-EXT-1')) return
  const path = await destination(client, paths, 'sent')
  if (!await client.mailboxOpen(path, { readOnly: true })) throw stale()
  const existing = await client.search({ header: { 'Message-ID': mail.internetId } }, byUid)
  if (existing?.length) return
  if (!await client.append(path, mail.sentRaw ?? mail.raw, ['\\Seen'])) throw stale()
}

// The HTTP layer serializes commands per account and pins both hosts to
// approved IPs. Keep the original DNS names for SNI and certificate checks.
export async function connectMailbox(config) {
  const { email, password, getAccessToken, imapHost, smtpHost, imapPort, smtpPort, imapServername, smtpServername } = config
  const options = (host, port, servername) => ({
    host, port, servername,
    tls: { servername, minVersion: 'TLSv1.2', rejectUnauthorized: true },
    logger: false, debug: false,
    connectionTimeout: 15_000, greetingTimeout: 12_000, socketTimeout: 45_000,
  })
  let imap, directory, closed = false

  // Only the account service holds refresh credentials. A failed provider
  // request can contain its entire response, so expose only a known status.
  async function accessToken(forceRefresh) {
    let token
    try {
      token = await getAccessToken(forceRefresh)
    } catch (err) {
      throw err?.code === 'DISCONNECTED' ? oauthExpired() : oauthUnavailable()
    }
    if (typeof token !== 'string' || !token || /[\s\x00-\x1f\x7f]/.test(token)) throw oauthExpired()
    return token
  }

  async function connect(forceRefresh = false) {
    if (closed) throw disconnected()
    if (imap?.usable) return imap
    imap?.close()
    const client = new ImapFlow({
      ...options(imapHost, imapPort, imapServername),
      auth: getAccessToken ? { user: email, accessToken: await accessToken(forceRefresh) } : { user: email, pass: password },
      secure: true, disableCompression: true, logRaw: false,
      maxLiteralSize: maxBytes + 1, maxResponseSize: maxBytes + 1024 * 1024,
      maxLineLength: 1024 * 1024,
    })
    client.on('error', () => client.close())
    imap = client
    directory = undefined
    try {
      await client.connect()
    } catch (err) {
      client.close()
      if (!getAccessToken || !err?.authenticationFailed) throw err
      if (['UNAVAILABLE', 'SERVERBUG', 'LIMIT'].includes(err.serverResponseCode)) throw oauthUnavailable()
      if (forceRefresh) throw oauthExpired()
      return connect(true)
    }
    return client
  }

  // The non-pooled transport opens a new connection per verify/send. Supply
  // its current token each time, without retaining an expired token on it.
  async function smtpRequest(mail, forceRefresh = false) {
    if (closed) throw disconnected()
    let refreshed = forceRefresh
    let tokenFailure
    const auth = getAccessToken ? {
      user: email, type: 'OAuth2', accessToken: await accessToken(forceRefresh),
      // A 334 challenge lets Nodemailer renew inside AUTH, before MAIL FROM.
      provisionCallback(_user, renew, done) {
        if (!renew) return done(null, auth.accessToken)
        if (refreshed) return done(oauthExpired())
        refreshed = true
        accessToken(true).then(token => done(null, token), err => {
          tokenFailure = err
          done(new Error('OAuth2'))
        })
      },
    } : { user: email, pass: password }
    const smtp = nodemailer.createTransport({
      ...options(smtpHost, smtpPort, smtpServername), auth,
      secure: smtpPort !== 587, requireTLS: smtpPort === 587, forceAuth: true,
      disableFileAccess: true, disableUrlAccess: true,
    })
    try {
      return mail ? await smtp.sendMail(mail) : await smtp.verify()
    } catch (err) {
      if (tokenFailure) throw tokenFailure
      if (!getAccessToken || err?.code !== 'EAUTH') throw err
      if (err.responseCode >= 400 && err.responseCode < 500) throw oauthUnavailable()
      // Some servers return 535 directly. Retry only a confirmed login
      // refusal, never an envelope/DATA failure or a lost delivery response.
      if (!refreshed && (!mail || err.command === 'AUTH XOAUTH2')) return smtpRequest(mail, true)
      throw oauthExpired()
    } finally {
      smtp.close()
    }
  }

  async function close() {
    if (closed) return
    closed = true
    // LOGOUT, never IMAP CLOSE: CLOSE can expunge other clients' deleted mail.
    if (imap?.usable) await imap.logout().catch(() => imap.close())
    else imap?.close()
  }

  let service = 'IMAP'
  try {
    await connect()
    service = 'SMTP'
    await smtpRequest()
  } catch (err) {
    await close()
    throw safeError(err, service)
  }

  async function withConnection(operation, retry = false) {
    try {
      return await operation(await connect())
    } catch (err) {
      // A half-open idle socket may only fail on its next command. Only reads
      // are safe to replay. Never retry an ambiguous MOVE, APPEND or SMTP DATA.
      if (retry && !closed && !(err instanceof MailError) &&
          ['NoConnection', 'EConnectionClosed', 'ECONNRESET', 'EPIPE', 'StateLogout'].includes(err?.code)) {
        imap?.close()
        return withConnection(operation)
      }
      throw safeError(err, 'IMAP')
    }
  }

  function run(operation, retry) {
    return withConnection(async client => {
      directory ??= await folderIndex(client, email)
      return operation(client, directory)
    }, retry)
  }

  return {
    ...draftOperations(config, withConnection, canExpungeUid),
    setName(name) { config.name = name },
    async quota() {
      // Ask for the storage root that applies to INBOX. Do not list folders,
      // count downloaded messages or reveal any other quota resources.
      return withConnection(async client => {
        const result = await client.getQuota('INBOX')
        // ImapFlow has already converted both STORAGE values to bytes.
        const { usage: usedBytes, limit: limitBytes } = result?.storage ?? {}
        if (!Number.isSafeInteger(usedBytes) || usedBytes < 0 ||
            !Number.isSafeInteger(limitBytes) || limitBytes <= 0) return { unavailable: true }
        return { usedBytes, limitBytes }
      }, true)
    },
    async folders(action, id, name) {
      directory = undefined
      try {
        return await run((client, index) => manageFolders(client, index, email, action, id, name), action === 'list')
      } finally {
        if (action !== 'list') directory = undefined
      }
    },
    async inboxStatus() {
      return run(async (client, index) => {
        const status = await client.status(index.paths.inbox, { uidValidity: true, uidNext: true })
        if (!validNumber(status.uidValidity) || !validNumber(status.uidNext)) return {}
        return { inboxCursor: String(status.uidValidity) + ':' + status.uidNext }
      }, true)
    },
    async sync(limit, focus, before) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new MailError('LIMIT', '同步数量无效。')
      if (before !== undefined && (focus !== undefined || !validHistory(before))) throw staleHistory()
      directory = undefined
      return withConnection(async client => {
        const statuses = new Map()
        const index = await folderIndex(client, email, before ? undefined : statuses)
        directory = index
        if (before && Object.keys(before).some(folder => !index.paths[folder])) throw staleHistory()
        const { chosen, skipped } = syncFolders(index, focus)
        const messages = []
        const history = {}, generations = {}, unreadCounts = {}
        function rememberStatus(folder, status) {
          if (validNumber(status?.uidValidity)) generations[folder] = String(status.uidValidity)
          const unread = countOf(status)
          if (unread !== undefined) unreadCounts[folder] = unread
        }
        let inboxCursor, statusBudget = 16
        for (const [folder, path] of Object.entries(index.paths)) {
          if (before && !Object.hasOwn(before, folder)) continue
          const status = statuses.get(path)
          if (!before && customFolder(folder) && !chosen.has(folder)) {
            // Keep large label lists cheap on servers without LIST-STATUS.
            // Focusing any missing folder will read its count on demand.
            rememberStatus(folder, status ?? (statusBudget-- > 0 ? await readStatus(client, path) : undefined))
            continue
          }
          const result = await loadFolder(client, path, folder, email, limit, {
            optional: !before && customFolder(folder) && folder !== focus,
            before: before && parseId(before[folder]), status,
            filter: index.gmailArchive && folder === 'archive' ? gmailArchiveFilter : undefined,
          })
          if (!result) {
            skipped.push(folder)
            rememberStatus(folder, status)
            continue
          }
          if (!before && folder === 'inbox') inboxCursor = result.cursor
          generations[folder] = result.generation
          if (result.next) history[folder] = result.next
          if (result.unread !== undefined) unreadCounts[folder] = result.unread
          messages.push(...result.messages)
        }
        return { messages: messages.sort((a, b) => b.date - a.date), hasMore: Object.keys(history).length > 0,
          history, generations, unreadCounts, ...(inboxCursor && { inboxCursor }),
          ...(!before && index.folders.length && { folders: index.folders }),
          ...(!before && skipped.length && { skippedFolders: skipped }) }
      }, true)
    },
    async search(query, trash, cursor, cancelled, filter) {
      if (cancelled?.()) return { messages: [] }
      return run(async (client, { paths, entries, gmailArchive }) => {
        const scope = searchScope(query, trash, cursor, filter, [...entries.keys()])
        const next = scope.next
        const messages = []
        for (const folder of scope.folders) {
          if (cancelled?.()) break
          if (!paths[folder]) continue
          const box = await client.mailboxOpen(paths[folder], { readOnly: true })
          if (cancelled?.()) break
          if (!box || !validNumber(box.uidValidity)) throw stale()
          if (!box.exists) continue
          let limited = false
          const criteria = searchCriteria(scope.terms, cursor?.[folder])
          if (gmailArchive && folder === 'archive') Object.assign(criteria, gmailArchiveFilter)
          const matches = await client.search(criteria, {
            uid: true, strict: true, onMessageLimit: () => { limited = true },
          })
          if (cancelled?.()) break
          if (limited) throw new MailError('SEARCH', '服务器限制了搜索范围，请尝试更具体的关键词。')
          const uids = searchPage(matches, folder, cursor, next)
          if (!uids.length) continue
          const rows = await client.fetchAll(uids, details, byUid)
          messages.push(...await summaries(client, box, folder, email, rows, cancelled))
        }
        return { messages: messages.sort((a, b) => b.date - a.date), cursor: Object.keys(next).length ? next : undefined }
      }, true)
    },
    async read(id) {
      const key = parseId(id)
      return run(async (client, { paths }) => {
        const meta = await openMessage(client, paths, key, false)
        const message = summary(meta, key.folder, id, email)
        if (meta.size > maxBytes) return largePreview(client, meta, message)
        return readMime(message, await rawMessage(client, key, meta.size))
      }, true)
    },
    async source(id) {
      const key = parseId(id)
      return run(async (client, { paths }) => {
        // Malformed MIME can still be exported without parsing its structure.
        const meta = await openMessage(client, paths, key, false, { uid: true, flags: true, size: true })
        const source = await rawMessage(client, key, meta.size)
        return { base64: source.toString('base64') }
      }, true)
    },
    async mutate(id, patch) {
      // Refresh before moving. Another client may have renamed a folder or
      // assigned the same special role to a new path with overlapping UIDs.
      const key = parseId(id)
      const prior = directory?.paths[key.folder]
      if (patch.folder !== undefined || customFolder(key.folder)) directory = undefined
      return run((client, index) => {
        if (prior && prior !== index.paths[key.folder]) throw stale()
        return change(client, index, key, patch, email)
      })
    },
    async send(draft) {
      if (closed) throw disconnected()
      const mail = await composeMime(config, draft).catch(err => { throw safeError(err, 'MIME') })
      let info
      try {
        info = await smtpRequest({ raw: mail.raw, envelope: mail.envelope, messageId: mail.internetId })
      } catch (err) {
        if (err instanceof MailError) throw err
        if (err?.code === 'EAUTH') throw safeError(err, 'SMTP')
        // Connection setup failures are known to precede DATA. A socket
        // timeout after setup may mean the delivery acknowledgement was lost.
        if (['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'].includes(err?.timeoutType) ||
            ['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(err?.originalCode ?? err?.code) ||
            err?.code === 'ETLS' || (err?.responseCode >= 400 && err.responseCode < 500)) {
          throw safeError(err, 'SMTP')
        }
        if (err?.code === 'EENVELOPE' || err?.responseCode >= 400) {
          throw new MailError('REJECTED', '发件服务器拒绝了这封邮件，请检查收件人或发送限制。')
        }
        throw new MailError('SEND_UNKNOWN', '无法确认邮件是否送达，请先核对已发送，避免重复发送。')
      }
      const result = { internetId: mail.internetId, rejected: info.rejected ?? [] }
      try {
        // Resolve the current Sent destination before storing private headers.
        if (mail.sentRaw) directory = undefined
        await run((client, { paths }) => saveSent(client, paths, mail))
      } catch {
        result.warning = '邮件已提交给发件服务器，未能确认已发送副本，请勿重复发送。'
      }
      return result
    },
    close,
  }
}
