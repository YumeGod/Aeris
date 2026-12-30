import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createMailApi } from '../../server/api/router.mjs'
import { createRuntime } from '../../server/config/runtime.mjs'
import { serveApp } from '../../server/start.mjs'

const domain = 'aeris.example.test'
const email = 'sample@' + domain
const password = 'private-sample-password'
const mailLogin = { email, password }

function environment(t) {
  const root = mkdtempSync(join(tmpdir(), 'aeris-admin-core-'))
  const env = {
    AERIS_CONFIG_FILE: join(root, 'aeris.json'),
    AERIS_DATA_DIR: join(root, 'data'),
    AERIS_MASTER_KEY: randomBytes(32).toString('base64'),
    AERIS_ADMIN_KEY: randomBytes(32).toString('hex'),
    AERIS_BACKUP_AT: '2021-01-01T12:30:00Z',
  }
  writeFileSync(env.AERIS_CONFIG_FILE, JSON.stringify({
    login: { domain: true, google: true, microsoft: false, imap: true },
    domain: {
      name: domain, registration: 'closed', passwordRecovery: 'disabled',
      imap: { host: 'imap.' + domain, port: 993 },
      smtp: { host: 'smtp.' + domain, port: 465 },
    },
    external: { allowCustom: true, presets: {} },
    oauth: { google: { clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'private-oauth-secret' } },
  }))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return env
}

