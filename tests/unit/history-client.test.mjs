import test from 'node:test'
import assert from 'node:assert/strict'
import { historyFor, partialUnreadViews } from '../../src/services/history.ts'
import { mergeSearch, mergeSnapshot, pageSize, remoteAccount } from '../../src/services/remote.ts'
import { moveTo, patchMessage, rowsFor, start, unreadCounts, withoutMessage } from '../../src/domain/mail.ts'
import { changedFolders } from '../../src/domain/folderChanges.ts'
import { applyMailRules } from '../../src/services/mailRules.ts'

const folder = 'custom-proof'
const other = 'custom-review'
const box = () => ({ id: 'one', email: 'reader@example.test', messages: [], drafts: [], prefs: {}, tags: [] })
const row = (uid, dir = 'inbox', generation = 7) => ({
  id: `${dir}:${generation}:${uid}`, folder: dir, loaded: false, email: 'editor@example.test',
  from: '编辑部', subject: '样书', to: 'reader@example.test', body: '摘要', date: uid,
  tags: [], files: [], unread: true, starred: false,
})
const page = (top, bottom, dir = 'inbox') => ({
  messages: Array.from({ length: Math.max(0, top - bottom + 1) }, (_, n) => row(top - n, dir)),
  generations: { [dir]: '7' }, unreadCounts: { [dir]: 641 },
  history: bottom > 1 ? { [dir]: row(bottom, dir).id } : {}, hasMore: bottom > 1,
})
const refresh = (current, update) => mergeSnapshot(current, update, pageSize)
const earlier = (current, update, view = 'inbox') => {
  const before = historyFor(current, view)
  assert.ok(before)
  return mergeSnapshot(current, update, pageSize, undefined, before)
}

test('按 UID 翻过 500 封，首页刷新保留更早的正文、附件、标签、草稿和分页进度', () => {
  const draft = { id: 'draft' }
  let current = refresh({ ...box(), drafts: [draft] }, page(641, 592))
  assert.equal(unreadCounts(current.messages, current.unreadCounts).get('inbox'), 641)
  const synced = current.lastSync
  for (let top = 591; top > 0; top -= pageSize) {
    assert.deepEqual(historyFor(current, 'inbox'), { inbox: row(top + 1).id })
    current = earlier(current, page(top, Math.max(1, top - pageSize + 1)))
    assert.equal(current.lastSync, synced)
  }
  assert.equal(current.messages.length, 641)
  assert.equal(current.hasMore, false)
  const files = [new File(['封面'], '封面.txt')]
  current = patchMessage(current, row(42).id, { loaded: true, body: '完整正文', files, tags: ['proof'] })
  const cached = current.messages.find(m => m.id === row(42).id)
  const updated = refresh(current, { ...page(648, 599), unreadCounts: { inbox: 648 } })
  assert.equal(updated.messages.length, 648)
  assert.equal(new Set(updated.messages.map(m => m.id)).size, 648)
  assert.equal(updated.messages.find(m => m.id === cached.id), cached)
  assert.equal(updated.drafts[0], draft)
  assert.equal(historyFor(updated, 'inbox'), undefined)
  assert.equal(updated.syncLimit, pageSize)
  assert.equal(updated.unreadCounts.inbox, 648)
})

