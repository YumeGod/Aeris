import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPreviewMail } from '../../scripts/preview-mail.mjs'
import { writeVault } from '../../server/api/hosted.mjs'
import { defaultPreferences } from '../../src/domain/model.ts'
import { mergeDrafts, restoreDraft, storeDraft } from '../../src/services/draftProtection.ts'
import { acknowledgeDraft, draftPayload, draftRows, incompleteAddresses, readDraft, reconcileDrafts, stageDraft } from '../../src/services/imapDrafts.ts'

const scope = 'a'.repeat(24)
const uid = i => 'd:' + scope + ':12:' + i
const editor = { id: 'd1', date: 123, mode: 'new', to: '', subject: '初稿', body: '晚霞', files: [] }
const local = { ...editor, imap: { remoteId: uid(1), scope, state: 'synced' } }
const box = { prefs: defaultPreferences, drafts: [local] }
const page = { supported: true, scope, drafts: [] }

test('只列草稿摘要，伪造或复制的本地编号不能覆盖已有草稿或作为远程身份', () => {
  const row = { ...editor, remoteId: uid(2), date: 124, hasFiles: true }
  const rows = draftRows([local], { ...page, drafts: [row, { ...row, remoteId: uid(1) }, row] })
  assert.equal(rows.length, 2)
  assert.equal(rows[1], local)
  assert.notEqual(rows[0].id, local.id)
  assert.equal(rows[0].envelopeOnly, true)
  assert.equal(rows[0].hasFiles, true)
  assert.equal(rows[0].body, '')
  assert.deepEqual(rows[0].files, [])
  assert.equal(rows[0].imap.remoteId, uid(2))
  assert.equal(draftRows([local], undefined)[0], local)
})

test('允许空白收信人，未写完的地址留在 Aeris，地址补全后才同步', () => {
  assert.equal(incompleteAddresses(editor), false)
  assert.equal(incompleteAddresses({ ...editor, to: 'user@' }), true)
  assert.equal(incompleteAddresses({ ...editor, cc: 'user@example.test' }), false)
  assert.equal(incompleteAddresses({ ...editor, to: 'user@example.test', bcc: 'User@example.test' }), true)
})

test('上传时继续输入只前移关联版本，不覆盖新内容，编辑器持有旧指针也不会误删新 UID', () => {
  const first = stageDraft(box, { ...editor, body: '第一次' }, true)
  const second = stageDraft({ ...box, drafts: [first] }, { ...first, body: '第二次' }, true)
  const newer = acknowledgeDraft(second, first, uid(2), scope)
  assert.equal(newer.body, '第二次')
  assert.equal(newer.imap.state, 'queued')
  assert.equal(newer.imap.remoteId, uid(2))
  const done = acknowledgeDraft(newer, newer, uid(3), scope)
  assert.equal(done.imap.state, 'synced')
  assert.equal(acknowledgeDraft(done, first, uid(2), scope), done)
  const third = stageDraft({ ...box, drafts: [done] }, { ...second, body: '继续修改' }, true)
  assert.equal(third.imap.remoteId, uid(3))
  assert.equal(stageDraft({ ...box, prefs: { syncDrafts: false } }, second, true).imap, undefined)
  assert.equal(stageDraft(box, second, false).imap, undefined)
})

test('仅完整且同一草稿箱的列表能移除已同步缓存，断线、只读、改主机或正在写信时保护正文', () => {
  const dirty = stageDraft(box, local, true)
  assert.deepEqual(reconcileDrafts([local], page), [])
  assert.deepEqual(reconcileDrafts([dirty], page), [dirty])
  for (const partial of [{ truncated: true }, { readOnly: true }, { supported: false }, { scope: undefined }])
    assert.deepEqual(reconcileDrafts([local], { ...page, ...partial }), [local])
  for (const [copy] of [reconcileDrafts([local], page, local.id),
    reconcileDrafts([local], { ...page, scope: 'b'.repeat(24) })]) {
    assert.equal(copy.body, local.body)
    assert.deepEqual(copy.imap, { state: 'conflict' })
    assert.equal(stageDraft({ ...box, drafts: [copy] }, local, true).imap.state, 'conflict')
  }
  const uncertain = { ...editor, imap: { state: 'uncertain' } }
  assert.equal(stageDraft({ ...box, drafts: [uncertain] }, local, true).imap.state, 'uncertain')
})

