import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { createSetupServer } from '../../server/setup.mjs'
import { freshSite, installSite, runtimeSettings, validateSite } from '../../server/config/setup-store.mjs'
import { createRuntime } from '../../server/config/runtime.mjs'
import { serveApp } from '../../server/start.mjs'

const base = {
  origin: '', data: 'data', admin: true,
  config: { login: { domain: false, google: false, microsoft: false, imap: true }, external: { allowCustom: true } },
}

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'aeris-setup-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'installation')
  const web = join(root, 'web')
  mkdirSync(web)
  writeFileSync(join(web, 'index.html'), '<main>Setup</main>')
  return { path, env: { AERIS_INSTALL_DIR: path }, assets: pathToFileURL(web + '/') }
}

async function listen(t, server) {
  t.after(() => {
    if (server.listening) {
      server.close()
      server.closeAllConnections()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}

async function fixture(t, now) {
  const site = temporary(t)
  const { server, key } = createSetupServer({ ...site, now })
  const origin = await listen(t, server)
  const post = (endpoint, token, body = {}, headers = {}) => fetch(origin + '/api/setup/' + endpoint, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: origin, 'X-Aeris-Setup': token, ...headers },
  })
  return { ...site, origin, post, key, server }
}

test('wizard requires a loopback one-time code, exact origin and a distinct session before writing anything', async t => {
  const { post, origin, key, server, env, path, assets } = await fixture(t)
  const page = await fetch(origin + '/setup')
  assert.equal(await page.text(), '<main>Setup</main>')
  assert.equal(page.headers.get('x-frame-options'), 'DENY')
  assert.equal((await fetch(origin + '/api/setup/unlock')).status, 404)
  assert.equal((await fetch(origin + '/admin')).status, 404)
  for (const headers of [{ Origin: 'https://other.test' }, { Forwarded: 'for=127.0.0.1' },
    { 'X-Forwarded-Proto': 'https' }, { 'Content-Type': 'text/plain' }]) {
    assert.equal((await post('unlock', key, {}, headers)).status, 403)
  }
  assert.equal((await post('unlock', 'bad')).status, 403)
  assert.equal((await post('install', key, base)).status, 403)
  const auth = await post('unlock', key)
  assert.equal(auth.headers.get('cache-control'), 'no-store')
  const { adminKey, session, presets } = await auth.json()
  assert.ok(presets['qq.com'])
  assert.match(adminKey, /^[a-f0-9]{64}$/)
  assert.notEqual(session, key)
  assert.equal((await post('unlock', key)).status, 410)
  assert.equal((await post('install', key, base)).status, 403)
  const bad = await post('check', session, { ...base, config: { ...base.config, unexpected: 'sensitive' } })
  assert.equal(bad.status, 400)
  assert.deepEqual(await bad.json(), { code: 'CONFIG' })
  assert.equal((await post('install', session, { ...base, data: '..' })).status, 400)
  assert.equal((await post('check', session, 'a'.repeat(66_000))).status, 400)
  assert.deepEqual(await (await post('check', session, base)).json(), { valid: true })
  assert.ok(!existsSync(path))
  const installed = await post('install', session, base)
  assert.equal(installed.status, 201)
  assert.deepEqual(await installed.json(), { installed: true })
  assert.equal(server.listening, false)
  for (const file of ['instance.json', 'aeris.config.json', 'data/aeris.sqlite', 'data', '']) {
    if (process.platform !== 'win32') assert.equal(statSync(join(path, file)).mode & 0o077, 0)
  }
  const settings = runtimeSettings(env)
  assert.equal(settings.env.AERIS_ADMIN_KEY, adminKey)
  assert.equal(Buffer.from(settings.env.AERIS_MASTER_KEY, 'base64').length, 32)
  assert.notEqual(settings.env.AERIS_MASTER_KEY, Buffer.from(adminKey, 'hex').toString('base64'))
  const runtime = createRuntime(settings.env, settings.policy)
  assert.ok(runtime.vault.healthy())
  assert.equal(runtime.adminKey, adminKey)
  assert.equal(runtime.policy.allowCustom, true)
  runtime.vault.close()
  const regular = await listen(t, serveApp(Object.assign((req, res, next) => next(), { close() {} }), undefined, assets))
  assert.equal((await fetch(regular + '/setup')).status, 404)
  assert.equal((await fetch(regular + '/api/setup/install', { method: 'POST' })).status, 404)
})

test('expiry and limited attempts apply before setup creates files', async t => {
  let now = 0
  const { post, key, path } = await fixture(t, () => now)
  const { session } = await (await post('unlock', key)).json()
  now += 30 * 60_000
  assert.equal((await post('install', session, base)).status, 410)
  assert.ok(!existsSync(path))
  const other = await fixture(t)
  for (let i = 0; i < 8; i++) assert.equal((await other.post('unlock', 'bad')).status, 403)
  assert.equal((await other.post('unlock', other.key)).status, 410)
})

test('setup refuses existing sites, conflicting configuration and database recreation', async t => {
  const { env, path, key, post } = await fixture(t)
  assert.throws(() => freshSite({ AERIS_INSTALL_DIR: 'relative' }))
  assert.throws(() => freshSite({ AERIS_INSTALL_DIR: resolve('dist/setup') }))
  const mixed = { ...env, AERIS_MASTER_KEY: 'abc' }
  assert.throws(() => freshSite(mixed))
  assert.throws(() => runtimeSettings(mixed))
  const { session } = await (await post('unlock', key)).json()
  installSite(path, { ...base, admin: false })
  const file = join(path, 'instance.json')
  const before = readFileSync(file)
  assert.equal((await post('install', session, base)).status, 409)
  assert.throws(() => freshSite(env))
  assert.throws(() => installSite(path, { ...base, admin: false }), /EXISTS/)
  assert.deepEqual(readFileSync(file), before)
  assert.equal(runtimeSettings(env).env.AERIS_ADMIN_KEY, undefined)
  assert.equal(runtimeSettings({ ...env, AERIS_GOOGLE_CLIENT_ID: '' }).env.AERIS_ADMIN_KEY, undefined)
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644)
    assert.throws(() => runtimeSettings(env))
    chmodSync(file, 0o600)
  }
  rmSync(join(path, 'data', 'aeris.sqlite'))
  assert.throws(() => runtimeSettings(env))
  assert.ok(!existsSync(join(path, 'data', 'aeris.sqlite')))
  const db = join(path, 'data', 'aeris.sqlite')
  writeFileSync(db, '', { mode: 0o600 })
  assert.throws(() => runtimeSettings(env))
  assert.equal(statSync(db).size, 0)
  const empty = new DatabaseSync(db)
  empty.exec('PRAGMA user_version=1')
  empty.close()
  assert.throws(() => runtimeSettings(env))
  const manual = { AERIS_CONFIG_FILE: join(path, 'aeris.config.json') }
  assert.equal(runtimeSettings(manual).policy.allowCustom, true)
})