test('切换目录独立翻页，正常同步只覆盖最新范围，清除已删除和失效世代', () => {
  const initial = refresh(box(), { ...page(80, 31), messages: [...page(80, 31).messages, row(92, folder)],
    history: { inbox: row(31).id, [folder]: row(92, folder).id },
    folders: [{ id: folder, name: '校样' }], unreadCounts: { inbox: 68, [folder]: 59 } })
  const next = earlier(initial, page(91, 42, folder), folder)
  assert.equal(next.folders, initial.folders)
  assert.equal(next.unreadCounts.inbox, 68)
  assert.equal(historyFor(next, 'inbox').inbox, row(31).id)
  assert.equal(historyFor(next, 'archive'), undefined)
  const update = page(83, 33)
  update.messages = update.messages.filter(m => m.id !== row(62).id)
  const skipped = refresh(next, { ...update, folders: next.folders, skippedFolders: [folder] })
  assert.equal(skipped.messages.filter(m => m.folder === folder).length, 51)
  assert.ok(!skipped.messages.some(m => m.id === row(62).id))
  assert.ok(skipped.messages.some(m => m.id === row(31).id))
  assert.deepEqual(historyFor(skipped, folder), { [folder]: row(42, folder).id })
  const reset = refresh(skipped, { messages: [row(200, 'inbox', 8)], history: { inbox: 'inbox:8:200' },
    generations: { inbox: '8', [folder]: '9' }, folders: next.folders, skippedFolders: [folder] })
  assert.deepEqual(reset.messages.map(m => m.id), ['inbox:8:200'])
  assert.deepEqual(reset.history, { inbox: 'inbox:8:200' })
  assert.equal(historyFor(refresh(reset, { messages: [], history: {} }), 'inbox'), undefined)
})

test('重连保留历史，切换 IMAP 服务不沿用另一服务器的邮件、分页及未读数', () => {
  const profile = { email: 'reader@example.test', name: '编辑', imapHost: 'imap.example.test', imapPort: 993,
    smtpHost: 'smtp.example.test', smtpPort: 465 }
  const current = refresh(remoteAccount(profile), page(160, 111))
  current.drafts = [{ id: 'draft', body: '未完成' }]
  const same = remoteAccount({ ...profile, password: 'changed', smtpPort: 587, name: '校对' }, current)
  assert.equal(same.history, current.history)
  assert.equal(same.windows, current.windows)
  assert.equal(same.messages, current.messages)
  for (const changed of [{ imapHost: 'new.example.test' }, { imapPort: 143 }]) {
    const next = remoteAccount({ ...profile, ...changed }, current)
    assert.equal(next.history, undefined)
    assert.equal(next.windows, undefined)
    assert.equal(next.unreadCounts, undefined)
    assert.deepEqual(next.messages, [])
    assert.equal(next.drafts, current.drafts)
  }
})

test('突发新信跨过首页时保留填补空档的游标，搜索命中不误判为已同步区间', () => {
  const base = refresh(box(), page(50, 1))
  const found = mergeSearch(base, { messages: [row(132)] })
  const gap = refresh(found, page(150, 101))
  assert.equal(historyFor(gap, 'inbox').inbox, row(101).id)
  const loaded = earlier(gap, page(100, 51))
  assert.equal(loaded.messages.length, 150)
  assert.equal(rowsFor(loaded, start).length, 150)
  assert.equal(historyFor(loaded, 'inbox'), undefined)
})

test('连续两次突发新信后只补空缺，接触已载入区间自动续接其原有游标', () => {
  const base = refresh(box(), page(120, 71))
  let current = refresh(refresh(base, page(260, 211)), page(360, 311))
  current = earlier(current, page(310, 261))
  assert.equal(historyFor(current, 'inbox').inbox, row(211).id)
  current = earlier(earlier(current, page(210, 161)), page(160, 111))
  assert.equal(historyFor(current, 'inbox').inbox, row(71).id)
  current = earlier(earlier(current, page(70, 21)), page(20, 1))
  assert.equal(historyFor(current, 'inbox'), undefined)
  assert.equal(current.messages.length, 360)
  assert.equal(new Set(current.messages.map(m => m.id)).size, 360)
})

