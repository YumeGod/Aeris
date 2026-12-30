import { t as tr } from '../locales/i18n.ts'
import type { CustomFolderId, Mailbox, Message } from '../domain/model.ts'
import { movedMessage, patchMessage, withoutMessage } from '../domain/mail.ts'
import { request, MailError } from './remote.ts'

export type MailRule = {
  id: string
  enabled: boolean
  field: 'from' | 'subject' | 'to'
  contains: string
  folder?: 'archive' | CustomFolderId
  tag?: string
  cursor: string
}
export type RuleProgress = (completed: number) => boolean
export type ApplyExistingRule = (
  ruleId: string,
  ids: string[],
  progress?: RuleProgress,
) => Promise<{ matched: number; problem?: string }>

type Source = { messages: { id: string }[]; inboxCursor?: string; previous?: Message[] }
type Mutation = (box: Mailbox, id: string, folder: NonNullable<MailRule['folder']>) => Promise<{ id: string | null }>
const move: Mutation = (box, id, folder) => request(box, 'mutate', { id, patch: { folder } })
export const validCursor = (cursor?: string): cursor is string =>
  !!cursor && /^[1-9]\d{0,9}:[1-9]\d{0,9}$/.test(cursor)
export function ruleAvailable(box: Mailbox, rule: MailRule) {
  if (!rule.tag && !rule.folder) return false
  if (rule.tag && !box.tags.some((tag) => tag.id === rule.tag)) return false
  return !rule.folder || rule.folder === 'archive' || !!box.folders?.some((f) => f.id === rule.folder && !f.readOnly)
}

const clean = (text: string) => text.normalize('NFKC').toLowerCase()
export function ruleMatches(rule: MailRule, message: Message) {
  if (message.folder !== 'inbox' || message.searchOnly || !rule.contains.trim()) return false
  const text =
    rule.field === 'from'
      ? [message.from, message.email]
      : rule.field === 'to'
        ? [message.to, message.cc]
        : [message.subject]
  const query = clean(rule.contains.trim())
  return text.some((field) => field && clean(field).includes(query))
}

// A rule starts at the mailbox's UIDNEXT when saved. Loading older pages,
// resetting UIDVALIDITY, or signing in again won't sweep older mail. Manual
// runs affect only the IDs from the count the user confirmed.
function inWindow(rule: MailRule, id: string, cursor: string) {
  const [generation, start] = rule.cursor.split(':')
  const [current, after] = cursor.split(':')
  const [folder, validity, uid] = id.split(':')
  return (
    folder === 'inbox' &&
    generation === current &&
    validity === current &&
    Number(uid) >= Number(start) &&
    Number(uid) < Number(after)
  )
}

export async function applyMailRules(
  source: Source,
  get: () => Mailbox | undefined,
  edit: (next: Mailbox, debounce?: boolean) => void,
  retire: (account: string, id: string) => void,
  ruleId?: string,
  ids?: string[],
  mutate: Mutation = move,
  progress?: RuleProgress,
) {
  const result = { moved: new Set<string>(), matched: 0, problem: '' }
  const initial = get()
  const cursor = source.inboxCursor
  if (!initial || (!ruleId && !validCursor(cursor))) return result
  const rules = (initial.prefs.rules ?? []).filter((rule) => (ruleId ? rule.id === ruleId : rule.enabled))
  if (!rules.length) {
    if (ruleId) result.problem = tr("规则已变更，请重新检查。")
    return result
  }
  const usable = rules.filter((rule) => ruleAvailable(initial, rule))
  if (ruleId && !usable.length) {
    result.problem = tr("目标文件夹或标签已失效，请先修改规则。")
    return result
  }
  const selected = ruleId ? new Set(ids) : undefined
  // Restoring a message to the inbox allocates another UID. Respect the
  // user's move instead of archiving the same message again on the next sync.
  const previous = selected ? [] : (source.previous ?? []).filter((message) => !message.searchOnly)
  const seen = new Set(previous.map((message) => message.id))
  const known = new Set(previous.filter((message) => message.folder !== 'sent').map((message) => message.internetId))
  for (const { id } of source.messages) {
    if (!id.startsWith('inbox:') || seen.has(id) || (selected && !selected.has(id))) continue
    seen.add(id)
    const box = get()
    if (!box || box.id !== initial.id) return result
    const message = box.messages.find((row) => row.id === id)
    if (!message || message.folder !== 'inbox' || (message.internetId && known.has(message.internetId))) continue
    const matches = usable.filter(
      (rule) =>
        box.prefs.rules?.includes(rule) &&
        (selected || inWindow(rule, id, cursor!)) &&
        ruleAvailable(box, rule) &&
        ruleMatches(rule, message),
    )
    if (!matches.length) continue
    // Stop only at a boundary between messages. An in-flight MOVE may have
    // committed on the server and needs its exact result applied locally.
    if (selected && progress && !progress(result.matched)) return result
    const folder = matches.find((rule) => rule.folder)?.folder
    let key: string | null = id
    if (folder) {
      try {
        const reply = await mutate(box, id, folder)
        key = reply.id
        if (
          key !== null &&
          (typeof key !== 'string' || !key.startsWith(folder + ':') || !validCursor(key.slice(folder.length + 1)))
        )
          throw new Error()
      } catch (err) {
        if (err instanceof MailError && err.code === 'DISCONNECTED') throw err
        result.problem = tr("未能确认规则的移动结果，请同步后核对收件箱。")
        break
      }
    }
    const latest = get()
    if (!latest || latest.id !== initial.id) return result
    const current = latest.messages.find((row) => row.id === id)
    if (!current) continue
    if (folder) {
      result.moved.add(id)
      retire(latest.id, id)
    }
    result.matched++
    if (!key) {
      // The provider accepted MOVE without a new UID. Never attach labels to
      // an unverified destination or guess by subject.
      edit(withoutMessage(latest, id, folder), true)
      result.problem = tr("邮件已移动，服务器未返回新编号。请同步后核对标签。")
      continue
    }
    const tags = new Set(current.tags)
    for (const rule of matches) {
      if (rule.tag && latest.tags.some((tag) => tag.id === rule.tag)) tags.add(rule.tag)
    }
    if (!folder && tags.size === current.tags.length) continue
    const updated = folder ? { ...movedMessage(current, folder), id: key, searchOnly: undefined } : current
    const next = patchMessage(latest, id, { ...updated, tags: [...tags] })
    if (folder && next.drafts.some((draft) => draft.originalId === id)) {
      next.drafts = next.drafts.map((draft) => (draft.originalId === id ? { ...draft, originalId: key! } : draft))
    }
    if (folder && next.prefs.reminders?.some((reminder) => reminder.messageId === id)) {
      const reminders = next.prefs.reminders.map((reminder) =>
        reminder.messageId === id ? { ...reminder, messageId: key! } : reminder,
      )
      next.prefs = { ...next.prefs, reminders }
    }
    edit(next, true)
  }
  if (ruleId) {
    progress?.(result.matched)
    return result
  }
  const latest = get()
  if (!latest || latest.id !== initial.id || !validCursor(cursor) || !latest.prefs.rules) return result
  const [generation, after] = cursor.split(':')
  const next = latest.prefs.rules.map((rule) => {
    if (!usable.includes(rule)) return rule
    const [before, start] = rule.cursor.split(':')
    return generation !== before || Number(after) > Number(start) ? { ...rule, cursor } : rule
  })
  if (next.some((rule, i) => rule !== latest.prefs.rules?.[i]))
    edit({ ...latest, prefs: { ...latest.prefs, rules: next } })
  return result
}