test('hosted setup validates all providers, mailcow invitation and HTTPS without live mail requests', t => {
  const { path, env } = temporary(t)
  const form = {
    ...base, origin: 'https://aeris.example.com', admin: false,
    config: {
      ...base.config, login: { google: true, microsoft: true, domain: true, imap: true },
      domain: {
        name: 'example.com', registration: 'mailcow', imap: { host: 'imap.example.com', port: 993 },
        smtp: { host: 'smtp.example.com', port: 465 }, mailcow: { origin: 'https://mail.example.com', apiKey: 'test' },
      },
      oauth: {
        google: { clientId: 'test.apps.googleusercontent.com', clientSecret: 'test-google' },
        microsoft: { clientId: '10000000-0000-0000-0000-000000000001', clientSecret: 'test-microsoft' },
      },
    },
  }
  assert.throws(() => validateSite(form), /INVITE/)
  form.config.domain.mailcow.inviteCode = 'only-test'
  for (const patch of [{ data: '/etc' }, { data: '../site' }, { origin: 'http://user.test' },
    { origin: 'https://mail.example.com/path' }, { origin: 'https://user@mail.example.com' }]) {
    assert.throws(() => validateSite({ ...form, ...patch }), /SITE/)
  }
  assert.throws(() => validateSite({ ...form, config: { ...form.config, oauth: {} } }), /GOOGLE/)
  installSite(path, form)
  const settings = runtimeSettings(env)
  const runtime = createRuntime(settings.env, settings.policy)
  try {
    assert.equal(runtime.origin, form.origin)
    assert.deepEqual(runtime.providers, ['google', 'microsoft'])
    assert.equal(runtime.policy.domain.mailcow.inviteCode, 'only-test')
    assert.equal(runtime.policy.domain.smtpPort, 465)
    assert.ok(runtime.policy.allowImap)
  } finally { runtime.vault.close() }
})
