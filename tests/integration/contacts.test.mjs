import assert from 'node:assert/strict'
import test from 'node:test'
import { writeVault } from '../../server/api/hosted.mjs'
import { mergeData, snapshotBytes } from '../../src/services/draftProtection.ts'
import { defaultPreferences } from '../../src/domain/model.ts'
import { bootstrap, forget, saveBox } from '../../src/services/persistence.ts'
import {
  cleanContact, contactDetails, contactIssue, contactLimit, matchesContact, sameDetails,
} from '../../src/features/contacts/contactBook.ts'
import { addressAt, addressBook, suggestions } from '../../src/domain/recipients.ts'

const owner = 'me@example.org'
const lin = { id: '1', name: '林', email: 'Lin@example.org', note: '客户 Acme' }
const qin = { id: '2', name: '秦', email: 'qin@example.org' }
const account = 'mail-' + '1'.repeat(32)
const preferences = {
  signature: '林知夏\nAeris 团队', signatureReplies: true,
  notifications: 'desktop', notificationPreview: false, readingFormat: 'plain', externalImages: false,
}
const snapshot = {
  prefs: { ...defaultPreferences, ...preferences }, tags: [], labels: [], drafts: [], contacts: [lin, qin],
}

test('手动保存的联系人优先，往来记录保留顺序和去重，建议不泄露私人备注', () => {
  const messages = [
    { date: 10, email: 'user@example.org', to: owner, from: 'User', avatar: 4 },
    { date: 20, email: 'LIN@EXAMPLE.ORG', to: owner, from: '旧名', avatar: 2 },
    { date: 30, email: owner, to: 'recent@example.org', bcc: 'private@example.org' },
    { date: 40, email: 'junk@example.org', to: owner, folder: 'junk' },
  ]
  const all = addressBook(messages, owner, [lin, qin, { id: '3', name: '我', email: owner }])
  assert.deepEqual(all.map(c => c.email), [lin.email, qin.email, owner, 'recent@example.org', 'user@example.org'])
  assert.deepEqual(all[0], { name: '林', email: lin.email, avatar: -1 })
  assert.deepEqual(suggestions(all, addressAt('林', 1)), [all[0]])
  assert.deepEqual(suggestions(all, addressAt('客户', 2)), [])
  assert.deepEqual(suggestions(all, addressAt('lin@example.org, 林', 18)), [])
  assert.equal(addressBook(messages, owner).some(c => c.name === '林'), false)
  assert.deepEqual(addressBook([], 'other@example.org'), [])
})

test('地址簿按账号检查重复，编辑时忽略本人，但不覆盖已变动或删除的联系人', () => {
  const details = cleanContact({ email: ' lin@example.org ', name: ' 林先生 ', note: '  ' })
  assert.deepEqual(details, { name: '林先生', email: 'lin@example.org' })
  assert.equal(contactIssue(details, []), undefined)
  assert.equal(contactIssue(details, [lin]).field, 'email')
  assert.equal(contactIssue(details, [lin, qin], lin), undefined)
  assert.equal(contactIssue(details, [lin, qin], qin).field, 'email')
  assert.equal(contactIssue(details, [{ ...lin, note: '其他设备的修改' }], lin).field, 'record')
  assert.equal(contactIssue(details, [], lin).field, 'record')
  assert.equal(sameDetails(qin, { ...qin, note: '' }), true)
})

test('按姓名、邮箱和备注搜索，来信显示名清理后用作联系人姓名', () => {
  for (const query of [' 林 ', 'LIN@EXAMPLE', '客户', 'acme']) assert.ok(matchesContact(lin, query))
  assert.equal(matchesContact(qin, 'acme'), false)
  assert.deepEqual(contactDetails({ name: ' Lin\nLee ', email: ' lin@example.org ' }), {
    name: 'Lin Lee', email: 'lin@example.org',
  })
  assert.equal(contactDetails({ name: 'LIN@example.org', email: lin.email }).name, 'Lin')
  assert.equal(contactDetails({ name: '', email: qin.email }).name, 'qin')
  assert.equal(contactDetails({ name: 'x'.repeat(90), email: qin.email }).name.length, 80)
})

test('新增联系人前检查邮箱和容量，达到上限时仍能修改现有联系人', () => {
  const full = Array.from({ length: contactLimit }, (_, id) => ({ id: String(id), name: '林', email: id + '@example.org' }))
  const next = { ...full[0], name: '林先生' }
  assert.equal(contactIssue(lin, full).field, 'record')
  assert.equal(contactIssue(next, full, full[0]), undefined)
  assert.equal(contactIssue({ ...lin, name: '' }, []).field, 'name')
  assert.equal(contactIssue({ ...lin, name: 'x'.repeat(81) }, []).field, 'name')
  assert.equal(contactIssue({ ...lin, email: 'lin@demo' }, []).field, 'email')
  assert.equal(contactIssue({ ...lin, email: 'lin@example.org, qin@example.org' }, []).field, 'email')
  assert.equal(contactIssue({ ...lin, note: 'a\nb' }, []).field, 'note')
  assert.equal(contactIssue({ ...lin, note: 'x'.repeat(201) }, []).field, 'note')
})

