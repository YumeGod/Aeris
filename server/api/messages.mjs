import { createHash } from 'node:crypto'
import { draftRecipients, groupedRecipients } from '../mail/delivery.mjs'
import { validDraftId, validDraftVersion } from '../mail/drafts.mjs'
import { customFolder, validFolder } from '../mail/folders.mjs'
import { outgoingHtml, prepareHtml } from '../mail/html.mjs'
import { validHistory, validMessageId } from '../mail/mailbox.mjs'
import { assert, error, field } from './http.mjs'

export const draftActions = new Set(['drafts/list', 'drafts/read', 'drafts/check', 'drafts/save', 'drafts/delete'])

export function validatedDraft(draft, saving = false) {
  const { subject, body, html, inReplyTo, requestId, files, id, date, to, cc, bcc } = draft ?? {}
  const groups = saving ? draftRecipients(draft ?? {}) : groupedRecipients(draft ?? {})
  assert(groups, '请检查收件地址，密送请单独填写，合计最多 100 人。')
  assert(typeof subject === 'string' && (!subject || field(subject, 998)), '主题不能包含换行或超过 998 字符。')
  assert(typeof body === 'string' && Buffer.byteLength(body) <= 2 * 1024 ** 2, '正文超过 2 MB。')
  assert(html === undefined || typeof html === 'string' && html.length <= 1_000_000, '富文本过长，请缩短后重试。')
  if (saving) assert(validDraftVersion({ id, date }))
  else assert(field(requestId, 150) && /^[a-z0-9:-]+$/i.test(requestId))
  assert(inReplyTo === undefined || field(inReplyTo, 998) && /^<[^<>\s]+>$/.test(inReplyTo))
  assert(Array.isArray(files) && files.length <= 100, '每封邮件最多可添加 100 个附件。')
  let bytes = 0
  const attachments = files.map(file => {
    const { name, type, base64 } = file ?? {}
    assert(field(name, 255) && !/[\\/]/.test(name) && typeof type === 'string' &&
      typeof base64 === 'string' && base64.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(base64),
      '附件名称或内容无效。')
    const pad = base64.indexOf('=')
    assert(pad < 0 || pad === base64.length - 1 || (pad === base64.length - 2 && base64.endsWith('==')),
      '附件编码无效，请重新选择。')
    bytes += Buffer.byteLength(base64, 'base64')
    assert(bytes <= 20 * 1024 ** 2, '附件总大小不能超过 20 MB。')
    return { name, base64, type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream' }
  })
  if (saving) return { id, date, to, cc, bcc, subject, body, html, inReplyTo, files: attachments }
  return { ...groups, subject, body, ...(html && { html }), requestId, inReplyTo, files: attachments }
}

// Reserve before contacting SMTP. A crash after DATA leaves an indeterminate
// receipt. Only release a reservation when delivery definitely did not occur.
const uncertain = () => error('服务器未确认上次投递结果，请先核对已发送，避免重复发送。', 409, 'SEND_UNKNOWN')
const notSubmitted = new Set(['REJECTED', 'DISCONNECTED', 'AUTH', 'TOO_LARGE', 'INVALID_DRAFT', 'UNAVAILABLE'])
export async function deliver(entry, data, vault, account) {
  const draft = validatedDraft(data)
  const digest = createHash('sha256').update(JSON.stringify(draft)).digest('hex')
  const sent = entry.sent
  const previous = sent.get(draft.requestId)
  if (previous) {
    assert(previous.digest === digest, '这封草稿已有发送记录，请先查看已发送。')
    if (previous.result) return previous.result
    throw uncertain()
  }
  if (vault) {
    const prior = vault.beginDelivery(account, draft.requestId, digest)
    if (!prior.fresh) {
      if (prior.result) return prior.result
      throw uncertain()
    }
  }
  let result
  try {
    result = await entry.mail.send(draft)
  } catch (err) {
    if (notSubmitted.has(err.code)) {
      vault?.rejectDelivery(account, draft.requestId, digest)
    } else {
      sent.set(draft.requestId, { digest })
      if (err.code !== 'SEND_UNKNOWN') throw uncertain()
    }
    throw err
  } finally {
    if (sent.size >= 200) sent.delete(sent.keys().next().value)
  }
  try {
    vault?.finishDelivery(account, draft.requestId, digest, result)
  } catch {
    result = { ...result, warning: '邮件已提交，未能保存投递回执，请勿重复发送。' }
  }
  sent.set(draft.requestId, { digest, result })
  return result
}

// The mailbox queue is per connection. Keep send counters and draft locks
// scoped to this API instance so they also protect other sessions of the account.
export function createMessageActions(hosted, outbox) {
  const sending = new Map()
  const draftWrites = new Set()

  async function run(op, data, entry, ensureActive, res) {
    const id = data.account
    if (op === 'quota') return entry.mail.quota ? entry.mail.quota() : { unavailable:true }
    if (draftActions.has(op)) {
      ensureActive()
      const { mail } = entry
      if (op === 'drafts/list') return mail.listDrafts ? mail.listDrafts() : { supported: false, drafts: [] }
      assert(op === 'drafts/save' && data.remoteId === undefined || validDraftId(data.remoteId))
      if (!mail.listDrafts) throw error('原邮箱不支持草稿同步。', 409, 'DRAFT_UNSUPPORTED')
      if (op === 'drafts/read') return mail.readDraft(data.remoteId)
      if (op === 'drafts/check') return mail.checkDraft(data.remoteId)
      // entry.queue serializes one connection. Do not let two sessions
      // both begin an APPEND + UID EXPUNGE on the same revision.
      if (draftWrites.has(id)) throw error('另一台设备正在同步草稿，请稍后再试。', 409, 'DRAFT_BUSY')
      draftWrites.add(id)
      try {
        if (op === 'drafts/delete') return await mail.deleteDraft(data.remoteId)
        return await mail.saveDraft(validatedDraft(data.draft, true), data.remoteId)
      } finally { draftWrites.delete(id) }
    }
    if (op === 'inbox-status') return entry.mail.inboxStatus()
    if (op === 'sync') {
      assert(Number.isInteger(data.limit) && data.limit >= 1 && data.limit <= 500)
      assert(data.focus === undefined || customFolder(data.focus))
      if (data.before !== undefined) {
        assert(data.focus === undefined && validHistory(data.before))
        return entry.mail.sync(data.limit, undefined, data.before)
      }
      return data.focus ? entry.mail.sync(data.limit, data.focus) : entry.mail.sync(data.limit)
    }
    if (op === 'folders') {
      const { action, id, name } = data
      assert(['list', 'create', 'rename', 'delete'].includes(action))
      assert(action === 'rename' || action === 'delete' ? customFolder(id) : id === undefined)
      assert(action === 'rename' || action === 'create' ? field(name, 255) : name === undefined)
      return entry.mail.folders(action, id, name)
    }
    if (op === 'search') {
      assert(data.scope === undefined || data.scope === 'all' || validFolder(data.scope))
      return entry.mail.search(data.query, data.trash, data.cursor, () => res.destroyed || entry.closing, data.scope)
    }
    if (op === 'send') {
      sending.set(id, (sending.get(id) ?? 0) + 1)
      try {
        const result = await deliver(entry, data.draft, hosted?.vault, id)
        // Keep the formatted copy out of the idempotency log. Rendering the
        // local Sent row must never turn SMTP success into a retry.
        if (data.draft.html) {
          try {
            const { html, parts } = outgoingHtml(data.draft.html, data.draft.files)
            return { ...result, ...prepareHtml(html, parts) }
          } catch { /* The text alternative is still available. */ }
        }
        return result
      }
      finally {
        const remaining = sending.get(id) - 1
        if (remaining) sending.set(id, remaining)
        else sending.delete(id)
      }
    }
    assert(validMessageId(data.id))
    if (op === 'read') return entry.mail.read(data.id)
    if (op === 'source') return entry.mail.source(data.id)
    assert(op === 'mutate')
    const patch = data.patch ?? {}
    const keys = Object.keys(patch)
    assert(keys.length === 1 && (['unread', 'starred'].includes(keys[0]) && typeof patch[keys[0]] === 'boolean' ||
      keys[0] === 'purge' && patch.purge === true && data.id.startsWith('trash:') ||
      keys[0] === 'folder' && validFolder(patch.folder)))
    return entry.mail.mutate(data.id, patch)
  }

  return { run, isSending: id => sending.has(id) || outbox?.busy(id) }
}
