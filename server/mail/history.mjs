import { MailError } from './mime.mjs'

const cannotPage = () => new MailError('HISTORY', '邮件服务器未能完整返回本页，请重试。')
const validCount = n => Number.isSafeInteger(n) && n >= 0 && n <= 4294967295
const validUid = n => validCount(n) && n > 0
const block = 8192

// The cursor is a UID, never an offset. A sequence number is only a hint to
// bound SEARCH on this particular open mailbox. If the anchor was expunged,
// find its insertion point without enumerating the mailbox or walking UID gaps.
async function lastSequence(client, exists, before) {
  if (!before || exists <= block) return exists
  const row = await client.fetchOne(before, { uid: true }, { uid: true })
  if (row?.uid === before && validUid(row.seq)) return Math.min(exists, row.seq - 1)
  let lo = 0, hi = exists
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const item = await client.fetchOne(mid, { uid: true })
    if (!validUid(item?.uid)) throw cannotPage()
    if (item.uid < before) lo = mid
    else hi = mid - 1
  }
  return lo
}

async function strictSearch(client, query, count = false) {
  let limited = false
  const result = await client.search(query, {
    uid: true, strict: true, onMessageLimit: () => { limited = true },
    ...(count && { returnOptions: ['COUNT'] }),
  })
  if (limited || !result) throw cannotPage()
  return result
}

// Search descending blocks of sequence numbers, always constrained by the
// exclusive UID cursor. Only fetch envelopes and snippets for this one page.
// The extra UID distinguishes a full final page from one with more history.
export async function historyUids(client, exists, limit, before, filter) {
  const ids = new Set()
  async function collect(range) {
    const hits = await strictSearch(client, { ...filter, deleted: false, ...range })
    if (!Array.isArray(hits)) throw cannotPage()
    hits.sort((a, b) => b - a)
    for (const uid of hits) {
      if (validUid(uid) && (!before || uid < before)) ids.add(uid)
      if (ids.size > limit) break
    }
  }
  // Dense UIDs are the common case. One small UID SEARCH normally fills the
  // whole page without first looking up the sequence number of the anchor.
  let upper = before
  if (before > 1 && !filter) {
    upper = Math.max(1, before - Math.max(128, 2 * limit))
    await collect({ uid: upper + ':' + (before - 1) })
  }
  let end = upper === 1 || ids.size > limit ? 0 : await lastSequence(client, exists, before)
  while (end > 0 && ids.size <= limit) {
    const start = Math.max(1, end - block + 1)
    await collect({
      ...(upper && { uid: '1:' + (upper - 1) }),
      ...(start > 1 || end < exists ? { seq: start + ':' + end } : {}),
    })
    end = start - 1
  }
  return { uids: [...ids].slice(0, limit), hasMore: ids.size > limit }
}

export function countOf(status, generation) {
  if (status?.uidValidity != null && generation && String(status.uidValidity) !== generation) return
  if (!validCount(status?.unseen) || (validCount(status.messages) && status.unseen > status.messages)) return
  return status.unseen
}

export async function readStatus(client, path) {
  try {
    return await client.status(path, { unseen: true, uidValidity: true })
  } catch {
    return undefined
  }
}

// EXAMINE's UNSEEN is the *first sequence number*, not a total. Counts are
// optional when a shared folder or server declines STATUS. A missing number
// must not reset a badge to zero or prevent messages from loading.
export async function folderUnread(client, path, status, generation, filter) {
  if (!filter) return countOf(status, generation) ?? countOf(await readStatus(client, path), generation)
  try {
    // All Mail's STATUS includes Inbox and Sent. Count only matching labels.
    const result = await strictSearch(client, { ...filter, deleted: false, seen: false }, true)
    const count = Array.isArray(result) ? result.length : result.count
    return validCount(count) ? count : undefined
  } catch {
    return undefined
  }
}
