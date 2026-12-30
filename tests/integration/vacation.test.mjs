import test from 'node:test'
import assert from 'node:assert/strict'
import { createVacation } from '../../server/mailcow/vacation.mjs'
import { previewVacation } from '../../scripts/preview-vacation.mjs'

const domain = { name: 'example.test', management: { apiKey: 'only-on-server', origin: 'https://mx.example.test' } }
const alice = 'alice@example.test'
const bob = 'bob@example.test'
const ready = () => {}
const proposal = (stored, message = '出差中。', enabled = true) => ({ version: stored.version, message, enabled })
const filter = {
  id: '3',
  username: alice,
  active: '1',
  filter_type: 'postfilter',
  script_desc: 'My mail filter',
  script_data: 'keep;',
}
const filters = 'get/filters/' + alice
const sieve = 'get/active-user-sieve/' + alice

function fixture(intercept) {
  const upstream = previewVacation()
  const calls = []
  const writes = []
  const api = createVacation(domain, async (url, options) => {
    const path = decodeURIComponent(url.slice(domain.management.origin.length + '/api/v1/'.length))
    assert.equal(options.headers['X-API-Key'], domain.management.apiKey)
    assert.equal(options.redirect, 'error')
    assert.ok(url.startsWith(domain.management.origin + '/api/v1/'))
    calls.push(path)
    if (options.method === 'POST') writes.push([path, JSON.parse(options.body)])
    return intercept?.(path, options) ?? upstream(url, options)
  })
  return {
    read: (email = alice) => api(email, undefined, ready),
    save: (value, email = alice, check = ready) => api(email, value, check),
    calls,
    writes,
  }
}

test('自有邮箱自动回复由服务器启停，回读内容，更新同一个筛选器，隔离其他邮箱', async () => {
  const f = fixture()
  const before = await f.read()
  assert.deepEqual(Object.keys(before).sort(), ['blocked', 'enabled', 'message', 'version'])
  assert.equal(before.enabled, false)
  assert.equal(before.blocked, false)
  assert.equal(before.message, '')
  assert.match(before.version, /^[a-f0-9]{64}$/)
  const saved = await f.save(proposal(before))
  assert.equal(saved.enabled, true)
  assert.equal(saved.message, '出差中。')
  assert.notEqual(saved.version, before.version)
  assert.deepEqual(await f.read(), saved)
  assert.equal((await f.read(bob)).message, '')
  await assert.rejects(f.save(proposal(before)), { code: 'VACATION_CHANGED' })
  await assert.rejects(f.save(proposal(saved), bob), { code: 'VACATION_CHANGED' })
  const disabled = await f.save(proposal(saved, saved.message, false))
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.message, saved.message)
  assert.deepEqual(await f.read(), disabled)
  assert.deepEqual(
    f.writes.map(([path]) => path),
    ['add/filter', 'edit/filter'],
  )
  const add = f.writes[0][1]
  assert.equal(add.username, alice)
  assert.equal(add.filter_type, 'postfilter')
  assert.equal(add.active, 1)
  const edit = f.writes[1][1]
  assert.deepEqual(edit.items, [1])
  assert.equal(edit.attr.active, 0)
  assert.equal(edit.attr.script_data, add.script_data)
})

