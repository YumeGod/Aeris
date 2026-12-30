import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createOAuth } from '../../server/auth/oauth.mjs'

const binding = 'private-browser-cookie'
const code = 'private-authorization-code'
const personalTenant = '9188040d-6c67-4c5b-b112-36a304b66dad'
const email = 'lin@example.test'
const tokens = {
  id_token: 'private-id-token',
  access_token: 'private-access-1',
  refresh_token: 'private-refresh-1',
  expires_in: 120,
}
const services = {
  google: {
    client: { id: 'aeris-fixture.apps.googleusercontent.com', secret: 'private-client-secret' },
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile https://mail.google.com/',
    origin: 'http://localhost:5173',
    redirect: 'http://127.0.0.1:5173/api/mail/oauth/google/callback',
    profile: { imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465 },
  },
  microsoft: {
    client: { id: '11111111-2222-3333-4444-555555555555' },
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope:
      'openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    origin: 'http://127.0.0.1:5173',
    redirect: 'http://localhost:5173/api/mail/oauth/microsoft/callback',
    profile: {
      imapHost: 'outlook.office365.com',
      imapPort: 993,
      smtpHost: 'smtp.office365.com',
      smtpPort: 587,
    },
  },
}

function response(body, status = 200) {
  return { ok: status === 200, status, json: async () => body }
}

function failure(code = 'OAUTH', status = 400) {
  return (err) => {
    assert.equal(err.code, code)
    assert.equal(err.status, status)
    assert.ok(err.publicMessage)
    assert.doesNotMatch(err.stack + JSON.stringify(err), /private-/)
    return true
  }
}

