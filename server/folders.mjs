import { createHash } from 'node:crypto'
import { MailError } from './mime.mjs'

export const systemFolders = { inbox: 'INBOX', sent: 'Sent', archive: 'Archive', junk: 'Junk', trash: 'Trash' }
// Gmail's \All includes Inbox, Sent and Drafts. Use a fixed server-side query.
export const gmailArchiveFilter = { gmailraw: '-in:inbox -in:sent -in:drafts -in:spam -in:trash' }
export const customFolder = id => typeof id === 'string' && /^custom-[a-f0-9]{24}$/.test(id)
export const validFolder = id => typeof id === 'string' && (Object.hasOwn(systemFolders, id) || customFolder(id))
export const folderId = (owner, path) => 'custom-' + createHash('sha256').update(owner.toLowerCase() + '\0' + path).digest('hex').slice(0, 24)
const control = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/
const systemFlag = /^\\(inbox|trash|archive|sent|drafts|all|junk|spam|flagged|important|allmail)$/i
const aliases = {
  sent: /^(sent|sent items|sent mail|已发送)$/i,
  archive: /^(archive|已归档|归档)$/i,
  junk: /^(junk|spam|junk e-?mail|junk mail|垃圾邮件)$/i,
  trash: /^(trash|deleted items|已删除邮件|回收站)$/i,
}
const otherSpecial = /^(?:inbox|all mail|drafts|starred|important|outbox|\[gmail\]|\[google mail\]|收件箱|发件箱|草稿箱|垃圾箱|星标邮件)$/i
const reserved = name => otherSpecial.test(name) || Object.values(aliases).some(pattern => pattern.test(name))
const fail = (message, code = 'FOLDER', status = 400) => Object.assign(new MailError(code, message), { status })
const stale = () => fail('文件夹已变动，请同步邮箱后重试。', 'FOLDER_STALE', 409)
const duplicate = () => fail('已有同名文件夹，请换一个名称。', 'FOLDER_EXISTS', 409)
const uncertain = () => fail('无法确认操作结果，请先同步邮箱，核对文件夹后再试。', 'FOLDER_UNKNOWN', 502)
const fold = value => value.normalize('NFC').toLowerCase()

// Also protect the parent of an unselectable or deeply nested folder. A
// prefix lookup avoids constructing every possible ancestor of a long path.
function hasDescendants(sorted, prefix) {
  let start = 0, end = sorted.length
  while (start < end) {
    const mid = Math.floor((start + end) / 2)
    if (sorted[mid] < prefix) start = mid + 1
    else end = mid
  }
  return !!sorted[start]?.startsWith(prefix)
}

// Only server LIST entries determine a path. IDs remain stable across sessions,
// without accepting paths or another account's folder handles from the browser.
export async function folderIndex(client, owner, statuses) {
  // LIST-STATUS obtains counts for every label without a SELECT for each one.
  // Passing statusQuery to legacy servers makes ImapFlow issue one STATUS
  // per mailbox, which is unbounded. Use the bounded sync fallback instead.
  const combined = statuses && client.capabilities?.has('LIST-STATUS') && !client.skipListStatusArgs
  const listed = combined
    ? await client.list({ statusQuery: { unseen: true, uidValidity: true, messages: true } })
    : await client.list()
  const prefix = client.namespace?.prefix || ''
  const separator = client.namespace?.delimiter || listed.find(e => e.delimiter)?.delimiter || '/'
  const names = new Set()
  const rows = []
  for (const entry of listed) {
    const { path } = entry
    if (typeof path !== 'string' || !path || entry.listed === false) continue
    const flags = [...(entry.flags ?? [])]
    if (flags.some(f => /^\\nonexistent$/i.test(f))) continue
    names.add(fold(path))
    if (control.test(path) || flags.some(f => /^\\noselect$/i.test(f))) continue
    if (entry.status) statuses?.set(path, entry.status)
    const delimiter = entry.delimiter || separator
    const special = (entry.specialUse || flags.find(f => systemFlag.test(f)) || '').toLowerCase()
    const label = prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path
    const leaf = label.split(delimiter).at(-1)
    if (!leaf || !label) continue
    rows.push({ path, delimiter, flags, leaf, label, special })
  }
  const paths = { inbox: 'INBOX' }
  const claimed = new Set(['INBOX'])
  const all = client.capabilities?.has('X-GM-EXT-1') && rows.find(row =>
    row.special === '\\all' || row.special === '\\allmail' || row.flags.some(flag => /^\\all(mail)?$/i.test(flag)))
  if (all && !claimed.has(all.path)) {
    paths.archive = all.path
    claimed.add(all.path)
  }
  for (const [folder, alias] of Object.entries(aliases)) {
    if (paths[folder]) continue
    const target = rows.find(e => e.special === '\\' + folder || (folder === 'junk' && e.special === '\\spam')) ??
      rows.find(e => !e.special && alias.test(e.label))
    if (target && !claimed.has(target.path)) {
      paths[folder] = target.path
      claimed.add(target.path)
    }
  }
  // Drafts have their own operations and must never become a valid mail
  // mutation target. Use only an unambiguous role or a reserved root name.
  const markedDrafts = rows.filter(row => row.special === '\\drafts')
  const draftBoxes = markedDrafts.length ? markedDrafts :
    rows.filter(row => !row.special && /^(drafts|草稿箱)$/i.test(row.label))
  const draft = draftBoxes.length === 1 && draftBoxes[0]
  const draftPath = draft && !/^inbox$/i.test(draft.path) && !claimed.has(draft.path) &&
    !draft.flags.some(f => systemFlag.test(f) && !/^\\drafts$/i.test(f)) ? draft.path : undefined
  const folders = []
  const entries = new Map()
  const sorted = [...names].sort()
  for (const row of rows) {
    const { path, leaf, label, delimiter, flags, special } = row
    if (special || claimed.has(path) || reserved(label)) continue
    const id = folderId(owner, path)
    if (entries.has(id)) continue
    const name = label.split(delimiter).join(' / ')
    const hasChildren = hasDescendants(sorted, fold(path + delimiter)) || flags.some(f => /^\\haschildren$/i.test(f))
    const readOnly = flags.some(f => /^\\readonly$/i.test(f))
    const folder = { id, name, ...(name !== leaf && { leaf }), ...(hasChildren && { hasChildren: true }),
      ...(readOnly && { readOnly: true }) }
    entries.set(id, { ...folder, path, leaf, delimiter })
    paths[id] = path
    folders.push(folder)
  }
  return { folders, entries, paths, names, prefix, separator,
    ...(all && paths.archive === all.path && { gmailArchive: true }),
    ...(draftPath && { draftPath, draftReadOnly: draft.flags.some(f => /^\\readonly$/i.test(f)) }) }
}

