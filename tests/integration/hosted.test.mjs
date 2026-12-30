import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createMailApi } from '../../server/api/router.mjs'
import { hosting } from '../../server/api/hosted.mjs'
import { serveApp } from '../../server/start.mjs'
import { createVault } from '../../server/storage/vault.mjs'

const origin = 'https://mail.example.test'
const env = {
  AERIS_PUBLIC_ORIGIN: origin,
  AERIS_IMAP_DOMAINS: 'qq.com',
  AERIS_GOOGLE_CLIENT_ID: 'hosted-fixture.apps.googleusercontent.com',
  AERIS_GOOGLE_CLIENT_SECRET: 'private-client-secret',
}
const email = 'aeris-fixture-a@qq.com'
const other = 'aeris-fixture-b@qq.com'
const placeholder = 'mail-' + 'a'.repeat(32)
const config = {
  name: '林澈',
  email,
  password: 'private-mail-secret',
  imapHost: 'imap.qq.com',
  imapPort: 993,
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
}
const snapshot = {
  prefs: {
    theme: 'dark',
    fontSize: 17,
    density: 'comfortable',
    rain: true,
    background: 'aurora',
    transparency: 75,
    blur: 20,
  },
  drafts: [
    {
      id: 'draft-1',
      mode: 'new',
      subject: '旅行计划',
      to: 'lin@example.test',
      body: '尚未发出的中文草稿',
      date: 1733000000000,
      files: [{ name: '照片.bin', type: 'application/octet-stream', base64: 'AAH/' }],
    },
  ],
  tags: [{ id: 'blue', name: '旅行', color: '#347ada' }],
  labels: [{ id: 'inbox:1:2', tags: ['blue'] }],
}

