import assert from 'node:assert/strict'
import { test } from 'node:test'
import { URI } from 'otpauth'
import { email, fixture, password } from './activity-fixture.mjs'

async function setup(t, linked) {
  const f = await fixture(t)
  const { post, login } = f
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const advance = seconds => { now += seconds * 1000 }
  const owner = linked ? await post('account/link', { config: linked, password }) : await login()
  const { session } = owner
  const user = { account: owner.body.account, email: linked?.email ?? email }
  const devices = async () => (await post('account/devices', user, session)).body
  const factor = async (op, data = {}, status = 200, browser = session) =>
    (await post('account/factor-' + op, { ...user, ...data }, browser, status)).body
  async function begin() {
    const { uri, secret, setup } = await factor('begin', { currentPassword: password })
    const otp = URI.parse(uri)
    assert.equal(otp.label, user.email)
    assert.ok(otp.secret.base32 === secret)
    return { otp, proof: { setup, code: otp.generate() } }
  }
  async function enable() {
    const { otp, proof } = await begin()
    const { codes } = await factor('confirm', proof)
    assert.equal(codes.length, 10)
    return { otp, codes }
  }
  async function pending(cookie, repair) {
    const result = repair
      ? await post('account/update', { password, config: repair }, cookie)
      : await post('account/login', { email: user.email, password }, cookie)
    assert.deepEqual(Object.keys(result.body).sort(), ['challenge', 'email'])
    assert.equal(result.body.email, user.email)
    assert.ok(result.proof)
    assert.equal(result.session, undefined)
    assert.match(result.cookies[0], /HttpOnly.*Max-Age=180/)
    return { challenge: result.body.challenge, proof: result.proof }
  }
  const verify = ({ challenge, proof }, code, status = 200, browser = proof) =>
    post('account/verify', { challenge, code }, browser, status)
  return { ...f, session, user, devices, factor, begin, enable, advance, pending, verify }
}

test('双重验证设置需当前密码，绑定发起会话，过期后需重新设置，确认后其他会话失效', async t => {
  const { factor, begin, login, post, user, devices, advance } = await setup(t)
  const second = await login()
  assert.equal((await factor('begin', { currentPassword: 'private-wrong' }, 401)).code, 'CURRENT_PASSWORD')
  const old = await begin()
  assert.equal((await devices()).factor.enabled, false)
  advance(301)
  assert.equal((await factor('confirm', old.proof, 400)).code, 'FACTOR_EXPIRED')
  const { proof, otp } = await begin()
  assert.equal((await factor('confirm', proof, 400, second.session)).code, 'CHALLENGE_EXPIRED')
  const { codes } = await factor('confirm', proof)
  const overview = await devices()
  assert.deepEqual(overview.factor, { enabled: true, remaining: 10 })
  assert.ok(!JSON.stringify(overview).includes(otp.secret.base32))
  assert.ok(codes.every(code => !JSON.stringify(overview).includes(code)))
  await post('quota', user, second.session, 401)
})

test('动态验证码登录绑定验证 Cookie，完成前不能读邮箱，验证码和已完成挑战都不能重用', async t => {
  const { post, user, enable, pending, advance, verify } = await setup(t)
  const { otp } = await enable()
  const first = await pending()
  const second = await pending()
  await post('quota', user, first.proof, 401)
  assert.deepEqual((await post('bootstrap', {}, first.proof)).body.accounts, [])
  assert.equal((await verify(first, otp.generate(), 400)).body.code, 'FACTOR_INVALID')
  advance(30)
  const code = otp.generate()
  assert.equal((await verify(first, code, 400, second.proof)).body.code, 'CHALLENGE_EXPIRED')
  const opened = await verify(first, code)
  assert.equal(opened.body.account, user.account)
  assert.ok(opened.session)
  assert.equal(opened.cookies.length, 2)
  assert.ok(opened.cookies.some(value => value.startsWith('aeris_factor_') && value.endsWith('Max-Age=0')))
  assert.deepEqual((await post('account/alerts', user, opened.session)).body.alerts, [])
  await post('quota', user, opened.session)
  assert.equal((await verify(first, code, 400)).body.code, 'CHALLENGE_EXPIRED')
  assert.equal((await verify(second, code, 400)).body.code, 'FACTOR_INVALID')
})

