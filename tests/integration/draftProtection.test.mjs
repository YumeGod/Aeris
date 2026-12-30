import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeVault } from '../../server/api/hosted.mjs'
import { defaultPreferences } from '../../src/domain/model.ts'
import * as client from '../../src/services/persistence.ts'
import { mergeData, mergeDrafts, snapshotBytes } from '../../src/services/draftProtection.ts'

const account = 'mail-' + '1'.repeat(32)
const profile = {
  email: 'mei@example.test', name: '梅', imapHost: 'imap.example.test', smtpHost: 'smtp.example.test',
  imapPort: 993, smtpPort: 465,
}
const draft = (id, body = id) => ({
  id, body, mode: 'new', to: 'lin@example.test', subject: '行程', files: [], date: 1,
})
const initial = () => ({ drafts: [draft('a')], prefs: { ...defaultPreferences }, labels: [], tags: [] })

function setup(t, data = initial()) {
  const store = {
    data, version: 1, accounts: [{ account, profile }], calls: [], stale: false, denied: false,
    read() { return { version: this.version, data: this.data } },
    save(id, version, next) {
      if (this.stale) this.version++
      if (this.version !== version) throw Object.assign(new Error('版本过期'), { status: 409, code: 'CONFLICT' })
      this.data = next
      return { version: ++this.version }
    },
  }
  t.after(() => client.forget(account))
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path.endsWith('bootstrap')) return Response.json({ hosted: true, vaultFileRefs: true, accounts: store.accounts })
    if (path.endsWith('vault/read')) return Response.json(store.read())
    if (!path.endsWith('vault/save')) throw Error('unexpected URL')
    const body = JSON.parse(options.body)
    store.calls.push(body)
    if (store.denied) return Response.json({ error: '登录失效', code: 'DISCONNECTED' }, { status: 401 })
    try {
      return Response.json(writeVault(store, body.account, body))
    } catch (e) {
      return Response.json({ error: e.message, code: e.code }, { status: e.status ?? 500 })
    }
  })
  return store
}

test('两台设备分别修改草稿、外观和标签后合并，后续同步不会清空另一端的标签', async t => {
  const store = setup(t)
  const [first] = await client.bootstrap()
  const peer = await import('../../src/services/persistence.ts?peer')
  const [second] = await peer.bootstrap()
  await peer.saveBox({
    ...second, drafts: [draft('a', '另一端的编辑')], prefs: { ...second.prefs, rain: false },
    tags: [{ id: 'work', color: '#336699', name: '工作' }], messages: [{ id: 'm', tags: ['work'] }],
  })
  const next = {
    ...first, drafts: [draft('b'), ...first.drafts], prefs: { ...first.prefs, theme: 'dark' },
  }
  await client.saveBox(next, true)
  const { box, notice } = client.consumeSave(next)
  assert.match(notice, /合并/)
  assert.deepEqual(box.drafts.map(d => d.body), ['b', '另一端的编辑'])
  assert.equal(box.prefs.theme, 'dark')
  assert.equal(box.prefs.rain, false)
  const synced = client.applyLabels({ ...box, messages: [{ id: 'm', tags: [] }] })
  assert.deepEqual(synced.messages[0].tags, ['work'])
  await client.saveBox(synced)
  assert.deepEqual(store.data.labels, [{ id: 'm', tags: ['work'] }])
  await peer.forget(account)
})

test('同一草稿并发修改保留独立副本，保存中继续输入仍保留最新编辑和原始收件人', async t => {
  const store = setup(t)
  const [box] = await client.bootstrap()
  store.save(account, store.version, {
    ...store.data, drafts: [{ ...draft('a', '远端版本'), to: 'other@example.test' }, draft('b')],
  })
  const first = { ...box, drafts: [draft('a', '当前版本')] }
  const next = { ...box, drafts: [draft('a', '继续输入')] }
  await client.saveBox(first, true)
  await client.saveBox(next, true)
  assert.equal(client.consumeSave(first), undefined)
  const merged = client.consumeSave(next)
  assert.match(merged.notice, /草稿箱/)
  assert.equal(merged.box.drafts.length, 3)
  const copy = merged.box.drafts.find(d => d.id.startsWith('copy-'))
  assert.equal(copy.to, 'other@example.test')
  assert.equal(copy.body, '远端版本')
  assert.deepEqual(merged.box.drafts.find(d => d.id === 'a'), next.drafts[0])
  await client.saveBox({ ...merged.box, prefs: { ...merged.box.prefs, fontSize: 18 } })
  assert.deepEqual(store.data.drafts, merged.box.drafts)
  assert.equal(client.consumeSave(next), undefined)
})

