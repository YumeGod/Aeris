import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import {
  decodeMessage,
  encodeDraft,
  MailError,
  mergeSnapshot,
  pageSize,
  purgeFromTrash,
  recordDelivery,
  remoteAccount,
  request,
} from '../../src/services/remote.ts'
import { loadAll, removeAccount, saveBox } from '../../src/services/storage.ts'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

const settings = {
  email: 'lin@example.test',
  name: '林澈',
  imapHost: 'imap.example.test',
  imapPort: 993,
  smtpHost: 'smtp.example.test',
  smtpPort: 587,
}
const config = { ...settings, password: 'fixture-only-first-secret' }
const tag = { id: 'blue', name: '行程', color: '#4499cc' }

test('登录后的账户区分独立密码、域名密码和未开放改密', () => {
  assert.equal(remoteAccount(config).remote.passwordMode, undefined)
  for (const passwordMode of ['unavailable', 'mailbox']) {
    const box = remoteAccount({ ...config, passwordMode })
    assert.equal(box.remote.passwordMode, passwordMode)
    assert.ok(!('password' in box.remote))
  }
})

test('客户端只在明确收到改密确认时报告成功，超时不自动重试', async t => {
  const box = remoteAccount(settings)
  const passwords = { currentPassword: 'demo-current', newPassword: 'demo-replacement' }
  const change = () => request(box, 'account/password', passwords)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ connected: true }))
  await assert.rejects(change(), { code: 'PASSWORD_UNKNOWN' })
  fetch.mock.mockImplementationOnce(async () => { throw new Error('timeout') })
  await assert.rejects(change(), { code: 'PASSWORD_UNKNOWN' })
  fetch.mock.mockImplementationOnce(async () => Response.json({ code: 'PASSWORD_UNKNOWN' }, { status: 502 }))
  await assert.rejects(change(), { code: 'DISCONNECTED' })
  fetch.mock.mockImplementationOnce(async () => Response.json({ changed: true }))
  assert.deepEqual(await change(), { changed: true })
  assert.equal(fetch.mock.callCount(), 4)
})

test('客户端只允许当前回收站单封永久删除，旧服务返回空 id 不视为删除成功', async t => {
  const item = envelope({ id: 'trash:23:17', folder: 'trash' })
  const box = { ...remoteAccount(settings), messages: [item, envelope()] }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url, JSON.parse(init.body)])
    return Response.json({ id: null, purged: calls.length === 2 || undefined })
  })
  await assert.rejects(purgeFromTrash(box, 'inbox:23:17'), /已变动/)
  await assert.rejects(purgeFromTrash(box, 'trash:99:17'), /已变动/)
  assert.equal(calls.length, 0)
  await assert.rejects(purgeFromTrash(box, item.id), { code: 'DELETE_UNKNOWN' })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['/api/mail/mutate', {
    account: box.id, email: box.email, id: item.id, patch: { purge: true },
  }])
  await purgeFromTrash(box, item.id)
  assert.equal(calls.length, 2)
})

function envelope(changes = {}) {
  return {
    id: 'inbox:23:17',
    threadId: 'thread',
    internetId: '<first@example.test>',
    folder: 'inbox',
    from: '安',
    email: 'an@example.test',
    to: settings.email,
    date: 1733000000000,
    subject: '行程',
    body: '服务器摘要',
    avatar: 5,
    files: [],
    loaded: false,
    hasFiles: false,
    unread: true,
    starred: false,
    tags: [],
    ...changes,
  }
}

function draft(changes = {}) {
  return {
    id: 'draft-1',
    date: 1733100000000,
    mode: 'reply',
    threadId: 'thread',
    originalId: 'inbox:23:17',
    inReplyTo: '<first@example.test>',
    to: 'an@example.test， Bo@example.test； cy@example.test',
    subject: '  回复：行程  ',
    body: '第一行\n\n第二行  ',
    files: [new File([Uint8Array.of(0, 255, 1)], '地图.bin', { type: 'application/octet-stream' })],
    ...changes,
  }
}

