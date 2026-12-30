import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { createRemoteJWKSet, jwtVerify } from 'jose'

const microsoft = 'https://login.microsoftonline.com'
const personalTenant = '9188040d-6c67-4c5b-b112-36a304b66dad'
const providers = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    keys: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
    scope: 'openid email profile https://mail.google.com/',
  },
  microsoft: {
    authorize: microsoft + '/common/oauth2/v2.0/authorize',
    token: microsoft + '/common/oauth2/v2.0/token',
    keys: createRemoteJWKSet(new URL(microsoft + '/common/discovery/v2.0/keys')),
    scope: 'openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
  },
}
const nonce = () => randomBytes(32).toString('base64url')
const sha256 = value => createHash('sha256').update(value)
const guid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
const secret = s => typeof s === 'string' && s.length > 0 && s.length < 1024 && !/[\s\x00-\x1f]/.test(s)
const validRefresh = value => typeof value === 'string' && value.length > 0 && !/[\s\x00-\x1f\x7f]/.test(value)
const fail = (publicMessage, code = 'OAUTH', status = 400) =>
  Object.assign(new Error(publicMessage), { publicMessage, code, status })
const expired = () => fail('这次授权已失效，请在原浏览器重新登录。')
const revoked = () => fail('邮箱授权已失效，请重新登录。', 'DISCONNECTED', 401)
const temporary = () => fail('暂时无法连接授权服务，请稍后重试。', 'UNAVAILABLE', 502)
const redirect = (provider, port) =>
  'http://' + (provider === 'google' ? '127.0.0.1' : 'localhost') + ':' + port + '/api/mail/oauth/' + provider + '/callback'

export function validClient(provider, client) {
  return !!client && (provider === 'google'
    ? typeof client.id === 'string' && /^[\w.-]{1,220}\.apps\.googleusercontent\.com$/.test(client.id) && secret(client.secret)
    : typeof client.id === 'string' && guid.test(client.id) && (!client.secret || secret(client.secret)))
}

// Client registration is machine-local. Never write user grants, refresh
// tokens, passwords or authorization codes to this directory or the bundle.
export function clientStore(directory = join(homedir(), '.config', 'aeris'), env = process.env) {
  function read(file) {
    try { return readFileSync(file, 'utf8') }
    catch (e) { if (e.code !== 'ENOENT') throw e }
  }
  function configured(provider) {
    const local = parseEnv(read(new URL('../../.env.local', import.meta.url)) ?? '')
    const prefix = 'AERIS_' + provider.toUpperCase() + '_CLIENT_'
    const id = env[prefix + 'ID'] ?? local[prefix + 'ID']
    const key = env[prefix + 'SECRET'] ?? local[prefix + 'SECRET']
    if (id || key) return { id, secret: key }
    const contents = read(join(directory, provider + '.json'))
    return contents ? JSON.parse(contents) : undefined
  }
  return {
    get: configured,
    save(provider, client) {
      if (configured(provider)) throw fail('本机已有此应用配置，请检查配置文件。')
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const path = join(directory, provider + '.json')
      writeFileSync(path, JSON.stringify(client), { flag: 'wx', mode: 0o600 })
      chmodSync(path, 0o600)
    },
  }
}

async function verifyIdentity(provider, idToken, clientId, expectedNonce) {
  const { payload } = await jwtVerify(idToken, providers[provider].keys, {
    audience: clientId, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub', 'iss', 'nonce'],
    clockTolerance: 30, maxTokenAge: '10m',
  })
  if (payload.nonce !== expectedNonce || typeof payload.sub !== 'string' || !payload.sub ||
      (payload.azp && payload.azp !== clientId) ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId)) throw expired()
  if (provider === 'google') {
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(payload.iss) || payload.email_verified !== true)
      throw expired()
  } else if (!guid.test(payload.tid) || payload.iss !== microsoft + '/' + payload.tid + '/v2.0') {
    throw expired()
  }
  return payload
}

