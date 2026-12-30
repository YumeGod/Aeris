import { deliveryGroups, deliveryError, splitDelivery } from './delivery.ts'
import { defaultPreferences, type MailProfile, type Draft, type Mailbox, type Message } from './model.ts'
import { localId, sendDraft } from './mail.ts'

export const pageSize = 50
export const maxLimit = 500
export class MailError extends Error {
  code: string
  constructor(message: string, code = 'UNAVAILABLE') {
    super(message)
    this.code = code
  }
}
export type Envelope = Omit<Message, 'files'> & { files: { name: string; type: string; base64: string }[] }
export type Snapshot = Pick<Mailbox, 'folders' | 'skippedFolders'> & { messages: Envelope[]; hasMore: boolean; inboxCursor?: string }
export type SearchPage = { messages: Envelope[]; cursor?: Record<string, number> }
export type Delivery = { html?: string; internetId: string; rejected: string[]; warning?: string }

// Only discard the cached message after the server confirms this exact
// operation. Legacy servers may return a successful move with a null id.
export async function purgeFromTrash(box: Mailbox, id: string) {
  const item = box.messages.find(m => m.id === id)
  if (item?.folder !== 'trash' || item.localSent) throw new MailError('这封邮件已变动，请先同步回收站。')
  const response = await request<{ purged?: boolean }>(box, 'mutate', { id, patch: { purge: true } })
  if (response?.purged !== true) throw new MailError('未能确认删除结果，请同步回收站。', 'DELETE_UNKNOWN')
}

export async function request<T>(box: Pick<Mailbox, 'id' | 'email'> | null, op: string, data: object = {}, signal?: AbortSignal): Promise<T> {
  try {
    const timeout = AbortSignal.timeout(op === 'connect' ? 60_000 : 120_000)
    const response = await fetch('/api/mail/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Aeris': '1' },
      credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      body: JSON.stringify({ account: box?.id, email: box?.email, ...data }),
      signal: signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout,
    })
    const result = await response.json()
    // The server revokes the mailbox when the upstream commit is uncertain.
    // A client-side transport failure alone cannot tell us the session state.
    if (op === 'account/password' && !response.ok && result.code === 'PASSWORD_UNKNOWN')
      throw new MailError('无法确认密码是否已修改，请先用新密码登录。', 'DISCONNECTED')
    if (!response.ok) throw new MailError(result.error || '连接失败，请稍后重试。', result.code)
    if ((op === 'account/password' || op === 'account/recover') && result?.changed !== true)
      throw new Error('Missing password change confirmation')
    if (op === 'account/remove' && result?.removed !== true) throw new Error('Missing removal confirmation')
    return result as T
  } catch (error) {
    if (error instanceof MailError) throw error
    if (op === 'folders') throw new MailError('未能确认文件夹操作结果，请同步后再检查。', 'FOLDER_UNKNOWN')
    if (op === 'outbox/queue') throw new MailError('未收到排队结果。请先在「发送与提醒」核对，避免重复投递。', 'SEND_UNKNOWN')
    if (op === 'outbox/cancel') throw new MailError('未能确认撤销结果。请在「发送与提醒」核对，已撤销的邮件可取回草稿。')
    if (op === 'outbox/dismiss') throw new MailError('未能确认记录是否已清除，请刷新发送记录。')
    if (op === 'send') throw new MailError('未收到发送结果。请先核对已发送，避免重复投递。', 'SEND_UNKNOWN')
    if (op === 'account/password') throw new MailError('未收到修改结果，请用新密码重新登录确认。', 'PASSWORD_UNKNOWN')
    if (op === 'account/recover') throw new MailError('未收到重设结果，请先尝试用新密码登录。', 'PASSWORD_UNKNOWN')
    if (op === 'account/remove') throw new MailError('未能确认移除结果，请重新登录检查。', 'REMOVE_UNKNOWN')
    throw new MailError('无法连接邮件服务，请检查网络后重试。')
  }
}

export function remoteAccount(config: MailProfile, previous?: Mailbox, account?: string): Mailbox {
  const { email, name, imapHost, imapPort, smtpHost, smtpPort, passwordMode } = config
  return {
    id: previous?.id ?? account ?? 'mail-' + localId(), label: name, name, email,
    remote: { email, name, imapHost, imapPort, smtpHost, smtpPort, ...(config.provider ? { provider: config.provider } : {}),
      ...(passwordMode !== undefined && { passwordMode }) },
    contacts: previous?.contacts,
    prefs: previous?.prefs ?? { ...defaultPreferences }, tags: previous?.tags ?? [],
    folders: previous?.folders, skippedFolders: previous?.skippedFolders,
    messages: previous?.messages ?? [], drafts: previous?.drafts ?? [],
    lastSync: previous?.lastSync, syncLimit: previous?.syncLimit ?? pageSize, hasMore: previous?.hasMore,
  }
}

export function decodeFile({ name, type, base64 }: Envelope['files'][number]) {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new File([bytes], name, { type })
}
export function decodeMessage(item: Envelope): Message {
  return { ...item, files: item.files.map(decodeFile) }
}

