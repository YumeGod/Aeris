import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseConfig } from '../../server/config/site.mjs'
import { config, email, fixture, password } from './activity-fixture.mjs'

test('邮箱容量只来自当前登录的真实连接，切换邮箱或注销后无法复用旧请求', async t => {
  const { post, login, quota } = await fixture(t)
  const { user, session } = await login()
  const other = await login('other@example.test')
  const result = await post('quota', user, session)
  assert.deepEqual(result.body, { usedBytes: 53248, limitBytes: 1048576 })
  await post('quota', user, other.session, 401)
  await post('quota', { ...user, email: other.user.email }, session, 401)
  quota.mock.mockImplementationOnce(async () => ({ unavailable: true }))
  assert.deepEqual((await post('quota', user, session)).body, { unavailable: true })
  await post('logout', {}, session)
  await post('quota', user, session, 401)
  assert.equal(quota.mock.callCount(), 2)
})

test('本机重登和新浏览器登录只更新设备与历史记录，不发放跟踪标记或产生提醒', async t => {
  const { post, login, identityData } = await fixture(t)
  const first = await login()
  const legacy = first.session.replace('aeris_', 'aeris_browser_')
  await post('account/alerts', first.user, legacy, 401)
  await post('logout', {}, first.session)
  const known = await login(email, legacy)
  const fresh = await login()
  for (const { cookies } of [first, known, fresh]) {
    assert.equal(cookies.length, 1)
    assert.match(cookies[0], /^aeris_\d+=.+; HttpOnly/)
  }
  for (const { session, user } of [known, fresh]) {
    assert.deepEqual((await post('account/alerts', user, session)).body.alerts, [])
    const access = (await post('account/devices', user, session)).body
    assert.deepEqual(access.alerts, [])
    assert.deepEqual(access.devices.map(device => device.current), [true, false])
    assert.equal(access.history.length, 3)
    assert.ok(access.history.every(row => /Chrome.*macOS/.test(row.label) && Number.isSafeInteger(row.createdAt)))
  }
  const identity = identityData('domain/' + email)
  assert.equal(identity.browsers, undefined)
  assert.deepEqual(identity.alerts ?? [], [])
})

test('升级后隐藏旧登录提醒，新安全事件不挤掉尚未读过的异常记录', async t => {
  const { post, login, identityData } = await fixture(t)
  const key = 'domain/' + email
  const legacy = { kind: 'device', id: 'a'.repeat(24), at: Date.now(), read: false }
  const preserved = Array.from({ length: 11 }, (_, i) => ({
    kind: 'backup', id: String(i).padStart(24, '0'), at: Date.now() - i, read: i > 0,
  }))
  identityData(key, { alerts: [legacy, ...preserved], browsers: [{ tag: 'legacy' }] })
  const { user, session } = await login()
  assert.equal(identityData(key).browsers, undefined)
  for (const op of ['account/devices', 'account/alerts'])
    assert.deepEqual((await post(op, user, session)).body.alerts, preserved)
  for (let i = 0; i < 3; i++) await post('account/login', { email, password: 'private-wrong' }, '', 401)
  const [failure, ...rest] = identityData(key).alerts
  assert.equal(failure.kind, 'failures')
  assert.deepEqual(rest, preserved)
  const seen = [failure.id, legacy.id]
  const other = await login('other@example.test')
  await post('account/alerts', { ...user, seen }, other.session, 401)
  await post('account/alerts', { ...user, seen: ['broken'] }, session, 400)
  await post('account/alerts', { ...user, seen }, session)
  const fresh = await login()
  assert.deepEqual((await post('account/alerts', user, fresh.session)).body.alerts,
    [{ ...failure, read: true }, ...preserved])
})

test('连续三次登录失败只提醒一次，标记其中一条已读不影响其他提醒', async t => {
  const { post, login } = await fixture(t)
  const { user, session } = await login()
  const alerts = async () => (await post('account/alerts', user, session)).body.alerts
  const wrong = () => post('account/login', { email, password: 'private-wrong' }, '', 401)
  await wrong()
  await wrong()
  assert.deepEqual(await alerts(), [])
  await wrong()
  await wrong()
  const [failure] = await alerts()
  assert.equal(failure.kind, 'failures')
  assert.equal(failure.read, false)
  await login()
  await wrong()
  await wrong()
  await post('account/alerts', { ...user, seen: [failure.id] }, session)
  assert.deepEqual(await alerts(), [{ ...failure, read: true }])
  await wrong()
  assert.deepEqual((await alerts()).map(row => [row.kind, row.read]), [['failures', false], ['failures', true]])
})

test('按分钟限流只接受正整数配置，支持单项覆盖且保留其余默认限制', () => {
  const defaults = parseConfig(config, {}).rateLimits
  for (const key of ['registration', 'login', 'send']) {
    assert.ok(Number.isInteger(defaults[key]) && defaults[key] > 0)
    const changed = parseConfig({ ...config, rateLimits: { [key]: 1 } }, {})
    assert.deepEqual(changed.rateLimits, { ...defaults, [key]: 1 })
    for (const invalid of [0, -1, 1.2, '1', 1001]) {
      assert.throws(() => parseConfig({ ...config, rateLimits: { [key]: invalid } }, {}))
    }
  }
  assert.throws(() => parseConfig({ ...config, rateLimits: { other: 2 } }, {}))
})

test('注册按来源限制，超限不再开通新邮箱，一分钟后自动恢复', async t => {
  const { post, provision } = await fixture(t, { registration: 1 })
  const nextAccount = { email: 'next@example.test', password }
  await post('account/create', { email, password })
  await post('account/create', nextAccount, '', 429)
  assert.equal(provision.mock.callCount(), 1)
  const next = Date.now() + 61_000
  t.mock.method(Date, 'now', () => next)
  await post('account/create', nextAccount)
  assert.equal(provision.mock.callCount(), 2)
})

test('登录按来源限制，超限不再验证新地址，一分钟后自动恢复', async t => {
  const { login, post, connect } = await fixture(t, { login: 2 })
  await login()
  await login('next@example.test')
  const before = connect.mock.callCount()
  await post('account/login', { email: 'other@example.test', password }, '', 429)
  assert.equal(connect.mock.callCount(), before)
  const next = Date.now() + 61_000
  t.mock.method(Date, 'now', () => next)
  await login('other@example.test')
})

test('发件上限按账户跨设备共享，不挤占同一来源其他账户的次数，超限不提交 SMTP', async t => {
  const { post, login, send } = await fixture(t, { send: 1 })
  const a = await login()
  const b = await login()
  const other = await login('other@example.test')
  async function submit({ user, session }, requestId, expected = 200) {
    const draft = { requestId, subject: '测试', body: '测试正文', files: [], to: ['somebody@example.test'] }
    return post('send', { ...user, draft }, session, expected)
  }
  await submit(a, 'send:1')
  await submit(b, 'send:2', 429)
  await submit(other, 'send:3')
  assert.equal(send.mock.callCount(), 2)
  const next = Date.now() + 61_000
  t.mock.method(Date, 'now', () => next)
  await submit(b, 'send:2')
  assert.equal(send.mock.callCount(), 3)
})

test('上游无法连接不会被误报为连续密码错误', async t => {
  const { login, post, connect } = await fixture(t)
  const { session, user } = await login()
  for (let i = 0; i < 3; i++) {
    connect.mock.mockImplementationOnce(async () => { throw new Error('offline') })
    await post('account/login', { email, password }, '', 502)
  }
  assert.deepEqual((await post('account/alerts', user, session)).body.alerts, [])
})
