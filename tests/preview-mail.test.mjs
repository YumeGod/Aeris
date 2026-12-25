import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPreviewMail } from '../scripts/preview-mail.mjs'

const yume = {
  email: 'yume@yumegod.com',
  name: 'Yume',
  get password() {
    throw new Error('预览收件箱不应读取凭据')
  },
}
const other = { email: 'other@yumegod.com', name: '另一账号' }

test('预览按文件夹分页，摘要不携带附件，正文和两份附件可以独立读取', async () => {
  const mail = await createPreviewMail()(yume)
  const { messages, hasMore } = await mail.sync(50)
  assert.equal(hasMore, false)
  assert.equal(messages.length, 12)
  assert.ok(messages.every((m, i) => !i || m.date < messages[i - 1].date))
  assert.ok(
    messages.every((m) => m.date <= Date.now() && m.id.startsWith(m.folder + ':') && /:\d+:\d+$/.test(m.id)),
  )
  assert.ok(messages.some((m) => m.starred && m.unread))
  assert.ok(messages.some((m) => !m.unread && !m.starred))
  assert.ok(messages.some((m) => m.folder === 'sent' && m.threadId === messages[0].threadId))
  const page = await mail.sync(1)
  assert.ok(page.hasMore)
  assert.deepEqual(
    page.messages.map((m) => m.folder),
    ['inbox', 'sent', 'archive'],
  )
  await assert.rejects(mail.sync(0), { code: 'LIMIT' })
  const attachments = messages.filter((m) => m.hasFiles)
  assert.deepEqual(
    attachments.map((m) => m.files),
    [[], []],
  )
  for (const summary of attachments) {
    assert.equal(summary.loaded, false)
    const read = await mail.read(summary.id)
    assert.ok(read.loaded && read.body.includes('\n\n'))
    assert.equal(read.unread, summary.unread)
    const [file] = read.files
    assert.match(file.name, /\.(csv|txt)$/)
    const content = Buffer.from(file.base64, 'base64')
    assert.equal(content.toString('base64'), file.base64)
    assert.match(
      content.toString('utf8'),
      file.type === 'text/csv' ? /时间,事项,负责人,地点/ : /开场试听笔记/,
    )
    file.name = '本地副本'
    assert.notEqual((await mail.read(summary.id)).files[0].name, file.name)
  }
})

test('预览更改跨连接和重登保留，移动会换 ID，其他账号及其他预览均隔离', async () => {
  const connect = createPreviewMail()
  const first = await connect(yume)
  const second = await connect({ email: yume.email.toUpperCase(), name: yume.name })
  const target = (await first.sync(50)).messages[0]
  await first.mutate(target.id, { starred: false })
  await first.mutate(target.id, { unread: false })
  const moved = await first.mutate(target.id, { folder: 'archive' })
  assert.match(moved.id, /^archive:\d+:\d+$/)
  await assert.rejects(second.read(target.id), { code: 'STALE' })
  assert.equal((await second.read(moved.id)).internetId, target.internetId)
  await first.close()
  const again = await connect(yume)
  const item = await again.read(moved.id)
  assert.equal(item.unread, false)
  assert.equal(item.starred, false)
  const trash = await again.mutate(moved.id, { folder: 'trash' })
  const back = await again.mutate(trash.id, { folder: 'inbox' })
  assert.notEqual(back.id, target.id)
  const different = await connect(other)
  await assert.rejects(different.read(back.id), { code: 'STALE' })
  for (const fresh of [different, await createPreviewMail()(yume)]) {
    const latest = (await fresh.sync(50)).messages[0]
    assert.ok(latest.unread && latest.starred)
  }
})

test('永久删除只影响指定的一封回收站邮件，重连后仍无法读取正文或附件', async () => {
  const connect = createPreviewMail()
  const mail = await connect(yume)
  const [target, keep] = (await mail.sync(50)).messages.filter(item => item.hasFiles)
  const purge = { purge: true }
  await assert.rejects(mail.mutate(target.id, purge), { code: 'STALE' })
  const { id } = await mail.mutate(target.id, { folder: 'trash' })
  const second = await mail.mutate(keep.id, { folder: 'trash' })
  const otherBox = await connect(other)
  await assert.rejects(otherBox.mutate(id, purge), { code: 'STALE' })
  await assert.rejects(mail.mutate(id, { ...purge, unread: false }), { code: 'STALE' })
  assert.equal((await mail.read(id)).files.length, 1)
  assert.deepEqual(await mail.mutate(id, purge), { id: null, purged: true })
  await mail.close()
  const again = await connect(yume)
  await assert.rejects(again.read(id), { code: 'STALE' })
  await assert.rejects(again.mutate(id, purge), { code: 'STALE' })
  assert.equal((await again.read(second.id)).internetId, keep.internetId)
  assert.deepEqual((await again.sync(50)).messages.filter(m => m.folder === 'trash').map(m => m.id), [second.id])
})

test('预览回复只保存发件人的副本，保留会话和附件，收件账号不收到邮件', async () => {
  const connect = createPreviewMail()
  const sender = await connect(yume)
  const recipient = await connect(other)
  const before = await recipient.sync(50)
  const parent = (await sender.sync(50)).messages[0]
  const draft = {
    to: [other.email, 'second@example.test'],
    subject: '回复：' + parent.subject,
    body: '我也赞成留着。',
    inReplyTo: parent.internetId,
    files: [{ name: '意见.txt', type: 'text/plain', base64: Buffer.from('留着').toString('base64') }],
  }
  const result = await sender.send(draft)
  assert.deepEqual(result.rejected, [])
  assert.match(result.warning, /未实际投递/)
  assert.deepEqual(await recipient.sync(50), before)
  await sender.close()
  const again = await connect(yume)
  const summary = (await again.sync(50)).messages[0]
  assert.equal(summary.folder, 'sent')
  assert.equal(summary.internetId, result.internetId)
  assert.equal(summary.threadId, parent.threadId)
  assert.equal(summary.email, yume.email)
  assert.equal(summary.to, draft.to.join(', '))
  assert.equal(summary.unread, false)
  draft.files[0].name = '覆盖'
  assert.equal((await again.read(summary.id)).files[0].name, '意见.txt')
})

test('关闭幂等，关闭后的预览连接拒绝所有操作', async () => {
  const mail = await createPreviewMail()(yume)
  const { id } = (await mail.sync(1)).messages[0]
  await mail.close()
  await mail.close()
  for (const operation of [
    () => mail.sync(1),
    () => mail.read(id),
    () => mail.mutate(id, { starred: true }),
    () => mail.send({ to: [] }),
  ])
    await assert.rejects(operation, { code: 'DISCONNECTED' })
})
