import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createMailApi } from '../../server/api/router.mjs'
import { parseConfig } from '../../server/config/site.mjs'
import { serveApp } from '../../server/start.mjs'
import { createVault } from '../../server/storage/vault.mjs'

export const email = 'luna@example.test'
export const password = 'private-fixture-password'
const agent = 'Mozilla/5.0 (Mac OS X; private-browser-string) Chrome/128.0'
export const config = {
  login: { domain: true, google: false, microsoft: false, imap: true },
  external: { allowCustom: true },
  domain: {
    name: 'example.test', registration: 'mailcow', passwordRecovery: 'disabled',
    imap: { host: 'imap.example.test', port: 993 }, smtp: { host: 'smtp.example.test', port: 465 },
    mailcow: { origin: 'https://mailcow.example.test', apiKey: 'private-provision' },
  },
}

// A real loopback API and disposable database. Provisioning, DNS and both
// mail protocols are injected so that none of these tests can send mail.
export async function fixture(t, rateLimits) {
  const policy = parseConfig({ ...config, rateLimits }, {})
  const directory = mkdtempSync(join(tmpdir(), 'aeris-activity-'))
  const vault = createVault({ directory, masterKey: randomBytes(32).toString('base64') })
  const hosted = { policy, vault, providers: policy.providers }
  const provision = t.mock.fn(async () => {})
  const send = t.mock.fn(async () => ({ internetId: '<sent@example.test>', rejected: [] }))
  const quota = t.mock.fn(async () => ({ usedBytes: 53248, limitBytes: 1048576 }))
  const connections = []
  const connect = t.mock.fn(async credentials => {
    if (credentials.email.endsWith('@example.test') && credentials.password !== password) throw Object.assign(Error('private-upstream'), { code: 'AUTH' })
    const mail = { quota, send, close: t.mock.fn(async () => {}) }
    connections.push(mail)
    return mail
  })
  const resolve = async () => [{ address: '1.1.1.1', family: 4 }]
  const server = serveApp(createMailApi({ hosted, resolve, connect, provision }), hosted)
  t.after(async () => {
    await new Promise(done => server.close(done))
    await setImmediate()
    rmSync(directory, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  async function post(op, data, cookie = '', expected = 200) {
    const res = await fetch(origin + '/api/mail/' + op, {
      method: 'POST', redirect: 'error',
      headers: { Origin: origin, 'X-Aeris': '1', 'User-Agent': agent, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(data),
    })
    const text = await res.text()
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.doesNotMatch(text, /private-|accessToken|refreshToken|browsers|verificationSecret/)
    assert.equal(res.status, expected, op + ' ' + text)
    const body = JSON.parse(text)
    if (expected === 429) {
      assert.equal(body.code, 'RATE_LIMIT')
      const seconds = Number(res.headers.get('retry-after'))
      assert.ok(seconds > 0 && seconds <= 60)
    }
    const cookies = res.headers.getSetCookie()
    const pair = prefix => cookies.find(value => value.startsWith(prefix + server.address().port + '='))?.split(';')[0]
    return { body, cookies, session: pair('aeris_'), proof: pair('aeris_factor_') }
  }
  async function login(address = email, cookies) {
    const result = await post('account/login', { email: address, password }, cookies)
    return { ...result, user: { account: result.body.account, email: address } }
  }
  return { post, login, quota, send, provision, connect, connections, identityData: vault.identityData }
}
