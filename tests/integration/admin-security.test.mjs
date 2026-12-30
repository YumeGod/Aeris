import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { URI } from 'otpauth'
import { createMailApi } from '../../server/api/router.mjs'
import { parseConfig } from '../../server/config/site.mjs'
import { serveApp } from '../../server/start.mjs'
import { createVault } from '../../server/storage/vault.mjs'

async function fixture(t) {
  let now = 1_234_567_890_000
  t.mock.method(Date, 'now', () => now)
  const root = mkdtempSync(join(tmpdir(), 'aeris-admin-security-'))
  const database = { directory: join(root, 'vault'), masterKey: randomBytes(32).toString('base64') }
  const policy = parseConfig({
    login: { domain: false, imap: true, google: false, microsoft: false },
    external: { allowCustom: true },
  }, {})
  let server, base, key, vault
  async function stop() {
    if (server?.listening) await new Promise(done => server.close(done))
    await setImmediate()
  }
  async function restart() {
    await stop()
    vault = createVault(database)
    key = randomBytes(32).toString('hex')
    const hosted = { vault, policy, providers: [], adminKey: key }
    server = serveApp(createMailApi({ hosted }), hosted)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = 'http://127.0.0.1:' + server.address().port
  }
  t.after(async () => {
    await stop()
    rmSync(root, { recursive: true, force: true })
  })
  await restart()
  async function post(op, data = {}, cookie = '', expected = 200) {
    const response = await fetch(base + '/api/admin/' + op, {
      method: 'POST', body: JSON.stringify(data),
      headers: { Origin: base, 'Content-Type': 'application/json', 'X-Aeris': '1', Cookie: cookie },
    })
    const text = await response.text()
    assert.ok([expected].flat().includes(response.status), op + ' status ' + response.status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.ok(!text.includes(key))
    const header = response.headers.get('set-cookie')
    return { body: JSON.parse(text), status: response.status, cookie: header?.split(';')[0], header }
  }
  const login = () => post('login', { key })
  const active = async cookie => (await post('session', {}, cookie)).body.authenticated
  const status = async cookie => (await post('factor-status', {}, cookie)).body
  const begin = async cookie => (await post('factor-begin', { currentPassword: key }, cookie)).body
  async function enable(cookie) {
    const { uri, setup } = await begin(cookie)
    const code = URI.parse(uri).generate()
    return (await post('factor-confirm', { setup, code }, cookie)).body.codes
  }
  return {
    get key() { return key }, get vault() { return vault },
    restart, post, login, active, status, begin, enable, advance(ms) { now += ms },
  }
}

test('站长双重验证只对已登录站长开放，重新核对管理密钥，并绑定设置会话', async t => {
  const { post, login, active, begin, status } = await fixture(t)
  await post('factor-status', {}, '', 401)
  const first = (await login()).cookie
  const other = (await login()).cookie
  assert.deepEqual(await status(first), { enabled: false, remaining: 0 })
  await post('factor-begin', { currentPassword: 'wrong' }, first, 400)
  const { uri, setup, secret } = await begin(first)
  const proof = { setup, code: URI.parse(uri).generate() }
  await post('factor-confirm', proof, other, 400)
  await post('factor-confirm', { ...proof, code: 'invalid' }, first, 400)
  assert.equal((await status(first)).enabled, false)
  const { codes } = (await post('factor-confirm', proof, first)).body
  assert.equal(codes.length, 10)
  assert.deepEqual(await status(first), { enabled: true, remaining: 10 })
  assert.ok(!await active(other))
  assert.deepEqual((await post('session')).body, { enabled: true, authenticated: false })
  const audit = JSON.stringify((await post('events', {}, first)).body)
  assert.match(audit, /启用站长双重验证/)
  for (const value of [uri, setup, secret, ...codes]) assert.ok(!audit.includes(value))
})

test('站长第二步绑定浏览器，验证前无法进入，动态码及挑战不可重放', async t => {
  const { post, login, active, advance, vault } = await fixture(t)
  // RFC 6238 Appendix B, SHA-1, 1234567890 seconds.
  vault.identityData('admin/security/v1', { factor: {
    secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', backups: [], counter: 0,
  } })
  const first = await login()
  assert.equal(first.body.authenticated, false)
  assert.match(first.header, /HttpOnly; SameSite=Strict;.*Max-Age=180/)
  assert.ok(!await active(first.cookie))
  await post('overview', {}, first.cookie, 401)
  await post('factor-status', {}, first.cookie, 401)
  const proof = { challenge: first.body.challenge, code: '005924' }
  await post('login', proof, '', 401)
  const second = await login()
  await post('login', proof, second.cookie, 401)
  const granted = await post('login', proof, first.cookie)
  assert.ok(granted.cookie !== first.cookie)
  assert.ok(await active(granted.cookie))
  assert.ok(!await active(first.cookie))
  await post('login', { challenge: second.body.challenge, code: proof.code }, second.cookie, 400)
  advance(60_000)
  await post('login', proof, first.cookie, 401)
  advance(120_000)
  const result = await post('login', { challenge: second.body.challenge, code: proof.code }, second.cookie, 401)
  assert.equal(result.body.code, 'CHALLENGE_EXPIRED')
})

test('站长更换管理密钥后仍须第二步验证，备用码并发使用仅成功一次', async t => {
  const api = await fixture(t)
  const { post, login, enable, status, restart } = api
  const codes = await enable((await login()).cookie)
  const oldKey = api.key
  await restart()
  await post('login', { key: oldKey }, '', 401)
  const attempts = [await login(), await login()]
  const results = await Promise.all(attempts.map(({ cookie, body }) =>
    post('login', { challenge: body.challenge, code: codes[0] }, cookie, [200, 400])))
  assert.deepEqual(results.map(item => item.status).sort(), [200, 400])
  const authorized = results.find(item => item.status === 200).cookie
  assert.deepEqual(await status(authorized), { enabled: true, remaining: 9 })
})

test('连续五次输入错误或退出后，站长必须重新验证管理密钥', async t => {
  const { post, login, enable, advance, status } = await fixture(t)
  const owner = (await login()).cookie
  const [code] = await enable(owner)
  advance(60_000)
  const first = await login()
  const attempt = { challenge: first.body.challenge, code: 'invalid' }
  for (let i = 0; i < 4; i++) await post('login', attempt, first.cookie, 400)
  const last = await post('login', attempt, first.cookie, 401)
  assert.equal(last.body.code, 'CHALLENGE_EXPIRED')
  advance(60_000)
  await post('login', { ...attempt, code }, first.cookie, 401)
  const next = await login()
  await post('logout', {}, next.cookie)
  await post('login', { challenge: next.body.challenge, code }, next.cookie, 401)
  assert.equal((await status(owner)).remaining, 10)
})

test('换发和关闭须同时核对站长凭据及验证码，撤销其他站长会话和未完成验证', async t => {
  const { post, login, active, enable, key, advance } = await fixture(t)
  const owner = (await login()).cookie
  const codes = await enable(owner)
  const second = await login()
  const next = await post('login', { challenge: second.body.challenge, code: codes[0] }, second.cookie)
  const partial = await login()
  await post('factor-rotate', { currentPassword: 'wrong', code: codes[1] }, owner, 400)
  await post('factor-disable', { currentPassword: key, code: 'wrong' }, owner, 400)
  assert.ok(await active(next.cookie))
  const rotated = await post('factor-rotate', { currentPassword: key, code: codes[1] }, owner)
  assert.ok(!await active(next.cookie))
  assert.ok(await active(owner))
  advance(60_000)
  const code = rotated.body.codes[0]
  await post('login', { challenge: partial.body.challenge, code }, partial.cookie, 401)
  await post('factor-disable', { currentPassword: key, code: codes[2] }, owner, 400)
  const fresh = await login()
  const current = await post('login', { challenge: fresh.body.challenge, code }, fresh.cookie)
  await post('factor-disable', { currentPassword: key, code: rotated.body.codes[1] }, owner)
  assert.ok(!await active(current.cookie))
  assert.ok((await login()).body.authenticated)
})
