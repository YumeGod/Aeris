import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPreviewMail } from '../../scripts/preview-mail.mjs'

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
  assert.equal(messages.length, 14)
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
    ['inbox', 'sent', 'archive', 'junk', page.folders[0].id],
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
    cc: ['editor@example.test'],
    bcc: ['review@example.test', 'board@example.test'],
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
  assert.equal(summary.cc, draft.cc.join(', '))
  assert.equal(summary.bcc, draft.bcc.join(', '))
  assert.equal(summary.unread, false)
  draft.files[0].name = '覆盖'
  assert.equal((await again.read(summary.id)).files[0].name, '意见.txt')
  const moved = await again.mutate(summary.id, { folder: 'inbox' })
  assert.equal((await again.read(moved.id)).bcc, undefined)
  assert.deepEqual((await again.search('board@example.test')).messages, [])
})

test('预览目录改名保留 UID，删除需先移出邮件，恢复垃圾邮件后重新进入默认搜索', async () => {
  const connect = createPreviewMail()
  const mail = await connect(yume)
  const { messages, folders } = await mail.sync(50)
  const custom = folders[0]
  const original = messages.find(m => m.folder === custom.id)
  await assert.rejects(mail.folders('delete', custom.id), { code: 'FOLDER_NOT_EMPTY' })
  const renamed = await mail.folders('rename', custom.id, '设备')
  const newId = renamed.id + original.id.slice(custom.id.length)
  assert.equal((await mail.read(newId)).internetId, original.internetId)
  await assert.rejects(mail.read(original.id), { code: 'STALE' })
  const created = await mail.folders('create', undefined, '归还清单')
  const moved = await mail.mutate(newId, { folder: created.id })
  await mail.folders('delete', renamed.id)
  const again = await connect(yume)
  assert.deepEqual((await again.folders('list')).folders, [{ id: created.id, name: '归还清单' }])
  assert.equal((await again.search('防风罩')).messages[0].id, moved.id)
  assert.deepEqual((await again.search('折扣')).messages, [])
  const junk = (await again.search('折扣', false, undefined, undefined, 'junk')).messages[0]
  await again.mutate(junk.id, { folder: 'inbox' })
  assert.equal((await again.search('折扣')).messages[0].folder, 'inbox')
  const otherMail = await connect(other)
  assert.notEqual((await otherMail.folders('list')).folders[0].id, custom.id)
  await assert.rejects(otherMail.mutate((await otherMail.sync(1)).messages[0].id, { folder: created.id }), { code: 'FOLDER' })
})

test('预览 HTML 只随正文返回，默认不会访问远程图片和链接', async () => {
  const mail = await createPreviewMail()(yume)
  const header = (await mail.search('第一批样书')).messages[0]
  assert.equal(header.html, undefined)
  const message = await mail.read(header.id)
  assert.equal(message.hasRemoteImages, true)
  assert.match(message.html, /<strong>明天下午<\/strong>/)
  assert.doesNotMatch(message.html, /\s(?:src|href)=/i)
})

test('关闭幂等，关闭后的预览连接拒绝所有操作', async () => {
  const mail = await createPreviewMail()(yume)
  const { id } = (await mail.sync(1)).messages[0]
  await mail.close()
  await mail.close()
  for (const operation of [
    () => mail.sync(1),
    () => mail.read(id),
    () => mail.folders('list'),
    () => mail.mutate(id, { starred: true }),
    () => mail.send({ to: [] }),
  ])
    await assert.rejects(operation, { code: 'DISCONNECTED' })
})

test('模拟邮箱分页超过 500 封时不重复、不漏信，未读数覆盖旧页并拒绝跨邮箱游标', async () => {
  const connect = createPreviewMail()
  const mail = await connect(yume)
  const initial = await mail.sync(50)
  const size = initial.messages.filter(m => m.folder === 'inbox').length
  for (let i = 0; i < 515; i++)
    await mail.send({ to: [yume.email], subject: '回执 ' + i, body: '测试' })
  const ids = new Set()
  let page = await mail.sync(50)
  const foreign = await connect(other)
  await assert.rejects(foreign.sync(50, undefined, { inbox: page.history.inbox }), { code: 'HISTORY_STALE' })
  for (;;) {
    assert.equal(page.unreadCounts.inbox, initial.unreadCounts.inbox + 515)
    const rows = page.messages.filter(m => m.folder === 'inbox')
    assert.ok(rows.length && rows.length <= 50)
    for (const item of rows) {
      assert.equal(ids.has(item.id), false)
      ids.add(item.id)
    }
    if (!page.history.inbox) break
    page = await mail.sync(50, undefined, { inbox: page.history.inbox })
  }
  assert.equal(ids.size, size + 515)
})