test('远端修改时保护正在编辑的原稿，相同编辑不创建副本，同时丢弃不会删除另一端的更改', () => {
  const base = draft('a')
  const incoming = draft('a', '更新')
  const edited = mergeDrafts([base], [base], [incoming], base.id)
  assert.equal(edited.conflict, true)
  assert.equal(edited.drafts.length, 2)
  assert.equal(edited.drafts[0].body, base.body)
  assert.deepEqual(mergeDrafts([base], [incoming], [{ ...incoming, date: 2 }]).drafts, [incoming])
  const deleted = mergeDrafts([base], [], [incoming])
  assert.equal(deleted.drafts.length, 1)
  assert.equal(deleted.drafts[0].body, '更新')
  assert.match(deleted.drafts[0].id, /^copy-/)
})

test('同封邮件的不同标签操作、同标签的改色和改名按各自的变化合并', () => {
  const base = initial()
  base.tags = ['a','b','c'].map(id => ({ id, name: id, color: '#456789' }))
  base.labels = [{ id: 'mail', tags: ['a'] }]
  const mine = structuredClone(base), theirs = structuredClone(base)
  mine.tags[0].color = '#ff0000'
  mine.labels[0].tags = ['b']
  theirs.tags[0].name = '更名'
  theirs.labels[0].tags.push('c')
  const { data } = mergeData(base, mine, theirs)
  assert.deepEqual(data.tags[0], { id: 'a', name: '更名', color: '#ff0000' })
  assert.deepEqual(data.labels[0].tags.sort(), ['b','c'])
})

test('连续的账户版本变更有重试上限，失败后仍可手动重试，过期的删除需要再次确认', async t => {
  const store = setup(t)
  const [box] = await client.bootstrap()
  store.stale = true
  const next = { ...box, drafts: [draft('a', '编辑')] }
  await assert.rejects(client.saveBox(next, true), { code: 'CONFLICT' })
  assert.equal(store.calls.length, 3)
  store.stale = false
  await client.saveBox(next)
  const merged = client.consumeSave(next).box
  store.save(account, store.version, { ...store.data, drafts: [draft('a', '另一次编辑')] })
  const discarded = { ...merged, drafts: [] }
  await assert.rejects(client.saveBox(discarded), { code: 'CONFLICT' })
  assert.equal(store.data.drafts[0].body, '另一次编辑')
  await client.saveBox(discarded)
  const conflict = client.consumeSave(discarded)
  assert.equal(conflict.box.drafts.length, 1)
  assert.match(conflict.box.drafts[0].id, /^copy-/)
})

test('会话失效只暂存未保存的草稿，同一账户和邮箱重登合并恢复，确认保存后清除', async t => {
  const store = setup(t)
  const [box] = await client.bootstrap()
  assert.equal(client.protectDrafts([box]), false)
  const file = new File(['附件'], '文本.txt')
  const pending = { ...box, drafts: [{ ...draft('a', '未上传'), files: [file] }] }
  store.denied = true
  await assert.rejects(client.saveBox(pending, true), { code: 'DISCONNECTED' })
  assert.equal(client.protectDrafts([pending]), true)
  store.accounts = [{ account, profile: { ...profile, email: 'other@example.test' } }]
  const [other] = await client.bootstrap()
  assert.equal(other.drafts[0].body, 'a')
  assert.equal(client.needsRecovery(other), false)
  store.accounts = [{ account, profile }]
  store.save(account, store.version, { ...store.data, drafts: [draft('a', '离线期间修改')] })
  const [restored] = await client.bootstrap()
  assert.equal(client.needsRecovery(restored), true)
  assert.deepEqual(restored.drafts.map(d => d.body), ['未上传', '离线期间修改'])
  assert.equal(await restored.drafts[0].files[0].text(), '附件')
  await assert.rejects(client.saveBox(restored, true), { code: 'DISCONNECTED' })
  assert.equal(client.hasProtectedDrafts(), true)
  store.denied = false
  await client.saveBox(restored, true)
  assert.match(client.consumeSave(restored).notice, /草稿/)
  assert.equal(client.hasProtectedDrafts(), false)
  assert.equal(client.needsRecovery(restored), false)
  assert.equal(client.protectDrafts([{ ...restored, drafts: [draft('unsaved')] }]), true)
  await client.forget(account)
  assert.equal(client.hasProtectedDrafts(), false)
})

