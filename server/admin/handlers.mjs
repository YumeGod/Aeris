import { randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { defaultRateLimits } from '../config/site.mjs'
import { createFactors } from '../auth/factors.mjs'

const idle = 15 * 60_000
const lifetime = 4 * 60 * 60_000
const secretFormat = /^[a-f0-9]{64}$/i
const id = z.string().regex(/^mail-[a-f0-9-]{32,36}$/i)
const paging = {
  page: z.number().int().min(1).max(1_000_000).default(1),
  limit: z.number().int().min(1).max(100).default(25),
}
const filters = z.strictObject({
  ...paging,
  query: z.string().max(254).default(''),
  provider: z.enum(['all', 'domain', 'google', 'microsoft', 'imap']).default('all'),
  state: z.enum(['all', 'active', 'suspended', 'online', 'recent']).default('all'),
})
const eventFilters = z.strictObject({ ...paging, kind: z.enum(['all', 'admin', 'login', 'alert']).default('all') })
const setState = z.strictObject({ id, suspended: z.boolean() })
const revoke = z.strictObject({ id })
const empty = z.strictObject({})
const login = z.strictObject({ key: z.string() })
const challenge = z.strictObject({ challenge: z.string(), code: z.string() })
const setup = z.strictObject({ currentPassword: z.string() })
const confirm = z.strictObject({ setup: z.string(), code: z.string() })
const change = z.strictObject({ currentPassword: z.string(), code: z.string() })
const factorActions = new Map([
  ['factor-begin', '开始设置站长双重验证'],
  ['factor-confirm', '启用站长双重验证'],
  ['factor-rotate', '换发站长备用恢复码'],
  ['factor-disable', '关闭站长双重验证'],
])
const fail = (publicMessage, status = 400, code = 'INVALID') =>
  Object.assign(new Error(publicMessage), { publicMessage, status, code })

function input(schema, data) {
  const value = schema.safeParse(data)
  if (!value.success) throw fail('请检查管理操作的参数。')
  return value.data
}

// Only project the effective switches. Avoid serializing all or any part
// of a provider object, even to a correctly authenticated administrator.
function config({ domain, providers, presets, allowCustom, allowImap, rateLimits = defaultRateLimits }) {
  return {
    rateLimits: { registration: rateLimits.registration, login: rateLimits.login, send: rateLimits.send },
    domain: domain?.name ?? null, google: providers.includes('google'), microsoft: providers.includes('microsoft'),
    imap: allowImap, custom: allowCustom, presets: Object.keys(presets).sort(),
    registration: domain?.registration === 'mailcow', recovery: !!domain?.recovery,
    passwordChange: !!domain?.passwordOrigin, management: !!(domain?.management ?? domain?.mailcow),
    imapHost: domain?.imapHost ?? null, smtpHost: domain?.smtpHost ?? null,
    imapPort: domain?.imapPort ?? null, smtpPort: domain?.smtpPort ?? null,
    quotaMiB: domain?.management?.quotaMiB ?? domain?.mailcow?.quotaMiB ?? null,
  }
}

// This session namespace and cookie are wholly independent of the mail
// session, including on a shared origin. No client-supplied account ID,
// OAuth ticket or email address ever grants administrative access.
export function createAdmin({ hosted, registration, disconnect, liveUsers }) {
  const store = hosted?.vault?.admin
  const enabled = !!(store && hosted.policy && typeof hosted.adminKey === 'string' && secretFormat.test(hosted.adminKey))
  const key = enabled && Buffer.from(hosted.adminKey, 'hex')
  const sessions = new Map()
  // This identity survives rotation of the deployment key. Its namespace is
  // independent of all domain and external mailbox records.
  const identity = 'admin/security/v1'
  const factors = createFactors({
    read: () => hosted.vault.identityData(identity),
    write: (_, patch) => hosted.vault.identityData(identity, patch),
  })
  const challenges = new Map()
  const secure = !!hosted?.origin
  function prune() {
    const now = Date.now()
    for (const [token, session] of sessions) {
      if (now - session.last >= idle || now - session.created >= lifetime) sessions.delete(token)
    }
    for (const [token, step] of challenges) if (step.expires <= now) challenges.delete(token)
    factors.prune()
  }
  function close() {
    sessions.clear()
    challenges.clear()
    factors.close()
    if (key) key.fill(0)
  }
  function correct(value) {
    return secretFormat.test(value) && timingSafeEqual(key, Buffer.from(value, 'hex'))
  }
  function failure(action) {
    store.audit(action, { kind: 'alert', failed: true, mailbox: false })
  }
  function factorAction(op, data, session) {
    const label = factorActions.get(op)
    let result
    try {
      if (op === 'factor-confirm') {
        const proof = input(confirm, data)
        if (!session.setup || proof.setup !== session.setup)
          throw fail('请在开始设置的管理会话中完成验证。', 400, 'FACTOR_EXPIRED')
        result = factors.confirm('admin', proof)
        delete session.setup
      } else {
        const proof = input(op === 'factor-begin' ? setup : change, data)
        if (!correct(proof.currentPassword)) throw fail('管理密钥不正确。', 400, 'CURRENT_PASSWORD')
        if (op === 'factor-begin') {
          result = factors.begin('admin')
          session.setup = result.setup
        } else if (op === 'factor-rotate') result = factors.rotate('admin', proof.code)
        else result = factors.disable('admin', proof.code)
      }
    } catch (err) {
      failure(label + '失败')
      throw err
    }
    if (op !== 'factor-begin') {
      for (const [token, value] of sessions) if (value !== session) sessions.delete(token)
      challenges.clear()
    }
    store.audit(label)
    return result
  }

  async function run(req, res, op, data) {
    if (!enabled) {
      if (op === 'session') return { enabled: false, authenticated: false }
      throw fail('站长后台尚未启用。', 403, 'DISABLED')
    }
    const prefix = secure ? '__Host-aeris-admin=' : 'aeris_admin_' + req.socket.localPort + '='
    const attrs = '; HttpOnly; SameSite=Strict; Path=' + (secure ? '/; Secure' : '/api/admin/')
    const token = req.headers.cookie?.split(/;\s*/).find(value => value.startsWith(prefix))?.slice(prefix.length)
    prune()
    const session = sessions.get(token)
    if (op === 'session') {
      input(empty, data)
      return { enabled, authenticated: !!session }
    }
    if (op === 'login') {
      let backup = false
      if (challenge.safeParse(data).success) {
        const step = challenges.get(token)
        if (!step || step.id !== data.challenge) {
          failure('站长登录失败')
          throw fail('验证已过期，请重新输入管理密钥。', 401, 'CHALLENGE_EXPIRED')
        }
        try {
          backup = factors.verify('admin', data.code).backup
        } catch (err) {
          failure('站长双重验证失败')
          if (err.code === 'FACTOR_INVALID' && ++step.attempts >= 5) {
            challenges.delete(token)
            throw fail('尝试次数过多，请稍后重新输入管理密钥。', 401, 'CHALLENGE_EXPIRED')
          }
          throw err
        }
      } else if (login.safeParse(data).success && correct(data.key)) {
        if (factors.status('admin').enabled) {
          // Only the random cookie pairs with this nonce. Neither value
          // grants access, and the final session uses a fresh cookie.
          sessions.delete(token)
          challenges.delete(token)
          if (challenges.size >= 64) challenges.delete(challenges.keys().next().value)
          const id = randomBytes(32).toString('base64url')
          const binding = randomBytes(32).toString('hex')
          challenges.set(binding, { id, expires: Date.now() + 180_000, attempts: 0 })
          res.setHeader('Set-Cookie', prefix + binding + attrs + '; Max-Age=180')
          return { enabled, authenticated: false, challenge: id }
        }
      } else {
        failure('站长登录失败')
        throw fail('管理密钥不正确。', 401, 'BAD_LOGIN')
      }
      store.audit(backup ? '站长使用备用恢复码登录' : '站长登录')
      challenges.delete(token)
      sessions.delete(token)
      if (sessions.size >= 16) sessions.delete(sessions.keys().next().value)
      const next = randomBytes(32).toString('hex')
      sessions.set(next, { created: Date.now(), last: Date.now() })
      res.setHeader('Set-Cookie', prefix + next + attrs)
      return { enabled, authenticated: true }
    }
    if (op === 'logout') {
      input(empty, data)
      challenges.delete(token)
      sessions.delete(token)
      res.setHeader('Set-Cookie', prefix + attrs + '; Max-Age=0')
      if (session) store.audit('站长退出')
      return { enabled, authenticated: false }
    }
    function ensureActive() {
      prune()
      if (res.destroyed || !session || sessions.get(token) !== session)
        throw fail('管理会话已过期，请重新登录。', 401, 'DISCONNECTED')
    }
    ensureActive()
    session.last = Date.now()
    if (op === 'factor-status') {
      input(empty, data)
      return factors.status('admin')
    }
    if (factorActions.has(op)) return factorAction(op, data, session)
    if (op === 'users') return store.users(input(filters, data), liveUsers())
    if (op === 'events') return store.events(input(eventFilters, data))
    if (op === 'user-state' || op === 'revoke') {
      const revokeOnly = op === 'revoke'
      try {
        const { id, suspended } = input(revokeOnly ? revoke : setState, data)
        const account = store.account(id)
        if (!account) throw fail('未找到这个用户，请刷新后再试。', 404, 'NOT_FOUND')
        if (revokeOnly) store.audit('强制下线', { target: id })
        else store.state(account, suspended)
        if (suspended || revokeOnly) disconnect(account.email)
      } catch (error) {
        store.audit(revokeOnly ? '强制下线失败' : '修改账户状态失败', { failed: true })
        throw error
      }
      return { ok: true }
    }
    if (op === 'config') {
      input(empty, data)
      return config(hosted.policy)
    }
    if (op === 'overview' || op === 'system') {
      input(empty, data)
      const active = liveUsers()
      const common = { healthy: hosted.vault.healthy(), sessions: [...active.values()].reduce((a,b) => a + b, 0) }
      if (op === 'overview') return {
        ...store.overview(), ...common, online: active.size, pending: registration?.pending() ?? 0,
      }
      return {
        ...store.system(), ...common, uptime: Math.floor(process.uptime()), rss: process.memoryUsage.rss(),
        backupAt: hosted.backupAt ?? null, hosted: secure, version: process.version,
      }
    }
    const result = await registration?.run(op, data, ensureActive)
    ensureActive()
    if (result === undefined) throw fail('未找到管理操作。', 404, 'NOT_FOUND')
    return result
  }
  return { run, prune, close }
}