// No user settings, external token exchange, or remote signing keys are used.
function fixture(t, provider = 'google') {
  const service = services[provider]
  const registrations = new Map([[provider, service.client]])
  const clients = {
    get: (key) => registrations.get(key),
    save: t.mock.fn((key, value) => registrations.set(key, value)),
  }
  const identity = { sub: 'user-1', email: email.toUpperCase(), name: '林澈' }
  if (provider === 'microsoft') identity.tid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const verify = t.mock.fn(async () => identity)
  const fetcher = t.mock.fn(async () => response(tokens))
  const oauth = createOAuth({ clients, fetcher, verify })
  t.after(() => oauth.close())
  const start = (fields = {}) => oauth.start({ provider, ...fields }, service.origin, 5173, binding)
  const authorize = (fields) => new URL(start(fields).url).searchParams
  function callbackURL(params, result = { code }) {
    const url = new URL(params.get('redirect_uri'))
    url.search = new URLSearchParams({ state: params.get('state'), ...result })
    return url
  }
  function callback(params = authorize(), result) {
    const location = oauth.callback(callbackURL(params, result), provider)
    assert.doesNotMatch(location, /private-/)
    const target = new URL(location)
    assert.equal(target.origin, service.origin)
    assert.equal(target.pathname, '/')
    assert.equal(target.search, '')
    assert.match(target.hash, /^#aeris-oauth=[\w-]{43}$/)
    return target.hash.slice('#aeris-oauth='.length)
  }
  return { oauth, start, authorize, callbackURL, callback, registrations, clients, identity, verify, fetcher }
}

for (const [provider, service] of Object.entries(services)) {
  test(provider + ' issues a scoped PKCE login and returns only the matching account profile', async (t) => {
    const { authorize, callback, oauth, fetcher, verify } = fixture(t, provider)
    const login = new URL(oauth.start({ provider, expected: email }, service.origin, 5173, binding).url)
    assert.equal(login.origin + login.pathname, service.authorize)
    assert.doesNotMatch(login.href, /private-|code_verifier|client_secret/)
    const p = login.searchParams
    assert.equal(p.get('response_type'), 'code')
    assert.equal(p.get('client_id'), service.client.id)
    assert.equal(p.get('login_hint'), email)
    assert.equal(p.get('redirect_uri'), service.redirect)
    assert.deepEqual(p.get('scope').split(' ').sort(), service.scope.split(' ').sort())
    assert.equal(p.get('code_challenge_method'), 'S256')
    assert.match(p.get('prompt'), /select_account/)
    if (provider === 'google') {
      assert.equal(p.get('access_type'), 'offline')
      assert.match(p.get('prompt'), /consent/)
    }
    const next = authorize()
    for (const key of ['state', 'nonce', 'code_challenge']) {
      assert.match(p.get(key), /^[\w-]{43}$/)
      assert.notEqual(p.get(key), next.get(key))
    }
    const ticket = callback(p)
    assert.equal(fetcher.mock.callCount(), 0)
    const result = await oauth.finish(ticket, binding)
    const [endpoint, request] = fetcher.mock.calls[0].arguments
    assert.equal(endpoint, service.token)
    assert.equal(request.method, 'POST')
    assert.equal(request.redirect, 'error')
    const form = request.body
    assert.equal(form.get('client_id'), service.client.id)
    assert.equal(form.get('client_secret'), service.client.secret ?? null)
    assert.equal(form.get('redirect_uri'), service.redirect)
    assert.equal(form.get('grant_type'), 'authorization_code')
    assert.equal(form.get('code'), code)
    const challenge = createHash('sha256').update(form.get('code_verifier')).digest('base64url')
    assert.equal(challenge, p.get('code_challenge'))
    assert.deepEqual(verify.mock.calls[0].arguments, [
      provider,
      tokens.id_token,
      service.client.id,
      p.get('nonce'),
    ])
    assert.deepEqual(result.profile, { provider, email, name: '林澈', ...service.profile })
    assert.match(result.id, /^mail-[a-f0-9]{32}$/)
    assert.doesNotMatch(JSON.stringify(result), /private-/)
    assert.equal((await oauth.finish(callback(next), binding)).id, result.id)
  })
}

test('setup is explicit, validates the client, and stores only application registration fields', (t) => {
  const { start, registrations, clients } = fixture(t)
  registrations.clear()
  assert.deepEqual(start(), { setupRequired: true, redirectUri: services.google.redirect })
  assert.throws(() => start({ setup: { id: 'invalid' } }), failure())
  assert.equal(clients.save.mock.callCount(), 0)
  assert.ok(start({ setup: { ...services.google.client, password: 'private-password', code } }).url)
  assert.deepEqual(clients.save.mock.calls[0].arguments, ['google', services.google.client])
})

test('wrong provider, origin, path or state cannot consume the flow. Tickets are browser-bound and single-use', async (t) => {
  const { authorize, callbackURL, callback, oauth, fetcher } = fixture(t)
  const p = authorize()
  const invalid = '/#aeris-oauth=expired'
  assert.equal(oauth.callback(callbackURL(p), 'microsoft'), invalid)
  for (const change of [
    { hostname: 'localhost' },
    { port: '8123' },
    { pathname: '/wrong' },
    { search: '?state=invalid' },
  ]) {
    assert.equal(oauth.callback(Object.assign(callbackURL(p), change), 'google'), invalid)
  }
  const ticket = callback(p)
  assert.equal(oauth.callback(callbackURL(p), 'google'), invalid)
  for (const wrong of ['', undefined, 'different-session'])
    await assert.rejects(oauth.finish(ticket, wrong), failure())
  assert.equal(fetcher.mock.callCount(), 0)
  const first = oauth.finish(ticket, binding)
  await assert.rejects(oauth.finish(ticket, binding), failure())
  assert.equal((await first).profile.email, email)
  assert.equal(fetcher.mock.callCount(), 1)
})

test('cancellation, missing codes and oversized codes do not trigger token requests', async (t) => {
  const { callback, oauth, fetcher } = fixture(t)
  const denied = callback(undefined, { error: 'access_denied', error_description: 'private-denial', code })
  await assert.rejects(oauth.finish(denied, binding), failure('DENIED'))
  await assert.rejects(oauth.finish(denied, binding), failure())
  for (const fields of [{}, { code: 'x'.repeat(8193) }]) {
    await assert.rejects(oauth.finish(callback(undefined, fields), binding), failure())
  }
  assert.equal(fetcher.mock.callCount(), 0)
})

test('login state and redemption ticket expire independently. Closing invalidates both', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { authorize, callbackURL, callback, oauth, fetcher } = fixture(t)
  const pending = callbackURL(authorize())
  now += 600_001
  assert.equal(oauth.callback(pending, 'google'), '/#aeris-oauth=expired')
  const ticket = callback()
  now += 120_001
  await assert.rejects(oauth.finish(ticket, binding), failure())
  const fresh = callback()
  const open = callbackURL(authorize())
  oauth.close()
  assert.equal(oauth.callback(open, 'google'), '/#aeris-oauth=expired')
  await assert.rejects(oauth.finish(fresh, binding), failure())
  assert.equal(fetcher.mock.callCount(), 0)
})