test('再次输入后只引用上一版已上传的附件与壁纸，估算用量包含编码和中文的字节数', async t => {
  const store = setup(t)
  const [box] = await client.bootstrap()
  const wallpaper = new File(['sky'], '暮色.jpg', { type: 'image/jpeg' })
  const file = new File(['行程🌤'], '周末.txt', { type: 'text/plain' })
  const next = { ...box, prefs: { ...box.prefs, wallpaper }, drafts: [{ ...draft('a'), files: [file] }] }
  const usage = client.vaultUsage(next)
  await client.saveBox(next)
  assert.equal(usage.bytes, Buffer.byteLength(JSON.stringify(store.calls[0])))
  const expected = store.data.drafts[0].files
  await client.saveBox({ ...next, drafts: [{ ...next.drafts[0], body: '再输入' }] }, true)
  assert.deepEqual(store.calls[1].data.prefs.wallpaper, { reuse: 0 })
  assert.deepEqual(store.calls[1].data.drafts[0].files, [{ reuse: 1 }])
  assert.deepEqual(store.data.drafts[0].files, expected)
  assert.equal(store.data.prefs.wallpaper.name, wallpaper.name)
  assert.equal(snapshotBytes(account, box.email, 2, store.data), Buffer.byteLength(JSON.stringify({
    account, email: box.email, version: 2, data: store.data,
  })))
  store.version++
  const changed = { ...next, drafts: [{ ...next.drafts[0], body: '跨设备更新' }] }
  await client.saveBox(changed, true)
  assert.deepEqual(store.calls.at(-1).data.drafts[0].files, [{ reuse: 1 }])
  const merged = client.consumeSave(changed).box
  const replaced = new File(['照片🌤'], file.name, { type: file.type })
  await client.saveBox({ ...merged, drafts: [{ ...merged.drafts[0], files: [replaced] }] }, true)
  assert.equal(store.calls.at(-1).data.drafts[0].files[0].base64, Buffer.from('照片🌤').toString('base64'))
})

test('两封各自未超限的草稿达到 36 MiB 总量时不发请求，清理后能正常保存', async t => {
  const store = setup(t)
  const [box] = await client.bootstrap()
  const file = new File([new Uint8Array(14 * 1024 ** 2)], 'archive.zip')
  const read = t.mock.method(file, 'arrayBuffer')
  const existing = { ...box, drafts: [{ ...draft('a'), files: [file] }] }
  const larger = { ...draft('b'), files: [file] }
  const { limit } = client.vaultUsage(existing)
  assert.ok(client.vaultUsage(existing).bytes < limit)
  assert.ok(client.vaultUsage(existing, larger).bytes > limit)
  await assert.rejects(client.saveBox({ ...existing, drafts: [...existing.drafts, larger] }), { code: 'TOO_LARGE' })
  assert.equal(store.calls.length, 0)
  assert.equal(read.mock.callCount(), 0)
  await client.saveBox({ ...box, drafts: [draft('a', '清理后')] })
  assert.equal(store.calls.length, 1)
})

test('文件引用限定同账户及同版本，拒绝额外字段、失效索引和展开后过大的快照', () => {
  const data = initial()
  data.drafts[0].files = [{ name: '文字.txt', type: 'text/plain', base64: 'YQ==' }]
  const vault = {
    read(id) { return { version: 2, data: id === account ? data : initial() } },
    save() { throw new Error('引用应被拒绝') },
  }
  const input = initial()
  const attempt = (files, id = account, version = 2) => {
    input.drafts[0].files = files
    return () => writeVault(vault, id, { version, data: input })
  }
  assert.throws(attempt([{ reuse: 1 }], 'other'), { status: 400 })
  assert.throws(attempt([{ reuse: 1 }], account, 1), { status: 409, code: 'CONFLICT' })
  for (const item of [{ reuse: 0 }, { reuse: '1' }, { reuse: 1, name: 'bad' }, { reuse: -1 }])
    assert.throws(attempt([item]), { status: 400 })
  data.drafts[0].files[0].base64 = 'A'.repeat(1024 ** 2)
  assert.throws(attempt(Array(37).fill({ reuse: 1 })), { status: 413, code: 'TOO_LARGE' })
})
