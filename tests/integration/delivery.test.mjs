import assert from 'node:assert/strict'
import { test } from 'node:test'
import { address, groupedRecipients } from '../../server/mail/delivery.mjs'
import { deliveryError, deliveryGroups, replyAllRecipients, splitDelivery } from '../../src/domain/delivery.ts'
import { addressBook, emailAddress } from '../../src/domain/recipients.ts'
import { newDraft } from '../../src/domain/mail.ts'
import { encodeDraft, mergeSnapshot, recordDelivery, remoteAccount } from '../../src/services/remote.ts'

const owner = 'me@example.test'
const box = () => remoteAccount({ email: owner, name: '林澈' })
const draft = (changes) => ({ ...newDraft(box(), 'new'), subject: ' 测试 ', body: '正文', ...changes })

test('确认名单、传输数组与服务端校验一致，公开地址跨组去重且保留原顺序', async () => {
  const original = draft({
    to: ' An@example.test， bo@example.test; AN@EXAMPLE.TEST',
    cc: 'bo@example.test； Cy@example.test, ',
    bcc: 'Hidden@example.test,hidden@EXAMPLE.TEST',
  })
  const groups = {
    to: ['An@example.test', 'bo@example.test'],
    cc: ['Cy@example.test'],
    bcc: ['Hidden@example.test'],
  }
  assert.equal(deliveryError(original), undefined)
  assert.deepEqual(deliveryGroups(original), groups)
  const { to, cc, bcc } = await encodeDraft(original)
  assert.deepEqual({ to, cc, bcc }, groups)
  assert.deepEqual(groupedRecipients({ to, cc, bcc }), groups)
})

test('仅密送或仅抄送可发送，完全空白会聚焦收件人', async () => {
  for (const key of ['cc', 'bcc']) {
    const original = draft({ [key]: 'copy@example.test' })
    const encoded = await encodeDraft(original)
    assert.deepEqual(groupedRecipients(encoded), { to: [], [key]: ['copy@example.test'] })
    assert.deepEqual(encoded.to, [])
    assert.equal(key === 'bcc' ? encoded.cc : encoded.bcc, undefined)
  }
  const empty = draft({ to: ' ;', cc: '，', bcc: '； ' })
  assert.equal(deliveryError(empty).field, 'to')
  await assert.rejects(encodeDraft(empty), /至少/)
})

test('同一人不能同时出现在公开与密送栏，选中密送栏对应地址且不读取附件', async () => {
  for (const field of ['to', 'cc']) {
    const original = draft({
      [field]: 'a@example.test',
      bcc: 'one@example.test； A@EXAMPLE.TEST , two@example.test',
      files: [{ size: 1, arrayBuffer: () => assert.fail('不应读取附件') }],
    })
    const error = deliveryError(original)
    assert.equal(error.field, 'bcc')
    assert.equal(original.bcc.slice(error.start, error.end), 'A@EXAMPLE.TEST')
    await assert.rejects(encodeDraft(original), /密送地址/)
    assert.equal(groupedRecipients({ to: [], [field]: [original[field]], bcc: ['A@EXAMPLE.TEST'] }), undefined)
  }
})

test('三栏共享 100 人上限，定位第 101 位和输入错误的地址', () => {
  const list = (n) => Array.from({ length: n }, (_, i) => i + '@example.test').join(', ')
  const original = draft({ to: list(98), cc: 'cc@example.test, 97@EXAMPLE.TEST', bcc: 'bcc@example.test' })
  assert.equal(deliveryError(original), undefined)
  original.bcc += '，more@example.test'
  const error = deliveryError(original)
  assert.equal(error.field, 'bcc')
  assert.match(error.message, /100/)
  assert.equal(original.bcc.slice(error.start, error.end), 'more@example.test')
  original.cc = 'cc@example.test，  张三；ok@example.test'
  const invalid = deliveryError(original)
  assert.equal(invalid.field, 'cc')
  assert.equal(original.cc.slice(invalid.start, invalid.end), '张三')
})

test('客户端与服务端使用同一地址格式和长度限制', () => {
  for (const email of [
    'a@example.test', 'a+b@my-mail.example.test', "O'Neil@example.test", 'a@b.c',
    'a@-example.test', 'a@a-.test', 'a@b.2', 'a@localhost', 'a@b.c ', '.a@b.c',
    'a..b@example.test', 'a.@b.c', 'a@b..c', 'a@b.' + 'x'.repeat(64),
    'x'.repeat(250) + '@a.b', 'x'.repeat(251) + '@a.b', 'a@b.c\nCc: a@b.c',
  ]) {
    assert.equal(emailAddress.test(email), address(email), email)
  }
})

