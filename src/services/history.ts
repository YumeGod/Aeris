import type { ByFolder, Folder, Mailbox, Message, View } from '../domain/model.ts'
import type { Snapshot } from './remote.ts'

const includesInViews = (folder: string) => folder !== 'trash' && folder !== 'junk'

// In virtual views, even a complete count of the underlying folders doesn't
// tell us how many of their unread messages have a particular tag or star.
export function partialUnreadViews({ history, skippedFolders, unreadCounts, tags }:
  Pick<Mailbox, 'history' | 'skippedFolders' | 'unreadCounts' | 'tags'>) {
  const partial = new Set<View>()
  const folders = [...Object.keys(history ?? {}), ...(skippedFolders ?? [])] as Folder[]
  for (const folder of folders) if (unreadCounts?.[folder] === undefined) partial.add(folder)
  if (folders.some(includesInViews)) {
    partial.add('starred')
    for (const tag of tags) partial.add(`tag:${tag.id}`)
  }
  return partial
}

// Virtual views share the underlying folders' cursors. Rotate through large
// collections by putting any unfinished folders at the back after each page.
export function historyFor(box: Mailbox, view: View): ByFolder<string> | undefined {
  if (view === 'drafts' || !box.history) return
  if (view === 'starred' || view.startsWith('tag:')) {
    const entries = Object.entries(box.history).filter(([folder]) => includesInViews(folder))
    if (entries.length) return Object.fromEntries(entries.slice(0, 13))
  } else {
    const folder = view as Folder
    const cursor = box.history[folder]
    if (cursor) return { [folder]: cursor }
  }
}

const uid = (id: string) => Number(id.slice(id.lastIndexOf(':') + 1))
const generation = (id: string) => id.split(':')[1]

// A refresh replaces just the head of each folder. A history response
// replaces only [oldest returned, requested boundary) in the requested
// folders. Neither is permission to drop the rest of the loaded mailbox.
export function syncWindow(box: Mailbox, snapshot: Snapshot, before?: ByFolder<string>) {
  const history: ByFolder<string> = before ? { ...box.history } : {}
  const windows: NonNullable<Mailbox['windows']> = before ? { ...box.windows } : {}
  const unreadCounts: ByFolder<number> = before ? { ...box.unreadCounts } : {}
  const skipped = new Set(snapshot.skippedFolders)
  const newest: ByFolder<string> = {}, oldest: ByFolder<string> = {}
  if (!before) {
    for (const { id, folder } of snapshot.messages) {
      const first = newest[folder], last = oldest[folder]
      if (!first || uid(id) > uid(first)) newest[folder] = id
      if (!last || uid(id) < uid(last)) oldest[folder] = id
    }
    for (const key of skipped) {
      const folder = key as Folder
      const covered = box.windows?.[folder], cursor = box.history?.[folder]
      const validity = snapshot.generations?.[folder]
      if (covered && (!validity || validity === covered.generation)) windows[folder] = covered
      if (cursor && (!validity || validity === generation(cursor))) history[folder] = cursor
    }
  }
  const updated = Object.keys(before ?? { ...newest, ...snapshot.history }) as Folder[]
  for (const folder of updated) {
    // Only the server can declare a range exhausted, even for an empty page.
    delete history[folder]
    delete unreadCounts[folder]
    const cursor = snapshot.history?.[folder], boundary = before?.[folder]
    const top = newest[folder] ?? cursor ?? boundary
    if (!top) continue
    const validity = generation(top)
    // Bursts larger than one page leave a gap. Track only ranges fetched by
    // sync (not search hits or MOVEs) and skip already loaded pages as soon
    // as we bridge a gap. Ranges are inclusive and newest first.
    const prior = box.windows?.[folder]
    const ranges = prior?.generation === validity ? prior.ranges : []
    const high = boundary ? ranges[0]?.[1] ?? uid(boundary) : uid(top)
    let low = cursor ? uid(cursor) : 1
    let covered = 0
    for (const [first, last] of ranges) {
      if (last + 1 < low) break
      low = Math.min(low, first)
      covered++
    }
    windows[folder] = { generation: validity, ranges: [[low, high], ...ranges.slice(covered)] }
    if (low > 1) history[folder] = folder + ':' + validity + ':' + low
  }
  for (const [key, count] of Object.entries(snapshot.unreadCounts ?? {})) {
    const folder = key as Folder
    if ((!before || before[folder]) && count !== undefined && Number.isSafeInteger(count) && count >= 0)
      unreadCounts[folder] = count
  }
  function keep(item: Message) {
    const { id, folder } = item
    const boundary = before?.[folder]
    if (before && !boundary) return true
    const validity = snapshot.generations?.[folder] ?? (boundary && generation(boundary))
    if (validity && generation(id) !== validity) return false
    if (skipped.has(folder) || (boundary && uid(id) >= uid(boundary))) return true
    const edge = snapshot.history?.[folder] ?? (!snapshot.history && snapshot.hasMore && oldest[folder])
    return !!edge && generation(edge) === generation(id) && uid(id) < uid(edge)
  }
  return { history, windows, unreadCounts, keep }
}
