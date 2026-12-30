import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { TOTP } from 'otpauth'
import { createPreviewServer } from '../../scripts/preview.mjs'
import { createAccounts } from '../../server/auth/accounts.mjs'
import { createOAuth } from '../../server/auth/oauth.mjs'
import { createVault } from '../../server/storage/vault.mjs'
import { address } from '../../server/mail/delivery.mjs'

const email = 'person@example.test'
const login = 'external/' + email
const password = 'private-aeris-pass'
const profile = {
  email,
  name: '林澈',
  imapHost: 'imap.example.test',
  imapPort: 993,
  smtpHost: 'smtp.example.test',
  smtpPort: 465,
}
const source = { id: 'mail-' + 'a'.repeat(32), profile, password: 'private-old-imap' }
const origin = 'https://mail.example.test'
const binding = 'private-browser'
const devices = { account: source.id, email, currentPassword: password }
const unchanged = () => {}
const clients = {
  google: { id: 'test.apps.googleusercontent.com', secret: 'private-client' },
  microsoft: { id: '11111111-2222-3333-4444-555555555555', secret: 'private-client' },
}

async function fixture(t, provider = 'google') {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-migration-'))
  const vault = createVault({ directory, masterKey: randomBytes(32).toString('base64') })
  const policy = {
    domain: null,
    allowExternal: true,
    allowImap: true,
    allowCustom: true,
    providers: ['google', 'microsoft'],
    presets: {},
  }
  const state = { email, sub: 'stable-provider-subject', refresh: true }
  const oauth = createOAuth({
    clients: { get: (name) => clients[name] },
    verify: async () => ({ email: state.email, sub: state.sub, name: '服务商姓名' }),
    fetcher: async () =>
      Response.json({
        id_token: 'private-id',
        access_token: 'private-access',
        expires_in: 3600,
        ...(state.refresh && { refresh_token: 'private-refresh' }),
      }),
  })
  const connections = []
  const accounts = createAccounts({
    policy,
    vault,
    oauth,
    address,
    open: async (profile, auth) => {
      if (state.onOpen) await state.onOpen()
      if (state.offline) throw Error('offline')
      const mailbox = { profile, auth, close: t.mock.fn(async () => {}) }
      connections.push(mailbox)
      return mailbox
    },
  })
  t.after(() => {
    accounts.close()
    oauth.close()
    vault.close()
    rmSync(directory, { recursive: true, force: true })
  })
  await vault.registerLogin(login, password, source)
  const entry = { device: 'private-session-device', email, profile: { ...profile } }
  const data = { ...devices, provider }
  const active = (id) => (id === source.id ? entry : undefined)
  async function start(extra = {}, proof) {
    return accounts.startMigration(entry, { ...data, ...extra }, unchanged, origin, 443, binding, proof)
  }
  function callback({ url }) {
    const params = new URL(url).searchParams
    const redirect = new URL(params.get('redirect_uri'))
    redirect.searchParams.set('state', params.get('state'))
    redirect.searchParams.set('code', 'private-auth-code')
    return oauth.callback(redirect, provider).split('=')[1]
  }
  const normal = () =>
    callback(
      oauth.start(
        { provider, expected: email, migration: { account: source.id, email, provider, device: entry.device } },
        origin,
        443,
        binding,
      ),
    )
  function finish(ticket, current = active, cookie = binding, defer) {
    return accounts.authenticate('oauth/finish', { ticket }, cookie, undefined, unchanged, current, defer)
  }
  return { vault, entry, accounts, state, connections, policy, start, callback, normal, finish }
}

