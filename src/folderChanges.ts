import type { Mailbox, CustomFolderId, MailFolder, Message } from './model.ts'

export type FolderAction = 'create' | 'rename' | 'delete'
export type FolderResult = { folders: MailFolder[]; id?: CustomFolderId }
export type FolderChange = { from: CustomFolderId; to?: CustomFolderId }

export function movedKey(id: string, { from, to }: FolderChange) {
  if (!id.startsWith(from + ':')) return id
  return to && to + id.slice(from.length)
}

export function remapItem<T extends Pick<Message, 'id' | 'previousFolder'>>(item: T, change: FolderChange) {
  const id = movedKey(item.id, change)
  if (!id) return
  const previousFolder = item.previousFolder === change.from ? change.to : item.previousFolder
  return item.id === id && item.previousFolder === previousFolder ? item : { ...item, id, previousFolder }
}

// IMAP renames preserve the UID and UIDVALIDITY suffix. If a server
// invalidates either, the next sync will replace those records as usual.
export function changedFolders(box: Mailbox, result: FolderResult, change?: FolderChange): Mailbox {
  const next = { ...box, folders: result.folders }
  if (!change) return next
  if (change.to && box.prefs?.rules?.some(rule => rule.folder === change.from)) {
    const rules = box.prefs.rules.map(rule => rule.folder === change.from ? { ...rule, folder: change.to } : rule)
    next.prefs = { ...box.prefs, rules }
  }
  if (change.to && box.prefs?.reminders?.some(row => row.messageId.startsWith(change.from + ':'))) {
    const reminders = box.prefs.reminders.map(row => ({ ...row, messageId: movedKey(row.messageId, change)! }))
    next.prefs = { ...next.prefs, reminders }
  }
  next.messages = []
  for (const m of box.messages) {
    const updated = remapItem(m, change)
    if (updated) next.messages.push(change.to && updated.folder === change.from ? { ...updated, folder: change.to } : updated)
  }
  next.drafts = box.drafts.map(d => {
    const originalId = d.originalId && movedKey(d.originalId, change)
    return d.originalId === originalId ? d : { ...d, originalId }
  })
  next.skippedFolders = box.skippedFolders?.flatMap(id => id === change.from ? change.to ?? [] : id)
  return next
}