test('the verified email must match the requested account, including Microsoft personal accounts', async (t) => {
  const { oauth, identity, authorize, callback } = fixture(t, 'microsoft')
  assert.throws(() => authorize({ expected: 'one@example.test two@example.test' }), failure())
  await assert.rejects(
    oauth.finish(callback(authorize({ expected: 'other@example.test' })), binding),
    failure(),
  )
  const business = await oauth.finish(callback(), binding)
  delete identity.email
  await assert.rejects(oauth.finish(callback(), binding), failure())
  identity.preferred_username = email
  identity.tid = personalTenant
  const personal = await oauth.finish(callback(authorize({ expected: email.toUpperCase() })), binding)
  assert.notEqual(personal.id, business.id)
  assert.equal(personal.profile.email, email)
  assert.equal(personal.profile.smtpHost, 'smtp-mail.outlook.com')
})

test('provider, transport and identity failures never disclose private details or allow ticket retries', async (t) => {
  const { oauth, fetcher, verify, callback } = fixture(t)
  const fail = async () => {
    throw new Error('private-upstream-error')
  }
  for (const [request, check] of [
    [fail, failure('UNAVAILABLE', 502)],
    [async () => response({ error_description: 'private-denial' }, 400), failure()],
    [async () => response({ error: 'private-busy' }, 429), failure('UNAVAILABLE', 502)],
  ]) {
    fetcher.mock.mockImplementationOnce(request)
    const ticket = callback()
    await assert.rejects(oauth.finish(ticket, binding), check)
    await assert.rejects(oauth.finish(ticket, binding), failure())
  }
  assert.equal(verify.mock.callCount(), 0)
  verify.mock.mockImplementationOnce(fail)
  await assert.rejects(oauth.finish(callback(), binding), failure())
})

test('concurrent refreshes share one exchange, rotate the refresh token and retain it when omitted later', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { oauth, callback, fetcher } = fixture(t)
  const { getAccessToken } = await oauth.finish(callback(), binding)
  now += 59_000
  assert.equal(await getAccessToken(), tokens.access_token)
  assert.equal(fetcher.mock.callCount(), 1)
  now += 2_000
  fetcher.mock.mockImplementationOnce(async () =>
    response({ access_token: 'private-access-2', refresh_token: 'private-refresh-2' }),
  )
  const results = await Promise.all([getAccessToken(), getAccessToken(), getAccessToken(true)])
  assert.deepEqual(results, Array(3).fill('private-access-2'))
  assert.equal(fetcher.mock.callCount(), 2)
  for (const access_token of ['private-access-3', 'private-access-4']) {
    fetcher.mock.mockImplementationOnce(async () => response({ access_token }))
    assert.equal(await getAccessToken(true), access_token)
    assert.equal(await getAccessToken(), access_token)
  }
  const grants = fetcher.mock.calls.slice(1).map((call) => call.arguments[1].body)
  assert.ok(grants.every((form) => form.get('grant_type') === 'refresh_token' && !form.has('code')))
  assert.deepEqual(
    grants.map((form) => form.get('refresh_token')),
    [tokens.refresh_token, 'private-refresh-2', 'private-refresh-2'],
  )
})

test('temporary refresh failure permits a retry. Invalid grants or missing refresh tokens require login', async (t) => {
  const { oauth, callback, fetcher } = fixture(t, 'microsoft')
  const { getAccessToken } = await oauth.finish(callback(), binding)
  fetcher.mock.mockImplementationOnce(async () => response({ error: 'private-outage' }, 503))
  await assert.rejects(getAccessToken(true), failure('UNAVAILABLE', 502))
  assert.equal(await getAccessToken(true), tokens.access_token)
  fetcher.mock.mockImplementationOnce(async () => response({ error: 'private-denied' }, 400))
  await assert.rejects(getAccessToken(true), failure('DISCONNECTED', 401))
  fetcher.mock.mockImplementationOnce(async () => response({ ...tokens, refresh_token: undefined }))
  const second = await oauth.finish(callback(), binding)
  assert.equal(second.getRefreshToken(), undefined)
  assert.equal(await second.getAccessToken(), tokens.access_token)
  const count = fetcher.mock.callCount()
  await assert.rejects(second.getAccessToken(true), failure('DISCONNECTED', 401))
  assert.equal(fetcher.mock.callCount(), count)
})

