import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createMailApi } from '../server/api.mjs'
import { createMailbox } from '../server/mailcow.mjs'
import { createRuntime } from '../server/runtime.mjs'
import { serveApp } from '../server/start.mjs'

const password = 'private-aeris-password'
const inviteCode = 'private-invitation'
const domain = 'team.example.test'
const servers = {
  imapHost: 'imap.external.test',
  imapPort: 993,
  smtpHost: 'smtp.external.test',
  smtpPort: 465,
}
const email = 'lin@external.test'
const config = { email, name: '林澈', password: 'private-application-key', ...servers }
const linked = { password, config }
const login = { email, password }
const google = { provider: 'google' }
const oauthProfile = {
  ...google,
  email: 'mei@gmail.com',
  name: '梅',
  imapHost: 'imap.gmail.com',
  imapPort: 993,
  smtpHost: 'smtp.gmail.com',
  smtpPort: 465,
}

// Only the HTTP socket on loopback is real. Never resolve upstream names,
// follow OAuth URLs, or submit an actual mailcow registration.
async function fixture(t, { local = false, registration = 'closed', allowCustom = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aeris-managed-'))
  const env = {
    AERIS_CONFIG_FILE: join(root, 'config.json'),
    AERIS_DATA_DIR: join(root, 'data'),
    AERIS_GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com',
    AERIS_GOOGLE_CLIENT_SECRET: 'private-client-secret',
    ...(!local && {
      AERIS_PUBLIC_ORIGIN: 'https://mail.example.test',
      AERIS_MASTER_KEY: randomBytes(32).toString('base64'),
    }),
  }
  const resolve = t.mock.fn(async () => [{ address: '1.1.1.1', family: 4 }])
  const boxes = []
  const connect = t.mock.fn(async (credentials) => {
    if (credentials.password === 'private-invalid')
      throw Object.assign(new Error('private-upstream-denial'), {
        code: 'AUTH',
        publicMessage: '邮箱认证失败。',
      })
    const box = { close: t.mock.fn(async () => {}), credentials }
    boxes.push(box)
    return box
  })
  const mailcow = t.mock.fn(async () => Response.json({ type: 'success', msg: 'Task completed' }))
  const provision = (domain, data) => createMailbox(domain, data, mailcow)
  const identity = {
    id: 'mail-' + 'b'.repeat(32),
    profile: oauthProfile,
    getAccessToken: async () => 'private-access',
    getRefreshToken: () => 'private-refresh',
    onRefresh: t.mock.fn(),
  }
  const oauth = {
    start: t.mock.fn(() => ({ url: 'https://accounts.example.test/authorize' })),
    finish: t.mock.fn(async () => identity),
    resume: t.mock.fn(() => async () => 'private-resumed'),
    prune() {},
    close() {},
  }
  let server
  async function stop() {
    if (!server?.listening) return
    await new Promise((done) => server.close(done))
    await setImmediate()
  }
  t.after(async () => {
    await stop()
    rmSync(root, { recursive: true, force: true })
  })
  async function restart(external = true) {
    await stop()
    const options = {
      domain: {
        enabled: true,
        name: domain,
        imap: { host: 'imap.' + domain, port: 993 },
        smtp: { host: 'smtp.' + domain, port: 587 },
        registration,
        mailcow: { origin: 'https://mailcow.example.test', apiKey: 'private-api-key', inviteCode },
      },
      external: { enabled: external, allowCustom, presets: { 'external.test': servers } },
      oauth: { google: { enabled: true } },
    }
    writeFileSync(env.AERIS_CONFIG_FILE, JSON.stringify(options), { mode: 0o600 })
    const hosted = createRuntime(env)
    server = serveApp(createMailApi({ hosted, connect, resolve, provision, oauth }), hosted)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  await restart()

  async function call(op, data = {}, cookie = '', status = 200) {
    const port = server.address().port
    const origin = env.AERIS_PUBLIC_ORIGIN ?? 'http://127.0.0.1:' + port
    const path = '/api/mail/' + op
    // A browser won't send an OAuth-only cookie to account/authorize.
    const pathScope = /; Path=([^;]+)/i.exec(cookie)?.[1]
    const req = request({
      hostname: '127.0.0.1',
      port,
      agent: false,
      method: 'POST',
      path,
      headers: {
        Host: new URL(origin).host,
        Origin: origin,
        'X-Aeris': '1',
        'Content-Type': 'application/json',
        Cookie: !pathScope || path.startsWith(pathScope) ? cookie.split(';')[0] : '',
        ...(!local && { 'X-Forwarded-Proto': 'https', 'X-Real-IP': '192.0.2.44' }),
      },
    })
    req.end(JSON.stringify(data))
    const [res] = await once(req, 'response')
    let text = ''
    for await (const chunk of res.setEncoding('utf8')) text += chunk
    assert.doesNotMatch(
      text + JSON.stringify(res.headers),
      /private-|"(password|refreshToken|accessToken|clientSecret|apiKey|inviteCode)"/,
    )
    assert.equal(res.statusCode, status, op + ' ' + text)
    assert.equal(res.headers['cache-control'], 'no-store')
    return { body: JSON.parse(text), cookie: res.headers['set-cookie']?.[0] }
  }
  return { call, restart, connect, boxes, resolve, mailcow, oauth }
}

test('域名短账号与完整地址共用身份，只采用管理员服务器，关闭注册仍可正常登录', async (t) => {
  const { call, boxes, mailcow } = await fixture(t)
  const {
    body: { login: options },
  } = await call('bootstrap')
  assert.equal(options.domain, domain)
  assert.equal(options.registration, false)
  const short = { email: ' Lin ', password }
  await call('account/create', short, '', 403)
  assert.equal(mailcow.mock.callCount(), 0)
  const { body } = await call('account/login', short)
  const full = { email: 'LIN@' + domain.toUpperCase(), password }
  assert.deepEqual((await call('account/login', { ...full, ...servers })).body, body)
  assert.equal(body.profile.email, 'lin@' + domain)
  assert.equal(boxes[1].credentials.imapServername, 'imap.' + domain)
  assert.equal(boxes[1].credentials.smtpServername, 'smtp.' + domain)
  assert.equal(boxes[1].credentials.smtpPort, 587)
  assert.equal(
    (await call('account/login', { ...short, password: 'private-invalid' }, '', 401)).body.code,
    'BAD_LOGIN',
  )
  await call('account/link', { password, config: { ...config, email: full.email } }, '', 403)
  assert.equal(boxes.length, 2)
})

test('mailcow 注册校验邀请码、开通后直登，连接失败提示已开户且不重试', async (t) => {
  const { call, mailcow, boxes } = await fixture(t, { registration: 'mailcow' })
  const {
    body: { login: options },
  } = await call('bootstrap')
  assert.equal(options.registration, true)
  assert.equal(options.inviteRequired, true)
  const user = { email: 'New', name: '林澈', password, inviteCode }
  await call('account/create', { ...user, inviteCode: 'private-wrong' }, '', 403)
  await call('account/create', { ...user, email }, '', 403)
  await call('account/create', { ...user, password: 'short' }, '', 400)
  assert.equal(mailcow.mock.callCount(), 0)
  const { body } = await call('account/create', user)
  assert.equal(body.profile.email, 'new@' + domain)
  assert.equal(boxes[0].credentials.password, password)
  const [endpoint, request] = mailcow.mock.calls[0].arguments
  assert.equal(endpoint, 'https://mailcow.example.test/api/v1/add/mailbox')
  assert.equal(request.headers['X-API-Key'], 'private-api-key')
  assert.equal(JSON.parse(request.body).local_part, 'new')
  assert.equal((await call('account/login', user)).body.account, body.account)
  const failed = await call(
    'account/create',
    { ...user, email: 'second', password: 'private-invalid' },
    '',
    503,
  )
  assert.equal(failed.body.code, 'CREATED')
  assert.equal(mailcow.mock.callCount(), 2)
})

test('本机首次绑定要求独立密码，重启后只需账号密码，错误密码与未知账号一致', async (t) => {
  const { call, restart, boxes, connect } = await fixture(t, { local: true })
  await call('account/link', { config, password: config.password }, '', 400)
  await call('account/link', { ...linked, config: { ...config, imapHost: 'imap.unrelated.test' } }, '', 400)
  assert.equal(connect.mock.callCount(), 0)
  const first = await call('account/link', linked)
  assert.match(first.cookie, /^aeris_\d+=[a-f0-9]+; HttpOnly; SameSite=Strict; Path=\/api\/mail\//)
  assert.deepEqual((await call('bootstrap', {}, first.cookie)).body.accounts, [first.body])
  await call('account/link', linked, '', 409)
  assert.equal(boxes[1].close.mock.callCount(), 1)
  await restart()
  const bad = await call('account/login', { email, password: config.password }, '', 401)
  const missing = await call('account/login', { email: 'other@external.test', password }, '', 401)
  assert.equal(bad.body.code, 'BAD_LOGIN')
  assert.deepEqual(bad.body, missing.body)
  assert.equal(connect.mock.callCount(), 2)
  const second = await call('account/login', login)
  assert.deepEqual(second.body, first.body)
  assert.equal(boxes.at(-1).credentials.password, config.password)
  assert.equal(boxes.at(-1).credentials.imapServername, servers.imapHost)
})

test('管理员只开放预设时，首次绑定和修改均拒绝替换服务器', async (t) => {
  const { call, connect } = await fixture(t, { allowCustom: false })
  const changed = { password, config: { ...config, imapHost: 'other.external.test' } }
  await call('account/link', changed, '', 403)
  await call('account/link', { password, config: { ...config, email: 'test@other.test' } }, '', 403)
  const first = await call('account/link', { password, config: { email, password: config.password } })
  assert.equal(first.body.profile.imapHost, servers.imapHost)
  await call('account/update', { ...changed, account: first.body.account }, first.cookie, 403)
  assert.equal(connect.mock.callCount(), 1)
})

test('邮箱授权码失效后，用独立密码更新授权码即可恢复原账号', async (t) => {
  const { call, connect, boxes } = await fixture(t)
  const first = await call('account/link', linked)
  await call('logout', {}, first.cookie)
  connect.mock.mockImplementationOnce(async () => {
    throw Object.assign(new Error('private-expired-credential'), { code: 'AUTH' })
  })
  const expired = await call('account/login', login, '', 401)
  assert.equal(expired.body.code, 'RELINK')
  const replacement = { ...config, password: 'private-replacement-key' }
  await call('account/update', { password: 'private-wrong', config: replacement }, '', 401)
  assert.equal(connect.mock.callCount(), 2)
  const restored = await call('account/update', { password, config: replacement })
  assert.deepEqual(restored.body, first.body)
  assert.deepEqual((await call('account/login', login)).body, first.body)
  assert.equal(boxes.at(-1).credentials.password, replacement.password)
})

test('修改设置先验证独立密码和新连接，仅成功后替换凭据并使其他会话失效', async (t) => {
  const { call, boxes, connect } = await fixture(t)
  const first = await call('account/link', linked)
  const second = await call('account/login', login)
  const { account } = first.body
  const changed = {
    account,
    password,
    config: { ...config, name: '新名称', imapHost: 'new.external.test', password: 'private-new-key' },
  }
  await call('account/update', { ...changed, password: 'private-wrong' }, first.cookie, 401)
  await call('account/update', changed, '', 403)
  assert.equal(connect.mock.callCount(), 2)
  await call(
    'account/update',
    { ...changed, config: { ...changed.config, password: 'private-invalid' } },
    first.cookie,
    502,
  )
  assert.deepEqual((await call('account/login', login)).body, first.body)
  assert.equal(boxes.at(-1).credentials.password, config.password)
  assert.ok(boxes.every((box) => box.close.mock.callCount() === 0))
  const { body } = await call('account/update', changed, first.cookie)
  assert.equal(body.account, account)
  assert.equal(body.profile.name, changed.config.name)
  assert.equal((await call('status', { account }, first.cookie)).body.connected, true)
  assert.equal((await call('status', { account }, second.cookie)).body.connected, false)
  await call('vault/read', { account, email }, second.cookie, 401)
  assert.ok(boxes.slice(0, 3).every((box) => box.close.mock.callCount() === 1))
  assert.equal(boxes[3].close.mock.callCount(), 0)
  assert.deepEqual((await call('account/login', login)).body, body)
  assert.equal(boxes.at(-1).credentials.password, changed.config.password)
  assert.equal(boxes.at(-1).credentials.imapServername, changed.config.imapHost)
})

test('设置更新期间仍在等待上游的旧登录不能恢复失效会话', async (t) => {
  const { call, connect } = await fixture(t)
  const first = await call('account/link', linked)
  const { account } = first.body
  const opening = Promise.withResolvers()
  const release = Promise.withResolvers()
  const stale = { close: t.mock.fn(async () => {}) }
  connect.mock.mockImplementationOnce(async (credentials) => {
    opening.resolve(credentials)
    await release.promise
    return stale
  })
  const pending = call('account/login', login, '', 409)
  const changed = { account, password, config: { ...config, password: 'private-new-key' } }
  try {
    const credentials = await Promise.race([opening.promise, pending])
    assert.equal(credentials.password, config.password)
    await call('account/update', changed, first.cookie)
  } finally {
    release.resolve()
    const conflict = await pending
    assert.equal(conflict.body.code, 'CONFLICT')
    assert.equal(conflict.cookie, undefined)
  }
  assert.equal(stale.close.mock.callCount(), 1)
  assert.equal((await call('status', { account }, first.cookie)).body.connected, true)
})

test('关停 external 后，已有账号、手工绑定、旧连接接口及 OAuth 均不能绕过限制', async (t) => {
  const { call, restart, connect, resolve, oauth } = await fixture(t)
  const {
    body: { account },
  } = await call('account/link', linked)
  await restart(false)
  const { body } = await call('bootstrap')
  assert.equal(body.login.allowExternal, false)
  assert.equal(body.login.allowCustom, false)
  assert.deepEqual(body.login.presets, {})
  assert.deepEqual(body.providers, [])
  await call('account/login', login, '', 403)
  await call('account/update', linked, '', 403)
  await call('account/link', linked, '', 403)
  await call('account/create', login, '', 403)
  await call('connect', { account, config }, '', 403)
  await call('oauth/start', google, '', 403)
  await call('oauth/finish', { ticket: 'ticket' }, '', 403)
  await call('account/authorize', { ticket: 'ticket', password }, '', 401)
  assert.equal(oauth.start.mock.callCount(), 0)
  assert.equal(oauth.finish.mock.callCount(), 0)
  assert.equal(resolve.mock.callCount(), 2)
  assert.equal(connect.mock.callCount(), 1)
  await call('account/login', { email: 'lin', password })
})

for (const local of [true, false]) {
  test(
    (local ? '本机' : '托管') + ' OAuth 首次绑定限原浏览器且不可重放，独立密码重登使用轮换后的令牌',
    async (t) => {
      const { call, oauth, boxes } = await fixture(t, { local })
      const { cookie } = await call('oauth/start', google)
      assert.match(cookie, /HttpOnly; SameSite=Strict/)
      const {
        body: { email, enroll },
      } = await call('oauth/finish', { ticket: 'grant' }, cookie)
      assert.equal(oauth.finish.mock.calls[0].arguments[1], oauth.start.mock.calls[0].arguments[3])
      assert.equal(email, oauthProfile.email)
      assert.ok(enroll)
      const fields = { ticket: enroll, password }
      const other = await call('oauth/start', google)
      await call('account/authorize', fields, other.cookie, 401)
      await call('account/authorize', { ...fields, password: 'short' }, cookie, 400)
      assert.equal(boxes.length, 0)
      const first = await call('account/authorize', fields, cookie)
      assert.deepEqual(first.body.profile, oauthProfile)
      assert.equal(await boxes[0].credentials.getAccessToken(), 'private-access')
      await call('account/authorize', fields, cookie, 401)
      await call('account/login', { email, password: 'private-wrong' }, '', 401)
      assert.equal(oauth.resume.mock.callCount(), 0)
      assert.deepEqual((await call('account/login', { email, password })).body, first.body)
      const [profile, token, rotate] = oauth.resume.mock.calls[0].arguments
      assert.deepEqual(profile, oauthProfile)
      assert.equal(token, 'private-refresh')
      assert.equal(await boxes[1].credentials.getAccessToken(), 'private-resumed')
      await rotate('private-rotated')
      await call('account/login', { email, password })
      assert.equal(oauth.resume.mock.calls[1].arguments[1], 'private-rotated')
      await call('account/update', { password, config: { ...config, email } }, first.cookie, 403)
    },
  )
}