// Use the real request routing, sessions and encrypted SQLite database. Only
// our loopback HTTP socket is opened. No upstream DNS or mailbox calls occur.
async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-hosted-'))
  const vault = createVault({ directory, masterKey: randomBytes(32).toString('base64') })
  const hosted = hosting(env, vault)
  const resolve = t.mock.fn(async () => [{ address: '1.1.1.1', family: 4 }])
  const boxes = []
  const connect = t.mock.fn(async (credentials) => {
    if (credentials.password !== config.password)
      throw Object.assign(new Error('private-denial'), { publicMessage: '登录失败。', code: 'AUTH' })
    const box = { close: t.mock.fn(async () => {}) }
    boxes.push(box)
    return box
  })
  const server = serveApp(createMailApi({ hosted, connect, resolve }), hosted)
  t.after(async () => {
    await new Promise((done) => server.close(done))
    await setImmediate()
    rmSync(directory, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port

  async function call(op, data = {}, cookie = '', headers = {}) {
    const get = op.startsWith('/')
    const req = request({
      hostname: '127.0.0.1',
      port,
      agent: false,
      method: get ? 'GET' : 'POST',
      path: get ? op : '/api/mail/' + op,
      headers: {
        Host: 'mail.example.test',
        Origin: origin,
        'X-Forwarded-Proto': 'https',
        'X-Real-IP': '192.0.2.44',
        'X-Aeris': '1',
        'Content-Type': 'application/json',
        Cookie: cookie,
        ...headers,
      },
    })
    req.end(get ? undefined : JSON.stringify(data))
    const [res] = await once(req, 'response')
    let text = ''
    for await (const part of res.setEncoding('utf8')) text += part
    assert.doesNotMatch(text, /private-|"(password|accessToken|refreshToken)"/)
    const body = res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : text
    return { status: res.statusCode, body, headers: res.headers, cookies: res.headers['set-cookie'] ?? [] }
  }

  async function login(address = email, supplied = placeholder) {
    const result = await call('connect', { account: supplied, config: { ...config, email: address } })
    assert.equal(result.status, 200)
    const { account, profile } = result.body
    assert.match(account, /^mail-[a-f0-9]{32}$/)
    assert.notEqual(account, supplied)
    assert.equal(profile.email.toLowerCase(), address.toLowerCase())
    const [cookie] = result.cookies
    assert.match(cookie, /^__Host-aeris=[a-f0-9]+; Secure; HttpOnly; SameSite=Strict; Path=\/$/)
    return { cookie: cookie.split(';')[0], identity: { account, email: address }, profile }
  }
  return { call, login, boxes, resolve, connect, vault }
}

test('托管入口要求反向代理传递正确的 HTTPS、Host 与请求来源', async (t) => {
  const { call, connect, resolve } = await fixture(t)
  for (const headers of [
    { Host: 'other.example.test' },
    { Origin: 'https://other.example.test' },
    { 'X-Forwarded-Proto': 'http' },
    { 'X-Forwarded-Proto': '' },
    { 'X-Aeris': '' },
  ]) {
    const result = await call('connect', { account: placeholder, config }, '', headers)
    assert.equal(result.status, 403)
    assert.deepEqual(result.cookies, [])
  }
  assert.equal(resolve.mock.callCount(), 0)
  assert.equal(connect.mock.callCount(), 0)
  const init = await call('bootstrap')
  assert.equal(init.status, 200)
  assert.equal(init.headers['cache-control'], 'no-store')
  assert.equal(init.headers['strict-transport-security'], 'max-age=31536000')
  assert.deepEqual(init.body, { hosted: true, accounts: [], providers: ['google'], domains: ['qq.com'] })
})

test('非白名单地址和替换的邮件服务器在解析或连接前被拒绝', async (t) => {
  const { call, resolve, connect } = await fixture(t)
  for (const changes of [
    { email: 'aeris-fixture@163.com', imapHost: 'imap.163.com', smtpHost: 'smtp.163.com' },
    { email: 'aeris-fixture@sub.qq.com' },
    { imapHost: 'other.example.test' },
    { smtpHost: 'other.example.test' },
    { imapPort: 143 },
    { smtpPort: 587 },
  ]) {
    const result = await call('connect', { account: placeholder, config: { ...config, ...changes } })
    assert.equal(result.status, 403)
    assert.deepEqual(result.cookies, [])
  }
  assert.equal(resolve.mock.callCount(), 0)
  assert.equal(connect.mock.callCount(), 0)
})

test('客户端不能更换 OAuth 配置，授权只能使用管理员启用的应用和 HTTPS 回调', async (t) => {
  const { call, connect } = await fixture(t)
  const setup = { id: 'other.apps.googleusercontent.com', secret: 'private-attempt' }
  for (const payload of [
    { provider: 'google', setup },
    { provider: 'microsoft' },
    { provider: 'microsoft', setup },
  ]) {
    const result = await call('oauth/start', payload)
    assert.equal(result.status, 403)
    assert.deepEqual(result.cookies, [])
  }
  const allowed = await call('oauth/start', { provider: 'google' })
  assert.equal(allowed.status, 200)
  const url = new URL(allowed.body.url)
  assert.equal(url.searchParams.get('client_id'), env.AERIS_GOOGLE_CLIENT_ID)
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/api/mail/oauth/google/callback')
  assert.match(allowed.cookies[0], /^__Host-aeris-flow=.+; Secure; HttpOnly; SameSite=Strict; Path=\//)
  assert.equal(connect.mock.callCount(), 0)
})

test('服务器根据已验证邮箱决定账户，伪造账户号或混用会话均不能读写其他账户', async (t) => {
  const { call, login } = await fixture(t)
  const a = await login()
  const b = await login(other, a.identity.account)
  assert.notEqual(a.identity.account, b.identity.account)
  assert.equal(
    (await call('vault/save', { ...a.identity, version: 0, data: snapshot }, a.cookie)).status,
    200,
  )
  for (const [cookie, identity] of [
    ['', a.identity],
    [b.cookie, a.identity],
    [a.cookie, b.identity],
    [b.cookie, { ...b.identity, email }],
  ]) {
    for (const op of ['vault/read', 'vault/save']) {
      const denied = await call(op, { ...identity, version: 1, data: { ...snapshot, drafts: [] } }, cookie)
      assert.equal(denied.status, 401)
      assert.equal(denied.body.code, 'DISCONNECTED')
    }
  }
  assert.deepEqual((await call('vault/read', a.identity, a.cookie)).body, { version: 1, data: snapshot })
  assert.deepEqual((await call('vault/read', b.identity, b.cookie)).body, { version: 0, data: null })
  const list = await call('bootstrap', {}, b.cookie)
  assert.deepEqual(list.body.accounts, [{ account: b.identity.account, profile: b.profile }])
})

test('退出清除会话及授权 Cookie，重新认证后从数据库恢复原草稿、附件和标签', async (t) => {
  const { call, login, boxes } = await fixture(t)
  const a = await login()
  const b = await login(other)
  const saved = await call('vault/save', { ...a.identity, version: 0, data: snapshot }, a.cookie)
  assert.deepEqual(saved.body, { version: 1 })
  const result = await call('logout', {}, a.cookie)
  assert.equal(result.status, 200)
  for (const key of ['__Host-aeris=', '__Host-aeris-flow=']) {
    const cookie = result.cookies.find((value) => value.startsWith(key))
    assert.match(cookie, /; Max-Age=0/)
  }
  assert.deepEqual(
    boxes.map((box) => box.close.mock.callCount()),
    [1, 0],
  )
  assert.deepEqual((await call('bootstrap', {}, a.cookie)).body.accounts, [])
  assert.equal((await call('vault/read', a.identity, a.cookie)).status, 401)
  assert.equal((await call('vault/read', b.identity, b.cookie)).status, 200)
  const failed = await call('connect', {
    account: a.identity.account,
    config: { ...config, password: 'private-wrong' },
  })
  assert.equal(failed.body.code, 'AUTH')
  assert.deepEqual(failed.cookies, [])
  const again = await login(email.toUpperCase())
  assert.equal(again.identity.account, a.identity.account)
  assert.notEqual(again.cookie, a.cookie)
  assert.deepEqual((await call('vault/read', again.identity, again.cookie)).body, {
    version: 1,
    data: snapshot,
  })
})

test('同一邮箱两端编辑冲突返回 409，拒绝越界字段后仍能基于最新版本保存', async (t) => {
  const { call, login } = await fixture(t)
  const a = await login(),
    b = await login()
  const changed = { ...snapshot, drafts: [] }
  const save = (session, version, data) =>
    call('vault/save', { ...session.identity, version, data }, session.cookie)
  assert.deepEqual((await save(a, 0, snapshot)).body, { version: 1 })
  const stale = await save(b, 0, changed)
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'CONFLICT')
  const invalid = [
    { ...snapshot, password: 'private-forbidden' },
    { ...snapshot, prefs: { ...snapshot.prefs, refreshToken: 'private-forbidden' } },
    {
      ...snapshot,
      drafts: [{ ...snapshot.drafts[0], files: [{ name: 'x', type: 'text/plain', base64: '%%%=' }] }],
    },
  ]
  for (const data of invalid) assert.equal((await save(b, 1, data)).status, 400)
  const latest = await call('vault/read', b.identity, b.cookie)
  assert.deepEqual(latest.body, { version: 1, data: snapshot })
  assert.deepEqual((await save(b, latest.body.version, changed)).body, { version: 2 })
  assert.deepEqual((await call('vault/read', a.identity, a.cookie)).body, { version: 2, data: changed })
})

test('健康检查区分 HTTP 进程和账户数据库是否就绪', async (t) => {
  const { call, vault } = await fixture(t)
  for (const path of ['/healthz', '/readyz']) {
    const ready = await call(path)
    assert.equal(ready.status, 200)
    assert.equal(ready.body, 'ok')
    assert.equal(ready.headers['cache-control'], 'no-store')
  }
  vault.close()
  const failed = await call('/readyz')
  assert.equal(failed.status, 503)
  assert.equal(failed.body, 'unavailable')
  assert.equal((await call('/healthz')).status, 200)
})

const draft = { to: ['someone@example.test'], requestId: 'draft-1:123', subject: '测试', body: '内容', files: [] }
const accepted = { internetId: '<aeris@example.test>', rejected: [] }

test('托管发件只投递一次，跨会话保留回执并隔离不同账户的同名请求', async t => {
  const { call, login, boxes } = await fixture(t)
  const send = (a, input = draft) => call('send', { ...a.identity, draft: input }, a.cookie)
  const a = await login()
  boxes[0].send = t.mock.fn(async () => accepted)
  assert.deepEqual((await send(a)).body, accepted)
  await call('logout', {}, a.cookie)
  const again = await login()
  boxes[1].send = t.mock.fn(async () => accepted)
  assert.deepEqual((await send(again)).body, accepted)
  assert.equal((await send(again, { ...draft, subject: '修改了内容' })).status, 409)
  assert.equal(boxes[1].send.mock.callCount(), 0)
  const b = await login(other)
  boxes[2].send = t.mock.fn(async () => accepted)
  assert.deepEqual((await send(b)).body, accepted)
  assert.equal(boxes[0].send.mock.callCount(), 1)
  assert.equal(boxes[2].send.mock.callCount(), 1)
})

test('托管发件区分明确拒收、未确认和 SMTP 成功后回执存储失败', async t => {
  const { call, login, boxes, vault } = await fixture(t)
  const send = (a, requestId) => call('send', { ...a.identity, draft: { ...draft, requestId } }, a.cookie)
  const a = await login(), b = await login()
  const fail = code => async () => { throw Object.assign(new Error(), { code, publicMessage: '投递失败' }) }
  boxes[0].send = t.mock.fn(async () => accepted)
  boxes[1].send = t.mock.fn(async () => accepted)
  boxes[0].send.mock.mockImplementationOnce(fail('REJECTED'))
  assert.equal((await send(a, 'retry')).body.code, 'REJECTED')
  assert.deepEqual((await send(b, 'retry')).body, accepted)
  boxes[0].send.mock.mockImplementationOnce(fail('SEND_UNKNOWN'))
  assert.equal((await send(a, 'uncertain')).body.code, 'SEND_UNKNOWN')
  assert.equal((await send(b, 'uncertain')).body.code, 'SEND_UNKNOWN')
  t.mock.method(vault, 'finishDelivery', () => { throw new Error('disk') })
  const result = await send(a, 'disk')
  assert.equal(result.status, 200)
  assert.match(result.body.warning, /请勿重复发送/)
  assert.equal((await send(b, 'disk')).body.code, 'SEND_UNKNOWN')
  assert.equal(boxes[1].send.mock.callCount(), 1)
})

test('退出单个账户保留其他连接，退出最后一个账户使会话立即失效', async t => {
  const { call, login } = await fixture(t)
  const a = await login()
  const b = await call('connect', { account: placeholder, config: { ...config, email: other } }, a.cookie)
  assert.equal(b.status, 200)
  const first = await call('disconnect', a.identity, a.cookie)
  assert.equal(first.cookies.length, 0)
  assert.deepEqual((await call('bootstrap', {}, a.cookie)).body.accounts, [b.body])
  assert.equal((await call('vault/read', a.identity, a.cookie)).status, 401)
  const last = await call('disconnect', { account: b.body.account }, a.cookie)
  assert.match(last.cookies[0], /^__Host-aeris=.*Max-Age=0/)
  assert.deepEqual((await call('bootstrap', {}, a.cookie)).body.accounts, [])
})

test('服务器启动时拒绝格式错误或不完整的 OAuth 客户端配置', () => {
  for (const bad of [
    { AERIS_GOOGLE_CLIENT_ID: 'wrong.example.test' },
    { AERIS_GOOGLE_CLIENT_SECRET: '' },
    { AERIS_MICROSOFT_CLIENT_ID: 'not-an-id', AERIS_MICROSOFT_CLIENT_SECRET: 'secret' },
  ]) assert.throws(() => hosting({ ...env, ...bad }, {}), /CLIENT_/)
})
