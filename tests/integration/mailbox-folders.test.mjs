import { test } from 'node:test'
import assert from 'node:assert/strict'
import { simpleParser } from 'mailparser'
import { composeMime } from '../../server/mail/mime.mjs'
import { defaultPreferences } from '../../src/domain/model.ts'
import { changedFolders } from '../../src/domain/folderChanges.ts'
import { restoreFolder, rowsFor, start, moveTo, changeQuery, unreadCounts } from '../../src/domain/mail.ts'
import { mergeSnapshot } from '../../src/services/remote.ts'
import { bootstrap, saveBox, remapLabels, forget } from '../../src/services/persistence.ts'

const owner = { name: 'Aeris', email: 'self@example.test' }
const from = 'custom-' + '1'.repeat(24), to = 'custom-' + '2'.repeat(24)
const mail = (folder, uid) => ({ id: folder + ':14:' + uid, folder, to: owner.email, starred: true, tags: ['t'],
  subject: '来信', files: [], loaded: true, date: uid, body: '潮汐', email: 'lin@example.test' })
const proof = { ...mail(from, 2), html: '<p>潮汐</p>', hasRemoteImages: true }
const box = { id: 'a', ...owner, folders: [{ id: from, name: '潮汐' }], messages: [
  proof, mail('inbox', 1), mail('junk', 3), { ...mail('trash', 4), previousFolder: from },
], drafts: [{ originalId: proof.id, id: 'd', to: '', cc: 'c@example.test', bcc: 'b@example.test', files: [] }] }

test('默认全文、星标和标签不含垃圾邮件及回收站，切换范围与草稿搜索分别生效', () => {
  const folders = session => rowsFor(box, { ...start, ...session }).map(m => m.folder)
  for (const session of [{ query: '潮汐' }, { view: 'starred' }, { view: 'tag:t' }])
    assert.deepEqual(folders(session), [from, 'inbox'])
  for (const folder of ['junk', 'trash', from]) {
    assert.deepEqual(folders({ view: folder, query: '潮汐' }), [folder])
    assert.deepEqual(folders({ searchScope: folder, query: '来信' }), [folder])
  }
  assert.deepEqual(folders({ view: 'junk', query: '潮汐', searchScope: 'all' }), [from, 'inbox'])
  assert.equal(changeQuery({ ...start, searchScope: 'trash' }, proof, '').searchScope, undefined)
  for (const query of ['c@example.test', 'b@example.test'])
    assert.deepEqual(rowsFor(box, { ...start, view: 'drafts', query }), box.drafts)
})

test('同步保留 HTML 和未轮到的自定义目录，改名迁移 UID、来源和草稿，删除后恢复至收件箱', () => {
  const partial = mergeSnapshot(box, { messages: [], folders: box.folders, skippedFolders: [from] }, 50)
  assert.deepEqual(partial.messages, [proof])
  const head = { ...proof, loaded: false, html: undefined, body: '', hasRemoteImages: undefined }
  const fresh = mergeSnapshot(partial, { messages: [head], folders: box.folders }, 50)
  assert.equal(fresh.messages[0].html, proof.html)
  assert.equal(fresh.messages[0].hasRemoteImages, true)
  const next = changedFolders(box, { folders: [{ id: to, name: '展览' }], id: to }, { from, to })
  assert.equal(next.messages[0].id, to + ':14:2')
  assert.equal(next.messages[0].folder, to)
  assert.equal(next.drafts[0].originalId, next.messages[0].id)
  assert.equal(restoreFolder(next, next.messages[3]), to)
  const removed = changedFolders(next, { folders: [] }, { from: to })
  assert.equal(removed.drafts[0].originalId, undefined)
  assert.equal(restoreFolder(removed, removed.messages.at(-1)), 'inbox')
  const spam = moveTo(box, proof, 'junk')
  assert.equal(restoreFolder(spam, spam.messages[0]), from)
  const privateCopy = { ...proof, folder: 'sent', email: owner.email, bcc: 'private@example.test' }
  assert.equal(moveTo({ ...box, messages: [privateCopy] }, privateCopy, 'archive').messages[0].bcc, undefined)
})

test('文件夹改名更新同步窗口之外的加密标签和回收站恢复位置', async t => {
  const account = 'mail-' + 'b'.repeat(32)
  const old = { id: from + ':10:9', tags: ['book'] }
  const deleted = { id: 'trash:42:1', tags: [], previousFolder: from }
  let data = { labels: [old, deleted], tags: [{ id: 'book', name: '书', color: '#333333' }], drafts: [], prefs: defaultPreferences }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('bootstrap')) return Response.json({ hosted: true, accounts: [{ account, profile: owner }] })
    if (url.endsWith('vault/read')) return Response.json({ version: 1, data })
    data = JSON.parse(init.body).data
    return Response.json({ version: 2 })
  })
  const [current] = await bootstrap()
  remapLabels(account, { from, to })
  await saveBox(changedFolders(current, { folders: [], id: to }, { from, to }))
  assert.deepEqual(data.labels, [{ ...old, id: to + ':10:9' }, { ...deleted, previousFolder: to }])
  await forget(account)
})

test('仅密送时 SMTP 原文无公开名单，发件副本保留折行的密送地址，拒绝冲突和越界输入', async () => {
  const bcc = Array.from({ length: 100 }, (_, i) => 'reader' + i + '@example.test')
  const draft = { to: [], bcc, subject: '底稿', body: '送审' }
  const { envelope, raw, sentRaw } = await composeMime(owner, draft)
  assert.deepEqual(envelope.to, bcc)
  assert.doesNotMatch(raw.toString(), /reader\d+@|^Bcc:/im)
  assert.deepEqual((await simpleParser(sentRaw)).bcc.value.map(v => v.address), bcc)
  for (const fields of [{ to: ['extra@example.test'] }, { bcc: ['bad\r\n@a.test'] }, { cc: 'no', bcc: [] },
    { bcc: ['x@example.test'], to: ['X@example.test'] }, { bcc: [] }]) {
    await assert.rejects(composeMime(owner, { ...draft, ...fields }), { code: 'INVALID_DRAFT' })
  }
})

test('未读数只统计同步窗口中的邮件，星标及标签排除垃圾邮件和回收站', () => {
  const counts = unreadCounts([...box.messages.map(m => ({ ...m, unread: true })),
    { ...mail('inbox', 16), unread: true, searchOnly: true }, mail('inbox', 17)])
  assert.equal(counts.get('inbox'), 1)
  assert.equal(counts.get(from), 1)
  assert.equal(counts.get('junk'), 1)
  assert.equal(counts.get('trash'), 1)
  assert.equal(counts.get('starred'), 2)
  assert.equal(counts.get('tag:t'), 2)
})