for (const provider of ['google', 'microsoft']) {
  test(provider + ' 迁移保留原账号、密码、草稿及显示名，并将后续授权绑定到官方主体', async (t) => {
    const { vault, accounts, state, start, callback, finish, normal } = await fixture(t, provider)
    accounts.identity(email, { name: '站内昵称', recovery: { digest: 'private-recovery' } })
    const snapshot = { drafts: [{ subject: '草稿' }], contacts: [{ name: '联系人' }] }
    vault.save(source.id, 0, snapshot)
    const redirect = await start()
    assert.equal(new URL(redirect.url).searchParams.get('login_hint'), email)
    assert.doesNotMatch(redirect.url, /private-|device=|migration=|refreshToken/)
    const ticket = callback(redirect)
    const grant = await finish(ticket, undefined, binding, () => assert.fail('已在站内验证'))
    assert.equal(grant.migrated, true)
    assert.equal(grant.updated, true)
    assert.equal(grant.id, source.id)
    assert.equal(grant.profile.name, '站内昵称')
    assert.equal(grant.profile.provider, provider)
    assert.equal(grant.mail.auth.password, undefined)
    assert.equal(await grant.mail.auth.getAccessToken(), 'private-access')
    assert.deepEqual(vault.read(source.id), { version: 1, data: snapshot })
    assert.equal(accounts.identity(email).recovery.digest, 'private-recovery')
    const saved = await vault.loginWithPassword(login, password)
    assert.equal(saved.id, source.id)
    assert.notEqual(saved.oauthId, source.id)
    assert.equal(saved.password, undefined)
    assert.equal(saved.refreshToken, 'private-refresh')
    assert.equal((await finish(normal())).id, source.id)
    const again = await accounts.authenticate('account/login', { email, password }, '', undefined, unchanged)
    assert.equal(again.id, source.id)
    assert.equal(again.profile.provider, provider)
    assert.equal(await again.mail.auth.getAccessToken(), 'private-access')
    await assert.rejects(finish(ticket), { code: 'OAUTH' })
    await assert.rejects(start(), { code: 'CONFLICT' })
    state.sub = 'different-provider-subject'
    await assert.rejects(finish(normal()), { code: 'ACCOUNT_EXISTS' })
    assert.deepEqual(await vault.loginWithPassword(login, password), saved)
  })
}

test('普通授权不能覆盖 IMAP。切换验证原密码、策略、来源设备和正确的邮箱', async (t) => {
  const { vault, entry, state, start, callback, finish, normal, policy } = await fixture(t)
  await assert.rejects(finish(normal()), { code: 'ACCOUNT_EXISTS' })
  const proof = t.mock.fn(() => {
    throw Error('no second factor')
  })
  await assert.rejects(start({ currentPassword: 'private-wrong' }, proof), { code: 'CURRENT_PASSWORD' })
  assert.equal(proof.mock.callCount(), 0)
  await assert.rejects(start({}, proof), /no second factor/)
  assert.equal(proof.mock.callCount(), 1)
  await assert.rejects(start({ provider: undefined }), { code: 'DISABLED' })
  await assert.rejects(start({ account: 'different-id' }), { code: 'CONFLICT' })
  await assert.rejects(start({ email: 'different@example.test' }), { code: 'DISABLED' })
  policy.providers.pop()
  await assert.rejects(start({ provider: 'microsoft' }), { code: 'DISABLED' })
  const ticket = callback(await start())
  await assert.rejects(finish(ticket, undefined, 'other-browser'), { code: 'OAUTH' })
  await assert.rejects(
    finish(ticket, () => ({ ...entry, device: 'replacement' })),
    { code: 'OAUTH' },
  )
  await assert.rejects(
    finish(callback(await start()), () => undefined),
    { code: 'OAUTH' },
  )
  state.email = 'different@example.test'
  await assert.rejects(finish(callback(await start())), { code: 'OAUTH' })
  state.email = email
  state.refresh = false
  await assert.rejects(finish(callback(await start())), { code: 'OAUTH' })
  assert.deepEqual(await vault.loginWithPassword(login, password), source)
})