test('finish publishes a rotated grant only after persistence, including to concurrent cached readers', async t => {
  const { oauth, callback, fetcher } = fixture(t)
  const identity = await oauth.finish(callback(), binding)
  assert.equal(identity.getRefreshToken(), tokens.refresh_token)
  const started = Promise.withResolvers()
  const written = Promise.withResolvers()
  const events = []
  identity.onRefresh(async next => {
    events.push(next)
    started.resolve()
    await written.promise
    events.push('committed')
  })
  fetcher.mock.mockImplementationOnce(async () => response({
    access_token: 'private-access-2', refresh_token: 'private-refresh-2',
  }))
  const read = async force => {
    const access = await identity.getAccessToken(force)
    events.push('released')
    return access
  }
  const forced = read(true)
  await started.promise
  const others = [read(false), read(true)]
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ['private-refresh-2'])
  assert.equal(fetcher.mock.callCount(), 2)
  assert.equal(identity.getRefreshToken(), tokens.refresh_token)
  written.resolve()
  assert.deepEqual(await Promise.all([forced, ...others]), Array(3).fill('private-access-2'))
  assert.deepEqual(events, ['private-refresh-2', 'committed', 'released', 'released', 'released'])
  assert.equal(identity.getRefreshToken(), 'private-refresh-2')
  assert.doesNotMatch(JSON.stringify(identity), /private-/)
})

for (const [provider, service] of Object.entries(services)) {
  test(provider + ' resume exchanges only the stored grant and rotates it without another identity check', async t => {
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const { oauth, fetcher, verify } = fixture(t, provider)
    const save = t.mock.fn(async () => {})
    const profile = { provider, email, token: 'https://ignored.example.test/token' }
    const getAccessToken = oauth.resume(profile, 'private-stored', save)
    assert.equal(typeof getAccessToken, 'function')
    assert.equal(fetcher.mock.callCount(), 0)
    const first = await Promise.all([getAccessToken(), getAccessToken(true), getAccessToken()])
    assert.deepEqual(first, Array(3).fill(tokens.access_token))
    assert.equal(await getAccessToken(), tokens.access_token)
    assert.equal(fetcher.mock.callCount(), 1)
    const [endpoint, request] = fetcher.mock.calls[0].arguments
    assert.equal(endpoint, service.token)
    assert.equal(request.redirect, 'error')
    assert.deepEqual(Object.fromEntries(request.body), {
      client_id: service.client.id,
      ...(service.client.secret ? { client_secret: service.client.secret } : {}),
      grant_type: 'refresh_token', refresh_token: 'private-stored',
    })
    assert.deepEqual(save.mock.calls.map(c => c.arguments), [[tokens.refresh_token]])
    now += 61_000
    fetcher.mock.mockImplementationOnce(async () => response({ access_token: 'private-access-2' }))
    assert.equal(await getAccessToken(), 'private-access-2')
    assert.equal(await getAccessToken(true), tokens.access_token)
    assert.equal(save.mock.callCount(), 1)
    assert.deepEqual(fetcher.mock.calls.slice(1).map(c => c.arguments[1].body.get('refresh_token')),
      [tokens.refresh_token, tokens.refresh_token])
    assert.equal(verify.mock.callCount(), 0)
  })
}

test('resume rejects invalid providers, unavailable clients and malformed stored credentials before network I/O', t => {
  const { oauth, fetcher, registrations } = fixture(t)
  const profile = { provider: 'google' }
  for (const provider of [undefined, 'constructor', '__proto__', 'custom', ['google']])
    assert.throws(() => oauth.resume({ provider }, tokens.refresh_token), failure())
  for (const grant of [undefined, '', 'private-invalid\r\n', {}])
    assert.throws(() => oauth.resume(profile, grant), failure('DISCONNECTED', 401))
  registrations.set('google', { id: 'invalid', secret: 'private-ignored' })
  assert.throws(() => oauth.resume(profile, tokens.refresh_token), failure())
  registrations.clear()
  assert.throws(() => oauth.resume(profile, tokens.refresh_token), failure())
  assert.equal(fetcher.mock.callCount(), 0)
})