test('只允许多行纯文本，严格点转义，不接收脚本、指定邮箱或任意筛选器编号', async () => {
  const f = fixture()
  const before = await f.read()
  for (const patch of [
    { message: ' ' },
    { message: 'a'.repeat(1501) },
    { message: '\0' },
    { message: 'a\rb' },
    { message: '\ud800' },
    { script_data: 'keep;' },
    { username: bob },
    { items: [123] },
    { version: '' },
  ])
    await assert.rejects(f.save({ ...proposal(before), ...patch }), { code: 'INVALID' })
  const message = '你好\n.\n..开头\n"; keep;\n.'
  const saved = await f.save(proposal(before, message))
  assert.equal(saved.message, message)
  assert.equal(f.writes.length, 1)
  const script = f.writes[0][1].script_data
  assert.match(script, /vacation :days 1 text:\r\n你好\r\n\.\.\r\n\.\.\.开头\r\n"; keep;\r\n\.\.\r\n\.\r\n;\r\n}/)
  assert.equal(script.split('\r\n.\r\n').length, 2)
  for (const header of ['Auto-Submitted', 'List-Id', 'List-Unsubscribe', 'X-Spam-Flag'])
    assert.ok(script.includes(header))
})

test('没有显式管理授权、配置无效、邮箱域不匹配都不能请求上游', async () => {
  const offline = () => {
    throw Error('must not reach upstream')
  }
  for (const config of [
    undefined,
    {},
    { ...domain, management: undefined },
    { ...domain, management: { ...domain.management, origin: 'http://mx.example.test' } },
  ])
    await assert.rejects(createVacation(config, offline)(alice, undefined, ready), { code: 'VACATION_DISABLED' })
  const f = fixture()
  await assert.rejects(f.read('alice@other.test'), { code: 'INVALID' })
  assert.equal(f.calls.length, 0)
})

test('与原有 postfilter、前置自动回复或 SOGo 冲突时不改任何设置', async () => {
  for (const existing of [filter, { ...filter, filter_type: 'prefilter', script_data: 'require "vacation";' }]) {
    const f = fixture((path) => (path === filters ? Response.json([existing]) : undefined))
    const before = await f.read()
    assert.equal(before.blocked, true)
    await assert.rejects(f.save(proposal(before)), { code: 'VACATION_CHANGED' })
    assert.equal(f.writes.length, 0)
  }
  const f = fixture((path) => (path === sieve ? Response.json(['require ["vacation"];']) : undefined))
  await assert.rejects(f.save(proposal(await f.read())), { code: 'VACATION_CONFLICT' })
  assert.equal(f.writes.length, 0)
})

test('保留非冲突规则，拒绝未知版本的同名脚本、越权响应、格式异常或被替换的筛选器', async () => {
  const allowed = fixture((path) =>
    path === filters
      ? Response.json([
          { ...filter, active: 0 },
          { ...filter, filter_type: 'prefilter' },
        ])
      : undefined,
  )
  assert.equal((await allowed.read()).blocked, false)
  for (const [reply, code] of [
    [[{ ...filter, script_desc: 'Aeris vacation v1' }], 'VACATION_CHANGED'],
    [[{ ...filter, username: bob }], 'VACATION_UNAVAILABLE'],
    [[{ error: 'private upstream error' }], 'VACATION_UNAVAILABLE'],
    [{ type: 'danger' }, 'VACATION_UNAVAILABLE'],
  ]) {
    const f = fixture(() => Response.json(reply))
    await assert.rejects(f.read(), { code })
    assert.equal(f.writes.length, 0)
  }
  let changed = false
  const f = fixture((path) => {
    if (path === sieve) changed = true
    if (path === filters && changed) return Response.json([filter])
  })
  await assert.rejects(f.save(proposal(await f.read())), { code: 'VACATION_CHANGED' })
  assert.equal(f.writes.length, 0)
})

test('写请求丢失、200 内嵌错误或回读失败不会重试或泄露上游日志', async () => {
  for (const reply of [
    null,
    { type: 'danger', log: 'secret' },
    { type: 'success', msg: ['mailbox_modified', bob] },
    [{ type: 'success', msg: 'Task completed' }],
  ]) {
    const f = fixture((path) => {
      if (path !== 'add/filter') return
      if (!reply) throw new Error('secret')
      return Response.json(reply)
    })
    await assert.rejects(
      f.save(proposal(await f.read())),
      (error) => error.code === 'VACATION_UNKNOWN' && !error.message.includes('secret'),
    )
    assert.equal(f.writes.length, 1)
  }
})

test('操作按邮箱互斥，写入前会话失效中断，锁在异常后释放', async () => {
  const f = fixture()
  const before = await f.read()
  let checks = 0
  const pending = f.save(proposal(before), alice, () => {
    if (++checks === 4) throw new Error('expired')
  })
  await assert.rejects(f.save(proposal(before)), { code: 'VACATION_BUSY' })
  await assert.rejects(pending, /expired/)
  assert.equal(f.writes.length, 0)
  assert.deepEqual(await f.read(), before)
})
