import type { Draft, Folder, Mailbox, Message, View } from './model.ts'

// A non-HTTPS LAN preview can lack randomUUID on a phone.
export function localId(): string {
  return (
    crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('')
  )
}

export const names = {
  inbox: '收件箱',
  starred: '星标邮件',
  drafts: '草稿箱',
  sent: '已发送',
  archive: '已归档',
  trash: '回收站',
}

export interface Session {
  view: View
  searching: boolean
  query: string
  unread: boolean
  withFiles: boolean
  selected?: string
  writing?: Draft
}
export const start: Session = { view: 'inbox', searching: false, query: '', unread: false, withFiles: false }

export function belongs(item: Message, view: View) {
  if (view === 'starred') return item.starred && item.folder !== 'trash'
  if (view.startsWith('tag:')) return item.tags.includes(view.slice(4)) && item.folder !== 'trash'
  return item.folder === view
}

// A result may belong to a different folder. Keep its reader connected
// to a real list when deleting the last character, clearing or cancelling.
export function changeQuery(session: Session, current: Message | undefined, query: string): Partial<Session> {
  const view = !query.trim() && current && !belongs(current, session.view) ? current.folder : session.view
  return { query, view, searching: true }
}

export function matches(item: Draft | Message, query: string) {
  const fields = [item.to, item.body, item.subject, ...item.files.map((file) => file.name)]
  if ('from' in item) fields.push(item.from, item.email)
  const text = fields.join(' ').toLowerCase()
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/u)
    .every((word) => text.includes(word))
}

// Search spans received, sent and archived messages. Trash and drafts stay opt-in.
export function rowsFor(box: Mailbox, session: Session): (Message | Draft)[] {
  const { view, query, unread, selected } = session
  if (view === 'drafts') return box.drafts.filter((draft) => matches(draft, query))
  return box.messages.filter(
    (m) =>
      (query.trim() && view !== 'trash' ? m.folder !== 'trash' : belongs(m, view)) &&
      (!unread || m.unread || m.id === selected) &&
      (!session.withFiles || m.hasFiles || m.files.length > 0) &&
      (!query || matches(m, query)),
  )
}

export function patchMessage(box: Mailbox, id: string, patch: Partial<Message>): Mailbox {
  return { ...box, messages: box.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) }
}

export function moveTo(box: Mailbox, m: Message, folder: Folder): Mailbox {
  if (m.folder === folder) return box
  const previousFolder = folder === 'trash' && m.folder !== 'trash' ? m.folder : undefined
  return patchMessage(box, m.id, { folder, previousFolder })
}

// A separately saved draft belongs to the user, even if its source is gone.
export function withoutMessage(box: Mailbox, id: string): Mailbox {
  const drafts = box.drafts.some(d => d.originalId === id)
    ? box.drafts.map(d => d.originalId === id ? { ...d, originalId: undefined } : d)
    : box.drafts
  return { ...box, messages: box.messages.filter(m => m.id !== id), drafts }
}

export function newDraft(box: Mailbox, mode: Draft['mode'], original?: Message): Draft {
  const reply = mode === 'reply' && original
  const forward = mode === 'forward' && original
  const to = reply ? (reply.email.toLowerCase() === box.email.toLowerCase() ? reply.to : reply.replyTo || reply.email) : ''
  let subject = original?.subject ?? ''
  if (reply && !/^(回复|Re)[:：]/i.test(subject)) subject = '回复：' + subject
  if (forward) subject = '转发：' + subject
  const body = forward
    ? [
        '',
        '',
        '—— 转发邮件 ——',
        '发件人　' + forward.from + ' <' + forward.email + '>',
        '时间　' + new Date(forward.date).toLocaleString('zh-CN'),
        '主题　' + forward.subject,
        '',
        forward.body,
      ].join('\n')
    : ''
  return {
    id: localId(),
    mode,
    date: Date.now(),
    to,
    subject,
    body,
    files: forward ? [...forward.files] : [],
    originalId: original?.id,
    ...(reply && reply.internetId ? { inReplyTo: reply.internetId } : {}),
    threadId: reply ? reply.threadId : undefined,
  }
}

export function saveDraft(box: Mailbox, draft: Draft): Mailbox {
  return { ...box, drafts: [draft, ...box.drafts.filter((d) => d.id !== draft.id)] }
}

export function sendDraft(box: Mailbox, draft: Draft): Mailbox {
  const id = localId()
  const sent: Message = {
    id,
    threadId: draft.threadId || id,
    avatar: -1,
    folder: 'sent',
    from: box.name,
    email: box.email,
    to: draft.to.trim(),
    subject: draft.subject.trim(),
    body: draft.body,
    files: draft.files,
    date: Date.now(),
    unread: false,
    starred: false,
    tags: [],
  }
  return { ...box, messages: [sent, ...box.messages], drafts: box.drafts.filter((d) => d.id !== draft.id) }
}

export function withoutTag(box: Mailbox, id: string): Mailbox {
  return {
    ...box,
    tags: box.tags.filter((tag) => tag.id !== id),
    messages: box.messages.map((m) =>
      m.tags.includes(id) ? { ...m, tags: m.tags.filter((t) => t !== id) } : m,
    ),
  }
}

export function timeLabel(stamp: number, full = false) {
  const date = new Date(stamp),
    today = new Date(),
    yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  const clock = date.toTimeString().slice(0, 5)
  const day =
    date.toDateString() === today.toDateString()
      ? '今天'
      : date.toDateString() === yesterday.toDateString()
        ? '昨天'
        : (date.getFullYear() !== today.getFullYear() ? date.getFullYear() + '年' : '') +
          (date.getMonth() + 1) +
          '月' +
          date.getDate() +
          '日'
  if (full) return day + ' ' + clock
  if (day === '今天') return clock
  const elapsed = Math.round((today.setHours(0, 0, 0, 0) - date.setHours(0, 0, 0, 0)) / 86400000)
  if (elapsed >= 2 && elapsed <= 7) return '周' + '日一二三四五六'[date.getDay()]
  if (day !== '昨天' && date.getFullYear() !== today.getFullYear())
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('/')
  return day
}
