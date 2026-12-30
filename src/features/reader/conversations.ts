import type { Message } from '../../domain/model.ts'

// A provider's conversation ID and a Message-ID are distinct namespaces. On
// servers without native threading, threadId may already be an RFC Message-ID.
function keys(item: Message) {
  const tokens = new Set<string>(item.references)
  if (item.internetId) tokens.add(item.internetId)
  if (item.threadId) tokens.add(item.threadId.startsWith('<') ? item.threadId : 'thread:' + item.threadId)
  return tokens
}

type Index = Map<string, Message[]>

function add(index: Index, item: Message) {
  for (const token of keys(item)) {
    const entries = index.get(token)
    if (entries) entries.push(item)
    else index.set(token, [item])
  }
}

// Consume each link once, even when many messages reference the same root.
function collect(index: Index, current: Message) {
  const found = new Set([current.id])
  const pending = [current]
  // A provider may expose the same message in INBOX, All Mail and a label.
  // Traverse all copies for links, but present only one, preferring the open one.
  const copies = new Map<string, Message>()
  for (const item of pending) {
    const key = item.internetId ?? 'row:' + item.id
    const previous = copies.get(key)
    if (!previous || (previous !== current && previous.loaded === false && item.loaded)) copies.set(key, item)
    for (const token of keys(item)) {
      const entries = index.get(token)
      if (!entries) continue
      index.delete(token)
      for (const next of entries) {
        if (found.has(next.id)) continue
        found.add(next.id)
        pending.push(next)
      }
    }
  }
  return { found, copies }
}

// Count against the entire synced mailbox, not just the filtered rows.
// A duplicate still gets a badge, but contributes only one distinct letter.
export function conversationCounts(messages: Message[]) {
  const mail: Index = new Map(), junk: Index = new Map()
  const counts = new Map<string, number>()
  for (const item of messages) {
    if (item.folder !== 'trash') add(item.folder === 'junk' ? junk : mail, item)
  }
  for (const item of messages) {
    if (item.folder === 'trash' || counts.has(item.id)) continue
    const { found, copies } = collect(item.folder === 'junk' ? junk : mail, item)
    for (const id of found) counts.set(id, copies.size)
  }
  return counts
}

// Work only with this mailbox's synced/search results. Never infer a
// relationship from a familiar subject, display name or shared recipient.
export function conversation(messages: Message[], current: Message) {
  if (current.folder === 'trash') return [current]
  const junk = current.folder === 'junk'
  const index: Index = new Map()
  for (const item of messages) {
    if (item.id === current.id || item.folder === 'trash' || (item.folder === 'junk') !== junk) continue
    add(index, item)
  }
  return [...collect(index, current).copies.values()].sort((a, b) => a.date - b.date)
}