// A UID is scoped to its mailbox and UIDVALIDITY. Only reuse full contents
// for the exact same server key. Labels and references can follow a move.
export function mergeSnapshot(box: Mailbox, snapshot: Snapshot, limit: number, hits?: ReadonlySet<string>): Mailbox {
  const old = new Map(box.messages.map(m => [m.id, m]))
  const sent = new Map(box.messages.filter(m => m.localSent && m.internetId).map(m => [m.internetId, m]))
  const messages: Message[] = snapshot.messages.map(item => {
    const match = item.folder === 'sent' && item.internetId ? sent.get(item.internetId) : undefined
    if (match) sent.delete(item.internetId)
    const prior = old.get(item.id) ?? match
    old.delete(item.id)
    const m = decodeMessage(item)
    if (!prior) return m
    if (!m.references && prior.references) m.references = prior.references
    if (prior.loaded && !m.loaded) {
      m.loaded = true
      m.body = prior.body
      m.html = prior.html
      m.hasRemoteImages = prior.hasRemoteImages
      m.files = prior.files
      m.partial = prior.partial
      m.hasFiles = !!prior.hasFiles || m.files.length > 0
    }
    if (m.folder === 'sent' && m.email.toLowerCase() === box.email.toLowerCase() && !m.bcc && prior.bcc) m.bcc = prior.bcc
    m.tags = prior.tags
    m.previousFolder = prior.previousFolder
    return m
  })
  const skipped = new Set(snapshot.skippedFolders)
  for (const m of old.values()) {
    if (!skipped.has(m.folder)) continue
    if (!m.searchOnly || hits?.has(m.id)) messages.push(m)
    old.delete(m.id)
  }
  // A sync covers the newest UIDs only. Keep older search matches outside
  // that window, but drop expunged messages and old UIDVALIDITY generations.
  if (snapshot.hasMore) {
    const oldest = new Map<string, number>()
    for (const m of messages) {
      const [folder, validity, uid] = m.id.split(':')
      const key = folder + ':' + validity
      oldest.set(key, Math.min(Number(uid), oldest.get(key) ?? Infinity))
    }
    for (const m of old.values()) {
      if (m.localSent || !(m.searchOnly || hits?.has(m.id))) continue
      const [folder, validity, uid] = m.id.split(':')
      if (Number(uid) < (oldest.get(folder + ':' + validity) ?? 0))
        messages.push(m.searchOnly ? m : { ...m, searchOnly: true })
    }
  }
  messages.push(...sent.values())
  messages.sort((a, b) => b.date - a.date)
  return { ...box, messages, folders: snapshot.folders ?? [], skippedFolders: snapshot.skippedFolders,
    syncLimit: limit, hasMore: snapshot.hasMore, lastSync: Date.now() }
}

// Keep each message addressable by the regular reader and action queue.
// A search response never overwrites a flag change, tag or downloaded file.
export function mergeSearch(box: Mailbox, page: SearchPage): Mailbox {
  const known = new Set(box.messages.map(m => m.id))
  const fresh: Message[] = []
  for (const row of page.messages) {
    if (known.has(row.id)) continue
    known.add(row.id)
    fresh.push({ ...decodeMessage(row), searchOnly: true })
  }
  return fresh.length ? { ...box, messages: [...box.messages, ...fresh].sort((a, b) => b.date - a.date) } : box
}

export async function encodeFile(file: File) {
    const data = new Uint8Array(await file.arrayBuffer())
    const chunks: string[] = []
    for (let i = 0; i < data.length; i += 24576)
      chunks.push(btoa(String.fromCharCode(...data.subarray(i, i + 24576))))
    return { name: file.name, type: file.type, base64: chunks.join('') }
}

export async function encodeDraft(draft: Draft) {
  if (draft.files.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 ** 2)
    throw new MailError('附件总大小不能超过 20 MB。')
  const error = deliveryError(draft)
  if (error) throw new MailError(error.message)
  const files = await Promise.all(draft.files.map(encodeFile))
  const { to, cc, bcc } = deliveryGroups(draft)
  return { to, ...(cc.length && { cc }), ...(bcc.length && { bcc }), subject: draft.subject.trim(), body: draft.body, ...(draft.html && { html: draft.html }), files,
    requestId: draft.id + ':' + draft.date, inReplyTo: draft.inReplyTo }
}

export function recordDelivery(box: Mailbox, draft: Draft, result: Delivery): Mailbox {
  const { delivered, retry } = splitDelivery(draft, result.rejected)
  const next = sendDraft(box, { ...draft, ...delivered })
  const [sent] = next.messages
  sent.localSent = true
  sent.loaded = true
  if (result.html) sent.html = result.html
  sent.internetId = result.internetId
  sent.threadId = draft.threadId || result.internetId
  if (retry.to || retry.cc || retry.bcc) {
    next.drafts.unshift({ ...draft, ...retry, id: localId(), date: Date.now() })
  }
  return next
}