// Limit work per sync even when an IMAP account contains thousands of labels.
// Every custom folder remains selectable and searchable.
export function syncFolders(index, focus) {
  if (focus !== undefined && !validFolder(focus)) throw fail('请检查文件夹。')
  if (customFolder(focus) && !index.entries.has(focus)) throw stale()
  const ids = [...index.entries.keys()]
  const chosen = new Set(customFolder(focus) ? [focus] : [])
  for (const id of ids) {
    if (chosen.size === 8) break
    chosen.add(id)
  }
  return { chosen, skipped: ids.filter(id => !chosen.has(id)) }
}

function validateName(raw, delimiter) {
  const name = typeof raw === 'string' && raw.isWellFormed() && !control.test(raw) && raw.trim().normalize('NFC')
  if (!name || [...name].length > 80 || name === '.' || name === '..' || /[\\/*%]/.test(name) || name.includes(delimiter))
    throw fail('请输入 1 至 80 个字符的文件夹名称，不能包含路径分隔符或通配符。')
  if (reserved(name)) throw fail('这是系统文件夹名称，请换一个名称。')
  return name
}

// Make a fresh directory lookup before any write. IMAP does not support a
// conditional DELETE, so check the server count immediately before deletion.
// Never retry a write if the acknowledgement or post-write LIST is lost.
export async function manageFolders(client, index, owner, action, id, name) {
  if (action === 'list') return { folders: index.folders }
  if (!['create', 'rename', 'delete'].includes(action)) throw fail('请检查文件夹操作。')
  const create = action === 'create'
  const remove = action === 'delete'
  if ((create && id !== undefined) || (!create && !customFolder(id)) || (remove && name !== undefined))
    throw fail('请检查文件夹。')
  const entry = index.entries.get(id)
  if (!create && !entry) throw stale()
  if (entry?.readOnly) throw fail('这个文件夹是只读的。', 'READ_ONLY', 403)
  if (entry?.hasChildren) throw fail('这个文件夹还有子文件夹，请先处理子文件夹。', 'FOLDER_CHILDREN', 409)
  const path = entry?.path
  let target
  if (!remove) {
    const leaf = validateName(name, entry?.delimiter ?? index.separator)
    target = (create ? index.prefix : path.slice(0, -entry.leaf.length)) + leaf
    if (index.names.has(fold(target))) throw duplicate()
  }
  // Switch away with EXAMINE instead of CLOSE, which could expunge unrelated
  // messages marked \Deleted by another mail client on older servers.
  if (path && client.mailbox?.path === path && !await client.mailboxOpen('INBOX', { readOnly: true })) throw stale()
  if (remove) {
    const status = await client.status(path, { messages: true })
    if (!Number.isInteger(status?.messages) || status.messages < 0) throw stale()
    if (status.messages !== 0) throw fail('只能删除空文件夹，请先移出里面的邮件。', 'FOLDER_NOT_EMPTY', 409)
  }
  let applied = false
  try {
    if (create) {
      const result = await client.mailboxCreate(target)
      if (result?.created === false) throw duplicate()
      if (!result?.path) throw uncertain()
      target = result.path
    } else if (remove) {
      if (!(await client.mailboxDelete(path))?.path) throw uncertain()
    } else {
      const result = await client.mailboxRename(path, target)
      if (!result?.newPath) throw uncertain()
      target = result.newPath
    }
    applied = true
    const updated = await folderIndex(client, owner)
    if (path && updated.names.has(fold(path))) throw uncertain()
    if (remove) return { folders: updated.folders }
    const newId = folderId(owner, target)
    if (!updated.entries.has(newId)) throw uncertain()
    return { folders: updated.folders, id: newId }
  } catch (err) {
    if (err instanceof MailError) throw err
    if (applied) throw uncertain()
    if (err?.serverResponseCode === 'ALREADYEXISTS') throw duplicate()
    if (err?.responseStatus === 'NO') throw fail('邮件服务器拒绝了这次操作，请检查目录和权限。', 'FOLDER', 403)
    throw uncertain()
  }
}
