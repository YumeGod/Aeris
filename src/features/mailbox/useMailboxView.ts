import { useMemo } from 'react'
import { Archive, FilePenLine, Inbox, Send, ShieldAlert, Star, Trash2 } from 'lucide-react'
import { t as tr } from '../../locales/i18n'
import { folderName, isCustom, names, rowsFor, scopeFor, unreadCounts, type Session } from '../../domain/mail'
import type { Folder, Mailbox, Message, View } from '../../domain/model'
import { historyFor, partialUnreadViews } from '../../services/history'
import { conversationCounts } from '../reader/conversations'
import type { useWebmail } from '../../app/useWebmail'

export const folders = {
  inbox: Inbox,
  starred: Star,
  drafts: FilePenLine,
  sent: Send,
  archive: Archive,
  junk: ShieldAlert,
  trash: Trash2,
}
export const folderKeys = Object.keys(folders) as (keyof typeof names)[]
export const scopes = { get all() { return tr("全部") }, get unread() { return tr("未读") }, get files() { return tr("附件") } }
export const scopeKeys = Object.keys(scopes) as (keyof typeof scopes)[]

export type MailFilter = keyof typeof scopes
export type MailboxView = ReturnType<typeof useMailboxView>

// The list, dock, and popover must agree about the current result, unread
// totals and search scope, including when a filter keeps the reader open.
export function useMailboxView(box: Mailbox, session: Session, message: Message | undefined,
  web: Pick<ReturnType<typeof useWebmail>, 'drafts' | 'search'>) {
  const { id } = box
  const { view, selected, writing, query, unread, withFiles } = session
  const selectedScope: MailFilter = unread ? 'unread' : withFiles ? 'files' : 'all'
  const searchScope = scopeFor(session)
  const scopeLabel = searchScope === 'all' ? tr("全部邮件") : folderName(box, searchScope)
  const directory = useMemo(() => new Map(box.folders?.map(f => [f.id, f])), [box.folders])
  const directories = useMemo<Folder[]>(() =>
    ['inbox', 'sent', 'archive', ...directory.keys(), 'junk', 'trash'], [directory])
  const listKey = id + '/' + searchScope + '/' + view + '/' + unread + '/' + withFiles + '/' + query
  const today = new Date().toDateString()
  const rows = useMemo(() => rowsFor(view === 'drafts' ? { ...box, drafts: web.drafts.list } : box, session, web.search.ids),
    [view === 'drafts' ? web.drafts.list : box.messages, view, query, searchScope, unread, withFiles,
      (unread || message?.searchOnly) && selected, web.search.ids])
  const rowIds = useMemo(() => rows.map(item => item.id).join('/'), [rows])
  const threadCounts = useMemo(() => conversationCounts(box.messages), [box.messages])
  const outsideScope =
    !rows.length && query.trim() && (unread || withFiles)
      ? rowsFor(box, { ...session, unread: false, withFiles: false }, web.search.ids).length
      : 0
  const current = writing ? (view === 'drafts' ? writing.id : writing.originalId) : selected
  const index = rows.findIndex((m) => m.id === current)
  const viewTitle = view.startsWith('tag:')
    ? box.tags.find((t) => t.id === view.slice(4))?.name
    : isCustom(view) ? folderName(box, view) : names[view as keyof typeof names]
  const totals = useMemo(() => unreadCounts(box.messages, box.unreadCounts), [box.messages, box.unreadCounts])
  const count = (v: View) => v === 'drafts' ? web.drafts.list.length : totals.get(v) ?? 0
  const partial = useMemo(() => partialUnreadViews(box), [box.history, box.skippedFolders, box.unreadCounts, box.tags])
  const tallyText = (v: View) => (v === 'drafts' ? web.drafts.truncated : partial.has(v)) ? count(v) + '+' : count(v)
  const tallyDescription = (v: View) => !count(v) ? undefined : v === 'drafts' ? tallyText(v) + " " + tr("封草稿")
    : (partial.has(v) ? tr("已载入的邮件中有") + " " : '') + count(v) + " " + tr("封未读")
  const hasHistory = !web.search.active && !!box.remote && !!historyFor(box, view) &&
    (!unread || partial.has(view) || count(view) > 0)
  return {
    view, selectedScope, searchScope, scopeLabel, directory, directories, listKey, today, rows,
    rowIds, threadCounts, outsideScope, current, index, viewTitle, count, partial, tallyText,
    tallyDescription, hasHistory,
  }
}