test('创建和重新连接只持久化非敏感配置，保留原账户的偏好与草稿', async () => {
  const box = remoteAccount(config)
  assert.match(box.id, /^mail-/)
  assert.equal(box.syncLimit, pageSize)
  assert.deepEqual(box.remote, settings)
  box.prefs.fontSize = 18
  box.tags = [tag]
  box.drafts = [draft()]
  await saveBox(box)
  const [saved] = await loadAll()
  const changed = { ...config, name: '个人邮件', smtpPort: 465, password: 'fixture-only-next-secret' }
  const reconnected = remoteAccount(changed, saved)
  assert.equal(reconnected.id, box.id)
  assert.deepEqual(reconnected.remote, { ...settings, name: changed.name, smtpPort: 465 })
  await saveBox(reconnected)
  const boxes = await loadAll()
  assert.equal(boxes.length, 1)
  assert.equal(boxes[0].prefs.fontSize, 18)
  assert.deepEqual(boxes[0].tags, [tag])
  assert.equal(boxes[0].drafts[0].body, box.drafts[0].body)
  for (const account of [box, saved, reconnected, boxes[0]]) {
    assert.doesNotMatch(JSON.stringify(account), /"password"|fixture-only-/)
  }
})

test('同一邮箱键复用正文与附件，服务器标记优先，本地标签与草稿保留', () => {
  const box = remoteAccount(config)
  const reply = draft()
  box.drafts = [reply]
  box.tags = [tag]
  box.messages = [
    envelope({ loaded: true, body: '缓存全文', files: reply.files, tags: [tag.id] }),
    envelope({ id: 'trash:11:4', folder: 'trash', previousFolder: 'archive' }),
  ]
  const snapshot = {
    messages: [
      envelope({ id: 'trash:11:4', folder: 'trash', date: 100 }),
      envelope({ unread: false, starred: true }),
    ],
    hasMore: true,
  }
  const next = mergeSnapshot(box, snapshot, 100)
  const [first, trash] = next.messages
  assert.equal(first.id, 'inbox:23:17')
  assert.equal(first.loaded, true)
  assert.equal(first.body, '缓存全文')
  assert.equal(first.hasFiles, true)
  assert.equal(first.files[0].name, '地图.bin')
  assert.equal(first.unread, false)
  assert.equal(first.starred, true)
  assert.deepEqual(first.tags, [tag.id])
  assert.equal(trash.previousFolder, 'archive')
  assert.deepEqual(next.tags, [tag])
  assert.deepEqual(next.drafts, [reply])
  assert.equal(next.syncLimit, 100)
  assert.equal(next.hasMore, true)
  assert.ok(next.lastSync > 0)
  assert.equal(snapshot.messages[1].loaded, false)
  assert.equal(box.messages[0].unread, true)
  const full = envelope({ loaded: true, body: '服务器新全文' })
  const updated = mergeSnapshot(next, { messages: [full], hasMore: false }, 50)
  assert.equal(updated.messages[0].body, full.body)
  assert.deepEqual(updated.messages[0].files, [])
  assert.deepEqual(updated.messages[0].tags, [tag.id])
})

test('UIDVALIDITY、目录或 UID 改变时，相同 Message-ID 也不能复用旧正文', () => {
  const box = remoteAccount(config)
  box.messages = [envelope({ loaded: true, body: '上次缓存的私信', files: draft().files })]
  const messages = [
    envelope({ id: 'inbox:24:17' }),
    envelope({ id: 'archive:23:17', folder: 'archive' }),
    envelope({ id: 'inbox:23:18' }),
  ]
  const next = mergeSnapshot(box, { messages, hasMore: false }, pageSize)
  assert.equal(next.messages.length, messages.length)
  for (const message of next.messages) {
    assert.equal(message.loaded, false)
    assert.equal(message.body, '服务器摘要')
    assert.deepEqual(message.files, [])
  }
})

test('二进制附件跨多个编码分块和空文件往返，保留名称、MIME 类型与原字节', async () => {
  const bytes = Buffer.alloc(64 * 1024 + 1)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i & 255
  const source = draft({
    files: [
      new File([bytes], '行程资料.bin', { type: 'application/octet-stream' }),
      new File([], '空文件.txt', { type: 'text/plain' }),
    ],
  })
  const encoded = await encodeDraft(source)
  assert.deepEqual(encoded.to, ['an@example.test', 'Bo@example.test', 'cy@example.test'])
  assert.equal(encoded.subject, source.subject.trim())
  assert.equal(encoded.body, source.body)
  assert.equal(encoded.inReplyTo, source.inReplyTo)
  assert.equal(encoded.files[0].base64, bytes.toString('base64'))
  assert.equal(encoded.files[1].base64, '')
  const { files } = decodeMessage(envelope({ files: encoded.files, loaded: true }))
  assert.equal(files.length, 2)
  for (const [index, file] of files.entries()) {
    assert.ok(file instanceof File)
    assert.equal(file.name, source.files[index].name)
    assert.equal(file.type, source.files[index].type)
    assert.deepEqual(await file.arrayBuffer(), await source.files[index].arrayBuffer())
  }
})

