import { t as tr, language } from '../locales/i18n.ts'
import { replyAllRecipients } from './delivery.ts'
import type { CustomFolderId, Draft, Folder, Mailbox, Message, View } from './model.ts'

// A non-HTTPS LAN preview can lack randomUUID on a phone.
export function localId(): string {
  return (
    crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('')
  )
}

export const names = {
  get inbox() { return tr("收件箱") },
  get starred() { return tr("星标邮件") },
  get drafts() { return tr("草稿箱") },
  get sent() { return tr("已发送") },
  get archive() { return tr("已归档") },
  get junk() { return tr("垃圾邮件") },
  get trash() { return tr("回收站") },
}

export function isCustom(folder: string): folder is CustomFolderId {
  return folder.startsWith('custom-')
}

export function folderName(box: Mailbox, folder: Folder) {
  return isCustom(folder) ? box.folders?.find(f => f.id === folder)?.name ?? tr("文件夹") : names[folder]
}

export function restoreFolder(box: Mailbox, item: Message): Folder {
  const folder = item.previousFolder
  if (!folder || folder === item.folder || (isCustom(folder) && !box.folders?.some(f => f.id === folder && !f.readOnly))) return 'inbox'
  return folder
}

export function scopeFor(session: Session): Folder | 'all' {
  const { view } = session
  return session.searchScope ?? (view === 'junk' || view === 'trash' || isCustom(view) ? view : 'all')
}

export interface Session {
  searchScope?: Folder | 'all'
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
  if (view === 'starred') return item.starred && item.folder !== 'trash' && item.folder !== 'junk'
  if (view.startsWith('tag:')) return item.tags.includes(view.slice(4)) && item.folder !== 'trash' && item.folder !== 'junk'
  return item.folder === view
}

// Virtual folders and servers without UNSEEN fall back to the loaded rows.
// A real server total, including zero, wins over this partial view.
export function unreadCounts(messages: Mailbox['messages'], server?: Mailbox['unreadCounts']) {
  const totals = new Map<View, number>()
  const add = (view: View) => totals.set(view, (totals.get(view) ?? 0) + 1)
  for (const m of messages) {
    if (!m.unread || m.searchOnly) continue
    add(m.folder)
    if (m.folder === 'trash' || m.folder === 'junk') continue
    if (m.starred) add('starred')
    for (const tag of m.tags) add(`tag:${tag}`)
  }
  for (const [folder, total] of Object.entries(server ?? {}))
    if (total !== undefined) totals.set(folder as Folder, total)
  return totals
}

// Only committed flag and folder changes adjust the server's last total.
// A search-only result still belongs to the physical mailbox on the server.
function recount(counts: Mailbox['unreadCounts'], from?: Folder, to?: Folder) {
  if (!counts || from === to) return counts
  const next = { ...counts }
  if (from && counts[from] !== undefined) next[from] = Math.max(0, counts[from] - 1)
  if (to && counts[to] !== undefined) next[to] = counts[to] + 1
  return next
}

// A result may belong to a different folder. Keep its reader connected
// to a real list when deleting the last character, clearing or cancelling.
export function changeQuery(session: Session, current: Message | undefined, query: string): Partial<Session> {
  const view = !query.trim() && current && !belongs(current, session.view) ? current.folder : session.view
  return { query, view, searching: true, ...(!query.trim() && session.searchScope && { searchScope: undefined }) }
}

export function matches(item: Draft | Message, query: string) {
  const fields = [item.to, item.cc || '', item.bcc || '', item.body, item.subject, ...item.files.map((file) => file.name)]
  if ('from' in item) fields.push(item.from, item.email)
  const text = fields.join(' ').toLowerCase()
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/u)
    .every((word) => text.includes(word))
}

// Junk, trash and drafts stay opt-in even when querying the entire mailbox.
export function rowsFor(box: Mailbox, session: Session, serverHits?: ReadonlySet<string>): (Message | Draft)[] {
  const { view, query, unread, selected } = session
  if (view === 'drafts') return box.drafts.filter((draft) => matches(draft, query))
  const scope = scopeFor(session)
  return box.messages.filter(
    (m) =>
      (query.trim() ? scope === 'all' ? m.folder !== 'trash' && m.folder !== 'junk' : m.folder === scope : belongs(m, view)) &&
      (!unread || m.unread || m.id === selected) &&
      (!session.withFiles || m.hasFiles || m.files.length > 0) &&
      (query.trim() ? serverHits?.has(m.id) || (!m.searchOnly && matches(m, query)) : !m.searchOnly || m.id === selected),
  )
}