test('全部回复遵守 Reply-To，排除本人、重复收件人及原密送名单，保留线程关系', () => {
  const source = {
    id: 'inbox:1:4', internetId: '<original@example.test>', threadId: 'thread',
    subject: '会议', email: 'sender@example.test', replyTo: 'Reply@example.test',
    to: 'ME@example.test, one@example.test, reply@EXAMPLE.test',
    cc: 'two@example.test, ONE@example.test, ' + owner,
    bcc: 'hidden@example.test',
  }
  const reply = newDraft(box(), 'replyAll', source)
  assert.equal(reply.to, 'Reply@example.test')
  assert.equal(reply.cc, 'one@example.test, two@example.test')
  assert.equal(reply.bcc, undefined)
  assert.equal(reply.inReplyTo, source.internetId)
  assert.equal(reply.threadId, source.threadId)
  assert.equal(reply.originalId, source.id)
  assert.equal(reply.subject, '回复：会议')
  assert.deepEqual(replyAllRecipients({ ...source, email: owner }, owner), {
    to: 'one@example.test, reply@EXAMPLE.test', cc: 'two@example.test',
  })
  assert.deepEqual(replyAllRecipients({ ...source, email: owner, to: owner }, owner), {
    to: 'two@example.test', cc: 'ONE@example.test',
  })
  assert.deepEqual(replyAllRecipients({ ...source, email: owner, to: '', cc: '' }, owner), { to: '', cc: '' })
})

test('部分投递保留分组，重试只包含失败地址，不把密送提升到收件人', async () => {
  const original = draft({
    to: 'to@example.test', cc: 'cc@example.test, retry-cc@example.test',
    bcc: 'private@example.test, retry-bcc@example.test',
    files: [new File(['hello'], 'note.txt')], inReplyTo: '<orig@example.test>',
  })
  const rejected = ['RETRY-BCC@EXAMPLE.TEST', 'retry-cc@example.test']
  const result = splitDelivery(original, rejected)
  assert.deepEqual(result, {
    delivered: { to: 'to@example.test', cc: 'cc@example.test', bcc: 'private@example.test' },
    retry: { to: '', cc: 'retry-cc@example.test', bcc: 'retry-bcc@example.test' },
  })
  const delivered = recordDelivery({ ...box(), drafts: [original] }, original, {
    internetId: '<sent@example.test>', rejected,
  })
  const [sent] = delivered.messages
  const [retry] = delivered.drafts
  assert.deepEqual(deliveryGroups(sent), deliveryGroups(result.delivered))
  assert.deepEqual(deliveryGroups(retry), deliveryGroups(result.retry))
  assert.notEqual(retry.id, original.id)
  const encoded = await encodeDraft(retry)
  assert.deepEqual(encoded.to, [])
  assert.deepEqual(encoded.cc, ['retry-cc@example.test'])
  assert.deepEqual(encoded.bcc, ['retry-bcc@example.test'])
  assert.equal(encoded.inReplyTo, original.inReplyTo)
  assert.equal(encoded.files[0].name, 'note.txt')
  const retried = recordDelivery(delivered, retry, { internetId: '<retry@example.test>', rejected: [retry.bcc] })
  assert.deepEqual(deliveryGroups(retried.drafts[0]), { to: [], cc: [], bcc: [retry.bcc] })
})

test('已发送同步后保留本地密送信息，联系人不从密送、垃圾邮件和回收站提取', () => {
  const original = draft({ to: 'a@example.test', cc: 'cc@example.test', bcc: 'hidden@example.test' })
  const internetId = '<sent@example.test>'
  const delivered = recordDelivery(box(), original, { internetId, rejected: [] })
  const envelope = {
    ...delivered.messages[0], id: 'sent:1:5', localSent: false, loaded: false, bcc: undefined,
  }
  const synced = mergeSnapshot(delivered, { messages: [envelope], hasMore: false }, 50)
  assert.equal(synced.messages.length, 1)
  assert.equal(synced.messages[0].bcc, original.bcc)
  const contacts = addressBook([
    ...synced.messages,
    { email: 'spam@example.test', to: owner, cc: 'extra@example.test', folder: 'junk', date: 1 },
    { email: 'gone@example.test', to: owner, folder: 'trash', date: 2 },
  ], owner)
  assert.deepEqual(contacts.map(person => person.email), [original.to, original.cc])
})
