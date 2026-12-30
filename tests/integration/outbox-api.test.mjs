import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fixture, password } from './activity-fixture.mjs'

const draft = {
  requestId: 'message-a:123',
  to: ['recipient@example.test'],
  cc: ['copy@example.test'],
  bcc: ['blind@example.test'],
  subject: '日程确认',
  body: '排队正文',
  html: '<b>排队正文</b>',
  inReplyTo: '<previous@example.test>',
  files: [{ name: '附件.txt', type: 'text/plain', base64: 'YWVyaXM=' }],
}

async function setup(t, limits) {
  // Exercise the real polling loop and HTTP boundary with a controlled clock.
  // All DNS, IMAP and SMTP operations use the in-process activity fixture.
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const app = await fixture(t, limits)
  const first = await app.login()
  const client = ({ session, user }) => ({
    list: async () => (await app.post('outbox/list', user, session)).body.jobs,
    queue: async (schedule, message = draft, status = 200) =>
      (await app.post('outbox/queue', { ...user, draft: message, ...schedule }, session, status)).body,
    cancel: async (id, status = 200) =>
      (await app.post('outbox/cancel', { ...user, id }, session, status)).body,
    dismiss: async (id, status = 200) =>
      (await app.post('outbox/dismiss', { ...user, id }, session, status)).body,
    immediate: async (message, status = 200) =>
      (await app.post('send', { ...user, draft: message }, session, status)).body,
  })
  async function tick(ms) {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  return { ...app, first, client, tick, ...client(first) }
}

test('发件箱只能通过所属邮箱会话读取和撤销，跨设备取回后确认保存才清理', async t => {
  const { post, first, login, client, list, queue, cancel, dismiss, tick, send } = await setup(t)
  assert.equal((await post('bootstrap', {})).body.outbox, true)
  const second = client(await login())
  const stranger = await login('other@example.test')
  const other = client(stranger)
  const at = Date.now() + 120_000
  const item = await queue({ at })
  assert.equal(item.status, 'pending')
  assert.equal(item.at, at)
  assert.deepEqual(await second.list(), [item])
  assert.doesNotMatch(JSON.stringify(await list()), /blind@|附件|排队正文|YWVyaXM=|password/i)
  assert.deepEqual(await other.list(), [])
  for (const op of ['list', 'queue', 'cancel', 'dismiss']) {
    const payload = { ...first.user, draft, at, id: item.id }
    await post('outbox/' + op, payload, '', 401)
    await post('outbox/' + op, payload, stranger.session, 401)
    await post('outbox/' + op, { ...payload, email: stranger.user.email }, first.session, 401)
  }
  await other.cancel(item.id, 409)
  await other.dismiss(item.id, 409)
  await dismiss(item.id, 409)
  assert.deepEqual(await second.cancel(item.id), { draft })
  assert.equal((await list())[0].status, 'cancelled')
  assert.deepEqual(await cancel(item.id), { draft })
  await tick(121_000)
  assert.equal(send.mock.callCount(), 0)
  assert.deepEqual(await dismiss(item.id), { ok: true })
  assert.deepEqual(await second.list(), [])
  await cancel(item.id, 409)
  await queue({ at }, draft, 409)
})

test('撤销窗口结束前不投递，关闭浏览器会话后仍投递一次且可查看结果', async t => {
  const { first, post, queue, client, login, tick, send, connections } = await setup(t)
  const item = await queue({ delay: 5 })
  const started = Date.now()
  assert.equal(item.at, started + 5000)
  await tick(3000)
  assert.deepEqual(await queue({ delay: 5 }), item)
  await post('logout', {}, first.session)
  await tick(1999)
  assert.equal(send.mock.callCount(), 0)
  await tick(1)
  assert.deepEqual(send.mock.calls[0].arguments[0], draft)
  assert.equal(connections[1].close.mock.callCount(), 1)
  const current = client(await login())
  const [sent] = await current.list()
  assert.equal(sent.status, 'sent')
  await current.cancel(sent.id, 409)
  await current.dismiss(sent.id)
  await tick(15_000)
  assert.equal(send.mock.callCount(), 1)
})

test('相同投递编号不能既预订又即时发送，取消后用新编号重新编辑', async t => {
  const { queue, cancel, immediate, send, tick } = await setup(t)
  const { id } = await queue({ delay: 15 })
  await immediate(draft, 409)
  await queue({ delay: 15 }, { ...draft, subject: '更改' }, 409)
  await cancel(id)
  await immediate(draft, 409)
  assert.equal(send.mock.callCount(), 0)
  const fresh = { ...draft, requestId: 'message-b:456' }
  await immediate(fresh)
  await queue({ delay: 15 }, fresh, 409)
  await tick(16000)
  assert.equal(send.mock.callCount(), 1)
})

test('延迟与定时二选一，校验时间、收件人、附件、主题和正文格式后才入队', async t => {
  const { queue, list, send } = await setup(t, { send: 50 })
  const at = Date.now() + 60_000
  for (const when of [
    {}, { delay: 5, at }, { at: 'tomorrow' }, { at: Date.now() }, { at: at + 366 * 86400_000 },
    { delay: null }, { delay: '10' }, { delay: 4 }, { delay: 31 }, { delay: 7.5 },
  ]) await queue(when, draft, 400)
  for (const patch of [
    { subject: '标题\n换行' }, { body: null }, { to: ['bad'] }, { bcc: draft.to }, { requestId: 'broken id' },
    { files: [{ name: 'test.txt', type: 'text/plain', base64: 'A==A' }] },
    { files: [{ name: 'test.txt', type: 'text/plain', base64: '???' }] }, { inReplyTo: 'broken' },
  ]) await queue({ at }, { ...draft, ...patch }, 400)
  assert.deepEqual(await list(), [])
  assert.equal(send.mock.callCount(), 0)
  const item = await queue({ delay: 30 })
  assert.equal(item.at, Date.now() + 30_000)
})

test('预订次数单独限流，真正投递时与即时发送共用同一邮箱的发件上限', async t => {
  const { queue, immediate, list, send, tick } = await setup(t, { send: 1 })
  await queue({ delay: 5 })
  await queue({ delay: 10 }, { ...draft, requestId: 'other-1' }, 429)
  await immediate({ ...draft, requestId: 'direct-2' })
  await tick(5000)
  assert.equal((await list())[0].status, 'pending')
  assert.equal(send.mock.callCount(), 1)
  await tick(56000)
  assert.equal((await list())[0].status, 'sent')
  assert.equal(send.mock.callCount(), 2)
})

test('SMTP 丢失回执后显示未确认，不允许作为未发送草稿重试', async t => {
  const { queue, cancel, list, tick, send, immediate } = await setup(t)
  send.mock.mockImplementationOnce(async () => { throw new Error('private-smtp-failure') })
  const item = await queue({ at: Date.now() + 30_000 })
  await tick(30_000)
  const [result] = await list()
  assert.equal(result.status, 'unknown')
  assert.match(result.error, /核对/)
  await cancel(item.id, 409)
  await immediate(draft, 409)
  await tick(60_000)
  assert.equal(send.mock.callCount(), 1)
})

test('移除 Aeris 资料同步清除该邮箱的排队内容，不能因地址重新登录而恢复', async t => {
  const { first, login, client, post, queue, tick, send } = await setup(t)
  await queue({ delay: 10 })
  await post('account/remove', { ...first.user, currentPassword: password }, first.session)
  const next = client(await login())
  assert.deepEqual(await next.list(), [])
  await tick(15_000)
  assert.equal(send.mock.callCount(), 0)
})