test('上游失败、登录中会话失效、双重验证变更、凭据更新都保留有效的原连接', async (t) => {
  const { vault, entry, accounts, state, start, callback, finish, connections } = await fixture(t)
  state.offline = true
  await assert.rejects(finish(callback(await start())), /offline/)
  state.offline = false
  state.onOpen = () => {
    entry.closing = true
  }
  await assert.rejects(finish(callback(await start())), { code: 'OAUTH' })
  assert.equal(connections.at(-1).close.mock.callCount(), 1)
  assert.deepEqual(await vault.loginWithPassword(login, password), source)
  delete state.onOpen
  entry.closing = false
  const changed = callback(await start())
  accounts.identity(email, { factor: { secret: 'first-setup' } })
  await assert.rejects(finish(changed), { code: 'OAUTH' })
  const beforeRotation = callback(await start())
  entry.factorEpoch = 1
  await assert.rejects(finish(beforeRotation), { code: 'OAUTH' })
  const ticket = callback(await start())
  const next = { ...source, password: 'private-repaired' }
  await vault.replaceLogin(login, password, next)
  await assert.rejects(finish(ticket), { code: 'CONFLICT' })
  assert.equal(connections.at(-1).close.mock.callCount(), 1)
  assert.deepEqual(await vault.loginWithPassword(login, password), next)
})

test('验证后才执行授权和 IMAP 修复，等待期间原凭据未变且不打开连接', async (t) => {
  const { accounts, vault, entry, finish, normal, connections } = await fixture(t)
  let continuation
  const defer = (address, resume) => {
    assert.equal(address, email)
    continuation = resume
    return { challenge: 'challenge', email }
  }
  await accounts.verifyOwner(entry, devices, unchanged)
  await assert.rejects(accounts.verifyOwner(entry, { ...devices, currentPassword: 'wrong' }, unchanged), {
    code: 'CURRENT_PASSWORD',
  })
  const challenge = { challenge: 'challenge', email }
  assert.deepEqual(await finish(normal(), undefined, binding, defer), challenge)
  assert.equal(connections.length, 0)
  await assert.rejects(continuation(), { code: 'ACCOUNT_EXISTS' })
  const config = { ...profile, password: 'private-updated' }
  accounts.identity(email, { factor: { secret: 'first-setup' } })
  const previous = connections.length
  assert.deepEqual(
    await accounts.authenticate('account/update', { config, password }, '', undefined, unchanged, undefined, defer),
    challenge,
  )
  assert.equal(connections.length, previous)
  assert.deepEqual(await vault.loginWithPassword(login, password), source)
  assert.equal((await continuation()).id, source.id)
  assert.equal((await vault.loginWithPassword(login, password)).password, config.password)
})

