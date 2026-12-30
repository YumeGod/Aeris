import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createMailApi } from '../../server/api/router.mjs'
import { createOAuth } from '../../server/auth/oauth.mjs'

const account = 'mail-' + 'a'.repeat(32)
const other = 'mail-' + 'b'.repeat(32)
const config = {
  email: 'alice@example.test',
  name: '林澈',
  password: 'only-for-tests',
  imapHost: 'imap.example.test',
  imapPort: 993,
  smtpHost: 'smtp.example.test',
  smtpPort: 465,
}
const draft = {
  requestId: 'test-1:123',
  to: ['bob@example.test'],
  subject: '周末',
  body: '附件见。',
  files: [{ name: '记录.txt', type: 'text/plain', base64: 'AQI=' }],
}
const delivery = { internetId: '<1@example.test>', rejected: [] }
const ipv4 = { address: '1.1.1.1', family: 4 }
const ipv6 = { address: '2606:4700:4700::1111', family: 6 }

// Only HTTP crosses a loopback socket. Both DNS and the mailbox transport
// are injected, so no test can connect to a mail provider or deliver mail.
async function fixture(t, oauth) {
  const boxes = []
  const resolve = t.mock.fn(async (host) => (host === config.imapHost ? [ipv6, ipv4] : [ipv6]))
  const connect = t.mock.fn(async () => {
    const box = {
      sync: t.mock.fn(async () => ({ messages: [], hasMore: false })),
      read: t.mock.fn(async (id) => ({ id })),
      mutate: t.mock.fn(async (id) => ({ id })),
      send: t.mock.fn(async () => delivery),
      close: t.mock.fn(async () => {}),
    }
    boxes.push(box)
    return box
  })
  const api = createMailApi({ resolve, connect, oauth })
  const server = createServer((req, res) => api(req, res, () => res.writeHead(404).end()))
  t.after(async () => {
    await new Promise((done) => server.close(done))
    await api.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  const host = '127.0.0.1:' + port

  async function call(op, data = {}, cookie = '', headers = {}, method = 'POST') {
    const req = request({
      hostname: '127.0.0.1',
      port,
      method,
      path: '/api/mail/' + op,
      agent: false,
      headers: method === 'GET' && op.startsWith('oauth/') ? { host, ...headers } : {
        host,
        origin: 'http://' + host,
        'X-Aeris': '1',
        'Content-Type': 'application/json; charset=utf-8',
        cookie,
        ...headers,
      },
    })
    req.end(
      method === 'GET'
        ? undefined
        : typeof data === 'string'
          ? data
          : JSON.stringify({ account, email: config.email, ...data }),
    )
    const [res] = await once(req, 'response')
    let raw = ''
    for await (const chunk of res.setEncoding('utf8')) raw += chunk
    assert.equal(res.headers['cache-control'], 'no-store')
    const response = raw + JSON.stringify(res.headers)
    assert.ok(!response.includes(config.password) && !response.includes('fixture-private-'),
      'credentials must stay out of response bodies, cookies and redirects')
    if (res.statusCode === 303) {
      assert.equal(res.headers['referrer-policy'], 'no-referrer')
      assert.equal(res.headers['set-cookie'], undefined)
      assert.equal(raw, '')
      return { status: res.statusCode, location: res.headers.location }
    }
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin')
    return { status: res.statusCode, data: JSON.parse(raw), cookie: res.headers['set-cookie']?.[0] }
  }

  async function login() {
    const result = await call('connect', { config })
    assert.equal(result.status, 200)
    assert.deepEqual(result.data, { connected: true })
    assert.ok(result.cookie.startsWith('aeris_' + port + '='))
    assert.match(result.cookie, /; HttpOnly; SameSite=Strict; Path=\/api\/mail\//)
    return result.cookie.split(';')[0]
  }
  return { call, login, port, boxes, resolve, connect }
}

const clients = {
  google: { id: 'local-fixture.apps.googleusercontent.com', secret: 'fixture-private-client' },
  microsoft: { id: 'feb66750-c859-40f8-b289-ef64c50c3a29' },
}
const grants = {
  id_token: 'fixture-private-id',
  access_token: 'fixture-private-access',
  refresh_token: 'fixture-private-refresh',
  expires_in: 3600,
}

async function oauthFixture(t, provider, tid) {
  const email = provider + '@example.test'
  const fetcher = t.mock.fn(async () => Response.json(grants))
  const verify = t.mock.fn(async () => ({
    sub: 'fixture-private-subject', name: '小河', tid,
    ...(provider === 'google' ? { email } : { preferred_username: email }),
  }))
  const oauth = createOAuth({ clients: { get: key => clients[key] }, fetcher, verify })
  const app = await fixture(t, oauth)
  const { call, port } = app
  const start = await call('oauth/start', { provider, expected: email, config })
  assert.equal(start.status, 200)
  assert.match(start.cookie, /; HttpOnly; SameSite=Strict; Path=\/api\/mail\/oauth\/; Max-Age=/)
  assert.ok(start.cookie.startsWith('aeris_flow_' + port + '='))
  const flowCookie = start.cookie.split(';')[0]
  const authorization = new URL(start.data.url)
  const params = authorization.searchParams
  assert.equal(authorization.origin, provider === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com')
  assert.equal(params.get('client_id'), clients[provider].id)
  assert.equal(params.get('login_hint'), email)
  assert.equal(params.get('response_type'), 'code')
  assert.equal(params.get('code_challenge_method'), 'S256')
  assert.equal(params.has('code_verifier'), false)
  for (const key of ['nonce', 'state', 'code_challenge']) assert.ok(params.get(key))
  const redirect = new URL(params.get('redirect_uri'))
  const host = provider === 'google' ? '127.0.0.1' : 'localhost'
  assert.equal(redirect.href, `http://${host}:${port}/api/mail/oauth/${provider}/callback`)
  // The browser returns from the identity provider without the Strict cookie
  // or the custom POST headers. Never follow the external authorization URL.
  function callback(query = { code: 'fixture-private-code' }) {
    const search = new URLSearchParams({ state: params.get('state'), ...query })
    return call('oauth/' + provider + '/callback?' + search, {}, '', { host: redirect.host }, 'GET')
  }
  async function returnTicket(query) {
    const result = await callback(query)
    assert.equal(result.status, 303)
    const target = new URL(result.location)
    assert.equal(target.origin, 'http://127.0.0.1:' + port)
    assert.equal(target.pathname + target.search, '/')
    assert.match(target.hash, /^#aeris-oauth=[\w-]{43}$/)
    return target.hash.split('=')[1]
  }
  return { ...app, callback, returnTicket, email, params, flowCookie, fetcher, verify }
}

for (const [label, provider, tid, imapHost, smtpHost, smtpPort] of [
  ['Google', 'google', undefined, 'imap.gmail.com', 'smtp.gmail.com', 465],
  ['Microsoft personal', 'microsoft', '9188040d-6c67-4c5b-b112-36a304b66dad', 'outlook.office365.com', 'smtp-mail.outlook.com', 587],
  ['Microsoft work', 'microsoft', '52cc54cf-02c0-44ab-8487-a11e32a1ad1d', 'outlook.office365.com', 'smtp.office365.com', 587],
]) {
  test(label + ' OAuth binds the verified identity to fixed mail servers and a working HTTP session', async t => {
    const { call, returnTicket, email, params, flowCookie, fetcher, verify, resolve, connect, boxes, port } =
      await oauthFixture(t, provider, tid)
    const ticket = await returnTicket()
    assert.equal(fetcher.mock.callCount(), 0)
    // Conflicting client-provided accounts, hosts and credentials must be ignored.
    const finish = await call('oauth/finish', { ticket, config, imapHost: config.imapHost, smtpHost: config.smtpHost }, flowCookie)
    assert.equal(finish.status, 200)
    assert.match(finish.data.account, /^mail-[a-f\d]{32}$/)
    assert.notEqual(finish.data.account, account)
    const profile = { provider, name: '小河', email, imapHost, imapPort: 993, smtpHost, smtpPort }
    assert.deepEqual(finish.data, { account: finish.data.account, profile })
    assert.ok(finish.cookie.startsWith('aeris_' + port + '='))
    assert.match(finish.cookie, /; HttpOnly; SameSite=Strict; Path=\/api\/mail\//)
    const sessionCookie = finish.cookie.split(';')[0]
    assert.equal(fetcher.mock.callCount(), 1)
    const [endpoint, request] = fetcher.mock.calls[0].arguments
    assert.equal(endpoint, provider === 'google' ? 'https://oauth2.googleapis.com/token' :
      'https://login.microsoftonline.com/common/oauth2/v2.0/token')
    assert.equal(request.body.get('code'), 'fixture-private-code')
    assert.equal(request.body.get('redirect_uri'), params.get('redirect_uri'))
    assert.equal(request.body.get('grant_type'), 'authorization_code')
    assert.ok(request.body.get('code_verifier'))
    assert.deepEqual(verify.mock.calls[0].arguments, [provider, grants.id_token, clients[provider].id, params.get('nonce')])
    assert.deepEqual(resolve.mock.calls.map(c => c.arguments), [[imapHost, { all: true }], [smtpHost, { all: true }]])
    const { getAccessToken, ...options } = connect.mock.calls[0].arguments[0]
    assert.deepEqual(options, {
      email, name: profile.name, imapPort: 993, smtpPort, imapHost: ipv6.address, smtpHost: ipv6.address,
      imapServername: imapHost, smtpServername: smtpHost,
    })
    assert.equal(await getAccessToken(), grants.access_token)
    const identity = { account: finish.data.account, email }
    assert.deepEqual((await call('status', identity, sessionCookie)).data, { connected: true, email })
    const sync = cookie => call('sync', { ...identity, limit: 20 }, cookie)
    assert.equal((await sync(flowCookie)).status, 401)
    assert.deepEqual((await sync(sessionCookie)).data, { messages: [], hasMore: false })
    assert.deepEqual(boxes[0].sync.mock.calls[0].arguments, [20])
    assert.deepEqual((await call('disconnect', identity, sessionCookie)).data, { connected: false })
    assert.equal((await sync(sessionCookie)).status, 401)
    assert.equal(boxes[0].close.mock.callCount(), 1)
  })
}

test('OAuth callbacks and tickets are single-use and only the initiating browser can finish', async t => {
  const { call, callback, returnTicket, flowCookie, fetcher, connect } = await oauthFixture(t, 'google')
  const second = await call('oauth/start', { provider: 'google' })
  const ticket = await returnTicket()
  assert.deepEqual(await callback(), { status: 303, location: '/#aeris-oauth=expired' })
  for (const cookie of ['', second.cookie.split(';')[0]]) {
    assert.equal((await call('oauth/finish', { ticket }, cookie)).status, 400)
  }
  assert.equal(fetcher.mock.callCount(), 0)
  const finish = () => call('oauth/finish', { ticket }, flowCookie)
  const results = await Promise.all([finish(), finish()])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400])
  assert.equal(fetcher.mock.callCount(), 1)
  assert.equal(connect.mock.callCount(), 1)
})

test('OAuth cancellation creates no session and returns no provider error details', async t => {
  const { call, returnTicket, flowCookie, fetcher, resolve, connect } = await oauthFixture(t, 'microsoft')
  const ticket = await returnTicket({ error: 'access_denied', error_description: 'fixture-private-denial' })
  const result = await call('oauth/finish', { ticket }, flowCookie)
  assert.equal(result.status, 400)
  assert.equal(result.data.code, 'DENIED')
  assert.equal(result.cookie, undefined)
  for (const missing of [fetcher, resolve, connect]) assert.equal(missing.mock.callCount(), 0)
})

test('a temporary OAuth failure preserves the mailbox, a revoked grant closes it', async t => {
  const { call, returnTicket, flowCookie, boxes, email } = await oauthFixture(t, 'google')
  const finish = await call('oauth/finish', { ticket: await returnTicket() }, flowCookie)
  const cookie = finish.cookie.split(';')[0]
  const identity = { account: finish.data.account, email }
  for (const code of ['UNAVAILABLE', 'DISCONNECTED']) {
    boxes[0].sync.mock.mockImplementationOnce(async () => {
      throw Object.assign(new Error(grants.refresh_token), { code, publicMessage: '授权不可用。' })
    })
    const result = await call('sync', { ...identity, limit: 5 }, cookie)
    assert.equal(result.data.code, code)
    assert.equal((await call('status', identity, cookie)).data.connected, code === 'UNAVAILABLE')
  }
  assert.equal(boxes[0].close.mock.callCount(), 1)
})

test('HTTP requires matching local Host, Origin and port, a JSON POST and the Aeris header', async (t) => {
  const { call, port, resolve, connect } = await fixture(t)
  const local = 'localhost:' + port
  for (const headers of [
    { origin: '' },
    { origin: 'http://' + local },
    { host: local },
    { host: 'example.test:' + port, origin: 'http://example.test:' + port },
    { host: 'localhost:0', origin: 'http://localhost:0' },
    { 'X-Aeris': '' },
    { 'Content-Type': 'text/plain' },
  ])
    assert.equal((await call('connect', { config }, '', headers)).status, 403)
  assert.equal((await call('connect', {}, '', {}, 'GET')).status, 403)
  assert.equal(resolve.mock.callCount(), 0)
  assert.equal(connect.mock.callCount(), 0)
  const accepted = await call('status', {}, '', { host: local, origin: 'http://' + local })
  assert.equal(accepted.status, 200)
  assert.deepEqual(accepted.data, { connected: false })
})

test('invalid envelopes, account IDs, email addresses and non-TLS ports never reach DNS', async (t) => {
  const { call, resolve, connect } = await fixture(t)
  assert.equal((await call('connect', '{')).status, 400)
  assert.equal((await call('connect', { config, padding: 'a'.repeat(8192) })).status, 413)
  assert.equal((await call('connect', { account: 'demo', config })).status, 400)
  for (const fields of [{ email: 'invalid' }, { imapPort: 143 }, { smtpPort: 25 }, { password: '' }]) {
    assert.equal((await call('connect', { config: { ...config, ...fields } })).status, 400)
  }
  assert.equal(resolve.mock.callCount(), 0)
  assert.equal(connect.mock.callCount(), 0)
})

test('DNS must return only public addresses for both services, and TLS keeps the original names', async (t) => {
  const { call, resolve, connect, login } = await fixture(t)
  await login()
  assert.deepEqual(
    resolve.mock.calls.map((c) => c.arguments),
    [
      [config.imapHost, { all: true }],
      [config.smtpHost, { all: true }],
    ],
  )
  assert.deepEqual(connect.mock.calls[0].arguments[0], {
    ...config,
    imapHost: ipv4.address,
    smtpHost: ipv6.address,
    imapServername: config.imapHost,
    smtpServername: config.smtpHost,
  })
  for (const [i, answer] of [
    [],
    [{ address: '127.0.0.1', family: 4 }],
    [ipv4, { address: '10.1.1.1', family: 4 }],
    [ipv4, { address: '::1', family: 6 }],
    [{ address: '::ffff:192.168.1.1', family: 6 }],
    [{ address: 'fe80::1', family: 6 }],
    [{ address: 'fc00::1', family: 6 }],
  ].entries()) {
    const blocked = i % 2 ? config.smtpHost : config.imapHost
    resolve.mock.mockImplementation(async (host) => (host === blocked ? answer : [ipv4]))
    const result = await call('connect', { config: { ...config, email: 'user' + i + '@example.test' } })
    assert.equal(result.status, 400)
    assert.equal(result.cookie, undefined)
  }
  assert.equal(connect.mock.callCount(), 1)
})

test('the same account ID in two browser sessions and two accounts in one session stay isolated', async (t) => {
  const { call, login, boxes } = await fixture(t)
  const first = await login(),
    second = await login()
  assert.notEqual(first, second)
  const otherConfig = { ...config, email: 'second@example.test', smtpPort: 587 }
  const joined = await call('connect', { account: other, config: otherConfig }, first)
  assert.equal(joined.status, 200)
  assert.equal(joined.cookie, undefined)
  assert.deepEqual((await call('status', { account: other }, second)).data, { connected: false })
  assert.deepEqual((await call('status', { account: other }, first)).data, {
    connected: true,
    email: otherConfig.email,
  })
  for (const [cookie, data] of [
    ['', {}],
    [second, { account: other }],
    [first, { email: otherConfig.email }],
  ]) {
    const denied = await call('sync', { limit: 10, ...data }, cookie)
    assert.equal(denied.status, 401)
    assert.equal(denied.data.code, 'DISCONNECTED')
  }
  assert.equal((await call('sync', { limit: 50, email: config.email.toUpperCase() }, second)).status, 200)
  assert.deepEqual(
    boxes.map((box) => box.sync.mock.callCount()),
    [0, 1, 0],
  )
  for (let i = 0; i < 2; i++)
    assert.deepEqual((await call('disconnect', {}, first)).data, { connected: false })
  assert.deepEqual(
    boxes.map((box) => box.close.mock.callCount()),
    [1, 0, 0],
  )
  assert.equal((await call('sync', { limit: 30 }, first)).status, 401)
  assert.equal((await call('status', {}, second)).data.connected, true)
  assert.equal((await call('status', { account: other }, first)).data.connected, true)
})

test('status polling cannot keep an idle mailbox alive or close a recently used mailbox', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  const second = { account: other, email: 'second@example.test' }
  const added = await call('connect', { ...second, config: { ...config, email: second.email } }, cookie)
  assert.equal(added.status, 200)
  now += 29 * 60_000
  assert.equal((await call('status', {}, cookie)).data.connected, true)
  assert.equal((await call('sync', { ...second, limit: 50 }, cookie)).status, 200)
  now += 2 * 60_000
  assert.equal((await call('status', {}, cookie)).data.connected, false)
  assert.equal((await call('status', second, cookie)).data.connected, true)
  assert.equal(boxes[0].close.mock.callCount(), 1)
  assert.equal(boxes[1].close.mock.callCount(), 0)
})

test('invalid message operations and malformed drafts are rejected before the mailbox is touched', async (t) => {
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  const id = 'inbox:1:25'
  for (const [op, data] of [
    ['sync', { limit: 501 }],
    ['read', { id: 'inbox:0:25' }],
    ['mutate', { id, patch: { unread: 'false' } }],
    ['mutate', { id, patch: { folder: 'other' } }],
    ['mutate', { id, patch: { unread: false, starred: true } }],
    ['send', { draft: { ...draft, subject: 'bad\r\nSubject: injected' } }],
    ['send', { draft: { ...draft, to: [] } }],
    ['send', { draft: { ...draft, files: [{ ...draft.files[0], name: 'folder/file.txt' }] } }],
  ])
    assert.equal((await call(op, data, cookie)).status, 400)
  for (const op of ['sync', 'read', 'mutate', 'send']) assert.equal(boxes[0][op].mock.callCount(), 0)
  assert.equal((await call('read', { id }, cookie)).status, 200)
  assert.equal((await call('mutate', { id, patch: { starred: true } }, cookie)).status, 200)
  assert.deepEqual(boxes[0].mutate.mock.calls[0].arguments, [id, { starred: true }])
})

test('历史分页仅接受与目录匹配的、有界的 UID 游标，历史和首屏不能混用', async t => {
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  const focus = 'custom-' + 'b'.repeat(24)
  const cursor = { inbox: 'inbox:44:71', [focus]: focus + ':45:72' }
  const tooMany = Object.fromEntries(Array.from({ length: 14 }, (_, i) => {
    const key = 'custom-' + String(i).padStart(24, '0')
    return [key, key + ':45:72']
  }))
  for (const before of [null, [], {}, 'inbox:1:2', { inbox: 2 }, { inbox: 'sent:44:71' },
    { inbox: 'inbox:0:71' }, { inbox: 'inbox:1:*' }, { inbox: 'inbox:1:4294967296' },
    { INBOX: 'INBOX:44:71' }, { constructor: 'constructor:44:71' }, tooMany])
    assert.equal((await call('sync', { limit: 50, before }, cookie)).status, 400)
  assert.equal((await call('sync', { limit: 50, before: cursor, focus }, cookie)).status, 400)
  assert.equal(boxes[0].sync.mock.callCount(), 0)
  assert.equal((await call('sync', { limit: 50, before: cursor }, cookie)).status, 200)
  assert.deepEqual(boxes[0].sync.mock.calls[0].arguments, [50, undefined, cursor])
})

test('permanent deletion requires one explicit trash UID in the authenticated account', async (t) => {
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  const id = 'trash:12:34'
  const patch = { purge: true }
  for (const invalid of [
    'inbox:12:34', 'sent:12:34', 'archive:12:34', 'trash:12:*', 'trash:12:34,35',
    'trash:12:34:35', 'trash:0:34', 'trash:12:4294967296', 'trash:4294967296:34',
  ]) assert.equal((await call('mutate', { id: invalid, patch }, cookie)).status, 400)
  for (const invalid of [{ purge: 'true' }, { purge: false }, { ...patch, folder: 'trash' }])
    assert.equal((await call('mutate', { id, patch: invalid }, cookie)).status, 400)
  assert.equal((await call('mutate', { id, patch, account: other }, cookie)).status, 401)
  assert.equal((await call('mutate', { id, patch, email: 'second@example.test' }, cookie)).status, 401)
  const mutate = boxes[0].mutate
  assert.equal(mutate.mock.callCount(), 0)
  mutate.mock.mockImplementationOnce(async () => ({ id: null, purged: true }))
  const result = await call('mutate', { id, patch }, cookie)
  assert.equal(result.status, 200)
  assert.deepEqual(result.data, { id: null, purged: true })
  assert.deepEqual(mutate.mock.calls[0].arguments, [id, patch])
})

test('concurrent identical sends return one result and delivery IDs cannot be reused for edited drafts', async (t) => {
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  const send = () => call('send', { draft }, cookie)
  boxes[0].send.mock.mockImplementationOnce(async () => {
    await setImmediate()
    return delivery
  })
  const results = await Promise.all([send(), send()])
  for (const result of results) {
    assert.equal(result.status, 200)
    assert.deepEqual(result.data, delivery)
  }
  const changed = { ...draft, files: [{ ...draft.files[0], base64: 'AwQ=' }] }
  assert.equal((await call('send', { draft: changed }, cookie)).status, 400)
  assert.equal(boxes[0].send.mock.callCount(), 1)
  const otherCookie = await login()
  assert.equal((await call('send', { draft }, otherCookie)).status, 200)
  assert.equal(boxes[1].send.mock.callCount(), 1)
})

test('uncertain SMTP delivery blocks retries, while an explicit rejection can be retried', async (t) => {
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  const { send } = boxes[0]
  const fail = (code) => async () => {
    throw Object.assign(new Error(config.password), { code, publicMessage: '请核对发件结果。' })
  }
  send.mock.mockImplementationOnce(fail('SEND_UNKNOWN'))
  const first = await call('send', { draft }, cookie)
  assert.equal(first.status, 502)
  assert.equal(first.data.code, 'SEND_UNKNOWN')
  const retry = await call('send', { draft }, cookie)
  assert.equal(retry.status, 409)
  assert.equal(retry.data.code, 'SEND_UNKNOWN')
  assert.equal(send.mock.callCount(), 1)
  const data = { draft: { ...draft, requestId: 'test-2' } }
  send.mock.mockImplementationOnce(fail('REJECTED'))
  assert.equal((await call('send', data, cookie)).data.code, 'REJECTED')
  assert.deepEqual((await call('send', data, cookie)).data, delivery)
  assert.equal(send.mock.callCount(), 3)
})

test('private connection and operation failures are redacted and do not poison the session queue', async (t) => {
  const { call, connect, login, boxes } = await fixture(t)
  const cookie = await login()
  const fail = async () => {
    throw Object.assign(new Error(config.password), { code: 'PRIVATE', status: 403 })
  }
  connect.mock.mockImplementationOnce(fail)
  const failed = await call('connect', { config }, cookie)
  assert.equal(failed.status, 502)
  assert.equal(failed.data.code, 'UNAVAILABLE')
  assert.equal(failed.cookie, undefined)
  assert.equal(boxes[0].close.mock.callCount(), 0)
  boxes[0].sync.mock.mockImplementationOnce(fail)
  const unavailable = await call('sync', { limit: 1 }, cookie)
  assert.equal(unavailable.status, 502)
  assert.equal(unavailable.data.code, 'UNAVAILABLE')
  assert.deepEqual((await call('sync', { limit: 1 }, cookie)).data, { messages: [], hasMore: false })
  assert.equal((await call('connect', { config }, cookie)).status, 200)
  assert.equal(boxes[0].close.mock.callCount(), 1)
})

test('re-authenticating the same account keeps delivery receipts within its session', async (t) => {
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  assert.deepEqual((await call('send', { draft }, cookie)).data, delivery)
  await call('disconnect', {}, cookie)
  assert.equal((await call('status', {}, cookie)).data.connected, false)
  const reconnect = await call('connect', { config }, cookie)
  assert.equal(reconnect.status, 200)
  assert.equal(reconnect.cookie, undefined)
  assert.deepEqual((await call('send', { draft }, cookie)).data, delivery)
  assert.equal(boxes[0].close.mock.callCount(), 1)
  assert.equal(boxes[1].send.mock.callCount(), 0)
})

test('原邮箱草稿接口沿用会话与账号边界，未配置时返回仅本地模式', async t => {
  const { call, login, boxes } = await fixture(t)
  const cookie = await login()
  const box = boxes[0]
  const remoteId = 'd:' + 'a'.repeat(24) + ':123:45'
  const scope = '1'.repeat(24)
  assert.deepEqual((await call('drafts/list', {}, cookie)).data, { supported: false, drafts: [] })
  assert.equal((await call('drafts/delete', { remoteId }, cookie)).data.code, 'DRAFT_UNSUPPORTED')
  const row = { remoteId, date: 1790000000000, to: '', subject: '新草稿', hasFiles: false }
  const payload = { id: 'draft-1', date: row.date, to: '', subject: row.subject, body: '正文', files: [] }
  Object.assign(box, {
    listDrafts: async () => ({ supported: true, scope, drafts: [row] }),
    saveDraft: t.mock.fn(async () => ({ remoteId, scope })),
    readDraft: t.mock.fn(async () => ({ draft: { ...row, ...payload } })),
    checkDraft: t.mock.fn(async () => ({ current: true })),
    deleteDraft: t.mock.fn(async () => ({ deleted: true })),
  })
  assert.equal((await call('drafts/read', { remoteId })).status, 401)
  assert.equal((await call('drafts/delete', { remoteId, account: other }, cookie)).status, 401)
  assert.equal((await call('drafts/save', { draft: payload, email: 'other@example.test' }, cookie)).status, 401)
  for (const op of ['read', 'check', 'delete', 'save']) {
    for (const id of ['inbox:1:1', remoteId + ':1', remoteId + '000000000', '', null]) {
      assert.equal((await call('drafts/' + op, { draft: payload, remoteId: id }, cookie)).status, 400)
    }
  }
  for (const patch of [
    { to: ['bob@example.test'] }, { cc: 'unfinished@' }, { bcc: 'foo@a.test\r\nTo: hidden@b.test' },
    { to: 'foo@a.test', bcc: 'FOO@a.test' }, { id: 'oops\r\nCc: bad' }, { date: -1 },
    { subject: 'bad\r\nTo: bob@example.test' }, { files: [{ ...draft.files[0], base64: '%%%%' }] },
  ]) {
    assert.equal((await call('drafts/save', { draft: { ...payload, ...patch } }, cookie)).status, 400)
  }
  for (const key of ['saveDraft', 'deleteDraft', 'readDraft', 'checkDraft']) assert.equal(box[key].mock.callCount(), 0)
  assert.deepEqual((await call('drafts/save', { draft: payload }, cookie)).data, { remoteId, scope })
  assert.equal(box.saveDraft.mock.calls[0].arguments[0].to, '')
  const large = { ...payload, cc: 'abc@example.test', bcc: 'hidden@example.test',
    files: [{ ...draft.files[0], base64: Buffer.alloc(8192).toString('base64') }] }
  assert.deepEqual((await call('drafts/save', { draft: large, remoteId }, cookie)).data, { remoteId, scope })
  const [stored, previous] = box.saveDraft.mock.calls[1].arguments
  assert.equal(previous, remoteId)
  assert.equal(stored.bcc, large.bcc)
  assert.deepEqual(stored.files, large.files)
  assert.deepEqual((await call('drafts/list', {}, cookie)).data, { supported: true, scope, drafts: [row] })
  assert.equal((await call('drafts/read', { remoteId }, cookie)).data.draft.body, payload.body)
  assert.deepEqual((await call('drafts/check', { remoteId }, cookie)).data, { current: true })
  assert.deepEqual((await call('drafts/delete', { remoteId }, cookie)).data, { deleted: true })
  for (const key of ['readDraft', 'checkDraft', 'deleteDraft']) assert.deepEqual(box[key].mock.calls[0].arguments, [remoteId])
  assert.equal(box.send.mock.callCount(), 0)
})

test('不同会话不能并发替换同一邮箱的草稿，失败后释放写入锁', async t => {
  const { call, login, boxes } = await fixture(t)
  const [first, second] = [await login(), await login()]
  const remoteId = 'd:' + 'b'.repeat(24) + ':8:90'
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  for (const box of boxes) box.listDrafts = async () => ({ supported: true, drafts: [] })
  boxes[0].deleteDraft = async () => { started.resolve(); return pending.promise }
  boxes[1].deleteDraft = t.mock.fn(async () => ({ deleted: true }))
  const removing = call('drafts/delete', { remoteId }, first)
  await started.promise
  assert.equal((await call('drafts/delete', { remoteId }, second)).data.code, 'DRAFT_BUSY')
  assert.equal(boxes[1].deleteDraft.mock.callCount(), 0)
  pending.reject(new Error('fixture-private-message'))
  assert.equal((await removing).status, 502)
  assert.equal((await call('drafts/delete', { remoteId }, second)).status, 200)
})