export function createOAuth({ clients = clientStore(), fetcher = fetch, verify = verifyIdentity } = {}) {
  const flows = new Map()
  const returns = new Map()
  function prune() {
    for (const map of [flows, returns]) {
      for (const [key, flow] of map) if (flow.expires <= Date.now()) map.delete(key)
    }
  }
  function clientFor(provider, setup) {
    if (typeof provider !== 'string' || !Object.hasOwn(providers, provider)) throw expired()
    if (setup) {
      const client = { id: setup.id, secret: setup.secret || undefined }
      if (!validClient(provider, client)) throw fail('请检查应用的客户端 ID 和密钥。')
      try { clients.save(provider, client) }
      catch (e) { throw e.publicMessage ? e : fail('无法保存应用配置，请检查本机配置目录。') }
    }
    let client
    try { client = clients.get(provider) } catch { throw fail('本机登录配置无法读取，请检查配置文件。') }
    if (client && !validClient(provider, client)) throw fail('本机应用配置无效，请检查客户端 ID 和密钥。')
    return client
  }
  // Only server code can attach an account migration. The ordinary start
  // endpoint passes untrusted fields as argument one, never as argument five.
  function start({ provider, setup, expected }, origin, port, binding, migration) {
    const client = clientFor(provider, setup)
    const redirectUri = origin.startsWith('https://')
      ? origin + '/api/mail/oauth/' + provider + '/callback' : redirect(provider, port)
    if (!client) return { setupRequired: true, redirectUri }
    if (flows.size + returns.size >= 64) throw fail('授权请求较多，请稍后再试。')
    if (expected && (typeof expected !== 'string' || expected.length > 254 || /[\s\x00-\x1f]/.test(expected))) throw expired()
    const verifier = nonce()
    const state = nonce()
    const challenge = sha256(verifier).digest('base64url')
    const flow = { provider, client, redirectUri, binding, origin, verifier, nonce: nonce(), migration,
      expected, expires: Date.now() + 600_000 }
    flows.set(state, flow)
    const service = providers[provider]
    const url = new URL(service.authorize)
    url.search = new URLSearchParams({
      response_type: 'code', client_id: client.id, redirect_uri: redirectUri, scope: service.scope,
      state, nonce: flow.nonce, code_challenge: challenge, code_challenge_method: 'S256',
      ...(expected ? { login_hint: expected } : {}),
      ...(provider === 'google' ? { access_type: 'offline', prompt: 'select_account consent' } : { prompt: 'select_account' }),
    })
    return { url: url.href }
  }
  // A top-level cross-site GET cannot rely on SameSite=Strict. Redirect back
  // to the exact initiating origin. Only the original browser can redeem the
  // short-lived opaque handle via a same-origin POST and its HttpOnly cookie.
  function callback(url, provider) {
    prune()
    const state = url.searchParams.get('state')
    const flow = flows.get(state)
    if (!flow || flow.provider !== provider || flow.redirectUri !== url.origin + url.pathname) return '/#aeris-oauth=expired'
    flows.delete(state)
    const ticket = nonce()
    const code = url.searchParams.get('code')
    returns.set(ticket, { ...flow, code: code?.length <= 8192 ? code : undefined,
      denied: url.searchParams.has('error'), expires: Date.now() + 120_000 })
    return flow.origin + '/#aeris-oauth=' + ticket
  }
  async function exchange(provider, client, grant) {
    const service = providers[provider]
    let response, body
    try {
      response = await fetcher(service.token, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(18_000),
        body: new URLSearchParams({
          client_id: client.id, ...(client.secret ? { client_secret: client.secret } : {}), ...grant,
        }),
      })
      body = await response.json()
    } catch { throw temporary() }
    if (!response.ok || !body?.access_token || typeof body.access_token !== 'string') {
      if (response.status >= 500 || response.status === 429) throw temporary()
      if (grant.refresh_token) throw revoked()
      throw fail('授权未完成，请检查应用配置、回调地址和邮箱权限。')
    }
    return body
  }
  async function finish(ticket, binding) {
    prune()
    const flow = returns.get(ticket)
    if (!flow || !binding || binding !== flow.binding) throw expired()
    returns.delete(ticket)
    if (flow.denied) throw fail('未授予邮箱访问权限，可以重新登录或选择其他邮箱。', 'DENIED')
    if (!flow.code) throw expired()
    const { provider, client } = flow
    const tokens = await exchange(provider, client, {
      grant_type: 'authorization_code', redirect_uri: flow.redirectUri,
      code: flow.code, code_verifier: flow.verifier,
    })
    let identity
    try { identity = await verify(provider, tokens.id_token, client.id, flow.nonce) }
    catch { throw fail('无法验证此次登录的账户身份，请重新授权。') }
    const email = String(identity.email || identity.preferred_username || '').trim().toLowerCase()
    if (!email || !email.includes('@')) throw fail('未能获取邮箱地址，请允许读取邮箱资料。')
    if (flow.expected && email !== flow.expected.toLowerCase()) throw fail('所选账户与原邮箱不一致，请选择原来的邮箱。')
    const personal = identity.tid === personalTenant
    const profile = {
      provider, email,
      name: String(identity.name || email.split('@')[0]).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 80) || email.split('@')[0],
      imapHost: provider === 'google' ? 'imap.gmail.com' : 'outlook.office365.com', imapPort: 993,
      smtpHost: provider === 'google' ? 'smtp.gmail.com' : personal ? 'smtp-mail.outlook.com' : 'smtp.office365.com',
      smtpPort: provider === 'google' ? 465 : 587,
    }
    const id = 'mail-' + sha256([provider, identity.tid || '', identity.sub].join('/')).digest('hex').slice(0, 32)
    return { id, profile, ...tokenSource(provider, client, tokens), ...(flow.migration && { migration: flow.migration }) }
  }

  // A stored profile has already passed the interactive identity check.
  // Resolve the registered application locally and defer network I/O until
  // the first mail connection. Never use endpoints supplied by the profile.
  function resume(profile, refreshToken, onRefresh) {
    const provider = profile?.provider
    const client = clientFor(provider)
    if (!client) throw fail('尚未配置此邮箱服务的登录应用。')
    if (!validRefresh(refreshToken)) throw revoked()
    const source = tokenSource(provider, client, { refresh_token: refreshToken })
    if (onRefresh !== undefined) source.onRefresh(onRefresh)
    return source.getAccessToken
  }

  function tokenSource(provider, client, initial) {
    const credentials = (tokens, previous) => ({
      access: tokens.access_token,
      refresh: validRefresh(tokens.refresh_token) ? tokens.refresh_token : previous,
      expires: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
    })
    let current = credentials(initial)
    let renewing, pending, persist
    const fresh = () => current.access && Date.now() < current.expires - 60_000

    async function commit() {
      if (persist && pending.refresh !== current.refresh) {
        try { await persist(pending.refresh) }
        catch (err) {
          if (err?.code === 'DISCONNECTED') throw revoked()
          throw fail('暂时无法保存邮箱授权，请稍后重试。', 'UNAVAILABLE', 502)
        }
      }
      current = pending
      pending = undefined
    }
    async function renew() {
      // A previous write may have failed after the provider invalidated
      // the old grant. Retry that write before exchanging any token again.
      if (pending) {
        await commit()
        if (fresh()) return current.access
      }
      const tokens = await exchange(provider, client, { grant_type: 'refresh_token', refresh_token: current.refresh })
      pending = credentials(tokens, current.refresh)
      await commit()
      return current.access
    }
    return {
      getRefreshToken: () => current.refresh,
      onRefresh(callback) {
        if (typeof callback !== 'function') throw fail('邮箱授权保存方式无效。')
        persist = callback
      },
      async getAccessToken(force = false) {
        // Join even an explicit refresh of a still-fresh token, including
        // the interval while its replacement is being committed.
        if (renewing) return renewing
        if (!pending && !force && fresh()) return current.access
        if (!current.refresh) throw revoked()
        renewing = renew().finally(() => { renewing = undefined })
        return renewing
      },
    }
  }
  return { start, callback, finish, resume, prune, close() { flows.clear(); returns.clear() } }
}