async function fixture(t, { secure = false, disabled = false, connect, oauth } = {}) {
  const env = environment(t)
  if (secure) env.AERIS_PUBLIC_ORIGIN = 'https://web.' + domain
  if (disabled) delete env.AERIS_ADMIN_KEY
  const boxes = []
  let server, hosted
  async function stop() {
    if (!server?.listening) return
    await new Promise(done => server.close(done))
  }
  async function restart() {
    await stop()
    hosted = createRuntime(env)
    const api = createMailApi({
      hosted, oauth,
      resolve: async () => [{ address: '1.1.1.1', family: 4 }],
      connect: connect ?? (async config => {
        if (config.password === 'wrong') throw Object.assign(Error('private-upstream'), { code: 'AUTH' })
        const box = { close: t.mock.fn(async () => {}) }
        boxes.push(box)
        return box
      }),
    })
    server = serveApp(api, hosted)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  await restart()
  t.after(stop)
  async function call(path, data = {}, cookie = '', expected = 200, headers = {}) {
    const port = server.address().port
    const origin = env.AERIS_PUBLIC_ORIGIN ?? 'http://127.0.0.1:' + port
    const req = request({
      hostname: '127.0.0.1', port, method: 'POST', agent: false, path: '/api/' + path,
      headers: { Host: new URL(origin).host, Origin: origin, 'X-Aeris': '1', 'Content-Type': 'application/json',
        Cookie: cookie.split(';')[0], ...(secure && { 'X-Forwarded-Proto': 'https', 'X-Real-IP': '192.0.2.50' }), ...headers },
    })
    req.end(JSON.stringify(data))
    const [res] = await once(req, 'response')
    let text = ''
    for await (const part of res.setEncoding('utf8')) text += part
    assert.equal(res.statusCode, expected, path + ' ' + text)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.doesNotMatch(text, /private-|refreshToken|apiKey|clientSecret|accessToken|fixture\.apps|adminKey/)
    assert.ok(!text.includes(env.AERIS_MASTER_KEY))
    if (env.AERIS_ADMIN_KEY) assert.ok(!text.includes(env.AERIS_ADMIN_KEY))
    return { body: JSON.parse(text), cookie: res.headers['set-cookie']?.[0] }
  }
  const login = async () => (await call('admin/login', { key: env.AERIS_ADMIN_KEY })).cookie
  return { call, login, restart, boxes, env, get vault() { return hosted.vault } }
}

test('管理密钥默认关闭，拒绝错误格式、复用主密钥和无效的备份标记', async t => {
  const { call, env } = await fixture(t, { disabled: true })
  assert.deepEqual((await call('admin/session')).body, { enabled: false, authenticated: false })
  await call('admin/login', { key: 'fake' }, '', 403)
  await call('admin/users', {}, '', 403)
  assert.throws(() => createRuntime({ ...env, AERIS_ADMIN_KEY: 'password' }), /AERIS_ADMIN_KEY/)
  assert.throws(() => createRuntime({ ...env, AERIS_ADMIN_KEY: Buffer.from(env.AERIS_MASTER_KEY, 'base64').toString('hex') }),
    /AERIS_ADMIN_KEY/)
  assert.throws(() => createRuntime({ ...env, AERIS_BACKUP_AT: 'invalid' }), /AERIS_BACKUP_AT/)
  assert.throws(() => createRuntime({ ...env, AERIS_BACKUP_AT: '2020-02-30T12:30:00Z' }), /AERIS_BACKUP_AT/)
  const adminKey = randomBytes(32).toString('hex')
  assert.throws(() => createRuntime({ ...env, AERIS_ADMIN_KEY: adminKey, AERIS_GOOGLE_CLIENT_SECRET: adminKey }),
    /AERIS_ADMIN_KEY/)
})

test('管理会话与邮箱独立，严格拒绝跨站请求，轮换与退出后失效', async t => {
  const { call, login, env } = await fixture(t, { secure: true })
  const mail = await call('mail/account/login', mailLogin)
  assert.deepEqual((await call('admin/session', {}, mail.cookie)).body, { enabled: true, authenticated: false })
  await call('admin/overview', {}, mail.cookie, 401)
  await call('admin/login', { key: env.AERIS_ADMIN_KEY }, '', 403, { Origin: 'https://other.example.test' })
  await call('admin/login', { key: env.AERIS_ADMIN_KEY }, '', 403, { 'X-Aeris': '0' })
  await call('admin/login', { key: env.AERIS_ADMIN_KEY }, '', 403, { 'Content-Type': 'text/plain' })
  await call('admin/login', { key: password }, '', 401)
  await call('admin/login', { key: env.AERIS_ADMIN_KEY, role: 'admin' }, '', 401)
  const admin = await login()
  assert.match(admin, /^__Host-aeris-admin=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/; Secure$/)
  assert.equal((await call('mail/bootstrap', {}, admin)).body.accounts.length, 0)
  const rotated = (await call('admin/login', { key: env.AERIS_ADMIN_KEY }, admin)).cookie
  assert.notEqual(admin, rotated)
  await call('admin/config', {}, admin, 401)
  assert.equal((await call('admin/config', {}, rotated)).body.google, true)
  await call('admin/config', { debug: true }, rotated, 400)
  await call('admin/unknown', {}, rotated, 404)
  await call('admin/logout', {}, rotated)
  await call('admin/users', {}, rotated, 401)
  assert.equal((await call('mail/bootstrap', {}, mail.cookie)).body.accounts.length, 1)
})

test('站长登录限频，访问会话状态不会无限续期', async t => {
  const { call, login } = await fixture(t)
  const cookie = await login()
  assert.match(cookie, /HttpOnly; SameSite=Strict; Path=\/api\/admin\//)
  for (let i = 0; i < 5; i++) await call('admin/login', { key: 'a'.repeat(64) }, '', 401)
  await call('admin/login', { key: 'b'.repeat(64) }, '', 429)
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 14 * 60_000)
  assert.equal((await call('admin/session', {}, cookie)).body.authenticated, true)
  clock.mock.mockImplementation(() => now + 16 * 60_000)
  await call('admin/system', {}, cookie, 401)
})

test('用户筛选、改名、存储、七日汇总与脱敏日志反映实际操作，移除资料会同步清理目录', async t => {
  const f = await fixture(t)
  const { call, login, env } = f
  const admin = await login()
  const first = await call('mail/account/login', mailLogin)
  const account = first.body.account
  const name = '本地演练昵称'
  await call('mail/account/rename', { account, email, name }, first.cookie)
  f.vault.save(account, 0, { drafts: [{ body: 'private-draft' }] })
  await call('mail/account/login', { email, password: 'wrong' }, '', 401)
  await call('mail/account/login', { email: 'other', password })
  const filter = { provider: 'domain', state: 'online', query: '演练', limit: 1 }
  const users = (await call('admin/users', filter, admin)).body
  assert.equal(users.total, 1)
  assert.equal(users.items[0].name, name)
  assert.equal(users.items[0].email, email)
  assert.ok(users.items[0].bytes > 0)
  assert.equal((await call('admin/users', { page: 2, limit: 1 }, admin)).body.items.length, 1)
  await call('admin/users', { limit: 101 }, admin, 400)
  await call('admin/user-state', { id: account, suspended: 'false' }, admin, 400)
  const overview = (await call('admin/overview', {}, admin)).body
  assert.equal(overview.users, 2)
  assert.equal(overview.active, 2)
  assert.equal((await call('admin/users', { state:'recent' }, admin)).body.total, overview.active)
  assert.equal(overview.online, 2)
  assert.equal(overview.providers.domain, 2)
  assert.equal(overview.days.length, 7)
  assert.equal(overview.days.reduce((sum, day) => sum + day.logins, 0), 2)
  assert.equal(overview.days.reduce((sum, day) => sum + day.failures, 0), 1)
  const events = (await call('admin/events', {}, admin)).body
  assert.ok(events.items.some(item => item.failed && item.kind === 'admin'))
  const alias = events.items.find(item => item.failed && item.kind === 'alert').target
  assert.match(alias, /^[a-f0-9]{10}$/)
  assert.ok(events.items.some(item => item.kind === 'login' && item.target === alias))
  assert.ok(!JSON.stringify(events).includes(email))
  assert.ok(!JSON.stringify(events).includes(account))
  const system = (await call('admin/system', {}, admin)).body
  assert.equal(system.snapshots, 1)
  assert.equal(system.snapshotBytes, users.items[0].bytes)
  assert.equal(system.backupAt, Date.parse(env.AERIS_BACKUP_AT))
  assert.ok(system.databaseBytes > 0 && system.rss > 0 && system.healthy)
  for (const file of readdirSync(env.AERIS_DATA_DIR)) {
    const bytes = readFileSync(join(env.AERIS_DATA_DIR, file))
    for (const secret of [email, name, password, env.AERIS_ADMIN_KEY]) assert.equal(bytes.includes(secret), false)
  }
  await call('mail/account/remove', { account, email, currentPassword: password }, first.cookie)
  assert.equal((await call('admin/users', {}, admin)).body.total, 1)
})

test('停用与强制下线撤销所有设备，保留同浏览器的其他账号，重启后停用仍生效', async t => {
  const { call, login, restart } = await fixture(t)
  const admin = await login()
  const first = await call('mail/account/login', mailLogin)
  const other = await call('mail/account/login', { email: 'other', password }, first.cookie)
  const second = await call('mail/account/login', mailLogin)
  const id = first.body.account
  const status = async cookie => (await call('mail/status', { account: id }, cookie)).body.connected
  await call('admin/revoke', { id }, admin)
  assert.equal(await status(first.cookie), false)
  assert.equal(await status(second.cookie), false)
  assert.equal((await call('mail/status', { account: other.body.account }, first.cookie)).body.connected, true)
  const third = await call('mail/account/login', mailLogin)
  await call('admin/user-state', { id, suspended: true }, admin)
  assert.equal((await call('admin/overview', {}, admin)).body.suspended, 1)
  const recovery = await call('mail/account/recover', { email, key: 'private-key', newPassword: password }, '', 400)
  assert.equal(recovery.body.code, 'RECOVERY_INVALID')
  const alerts = (await call('admin/events', { kind: 'alert' }, admin)).body.items
  assert.equal(alerts[0].action, '密码找回未成功')
  assert.ok((await call('admin/overview', {}, admin)).body.days.every(day => day.failures === 0))
  assert.equal(await status(third.cookie), false)
  assert.equal((await call('admin/users', { state: 'suspended' }, admin)).body.items[0].id, id)
  await call('mail/account/login', mailLogin, '', 401)
  await restart()
  await call('mail/account/login', mailLogin, '', 401)
  const next = await login()
  await call('admin/user-state', { id, suspended: false }, next)
  assert.equal((await call('mail/account/login', mailLogin)).body.account, id)
})

test('尚未完成的登入和读取遇到站长下线不会恢复会话或返回正文', async t => {
  const start = Promise.withResolvers(), finish = Promise.withResolvers()
  const reading = Promise.withResolvers(), release = Promise.withResolvers()
  let opens = 0
  const { call, login } = await fixture(t, { connect: async () => {
    if (++opens === 2) {
      start.resolve()
      await finish.promise
    }
    return { close: async () => {}, async sync() { reading.resolve(); await release.promise; return { body: 'private-draft' } } }
  } })
  const admin = await login()
  const first = await call('mail/account/login', mailLogin)
  const id = first.body.account
  const sync = call('mail/sync', { account: id, email, limit: 5 }, first.cookie, 401)
  await reading.promise
  const pending = call('mail/account/login', mailLogin, '', 409)
  await start.promise
  await call('admin/revoke', { id }, admin)
  finish.resolve()
  release.resolve()
  await Promise.all([pending, sync])
})

test('同一浏览器替换连接后，强制下线仍阻止前一条连接返回邮件', async t => {
  const reading = Promise.withResolvers(), release = Promise.withResolvers()
  const { call, login } = await fixture(t, { connect: async () => ({
    close: async () => {},
    async sync() { reading.resolve(); await release.promise; return { body: 'private-draft' } },
  }) })
  const admin = await login()
  const first = await call('mail/account/login', mailLogin)
  const id = first.body.account
  const sync = call('mail/sync', { account: id, email, limit: 5 }, first.cookie, 401)
  await reading.promise
  try {
    await call('mail/account/login', mailLogin, first.cookie)
    await call('admin/revoke', { id }, admin)
  } finally { release.resolve() }
  await sync
})

test('兼容旧外接账号，首次升级只索引邮箱标识，OAuth 与 IMAP 登录均受停用限制', async t => {
  const email = 'external@other.example.test'
  const id = 'mail-' + 'e'.repeat(32)
  const profile = { email, name: '旧邮箱', imapHost: 'imap.other.example.test', imapPort: 993,
    smtpHost: 'smtp.other.example.test', smtpPort: 465 }
  const oauth = { prune() {}, close() {}, finish: async () => ({ id, profile: { ...profile, provider: 'google' } }) }
  const f = await fixture(t, { oauth })
  await f.vault.registerLogin('external/' + email, password, { id, profile, password: 'private-code' })
  const db = new DatabaseSync(join(f.env.AERIS_DATA_DIR, 'aeris.sqlite'))
  db.exec('DROP TABLE admin_directory')
  db.close()
  await f.restart()
  const admin = await f.login()
  assert.equal((await f.call('admin/users', { provider: 'imap' }, admin)).body.items[0].id, id)
  await f.call('admin/user-state', { id, suspended: true }, admin)
  await f.call('mail/account/login', { email, password }, '', 401)
  await f.call('mail/account/update', { config: { ...profile, password: 'private-code' }, password }, '', 401)
  await f.call('mail/oauth/finish', { ticket: 'fixture' }, '', 401)
  assert.equal(f.boxes.length, 0)
})

test('统计独立于日志条数，按日归档并仅保留 30 天内最近 2,000 条事件', t => {
  const runtime = createRuntime(environment(t))
  const { admin } = runtime.vault
  try {
    const at = Date.now()
    for (let i = 0; i < 2001; i++) admin.audit('邮箱登录', { at, kind: 'login', target: email })
    admin.audit('旧事件', { at: at - 31 * 86_400_000 })
    assert.equal(admin.events().total, 2000)
    admin.prune()
    assert.equal(admin.events().total, 1999)
    assert.equal(admin.overview().days.reduce((sum, d) => sum + d.logins, 0), 2001)
    assert.equal(admin.events({ kind: 'admin' }).total, 0)
  } finally { runtime.vault.close() }
})

test('索引字段损坏时无法将已停用账户重新登录', async t => {
  const f = await fixture(t)
  const admin = await f.login()
  const id = (await f.call('mail/account/login', mailLogin)).body.account
  await f.call('admin/user-state', { id, suspended: true }, admin)
  const db = new DatabaseSync(join(f.env.AERIS_DATA_DIR, 'aeris.sqlite'))
  try { db.prepare('UPDATE admin_directory SET suspended = 0 WHERE account = ?').run(id) }
  finally { db.close() }
  assert.equal((await f.call('mail/account/login', mailLogin, '', 502)).body.code, 'UNAVAILABLE')
  assert.equal(f.boxes.length, 1)
})