test('在另一个邮箱会话中添加受保护的邮箱，验证需要原会话，验证后两个账户保持独立', async t => {
  const { login, post, user, enable, pending, verify } = await setup(t)
  const { codes } = await enable()
  const other = await login('other@example.test')
  const before = await pending(other.session)
  assert.equal((await verify(before, codes[0], 400)).body.code, 'CHALLENGE_EXPIRED')
  const opened = await verify(before, codes[0], 200, other.session + '; ' + before.proof)
  assert.equal(opened.session, other.session)
  const { accounts } = (await post('bootstrap', {}, opened.session)).body
  assert.deepEqual(accounts.map(item => item.account), [other.user.account, user.account])
  await post('quota', other.user, opened.session)
  await post('quota', user, opened.session)
})

test('取消、退出、超时和连续五次错误都关闭等待验证的上游连接，之后不能继续登录', async t => {
  const { post, connections, enable, pending, advance, verify } = await setup(t)
  const { codes } = await enable()
  for (const action of ['cancel', 'logout', 'expire', 'failures']) {
    const challenge = await pending()
    const { close } = connections.at(-1)
    assert.equal(close.mock.callCount(), 0)
    if (action === 'cancel') await post('account/cancel', { challenge: challenge.challenge }, challenge.proof)
    if (action === 'logout') await post('logout', {}, challenge.proof)
    if (action === 'expire') advance(181)
    if (action === 'failures') {
      for (let i = 0; i < 4; i++) assert.equal((await verify(challenge, 'invalid', 400)).body.code, 'FACTOR_INVALID')
      assert.equal((await verify(challenge, 'invalid', 400)).body.code, 'CHALLENGE_EXPIRED')
    }
    assert.equal((await verify(challenge, codes[0], 400)).body.code, 'CHALLENGE_EXPIRED')
    assert.equal(close.mock.callCount(), 1)
  }
})

test('使用备用码登录仅消耗一次并留下提醒，换发和关闭均需密码与验证码，旧备用码失效', async t => {
  const { post, user, devices, enable, pending, factor, advance, verify } = await setup(t)
  const { codes } = await enable()
  const once = await verify(await pending(), codes[0])
  const state = await devices()
  assert.equal(state.factor.remaining, 9)
  assert.deepEqual(state.alerts.map(row => row.kind), ['backup'])
  const existing = await pending()
  assert.equal((await verify(existing, codes[0], 400)).body.code, 'FACTOR_INVALID')
  for (const op of ['rotate', 'disable']) {
    advance(61)
    assert.equal((await factor(op, { currentPassword: 'private-wrong', code: codes[1] }, 401)).code, 'CURRENT_PASSWORD')
    assert.equal((await factor(op, { currentPassword: password }, 400)).code, 'FACTOR_INVALID')
    assert.equal((await devices()).factor.enabled, true)
  }
  const rotated = await factor('rotate', { currentPassword: password, code: codes[1] })
  await post('quota', user, once.session, 401)
  assert.equal((await verify(existing, codes[2], 400)).body.code, 'CHALLENGE_EXPIRED')
  assert.equal((await devices()).factor.remaining, 10)
  assert.equal((await factor('disable', { currentPassword: password, code: codes[2] }, 400)).code, 'FACTOR_INVALID')
  await factor('disable', { currentPassword: password, code: rotated.codes[0] })
  assert.deepEqual((await devices()).factor, { enabled: false, remaining: 0 })
  assert.equal((await post('account/login', { email, password })).body.account, user.account)
})

test('移除账户资料必须完成双重验证，成功后撤销所有旧会话及待验证登录', async t => {
  const { post, user, session, enable, pending, verify } = await setup(t)
  const { codes } = await enable()
  const existing = await pending()
  const target = { ...user, currentPassword: password }
  assert.equal((await post('account/remove', target, session, 400)).body.code, 'FACTOR_INVALID')
  await post('quota', user, session)
  assert.deepEqual((await post('account/remove', { ...target, code: codes[0] }, session)).body, { removed: true })
  await post('quota', user, session, 401)
  assert.equal((await verify(existing, codes[1], 400)).body.code, 'CHALLENGE_EXPIRED')
})