test('托管快照拒绝无效或重复的联系人、超出限制的字段和无效的通知或阅读偏好', () => {
  const vault = { save: (_id, _version, data) => data }
  const write = data => writeVault(vault, account, { version: 1, data: { ...snapshot, ...data } })
  assert.deepEqual(write({}), snapshot)
  const full = Array.from({ length: contactLimit }, (_, i) => ({ id: String(i), name: '林', email: i + '@example.org' }))
  assert.equal(write({ contacts: full }).contacts.length, contactLimit)
  for (const contacts of [
    [lin, { ...qin, id: lin.id }],
    [lin, { ...qin, email: lin.email.toUpperCase() }],
    [{ ...lin, email: 'name@' }],
    [{ ...lin, name: '  ' }],
    [{ ...lin, name: 'a'.repeat(81) }],
    [{ ...lin, note: 'a'.repeat(201) }],
    [{ ...lin, note: '换\n行' }],
    [{ ...lin, unexpected: true }],
    [...full, { ...lin, id: 'extra' }],
  ]) assert.throws(() => write({ contacts }), { status: 400, code: 'INVALID' })
  for (const invalid of [
    { signature: 'a'.repeat(2001) }, { signatureReplies: 1 },
    { readingFormat: 'anything' }, { externalImages: 1 },
    { notifications: 'always' }, { notificationPreview: 'off' },
  ]) assert.throws(() => write({ prefs: { ...snapshot.prefs, ...invalid } }), { code: 'INVALID' })
})

test('两台设备各自修改联系人和偏好时合并不同字段，删除不复活，同一地址只保存一次', () => {
  const mine = structuredClone(snapshot), theirs = structuredClone(snapshot)
  mine.contacts[0].name = '林知夏'
  mine.contacts.pop()
  mine.prefs.signature = '新的签名'
  theirs.contacts[0].note = '新的备注'
  theirs.prefs.notificationPreview = true
  const merged = mergeData(snapshot, mine, theirs).data
  assert.deepEqual(merged.contacts, [{ ...lin, name: '林知夏', note: '新的备注' }])
  assert.equal(merged.prefs.signature, mine.prefs.signature)
  assert.equal(merged.prefs.notificationPreview, true)
  assert.deepEqual(mergeData(snapshot, theirs, mine).data.contacts, merged.contacts)
  const base = { ...snapshot, contacts: undefined }
  const peer = { ...snapshot, contacts: [{ ...lin, id: 'peer', email: 'LIN@example.org' }] }
  const both = mergeData(base, snapshot, peer).data
  assert.deepEqual(both.contacts.map(c => c.email.toLowerCase()).sort(), ['lin@example.org', 'qin@example.org'])
})

test('只修改通讯录也会写入托管快照，重新登录恢复联系人和偏好并隔离不同邮箱', async t => {
  const profile = { name: '我', email: owner, imapHost: 'imap.example.org', imapPort: 993,
    smtpHost: 'smtp.example.org', smtpPort: 465 }
  const other = 'mail-' + '2'.repeat(32)
  const accounts = [{ account, profile }, { account: other, profile: { ...profile, email: 'other@example.org' } }]
  const store = { version: 0, data: null }
  const vault = {
    save(id, version, data) {
      assert.equal(id, account)
      assert.equal(version, store.version)
      store.data = data
      return { version: ++store.version }
    },
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('bootstrap')) return Response.json({ hosted: true, accounts })
    const input = JSON.parse(options.body)
    if (url.endsWith('vault/read'))
      return Response.json(input.account === account ? store : { version: 0, data: null })
    assert.ok(url.endsWith('vault/save'))
    assert.equal(snapshotBytes(account, owner, input.version, input.data), Buffer.byteLength(options.body))
    return Response.json(writeVault(vault, input.account, input))
  })
  t.after(() => Promise.all(accounts.map(identity => forget(identity.account))))
  const [box] = await bootstrap()
  const first = { ...box, prefs: { ...box.prefs, ...preferences } }
  await saveBox(first)
  await saveBox({ ...first, contacts: [lin, qin] })
  assert.equal(store.version, 2)
  await forget(account)
  const [restored, separate] = await bootstrap()
  assert.deepEqual(restored.contacts, [lin, qin])
  for (const [key, value] of Object.entries(preferences)) assert.equal(restored.prefs[key], value)
  assert.deepEqual(separate.contacts ?? [], [])
  assert.notEqual(separate.prefs.signature, preferences.signature)
  await saveBox({ ...restored, contacts: [] })
  await forget(account)
  const [cleared] = await bootstrap()
  assert.deepEqual(cleared.contacts, [])
})
