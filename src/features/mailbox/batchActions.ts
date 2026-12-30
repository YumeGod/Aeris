import { t as tr } from '../../locales/i18n.ts'
import { isCustom, movedMessage, restoreFolder } from '../../domain/mail.ts'
import type { Folder, Mailbox, Message } from '../../domain/model.ts'

export type BatchAction =
  | { flag: 'unread' | 'starred'; value: boolean }
  | { folder: Folder | 'restore' }

export interface BatchWeb {
  flag: (item: Message, key: 'unread' | 'starred', value: boolean, silent: boolean) => Promise<void>
  move: (item: Message, to: Folder) => Promise<string | null>
}

export interface Selection {
  ids: Set<string>
  anchor?: string
}

// Anchor by message identity. A sync can prepend rows while Shift is held.
export function selectRow(selection: Selection, rows: Message[], id: string, range: boolean): Selection {
  const end = rows.findIndex(m => m.id === id)
  if (end < 0) return selection
  const start = range ? rows.findIndex(m => m.id === selection.anchor) : -1
  const ids = new Set(selection.ids)
  if (start >= 0 && start !== end) {
    for (let i = Math.min(start, end); i <= Math.max(start, end); i++) ids.add(rows[i].id)
    return { ids, anchor: selection.anchor }
  }
  if (ids.has(id)) ids.delete(id)
  else ids.add(id)
  return { ids, anchor: id }
}

export function destinations(box: Mailbox, items: Message[]): Folder[] {
  const choices: Folder[] = ['inbox', 'archive']
  if (items.every(m => m.email.toLowerCase() === box.email.toLowerCase())) choices.push('sent')
  for (const f of box.folders ?? []) if (!f.readOnly) choices.push(f.id)
  const from = items[0]?.folder
  return items.every(m => m.folder === from) ? choices.filter(folder => folder !== from) : choices
}

function target(box: Mailbox, item: Message, destination: Folder | 'restore') {
  if (destination === 'restore') return restoreFolder(box, item)
  if (isCustom(destination) && !box.folders?.some(f => f.id === destination && !f.readOnly))
    throw new Error(tr("文件夹已变更，请重新选择。"))
  return destination
}

// Local-only accounts get one persistence update for the whole operation.
export function applyLocalBatch(box: Mailbox, ids: Set<string>, action: BatchAction): Mailbox {
  return {
    ...box,
    messages: box.messages.map(item => {
      if (!ids.has(item.id)) return item
      if ('flag' in action) return { ...item, [action.flag]: action.value }
      const folder = target(box, item, action.folder)
      return movedMessage(item, folder)
    }),
  }
}

// Do not enqueue the whole selection at once. IMAP moves can change UIDs,
// and stopping must leave everything after the in-flight message untouched.
export async function runRemoteBatch(
  box: Mailbox, items: Message[], action: BatchAction, web: BatchWeb,
  signal: AbortSignal, progress: (done: number) => void,
) {
  const remaining = new Set(items.map(item => item.id))
  let done = 0
  let failures = 0
  let error: unknown
  for (const item of items) {
    if (signal.aborted) break
    try {
      if ('flag' in action) {
        if (item[action.flag] !== action.value) await web.flag(item, action.flag, action.value, true)
      } else {
        const folder = target(box, item, action.folder)
        if (item.folder !== folder) await web.move(item, folder)
      }
      remaining.delete(item.id)
    } catch (e) {
      failures++
      error = e
      if (e && typeof e === 'object' && 'code' in e &&
        ['DISCONNECTED', 'UNAVAILABLE', 'RATE_LIMIT', 'SESSION_EXPIRED'].includes(String(e.code))) break
    }
    progress(++done)
  }
  return { remaining, failures, error }
}