test('IMAP 授权码失效后的连接修复，双重验证通过前不连接新服务器或改写凭据', async t => {
  const linked = {
    email: 'luna@external.test', password: 'private-original-key',
    imapHost: 'imap.external.test', imapPort: 993, smtpHost: 'smtp.external.test', smtpPort: 465,
  }
  const { post, user, session, enable, pending, verify, connect } = await setup(t, linked)
  const { codes } = await enable()
  await post('logout', {}, session)
  connect.mock.mockImplementationOnce(async () => {
    throw Object.assign(new Error('private-outdated-key'), { code: 'AUTH' })
  })
  const rejected = await post('account/login', { email: user.email, password }, '', 401)
  assert.equal(rejected.body.code, 'RELINK')
  const before = connect.mock.callCount()
  const replacement = { ...linked, password: 'private-replaced-key' }
  const repair = await pending('', replacement)
  assert.equal((await verify(repair, 'bad', 400)).body.code, 'FACTOR_INVALID')
  assert.equal(connect.mock.callCount(), before)
  const restored = await verify(repair, codes[0])
  assert.equal(restored.body.account, user.account)
  assert.equal(connect.mock.callCount(), before + 1)
  await post('quota', user, restored.session)
  const next = await verify(await pending(), codes[1])
  assert.equal(next.body.account, user.account)
  assert.ok(connect.mock.calls.at(-1).arguments[0].password === replacement.password)
})

test('登录每分钟仅允许一次时，当次双重验证仍可完成', async t => {
  const { login, post } = await fixture(t, { login: 1 })
  const { session, user } = await login()
  const { setup, uri } = (await post('account/factor-begin', { ...user, currentPassword: password }, session)).body
  const otp = URI.parse(uri)
  await post('account/factor-confirm', { ...user, setup, code: otp.generate() }, session)
  const now = Date.now() + 61_000
  t.mock.method(Date, 'now', () => now)
  const { proof, body } = await login()
  await post('account/login', { email, password }, '', 429)
  const verified = await post('account/verify', { challenge: body.challenge, code: otp.generate() }, proof)
  assert.equal(verified.body.account, user.account)
})

test('准备保存 IMAP 连接时开启双重验证，已失效的更新不会覆盖原授权码', async t => {
  const config = {
    email: 'luna@external.test', password: 'private-original-key',
    imapHost: 'imap.external.test', imapPort: 993, smtpHost: 'smtp.external.test', smtpPort: 465,
  }
  const { begin, factor, connect, post, pending, verify } = await setup(t, config)
  const { proof } = await begin()
  const upstream = Promise.withResolvers()
  const release = Promise.withResolvers()
  const close = t.mock.fn(async () => {})
  connect.mock.mockImplementationOnce(async () => {
    upstream.resolve()
    await release.promise
    return { close }
  })
  const update = post('account/update', { password, config: { ...config, password: 'private-replaced' } }, '', 401)
  await upstream.promise
  const { codes } = await factor('confirm', proof)
  release.resolve()
  await update
  assert.equal(close.mock.callCount(), 1)
  const next = await pending()
  await verify(next, codes[0])
  assert.ok(connect.mock.calls.at(-1).arguments[0].password === config.password)
})

test('添加邮箱时退出原邮箱会话，未验证的连接立即关闭', async t => {
  const { post, login, connections, pending, enable, verify } = await setup(t)
  const { codes } = await enable()
  const other = await login('other@example.test')
  const challenge = await pending(other.session)
  const { close } = connections.at(-1)
  assert.equal(close.mock.callCount(), 0)
  await post('disconnect', other.user, other.session)
  assert.equal(close.mock.callCount(), 1)
  assert.equal((await verify(challenge, codes[0], 400)).body.code, 'CHALLENGE_EXPIRED')
})