test('failed resume exchanges are shared, retryable on outage and redacted on revocation', async t => {
  const { oauth, fetcher } = fixture(t)
  const save = t.mock.fn(async () => {})
  const get = oauth.resume({ provider: 'google' }, tokens.refresh_token, save)
  fetcher.mock.mockImplementationOnce(async () => response({ error: 'private-overloaded' }, 503))
  await Promise.all([get(), get(true)].map(p => assert.rejects(p, failure('UNAVAILABLE', 502))))
  assert.equal(fetcher.mock.callCount(), 1)
  assert.equal(await get(), tokens.access_token)
  fetcher.mock.mockImplementationOnce(async () => response({ error: 'private-revoked' }, 400))
  await assert.rejects(get(true), failure('DISCONNECTED', 401))
  assert.equal(save.mock.callCount(), 0)
})

test('a failed write withholds the access token and retries persistence without reusing a spent grant', async t => {
  const { oauth, fetcher } = fixture(t, 'microsoft')
  const save = t.mock.fn(async () => {})
  save.mock.mockImplementationOnce(async () => { throw new Error('private-storage-error') })
  const get = oauth.resume({ provider: 'microsoft' }, 'private-stored', save)
  await Promise.all([get(), get()].map(p => assert.rejects(p, failure('UNAVAILABLE', 502))))
  assert.equal(save.mock.callCount(), 1)
  assert.deepEqual(await Promise.all([get(), get(true)]), [tokens.access_token, tokens.access_token])
  assert.deepEqual(save.mock.calls.map(c => c.arguments), [[tokens.refresh_token], [tokens.refresh_token]])
  assert.equal(fetcher.mock.callCount(), 1)
  await get(true)
  assert.equal(fetcher.mock.calls[1].arguments[1].body.get('refresh_token'), tokens.refresh_token)
  assert.equal(save.mock.callCount(), 2)
})

test('verify signed OIDC identities from both services against their own issuer, audience and nonce', async t => {
  const { generateKeyPair, SignJWT, exportJWK } = await import('jose')
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...await exportJWK(publicKey), alg: 'RS256', kid: 'test-key', use: 'sig' }
  const remote = t.mock.method(globalThis, 'fetch', async () => Response.json({ keys: [jwk] }))
  for (const provider of ['google', 'microsoft']) {
    const { client, origin } = services[provider]
    const claims = provider === 'google'
      ? { iss: 'https://accounts.google.com', email_verified: true }
      : { iss: 'https://login.microsoftonline.com/' + personalTenant + '/v2.0', tid: personalTenant }
    let id_token
    const auth = createOAuth({
      clients: { get: () => client },
      fetcher: async () => Response.json({ ...tokens, id_token }),
    })
    async function login(changes) {
      const url = new URL(auth.start({ provider }, origin, 5173, binding).url)
      const params = url.searchParams
      const redirect = new URL(params.get('redirect_uri'))
      redirect.search = new URLSearchParams({ code, state: params.get('state') })
      const ticket = auth.callback(redirect, provider).split('=')[1]
      id_token = await new SignJWT({ ...claims, email, aud: client.id, sub: 'signed-identity',
        nonce: params.get('nonce'), ...changes })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
        .setIssuedAt().setExpirationTime('5m').sign(privateKey)
      return auth.finish(ticket, binding)
    }
    assert.equal((await login({})).profile.email, email)
    for (const changes of [
      { nonce: 'other-session' }, { aud: 'other-client' }, { iss: 'https://other.example.test' },
      { azp: 'other-client' }, { aud: [client.id, 'other-client'] },
      provider === 'google' ? { email_verified: false } : { tid: 'not-a-tenant' },
    ]) await assert.rejects(login(changes), failure())
    auth.close()
  }
  assert.deepEqual(remote.mock.calls.map(c => String(c.arguments[0])), [
    'https://www.googleapis.com/oauth2/v3/certs',
    'https://login.microsoftonline.com/common/discovery/v2.0/keys',
  ])
})