async function preview(t) {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-migration-http-'))
  const server = await createPreviewServer(directory, 'google,microsoft,imap')
  t.after(async () => {
    if (server.listening) await new Promise((done) => server.close(done))
    await setImmediate()
    rmSync(directory, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  function browser() {
    const cookies = new Map()
    async function post(op, data = {}, status = 200) {
      const response = await fetch(origin + '/api/mail/' + op, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Origin: origin,
          'X-Aeris': '1',
          'Content-Type': 'application/json',
          Cookie: [...cookies].map(([name, value]) => name + '=' + value).join('; '),
        },
        body: JSON.stringify(data),
      })
      for (const header of response.headers.getSetCookie()) {
        const [name, value] = header.split(';')[0].split('=')
        if (value) cookies.set(name, value)
        else cookies.delete(name)
      }
      const text = await response.text()
      assert.doesNotMatch(text, /private-|accessToken|refreshToken|oauthId|migrationVersion/)
      const body = JSON.parse(text)
      assert.equal(response.status, status, op + ' ' + (body.code ?? ''))
      return body
    }
    async function authorize({ url }, status = 200) {
      assert.equal(new URL(url).origin, origin)
      const response = await fetch(url, { redirect: 'manual' })
      assert.equal(response.status, 303)
      const location = new URL(response.headers.get('location'), origin)
      assert.equal(location.origin, origin)
      assert.match(location.hash, /^#aeris-oauth=/)
      return post('oauth/finish', { ticket: location.hash.split('=')[1] }, status)
    }
    return { post, authorize }
  }
  return browser
}

test('同一浏览器重新登录或选择其他邮箱后，未完成的迁移不能覆盖原连接', async (t) => {
  const browser = await preview(t)
  const { post, authorize } = browser()
  const email = 'aeris.preview@gmail.com'
  const config = { email, name: '小林', password: 'DEMO-IMAP' }
  const linked = await post('account/link', { config, password })
  const owner = { account: linked.account, email, currentPassword: password }
  const wrong = await post('account/migrate', { ...owner, provider: 'microsoft' })
  assert.equal((await authorize(wrong, 400)).code, 'OAUTH')
  const stale = await post('account/migrate', { ...owner, provider: 'google' })
  assert.deepEqual(await post('account/login', { email, password }), linked)
  assert.equal((await authorize(stale, 401)).code, 'OAUTH')
  assert.deepEqual((await post('bootstrap')).accounts, [linked])
  assert.deepEqual(await browser().post('account/login', { email, password }), linked)
})

for (const provider of ['google', 'microsoft']) {
  test(provider + ' 经 HTTP 在同一会话完成迁移、退出其他设备、重新授权和密码登录', async (t) => {
    const browser = await preview(t)
    const current = browser(),
      other = browser()
    const suffix = provider === 'google' ? 'gmail.com' : 'outlook.com'
    const email = 'aeris.preview@' + suffix
    const { login } = await current.post('bootstrap')
    const config = { email, name: '小林', password: 'DEMO-IMAP', ...login.presets[suffix] }
    const { account } = await current.post('account/link', { config, password })
    const mailbox = { account, email }
    const owner = { ...mailbox, currentPassword: password }
    const request = { ...owner, provider }
    let codes
    if (provider === 'microsoft') {
      const { setup, secret } = await current.post('account/factor-begin', owner)
      const verified = await current.post('account/factor-confirm', {
        ...mailbox,
        setup,
        code: new TOTP({ secret }).generate(),
      })
      codes = verified.codes
      const missingProof = await current.post('account/migrate', request, 400)
      assert.equal(missingProof.code, 'FACTOR_INVALID')
      const wrongPassword = await current.post(
        'account/migrate',
        {
          ...request,
          currentPassword: 'wrong',
          code: codes[0],
        },
        401,
      )
      assert.equal(wrongPassword.code, 'CURRENT_PASSWORD')
    }
    async function verify(browser, result, index) {
      if (!codes) return result
      assert.ok(result.challenge)
      assert.equal(result.account, undefined)
      assert.equal(result.email, email)
      return browser.post('account/verify', { challenge: result.challenge, code: codes[index] })
    }
    const second = await verify(other, await other.post('account/login', { email, password }), 1)
    assert.equal(second.account, account)
    const redirect = await current.post('account/migrate', { ...request, code: codes?.[0] })
    const changed = await current.authorize(redirect)
    assert.equal(changed.account, account)
    assert.equal(changed.profile.provider, provider)
    assert.equal(changed.profile.name, config.name)
    assert.equal(changed.profile.email, email)
    assert.deepEqual((await current.post('bootstrap')).accounts, [changed])
    assert.deepEqual(await other.post('status', mailbox), { connected: false })
    const { devices, alerts } = await current.post('account/devices', mailbox)
    assert.equal(devices.length, 1)
    assert.ok(alerts.some((alert) => alert.kind === 'migration'))
    assert.ok(!alerts.some((alert) => alert.kind === 'device'))
    const fresh = browser()
    const again = await fresh.authorize(await fresh.post('oauth/start', { provider }))
    assert.deepEqual(await verify(fresh, again, 2), changed)
    const restored = await other.post('account/login', { email, password })
    assert.deepEqual(await verify(other, restored, 3), changed)
  })
}