export function patchMessage(box: Mailbox, id: string, patch: Partial<Message>): Mailbox {
  let counts = box.unreadCounts
  const messages = box.messages.map(m => {
    if (m.id !== id) return m
    const next = { ...m, ...patch }
    counts = recount(counts, m.unread ? m.folder : undefined, next.unread ? next.folder : undefined)
    return next
  })
  return { ...box, messages, unreadCounts: counts }
}

export function moveTo(box: Mailbox, m: Message, folder: Folder): Mailbox {
  if (m.folder === folder) return box
  const current = box.messages.find(row => row.id === m.id)
  return current ? patchMessage(box, m.id, movedMessage(current, folder)) : box
}

export function movedMessage(m: Message, folder: Folder): Message {
  if (m.folder === folder) return m
  const previousFolder = (folder === 'trash' || folder === 'junk') && m.folder !== 'trash' ? m.folder : undefined
  return { ...m, folder, previousFolder, ...(m.bcc && folder !== 'sent' && { bcc: undefined }) }
}

// A separately saved draft belongs to the user, even if its source is gone.
export function withoutMessage(box: Mailbox, id: string, movedTo?: Folder): Mailbox {
  const drafts = box.drafts.some(d => d.originalId === id)
    ? box.drafts.map(d => d.originalId === id ? { ...d, originalId: undefined } : d)
    : box.drafts
  const old = box.messages.find(m => m.id === id)
  return { ...box, messages: box.messages.filter(m => m.id !== id), drafts,
    unreadCounts: old?.unread ? recount(box.unreadCounts, old.folder, movedTo) : box.unreadCounts }
}

export function newDraft(box: Mailbox, mode: Draft['mode'], original?: Message): Draft {
  if (mode === 'forward' && original?.partial) throw new Error(original.partial)
  const reply = (mode === 'reply' || mode === 'replyAll') && original
  const forward = mode === 'forward' && original
  const to = reply ? (reply.email.toLowerCase() === box.email.toLowerCase() ? reply.to : reply.replyTo || reply.email) : ''
  let subject = original?.subject ?? ''
  if (reply && !/^(回复|回覆|回復|Re)[:：]/i.test(subject)) subject = tr("回复：") + subject
  if (forward) subject = tr("转发：") + subject
  const signature = (mode === 'new' || box.prefs?.signatureReplies) && box.prefs?.signature?.trim()
  const body = forward
    ? [
        '',
        '',
        tr("—— 转发邮件 ——"),
        tr("发件人") + "　" + forward.from + ' <' + forward.email + '>',
        tr("时间") + "　" + new Date(forward.date).toLocaleString(language()),
        tr("主题") + "　" + forward.subject,
        '',
        forward.body,
      ].join('\n')
    : ''
  return {
    id: localId(),
    mode,
    date: Date.now(),
    ...(mode === 'replyAll' && original ? replyAllRecipients(original, box.email) : { to }),
    subject,
    body: signature ? '\n\n' + signature + body : body,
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
    ...(draft.cc?.trim() && { cc: draft.cc.trim() }),
    ...(draft.bcc?.trim() && { bcc: draft.bcc.trim() }),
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
      ? tr("今天")
      : date.toDateString() === yesterday.toDateString()
        ? tr("昨天")
        : language() === 'en'
          ? date.toLocaleDateString('en', { month: 'short', day: 'numeric', year: date.getFullYear() !== today.getFullYear() ? 'numeric' : undefined })
          : (date.getFullYear() !== today.getFullYear() ? date.getFullYear() + tr("年") : '') +
          (date.getMonth() + 1) +
          tr("月") +
          date.getDate() +
          tr("日")
  if (full) return day + ' ' + clock
  if (day === tr("今天")) return clock
  const elapsed = Math.round((today.setHours(0, 0, 0, 0) - date.setHours(0, 0, 0, 0)) / 86400000)
  if (elapsed >= 2 && elapsed <= 7) return language() === 'en'
    ? date.toLocaleDateString('en', { weekday: 'short' })
    : tr("周") + '日一二三四五六'[date.getDay()]
  if (language() === 'en') return day
  if (day !== tr("昨天") && date.getFullYear() !== today.getFullYear())
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('/')
  return day
}
