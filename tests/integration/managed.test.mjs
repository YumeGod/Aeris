import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createMailApi } from '../../server/api/router.mjs'
import { createMailbox } from '../../server/mailcow/client.mjs'
import { createRuntime } from '../../server/config/runtime.mjs'
import { serveApp } from '../../server/start.mjs'

const password = 'private-aeris-password'
const newPassword = 'private-revised-password'
const inviteCode = 'private-invitation'
const domain = 'team.example.test'
const domainLogin = { email: 'lin@' + domain, password }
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
async function fixture(t, { local = false, registration = 'closed', passwordChange, allowCustom = true, native = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aeris-managed-'))
  const env = {
    AERIS_CONFIG_FILE: join(root, 'config.json'),
    AERIS_DATA_DIR: join(root, 'data'),
    AERIS_GOOGLE_CLIENT_ID: 'fixture.apps.googleusercontent.com',
    AERIS_GOOGLE_CLIENT_SECRET: 'private-client-secret',
    AERIS_MICROSOFT_CLIENT_ID: '11111111-2222-3333-4444-555555555555',
    AERIS_MICROSOFT_CLIENT_SECRET: 'private-microsoft-secret',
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
  const changeDomainPassword = t.mock.fn(async (_email, current, _next, ensureActive) => {
    if (current !== password)
      throw Object.assign(new Error('private-invalid-password'), {
        status: 401, code: 'CURRENT_PASSWORD', publicMessage: '当前密码不正确。',
      })
    ensureActive()
  })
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
  async function restart(login = { domain: true, google: true, microsoft: false, imap: true }) {
    await stop()
    const options = {
      login,
      domain: {
        name: domain,
        imap: { host: 'imap.' + domain, port: 993 },
        smtp: { host: 'smtp.' + domain, port: 587 },
        registration,
        passwordChange,
        mailcow: { origin: 'https://mailcow.example.test', apiKey: 'private-api-key', inviteCode },
      },
      external: { allowCustom, presets: { 'external.test': servers } },
      oauth: { google: {}, microsoft: {} },
    }
    writeFileSync(env.AERIS_CONFIG_FILE, JSON.stringify(options), { mode: 0o600 })
    const hosted = createRuntime(env)
    const api = createMailApi({
      hosted, connect, resolve, provision, oauth,
      changeDomainPassword: !native && hosted.policy.domain?.passwordOrigin ? changeDomainPassword : undefined,
    })
    server = serveApp(api, hosted)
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
      /private-|mailcow\.example\.test|"(password|passwordChangeUrl|passwordOrigin|refreshToken|accessToken|clientSecret|apiKey|inviteCode)"/,
    )
    assert.equal(res.statusCode, status, op + ' ' + text)
    assert.equal(res.headers['cache-control'], 'no-store')
    return { body: JSON.parse(text), cookie: res.headers['set-cookie']?.[0] }
  }
  return { call, restart, connect, boxes, resolve, mailcow, changeDomainPassword, oauth }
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
  const { body, cookie } = await call('account/login', short)
  const full = { email: 'LIN@' + domain.toUpperCase(), password }
  assert.deepEqual((await call('account/login', { ...full, ...servers })).body, body)
  assert.equal(body.profile.email, 'lin@' + domain)
  assert.equal(body.profile.passwordMode, 'unavailable')
  await call('account/password', {
    account: body.account, email: body.profile.email, currentPassword: password, newPassword,
  }, cookie, 403)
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
  assert.equal(body.profile.passwordMode, 'mailbox')
  assert.equal(mailcow.mock.callCount(), 1)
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

async function domainSessions(t, options = { registration: 'mailcow' }) {
  const api = await fixture(t, options)
  const first = await api.call('account/login', domainLogin)
  const second = await api.call('account/login', domainLogin)
  assert.equal(first.body.profile.passwordMode, 'mailbox')
  const { account } = first.body
  const change = { account, email: domainLogin.email, currentPassword: password, newPassword }
  const connected = async cookie => (await api.call('status', { account }, cookie)).body.connected
  return { ...api, first, second, change, connected }
}

test('关闭注册也可单独开启域名改密，拒绝冒用邮箱，旧密码错误时保留现有连接', async (t) => {
  const { call, changeDomainPassword, boxes, first, second, change, connected } =
    await domainSessions(t, { passwordChange: 'mailcow' })
  await call('account/password', { ...change, email: 'other@' + domain }, first.cookie, 401)
  await call('account/password', { ...change, newPassword: 'short' }, first.cookie, 400)
  assert.equal(changeDomainPassword.mock.callCount(), 0)
  const failed = await call('account/password', { ...change, currentPassword: 'private-wrong' }, first.cookie, 401)
  assert.equal(failed.body.code, 'CURRENT_PASSWORD')
  assert.equal(failed.cookie, undefined)
  assert.equal(changeDomainPassword.mock.callCount(), 1)
  assert.ok(await connected(first.cookie) && await connected(second.cookie))
  assert.deepEqual(boxes.map(box => box.close.mock.callCount()), [0, 0])
})

test('关闭注册也能独立启用域名改密，默认适配器只联系管理员配置的服务', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  const { call, first, change, connected } = await domainSessions(t, { passwordChange: 'mailcow', native: true })
  const result = await call('account/password', { ...change, origin: 'https://ignored.example.test' }, first.cookie, 503)
  assert.equal(result.body.code, 'PASSWORD_UNAVAILABLE')
  assert.equal(fetch.mock.callCount(), 1)
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://mailcow.example.test/')
  assert.equal(options.method, 'GET')
  assert.equal(options.body, undefined)
  assert.equal(await connected(first.cookie), true)
})

test('域名改密只使用已登录身份，更新连接和会话，其他设备退出', async (t) => {
  const { call, changeDomainPassword, mailcow, boxes, first, second, change, connected } = await domainSessions(t)
  const { body, cookie } = await call('account/password', { ...change, config }, first.cookie)
  assert.deepEqual(body, { changed: true })
  assert.equal(mailcow.mock.callCount(), 0)
  assert.equal(changeDomainPassword.mock.callCount(), 1)
  assert.deepEqual(changeDomainPassword.mock.calls[0].arguments.slice(0, 3), [domainLogin.email, password, newPassword])
  assert.deepEqual(boxes[2].credentials, { ...boxes[0].credentials, password: newPassword })
  assert.deepEqual(boxes.map(box => box.close.mock.callCount()), [1, 1, 0])
  assert.equal(await connected(first.cookie), false)
  assert.equal(await connected(second.cookie), false)
  assert.equal(await connected(cookie), true)
})

for (const unknown of [true, false]) {
  const outcome = unknown ? '域名改密结果未知' : '域名改密成功但重连失败'
  test(outcome + '时不重试改密，断开所有旧连接', async (t) => {
    const { call, changeDomainPassword, connect, boxes, first, second, change, connected } = await domainSessions(t)
    if (unknown) {
      changeDomainPassword.mock.mockImplementationOnce(async () => {
        throw Object.assign(new Error('private-upstream-timeout'), {
          status: 502, code: 'PASSWORD_UNKNOWN', publicMessage: '无法确认改密结果。',
        })
      })
    } else {
      connect.mock.mockImplementationOnce(async () => { throw new Error('private-offline') })
    }
    const { body, cookie } = await call('account/password', change, first.cookie, unknown ? 502 : 200)
    if (unknown) assert.equal(body.code, 'PASSWORD_UNKNOWN')
    else assert.deepEqual(body, { changed: true, relogin: true })
    assert.equal(changeDomainPassword.mock.callCount(), 1)
    assert.equal(connect.mock.callCount(), unknown ? 2 : 3)
    assert.equal(await connected(first.cookie), false)
    assert.equal(await connected(second.cookie), false)
    if (cookie) assert.equal(await connected(cookie), false)
    assert.deepEqual(boxes.map(box => box.close.mock.callCount()), [1, 1])
  })
}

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

test('改密需要当前邮箱会话和原密码，拒绝弱密码、原密码及邮箱授权码', async (t) => {
  const { call, boxes } = await fixture(t)
  const { body: { account }, cookie } = await call('account/link', linked)
  const change = { account, email, currentPassword: password, newPassword }
  await call('account/password', change, '', 401)
  await call('account/password', { ...change, email: 'other@external.test' }, cookie, 401)
  const rejected = await call('account/password', { ...change, currentPassword: 'private-wrong' }, cookie, 401)
  assert.equal(rejected.body.code, 'CURRENT_PASSWORD')
  for (const invalid of ['short', password, config.password])
    await call('account/password', { ...change, newPassword: invalid }, cookie, 400)
  assert.equal((await call('status', { account }, cookie)).body.connected, true)
  assert.equal(boxes.length, 1)
  assert.equal((await call('account/login', login)).body.account, account)
})

test('改密轮换当前会话，仅断开其他设备上的同一邮箱，重启后使用新密码和原授权码', async (t) => {
  const { call, boxes, restart } = await fixture(t)
  const first = await call('account/link', linked)
  const second = await call('account/login', login)
  const other = await call('account/login', { email: 'lin', password }, second.cookie)
  const { account } = first.body
  const change = { account, email, currentPassword: password, newPassword }
  const { body, cookie } = await call('account/password', change, first.cookie)
  assert.deepEqual(body, { changed: true })
  assert.match(cookie, /^__Host-aeris=[a-f0-9]+; Secure; HttpOnly; SameSite=Strict; Path=\//)
  assert.notEqual(cookie, first.cookie)
  const accounts = async cookie => (await call('bootstrap', {}, cookie)).body.accounts
  assert.deepEqual(await accounts(first.cookie), [])
  assert.deepEqual(await accounts(cookie), [first.body])
  assert.deepEqual(await accounts(second.cookie), [other.body])
  assert.deepEqual(boxes.map(box => box.close.mock.callCount()), [0, 1, 0])
  await restart()
  await call('account/login', login, '', 401)
  assert.deepEqual((await call('account/login', { email, password: newPassword })).body, first.body)
  assert.equal(boxes.at(-1).credentials.password, config.password)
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

function holdNextConnection(t, connect) {
  const opening = Promise.withResolvers()
  const release = Promise.withResolvers()
  const stale = { close: t.mock.fn(async () => {}) }
  connect.mock.mockImplementationOnce(async (credentials) => {
    opening.resolve(credentials)
    await release.promise
    return stale
  })
  return { opening: opening.promise, release: release.resolve, stale }
}

test('域名改密重连期间退出不会恢复会话，迟到的新连接也会关闭', async (t) => {
  const { call, connect, boxes, first, second, change, connected } = await domainSessions(t)
  const { opening, release, stale } = holdNextConnection(t, connect)
  const pending = call('account/password', change, first.cookie)
  let logout
  try {
    const credentials = await Promise.race([opening, pending])
    assert.equal(credentials.password, newPassword)
    // Logout revokes access immediately but can await the mailbox queue.
    logout = call('logout', {}, first.cookie)
    for (let i = 0; i < 5 && await connected(first.cookie); i++) await setImmediate()
    assert.equal(await connected(first.cookie), false)
  } finally { release() }
  const [result] = await Promise.all([pending, logout])
  assert.deepEqual(result.body, { changed: true, relogin: true })
  assert.equal(result.cookie, undefined)
  assert.equal(stale.close.mock.callCount(), 1)
  assert.deepEqual(boxes.map(box => box.close.mock.callCount()), [1, 1])
  assert.equal(await connected(first.cookie), false)
  assert.equal(await connected(second.cookie), false)
})

async function staleLogin(t, op, ownDomain = false) {
  const { call, connect } = await fixture(t, { registration: 'mailcow' })
  const first = ownDomain ? await call('account/login', domainLogin) : await call('account/link', linked)
  const { account, profile } = first.body
  const { opening, release, stale } = holdNextConnection(t, connect)
  const pending = call('account/login', ownDomain ? domainLogin : login, '', 409)
  const changed = op === 'account/password'
    ? { account, email: profile.email, currentPassword: password, newPassword }
    : { account, password, config: { ...config, password: 'private-new-key' } }
  let updated
  try {
    const credentials = await Promise.race([opening, pending])
    assert.equal(credentials.password, ownDomain ? password : config.password)
    updated = await call(op, changed, first.cookie)
  } finally {
    release()
    const conflict = await pending
    assert.equal(conflict.body.code, 'CONFLICT')
    assert.equal(conflict.cookie, undefined)
  }
  assert.equal(stale.close.mock.callCount(), 1)
  assert.equal((await call('status', { account }, updated.cookie ?? first.cookie)).body.connected, true)
}

test('设置更新期间仍在等待上游的旧登录不能恢复失效会话', t => staleLogin(t, 'account/update'))
test('改密期间仍在等待上游的旧登录不能恢复失效会话', t => staleLogin(t, 'account/password'))
test('域名改密后拒绝仍在等待上游的旧登录', t => staleLogin(t, 'account/password', true))

test('仅开启自有域名时，已有外接账号、手工绑定、旧连接接口及 OAuth 均不能绕过限制', async (t) => {
  const { call, restart, connect, resolve, oauth } = await fixture(t)
  const {
    body: { account },
  } = await call('account/link', linked)
  await restart({ domain: true, google: false, microsoft: false, imap: false })
  const { body } = await call('bootstrap')
  assert.equal(body.login.domain, domain)
  assert.equal(body.login.allowImap, false)
  assert.equal(body.login.allowExternal, false)
  assert.equal(body.login.allowCustom, false)
  assert.deepEqual(body.login.presets, {})
  assert.deepEqual(body.domains, [])
  assert.deepEqual(body.providers, [])
  await call('account/login', login, '', 403)
  await call('account/update', linked, '', 403)
  await call('account/link', linked, '', 403)
  await call('account/create', login, '', 403)
  await call('connect', { account, config }, '', 403)
  await call('oauth/start', google, '', 403)
  await call('oauth/finish', { ticket: 'ticket' }, '', 403)
  await call('account/authorize', { ticket: 'ticket', password }, '', 403)
  assert.equal(oauth.start.mock.callCount(), 0)
  assert.equal(oauth.finish.mock.callCount(), 0)
  assert.equal(resolve.mock.callCount(), 2)
  assert.equal(connect.mock.callCount(), 1)
  await call('account/login', { email: 'lin', password })
})

test('仅启用 IMAP 时采用预设登录，无需开启 OAuth 或域名邮箱', async t => {
  const { call, restart, oauth } = await fixture(t, { allowCustom: false })
  await restart({ domain: false, google: false, microsoft: false, imap: true })
  const { body } = await call('bootstrap')
  assert.equal(body.login.allowExternal, true)
  assert.equal(body.login.allowImap, true)
  assert.deepEqual(body.domains, ['external.test'])
  assert.deepEqual(body.providers, [])
  await call('oauth/start', google, '', 403)
  await call('oauth/finish', { ticket: 'grant' }, '', 403)
  await call('account/authorize', { ticket: 'enroll', password }, '', 403)
  assert.equal(oauth.finish.mock.callCount(), 0)
  const first = await call('account/link', { password, config: { email, password: config.password } })
  assert.deepEqual((await call('account/login', login)).body, first.body)
})

test('仅 Google 和 Microsoft + IMAP 之间切换时，按绑定方式限制授权和密码重登', async t => {
  const { call, restart, connect, oauth } = await fixture(t, { registration: 'mailcow' })
  const first = await call('account/link', linked)
  await restart({ domain: false, google: true, microsoft: false, imap: false })
  const { body } = await call('bootstrap')
  assert.equal(body.login.domain, null)
  assert.equal(body.login.registration, false)
  assert.equal(body.login.inviteRequired, false)
  assert.equal(body.login.allowExternal, true)
  assert.equal(body.login.allowImap, false)
  assert.equal(body.login.allowCustom, false)
  assert.deepEqual(body.login.presets, {})
  assert.deepEqual(body.domains, [])
  assert.deepEqual(body.providers, ['google'])
  await call('account/create', domainLogin, '', 403)
  await call('account/login', login, '', 403)
  await call('account/link', linked, '', 403)
  await call('account/update', linked, '', 403)
  await call('connect', { account: first.body.account, config }, '', 403)
  await call('oauth/start', { provider: 'microsoft' }, '', 403)
  assert.equal(connect.mock.callCount(), 1)
  assert.equal(oauth.start.mock.callCount(), 0)

  const { cookie } = await call('oauth/start', google)
  const { body: { enroll } } = await call('oauth/finish', { ticket: 'grant' }, cookie)
  const grant = await call('account/authorize', { ticket: enroll, password }, cookie)
  const credentials = { email: oauthProfile.email, password }
  assert.deepEqual((await call('account/login', credentials)).body, grant.body)

  await restart({ domain: false, google: false, microsoft: true, imap: true })
  const { body: mixed } = await call('bootstrap')
  assert.deepEqual(mixed.providers, ['microsoft'])
  assert.equal(mixed.login.allowImap, true)
  assert.equal(mixed.login.allowCustom, true)
  assert.deepEqual(mixed.login.presets, { 'external.test': servers })
  await call('account/login', credentials, '', 403)
  await call('oauth/start', google, '', 403)
  const microsoft = await call('oauth/start', { provider: 'microsoft' })
  // The mock returns a Google identity even on the enabled Microsoft flow.
  await call('oauth/finish', { ticket: 'google-grant' }, microsoft.cookie, 403)
  assert.equal(oauth.resume.mock.callCount(), 1)
  assert.equal(oauth.start.mock.callCount(), 2)
  assert.deepEqual((await call('account/login', login)).body, first.body)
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
      await call('account/password', {
        account: first.body.account, email, currentPassword: password, newPassword,
      }, first.cookie)
      await call('account/login', { email, password }, '', 401)
      await call('account/login', { email, password: newPassword })
      assert.equal(oauth.resume.mock.calls[2].arguments[1], 'private-rotated')
    },
  )
}
