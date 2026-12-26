import { MailError } from './mime.mjs'
import { customFolder, validFolder } from './folders.mjs'

// A cursor only narrows the search within existing account folders. Never
// accept a client-supplied IMAP mailbox path, command or sequence set.
export function searchScope(query, trash = false, cursor, scope, custom = []) {
  if (typeof query !== 'string' || !query.trim() || query.length > 256 || /[\x00-\x1f\x7f]/.test(query))
    throw new MailError('SEARCH_QUERY', '请输入 1 至 256 个字符。')
  const terms = [...new Set(query.trim().toLowerCase().split(/\s+/u))]
  if (terms.length > 12) throw new MailError('SEARCH_QUERY', '请将关键词减少到 12 个以内。')
  const invalid = () => new MailError('SEARCH_QUERY', '搜索范围无效，请重新搜索。')
  if (scope === undefined) scope = trash ? 'trash' : 'all'
  if (typeof trash !== 'boolean' || (trash && scope !== 'trash') || (scope !== 'all' && !validFolder(scope)) ||
      (customFolder(scope) && !custom.includes(scope))) throw invalid()
  const available = scope === 'all' ? ['inbox', 'sent', 'archive', ...custom] : [scope]
  // Keep both the server work and the cursor bounded. The cursor stores at
  // most twelve pending UID ranges, plus a position for untouched folders.
  const size = 12
  const folders = []
  let offset = 0
  if (cursor !== undefined) {
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) || !Object.keys(cursor).length) throw invalid()
    offset = Object.hasOwn(cursor, '$next') ? cursor.$next : available.length
    if (!Number.isInteger(offset) || offset < 1 || offset > available.length) throw invalid()
    for (const [key, n] of Object.entries(cursor)) {
      if (key === '$next') continue
      const i = available.indexOf(key)
      if (i < 0 || i >= offset || !Number.isInteger(n) || n < 1 || n > 4294967295 || folders.length >= size)
        throw invalid()
      folders.push(key)
    }
  }
  while (offset < available.length && folders.length < size) folders.push(available[offset++])
  if (!folders.length) throw invalid()
  return { terms, folders, next: offset < available.length ? { $next: offset } : {} }
}

export function searchCriteria(terms, until) {
  // TEXT covers headers and the body. Match every word, including when the
  // words occur in different fields. IMAP provides binary OR and unary NOT.
  const text = terms.length === 1 ? { text: terms[0] } : { not: { or: terms.map(text => ({ not: { text } })) } }
  return { deleted: false, ...text, ...(until && { uid: '1:' + until }) }
}

export function searchPage(uids, folder, cursor, next) {
  if (!Array.isArray(uids)) throw new MailError('SEARCH', '服务器未能完成搜索。')
  const limit = 40
  const until = cursor?.[folder] ?? 4294967295
  const page = []
  // ImapFlow normally returns UIDs in ascending order. Reuse the array to
  // avoid a second full-sized copy of a broad search.
  uids.sort((a, b) => a - b)
  for (let i = uids.length - 1; i >= 0; i--) {
    const uid = uids[i]
    if (!Number.isInteger(uid) || uid <= 0 || uid > until || uid === page.at(-1)) continue
    if (page.length === limit) {
      next[folder] = uid
      break
    }
    page.push(uid)
  }
  return page
}