test('服务端未读数覆盖局部计数，搜索命中、已读、移动、恢复和永久删除各只计一次', () => {
  let current = refresh(box(), { ...page(160, 111), unreadCounts: { inbox: 105, trash: 0, archive: 3 } })
  const counts = () => unreadCounts(current.messages, current.unreadCounts)
  current = mergeSearch(current, { messages: [row(16)] })
  assert.equal(counts().get('inbox'), 105)
  current = patchMessage(current, row(16).id, { unread: false })
  current = patchMessage(current, row(16).id, { unread: false })
  assert.equal(counts().get('inbox'), 104)
  current = moveTo(current, current.messages[0], 'trash')
  assert.deepEqual(current.unreadCounts, { inbox: 103, trash: 1, archive: 3 })
  current = moveTo(current, current.messages[0], 'inbox')
  assert.deepEqual(current.unreadCounts, { inbox: 104, trash: 0, archive: 3 })
  current = withoutMessage(current, row(160).id, 'archive')
  assert.deepEqual(current.unreadCounts, { inbox: 103, trash: 0, archive: 4 })
  current = moveTo(current, current.messages[0], 'trash')
  current = withoutMessage(current, current.messages[0].id)
  assert.deepEqual(current.unreadCounts, { inbox: 102, trash: 0, archive: 4 })
  current = refresh(current, { ...page(160, 111), unreadCounts: { inbox: 0 } })
  assert.equal(counts().get('inbox'), 0)
  current = refresh(current, { ...page(160, 111), unreadCounts: {} })
  assert.equal(counts().get('inbox'), 50)
})

test('筛选与星标只使用相关目录，聚合视图轮换未完成的文件夹，空页不会清掉其他进度', () => {
  const current = refresh(box(), page(641, 592))
  for (let n = 0; n < 18; n++) current.history['custom-' + n] = row(50, 'custom-' + n).id
  current.history.junk = row(3, 'junk').id
  current.history.trash = row(2, 'trash').id
  assert.equal(historyFor(current, 'drafts'), undefined)
  const first = historyFor(current, 'starred')
  assert.equal(Object.keys(first).length, 13)
  assert.ok(!first.trash && !first.junk)
  const next = earlier(current, { messages: [], history: { inbox: row(542).id } }, 'starred')
  assert.ok(historyFor(next, 'tag:proof')['custom-17'])
  assert.deepEqual(historyFor(next, 'inbox'), { inbox: row(542).id })
  assert.equal(next.history.trash, current.history.trash)
  assert.equal(next.messages.length, current.messages.length)
})

test('只给无法确知的局部未读数字加提示，垃圾邮件和回收站不影响星标标签', () => {
  const current = { ...box(), tags: [{ id: 'proof' }], history: { junk: 'junk:7:99' }, unreadCounts: { inbox: 1 } }
  assert.deepEqual([...partialUnreadViews(current)], ['junk'])
  current.history.inbox = row(10).id
  current.skippedFolders = [other]
  assert.deepEqual([...partialUnreadViews(current)], ['junk', other, 'starred', 'tag:proof'])
})

test('规则自动归档会调整服务器未读数，目录改名和删除同步迁移对应游标和计数', async () => {
  let current = refresh({ ...box(), prefs: { rules: [
    { id: 'r', enabled: true, field: 'subject', contains: '样书', cursor: '7:160', folder },
  ] } }, { ...page(160, 111), folders: [{ id: folder, name: '校样' }],
    history: { inbox: row(111).id, [folder]: row(39, folder).id }, unreadCounts: { inbox: 104, [folder]: 12 } })
  await applyMailRules({ messages: current.messages, inboxCursor: '7:161' }, () => current, next => { current = next },
    () => {}, undefined, undefined, async () => ({ id: row(90, folder).id }))
  assert.deepEqual(current.unreadCounts, { inbox: 103, [folder]: 13 })
  const renamed = changedFolders(current, { folders: [{ id: other, name: '新校样' }] }, { from: folder, to: other })
  assert.deepEqual(renamed.unreadCounts, { inbox: 103, [other]: 13 })
  assert.equal(renamed.history[other], row(39, other).id)
  assert.equal(renamed.windows[other], current.windows[folder])
  const removed = changedFolders(renamed, { folders: [] }, { from: other })
  assert.deepEqual(removed.history, { inbox: row(111).id })
  assert.ok(!removed.windows[other])
  assert.deepEqual(removed.unreadCounts, { inbox: 103 })
})