test('附件合计超过 20 MB 时在读取和编码前拒绝', async () => {
  const one = { size: 10 * 1024 ** 2 + 1, arrayBuffer: () => assert.fail('不应读取超限附件') }
  await assert.rejects(encodeDraft(draft({ files: [one, one] })), MailError)
})

test('部分投递仅保留被拒地址的新草稿，可单独重试且不重复发送成功的收件人', async () => {
  const box = remoteAccount(config)
  const original = draft()
  const unrelated = draft({ id: 'other' })
  box.drafts = [original, unrelated]
  const delivered = recordDelivery(box, original, {
    internetId: '<sent@example.test>',
    rejected: ['bo@example.test'],
  })
  assert.equal(delivered.messages.length, 1)
  const [sent] = delivered.messages
  assert.equal(sent.to, 'an@example.test, cy@example.test')
  assert.equal(sent.threadId, original.threadId)
  assert.equal(sent.localSent, true)
  assert.equal(sent.loaded, true)
  const [retry, preserved] = delivered.drafts
  assert.deepEqual(preserved, unrelated)
  assert.notEqual(retry.id, original.id)
  assert.equal(retry.to.toLowerCase(), 'bo@example.test')
  assert.equal(retry.inReplyTo, original.inReplyTo)
  assert.equal(retry.body, original.body)
  assert.deepEqual(await retry.files[0].arrayBuffer(), await original.files[0].arrayBuffer())
  const first = await encodeDraft(original)
  assert.equal((await encodeDraft(original)).requestId, first.requestId)
  assert.notEqual((await encodeDraft(retry)).requestId, first.requestId)
  const done = recordDelivery(delivered, retry, { internetId: '<retry@example.test>', rejected: [] })
  assert.deepEqual(done.drafts, [unrelated])
  assert.equal(done.messages.length, 2)
  assert.equal(done.messages[0].to.toLowerCase(), 'bo@example.test')
  assert.deepEqual(box.drafts, [original, unrelated])
  assert.equal(box.messages.length, 0)
})

test('服务器已发送副本迟到时保留本机副本，出现后按 Message-ID 合并，重复同步不增副本', () => {
  const internetId = '<sent@example.test>'
  const original = draft()
  const delivered = recordDelivery(remoteAccount(config), original, { internetId, rejected: [] })
  delivered.messages[0].tags = [tag.id]
  const inbox = envelope({ internetId })
  const pending = mergeSnapshot(delivered, { messages: [inbox], hasMore: false }, pageSize)
  assert.equal(pending.messages.filter((m) => m.localSent).length, 1)
  assert.equal(pending.messages.find((m) => m.folder === 'inbox').loaded, false)
  const sent = envelope({ id: 'sent:42:9', folder: 'sent', internetId, email: config.email, to: original.to })
  const snapshot = { messages: [inbox, sent], hasMore: false }
  const once = mergeSnapshot(pending, snapshot, pageSize)
  const twice = mergeSnapshot(once, snapshot, pageSize)
  for (const box of [once, twice]) {
    assert.equal(box.messages.length, 2)
    assert.ok(box.messages.every((m) => !m.localSent))
    const copy = box.messages.find((m) => m.folder === 'sent')
    assert.equal(copy.id, sent.id)
    assert.equal(copy.body, original.body)
    assert.equal(copy.files[0].name, original.files[0].name)
    assert.deepEqual(copy.tags, [tag.id])
  }
})

test('移除真实账户只删除选中的本机数据，其他账户和标签不受影响', async () => {
  const first = remoteAccount(config)
  const second = remoteAccount({ ...config, email: 'campus@example.test' })
  first.drafts = [draft()]
  first.messages = [envelope({ body: '离线缓存', loaded: true })]
  second.tags = [tag]
  await Promise.all([saveBox(first), saveBox(second)])
  const boxes = await loadAll()
  assert.equal(boxes.length, 2)
  const saved = boxes.find((box) => box.id === first.id)
  assert.equal(saved.messages[0].body, '离线缓存')
  assert.deepEqual(await saved.drafts[0].files[0].arrayBuffer(), await first.drafts[0].files[0].arrayBuffer())
  await removeAccount(first.id)
  const remaining = await loadAll()
  assert.deepEqual(remaining.map((box) => box.id), [second.id])
  assert.deepEqual(remaining[0].tags, [tag])
})