test('账户快照保存同步偏好和 UID，拒绝伪造标记或轻量列表占位行，合并设置不回退写入回执', async () => {
  const queued = stageDraft(box, local, true)
  const ack = acknowledgeDraft(queued, queued, uid(2), scope)
  const save = draft => writeVault({ save: (_, __, data) => data }, 'a', { version: 1,
    data: { drafts: [draft], prefs: { ...defaultPreferences, syncDrafts: false }, tags: [], labels: [] } })
  const stored = save(await storeDraft(ack))
  assert.equal(stored.prefs.syncDrafts, false)
  assert.deepEqual(restoreDraft(stored.drafts[0]), ack)
  assert.throws(() => save({ ...ack, envelopeOnly: true }))
  assert.throws(() => save({ ...ack, imap: { state: 'synced', remoteId: 'Drafts:1:1' } }))
  assert.deepEqual(mergeDrafts([queued], [ack], [queued]).drafts, [ack])
  assert.deepEqual(mergeDrafts([queued], [queued], [ack], queued.id).drafts, [ack])
  const conflict = mergeDrafts([queued], [{ ...queued, body: 'A' }], [{ ...ack, body: 'B' }])
  assert.equal(conflict.drafts.length, 2)
  assert.equal(conflict.drafts.find(x => x.body === 'B').imap, undefined)
})

test('两个独立预览连接续写富文本、密送和真实文件，版本失效禁止覆盖或删除，账户间相互隔离', async () => {
  const connect = createPreviewMail()
  const owner = { email: 'a@example.test', name: 'A' }
  const first = await connect(owner), second = await connect(owner)
  const outsider = await connect({ email: 'b@example.test', name: 'B' })
  const file = new File(['潮汐'], 'notes.txt', { type: 'text/plain' })
  const source = { ...editor, bcc: 'private@example.test', files: [file], html: '<p>晚霞</p>' }
  const payload = await draftPayload({ ...source, imap: local.imap, originalId: 'only-local' })
  assert.equal('imap' in payload || 'originalId' in payload || 'mode' in payload, false)
  const saved = await first.saveDraft(payload)
  const list = await second.listDrafts()
  assert.equal(list.scope, saved.scope)
  assert.equal(list.drafts.length, 1)
  assert.equal('body' in list.drafts[0] || 'html' in list.drafts[0] || 'files' in list.drafts[0], false)
  assert.deepEqual((await outsider.listDrafts()).drafts, [])
  await assert.rejects(outsider.readDraft(saved.remoteId), { code: 'DRAFT_STALE' })
  const [row] = draftRows([], list)
  const { draft } = await second.readDraft(row.imap.remoteId)
  const imported = readDraft(row.id, draft, list)
  assert.equal(readDraft(row.id, draft, { ...list, readOnly: true }).imap, undefined)
  assert.equal(imported.html, source.html)
  assert.equal(imported.bcc, source.bcc)
  assert.equal(await imported.files[0].text(), '潮汐')
  assert.equal(imported.imap.scope, list.scope)
  assert.equal('envelopeOnly' in imported || 'hasFiles' in imported, false)
  const next = await second.saveDraft(await draftPayload({ ...imported, subject: '终稿' }), saved.remoteId)
  await assert.rejects(first.saveDraft(payload, saved.remoteId), { code: 'DRAFT_STALE' })
  await assert.rejects(first.checkDraft(saved.remoteId), { code: 'DRAFT_STALE' })
  await assert.rejects(first.deleteDraft(saved.remoteId), { code: 'DRAFT_STALE' })
  assert.equal((await first.readDraft(next.remoteId)).draft.subject, '终稿')
  await second.close()
  await assert.rejects(second.listDrafts(), { code: 'DISCONNECTED' })
  assert.equal((await first.deleteDraft(next.remoteId)).deleted, true)
  assert.deepEqual((await first.listDrafts()).drafts, [])
})
