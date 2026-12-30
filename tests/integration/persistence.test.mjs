import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bootstrap, applyLabels, passwordLogin, saveBox, forget, retireMessage } from '../../src/services/persistence.ts'
import { remoteAccount } from '../../src/services/remote.ts'
import { writeVault } from '../../server/api/hosted.mjs'

const profile = {
  email: 'lin@example.test', name: '林', imapHost: 'imap.example.test', smtpHost: 'smtp.example.test',
  imapPort: 993, smtpPort: 465,
}
const account = 'mail-' + 'a'.repeat(32)

test('访客无需加载邮箱工作区，恢复多个账户时只在读取第一份数据前预加载一次', async t => {
  const accounts = []
  const steps = []
  const prepare = () => steps.push('workspace')
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === '/api/mail/bootstrap') return Response.json({ hosted: true, accounts, domains: [], providers: [] })
    assert.equal(path, '/api/mail/vault/read')
    steps.push('read')
    return Response.json({ version: 0, data: null })
  })
  assert.deepEqual(await bootstrap(prepare), [])
  assert.deepEqual(steps, [])
  accounts.push({ account, profile }, { account: 'mail-' + 'b'.repeat(32), profile: { ...profile, email: 'bo@example.test' } })
  assert.equal((await bootstrap(prepare)).length, 2)
  assert.deepEqual(steps, ['workspace', 'read', 'read'])
})

test('托管客户端只同步自定义数据，保持附件字节、标签、草稿和保存版本', async t => {
  const store = { version: 0, data: null }
  const records = []
  let loggedIn = false
  const identity = { account, profile }
  const vault = {
    save(id, version, data) {
      assert.equal(id, account)
      assert.equal(version, store.version)
      store.data = data
      return { version: ++store.version }
    },
  }
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const input = JSON.parse(options.body)
    const op = path.split('/api/mail/')[1]
    if (op === 'bootstrap') {
      return Response.json({ hosted: true, accounts: loggedIn ? [identity] : [], domains: [], providers: [] })
    }
    if (op === 'connect') {
      loggedIn = true
      return Response.json(identity)
    }
    assert.equal(input.account, account)
    if (op === 'vault/read') return Response.json(store)
    assert.equal(op, 'vault/save')
    records.push(input)
    if (input.version !== store.version) return Response.json({ error: '其他页面已更新', code: 'CONFLICT' }, { status: 409 })
    return Response.json(writeVault(vault, account, input))
  })
  assert.deepEqual(await bootstrap(), [])
  const box = await passwordLogin({ ...profile, password: 'mail-secret' }, [])
  const bytes = new Uint8Array([0, 255, 1, 7, 64, 128])
  const file = new File([bytes], '测试.bin', { type: 'application/octet-stream' })
  const draft = { id: 'draft-1', mode: 'new', to: '', subject: '草稿', body: '已编辑', files: [file], date: Date.now() }
  const message = { id: 'inbox:3:2', tags: ['tag1'], body: 'incoming-secret', files: [file] }
  const changed = { ...box, messages: [message], drafts: [draft],
    tags: [{ id: 'tag1', name: '工作', color: '#3195af' }], prefs: { ...box.prefs, rain: false } }
  const edited = { ...changed, drafts: [{ ...draft, body: '保存后的内容' }] }
  await Promise.all([saveBox(changed), saveBox(edited), saveBox({ ...edited, lastSync: Date.now() })])
  assert.deepEqual(records.map(r => r.version), [0, 1])
  assert.doesNotMatch(JSON.stringify(records), /mail-secret|incoming-secret/)
  await forget(account)
  const [restored] = await bootstrap()
  assert.deepEqual(restored.messages, [])
  assert.equal(restored.prefs.rain, false)
  assert.equal(restored.drafts[0].body, '保存后的内容')
  assert.deepEqual(new Uint8Array(await restored.drafts[0].files[0].arrayBuffer()), bytes)
  const fresh = applyLabels({ ...restored, messages: [{ ...message, tags: [] }] })
  assert.deepEqual(fresh.messages[0].tags, ['tag1'])
  await saveBox(fresh)
  assert.equal(records.length, 2)
  const snapshots = ['一', '二', '三', '四', '五'].map(body => ({
    ...fresh, drafts: [{ ...fresh.drafts[0], body }],
  }))
  await Promise.all(snapshots.map(snapshot => saveBox(snapshot, true)))
  assert.equal(records.length, 3)
  assert.equal(store.data.drafts[0].body, '五')
  await Promise.all([saveBox(snapshots[0], true), saveBox(snapshots[1]), saveBox(snapshots[2], true)])
  assert.deepEqual(records.slice(-3).map(record => record.data.drafts[0].body), ['一', '二', '三'])
  store.version++
  await assert.rejects(saveBox({ ...fresh, drafts: [] }), { code: 'CONFLICT' })
  assert.equal(store.data.drafts.length, 1)
  await forget(account)
})

test('邮箱资料只保留服务商与邮件服务器信息', () => {
  const box = remoteAccount({ ...profile, provider: 'google', accessToken: 'private',
    refresh_token: 'private', password: 'private', id_token: 'private' }, undefined, account)
  assert.deepEqual(box.remote, { ...profile, provider: 'google' })
  assert.doesNotMatch(JSON.stringify(box), /private/)
})

test('服务器确认永久删除后只清除该 UID 元数据，保留其他同步页的标签，保存失败可以重试', async t => {
  const gone = { id: 'trash:21:7', tags: [], previousFolder: 'sent' }
  const other = { id: 'archive:5:7', tags: ['book'] }
  let data = { labels: [gone, other], tags: [], drafts: [], prefs: remoteAccount(profile).prefs }
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('bootstrap')) return Response.json({ hosted: true, accounts: [{ account, profile }] })
    if (url.endsWith('vault/read')) return Response.json({ version: 1, data })
    if (!attempts++) return Response.json({ error: '未保存' }, { status: 503 })
    data = JSON.parse(init.body).data
    return Response.json({ version: 2 })
  })
  const [box] = await bootstrap()
  await saveBox(box)
  assert.equal(attempts, 0)
  retireMessage(account, gone.id)
  await assert.rejects(saveBox(box), /未保存/)
  await saveBox(box)
  assert.deepEqual(data.labels, [other])
  await forget(account)
})
