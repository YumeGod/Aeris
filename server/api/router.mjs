import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { address } from '../mail/delivery.mjs'
import { connectMailbox } from '../mail/mailbox.mjs'
import { createOAuth } from '../auth/oauth.mjs'
import { createAccounts, loginOptions } from '../auth/accounts.mjs'
import { defaultRateLimits } from '../config/site.mjs'
import { createOutbox } from '../mail/outbox.mjs'
import { createAdmin } from '../admin/handlers.mjs'
import { createRegistration } from '../admin/registration.mjs'
import { writeVault } from './hosted.mjs'
import { assert, error, expired, field, parse, reply, requestSource } from './http.mjs'
import { createLogin, endpoints } from './login.mjs'
import { closed, createSessions } from './sessions.mjs'
import { createAccountActions, accountActions, privateActions } from './account-actions.mjs'
import { createMessageActions, deliver, draftActions, validatedDraft } from './messages.mjs'

export { settings } from './login.mjs'

const outboxActions = new Set(['outbox/list', 'outbox/queue', 'outbox/cancel', 'outbox/dismiss'])
const loginActions = new Set(['account/login', 'account/create', 'account/link', 'account/update', 'account/authorize'])
const mailActions = new Set([
  'connect', 'status', 'disconnect', 'sync', 'inbox-status', 'quota', 'folders', 'read', 'source', 'search',
  'mutate', 'send', 'oauth/start', 'oauth/finish', 'bootstrap', 'vault/read', 'vault/save', 'logout',
])
const largeActions = new Set([
  'send', 'vault/save', 'vault/read', 'read', 'source', 'outbox/queue', 'outbox/cancel', 'drafts/save', 'drafts/read',
])

function bodyLimit(op) {
  if (op === 'send' || op === 'outbox/queue' || op === 'drafts/save') return 34 * 1024 ** 2
  return op === 'vault/save' ? 36 * 1024 ** 2 : 8192
}

export function createMailApi({
  connect = connectMailbox, resolve = lookup, hosted, provision, changeDomainPassword, resetDomainPassword,
  verifyDomainOwner, oauth = createOAuth({ clients: hosted?.clients }),
} = {}) {
  const secure = !!hosted?.origin
  const directory = hosted?.policy && hosted.vault.admin
  const guard = email => {
    // Do not disclose the existence or suspension status of any address.
    if (directory?.suspended(email)) throw error('账号或密码不正确。', 401, 'BAD_LOGIN')
  }
  const open = async (profile, auth) => connect({ ...await endpoints(profile, resolve), ...auth })
  const managed = hosted?.policy && createAccounts({
    policy: hosted.policy, vault: hosted.vault, oauth, address, provision,
    changeDomainPassword, resetDomainPassword, verifyDomainOwner, open, guard,
  })
  const rates = hosted?.policy?.rateLimits ?? defaultRateLimits
  const outbox = managed && hosted.vault.outbox ? createOutbox({
    vault: hosted.vault, managed, guard, deliver, limit: id => allowRequest('send/' + id, rates.send),
  }) : undefined
  const sessions = createSessions({ hosted, managed, outbox, allowRequest })
  const { security, disconnect, liveUsers } = sessions
  const login = createLogin({ connect, resolve, hosted, oauth, managed, guard, sessions })
  const messages = createMessageActions(hosted, outbox)
  const accounts = createAccountActions({ hosted, managed, sessions, open, isSending: messages.isSending, allowRequest })
  const registration = directory && createRegistration({
    hosted, managed, disconnect, provision, resetDomainPassword, reportUser: directory.user, audit: directory.audit,
  })
  const admin = createAdmin({ hosted, registration, disconnect, liveUsers })

  let largeRequests = 0
  const limits = new Map()
  function allowRequest(key, limit) {
    const now = Date.now()
    const prior = limits.get(key)
    const item = prior?.until > now ? prior : { count: 0, until: now + 60_000 }
    limits.set(key, item)
    if (++item.count > limit) {
      const retry = Math.max(1, Math.ceil((item.until - now) / 1000))
      throw Object.assign(error('操作过于频繁，请在 '+retry+' 秒后重试。', 429, 'RATE_LIMIT'), { retry })
    }
  }

  function limitIncoming(op, ip) {
    allowRequest('all/' + ip, 360)
    // Keep the first credential, OAuth callback and second factor on separate budgets.
    if (['account/login', 'account/update', 'account/recover', 'connect', 'oauth/start'].includes(op))
      allowRequest('login/' + ip, rates.login)
    if (op === 'oauth/finish' || privateActions.includes(op)) allowRequest(op + '/' + ip, rates.login)
    if (['account/create', 'account/apply', 'account/link', 'account/authorize'].includes(op))
      allowRequest('create/' + ip, rates.registration)
    if (op === 'account/application') allowRequest('application/' + ip, 30)
  }

  function limitQueued(op, id, ip) {
    if (hosted && op === 'folders') allowRequest('folders/' + id, 30)
    if (hosted && op === 'search') allowRequest('search/' + id, 60)
    if (hosted && op === 'send') {
      allowRequest('send/' + id, rates.send)
      allowRequest('send-ip/' + ip, rates.send * 5)
    }
    if (op === 'source') allowRequest('source/' + id, 24)
    if (op === 'account/vacation') allowRequest('vacation/' + id, 15)
    if (op === 'quota') allowRequest('quota/' + id, 20)
    if (hosted && draftActions.has(op)) allowRequest('drafts/' + id, 90)
  }

  function prune() {
    managed?.prune()
    security?.prune()
    oauth.prune()
    const now = Date.now()
    sessions.prune(now)
    for (const [ip, item] of limits) if (now > item.until) limits.delete(ip)
    login.prune(now)
  }
  const timer = setInterval(() => {
    prune()
    admin.prune()
    try { directory?.prune() } catch { /* background retention must not terminate the service */ }
  }, 60_000)
  timer.unref()

  async function handle(req, res, next) {
    const management = req.url.startsWith('/api/admin/')
    if (!management && !req.url.startsWith('/api/mail/')) return next()
    let large = false
    try {
      const origin = hosted?.origin ?? 'http://' + req.headers.host
      const op = req.url.slice(management ? '/api/admin/'.length : '/api/mail/'.length)
      const accountOp = (!!security && op === 'account/verify') || loginActions.has(op)
      const { port, ip, validRequest } = requestSource(req, origin, secure)
      if (management) {
        if (!validRequest) throw error('请求来源不正确。', 403)
        allowRequest('admin/all/' + ip, 240)
        if (op === 'login') allowRequest('admin/login/' + ip, 6)
        if (op.startsWith('factor-') && op !== 'factor-status') {
          allowRequest('admin/factor/' + ip, 8)
        }
        prune()
        const data = await parse(req, 8192)
        assert(data && typeof data === 'object' && !Array.isArray(data))
        return reply(res, 200, await admin.run(req, res, op, data))
      }
      if (hosted) limitIncoming(op, ip)
      const callback = /^oauth\/(google|microsoft)\/callback(?:\?|$)/.exec(op)
      if (req.method === 'GET' && callback) {
        if (hosted && !hosted.providers.includes(callback[1])) throw error('管理员未启用这种登录方式。', 403)
        const location = oauth.callback(new URL(req.url, origin), callback[1])
        res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
        return res.end()
      }
      if (!validRequest) throw error('请求来源不正确。', 403)
      if (managed && op === 'connect') throw error('请使用账号密码登录或绑定已有邮箱。', 403)
      assert(draftActions.has(op) || (outbox && outboxActions.has(op)) ||
        (security && op === 'account/cancel') ||
        (registration && ['account/apply', 'account/application'].includes(op)) ||
        (managed && (accountOp || accountActions.includes(op))) || mailActions.has(op))
      prune()

      const client = sessions.bind(req, res)
      const { session, cookies } = client
      if (largeActions.has(op)) {
        if (!session?.boxes.size) throw expired()
        // Parsing a large message can temporarily require several times its
        // wire size. Keep slow mail servers from accumulating queued uploads.
        if (hosted) {
          if (largeRequests >= 4) throw error('正在处理较大的邮件，请稍后再试。', 429, 'RATE_LIMIT')
          large = true
          largeRequests++
        }
      }
      const data = await parse(req, bodyLimit(op))
      if (session && !client.current()) throw expired()
      assert(data && typeof data === 'object' && !Array.isArray(data))
      const id = data.account
      if (op === 'bootstrap') return reply(res, 200, {
        hosted: !!hosted,
        ...(outbox && { outbox: true }),
        ...(managed ? { login: { ...loginOptions(hosted.policy), ...registration?.options() }, vaultFileRefs: true } : {}),
        accounts: hosted && session ? [...session.boxes].map(([account, entry]) => ({ account, profile: entry.profile })) : [],
        providers: hosted?.providers ?? ['google', 'microsoft'], domains: hosted?.allow ?? null,
      })
      if (op === 'account/apply') return reply(res, 200, await registration.apply(data))
      if (op === 'account/application') return reply(res, 200, registration.application(data))
      if (op === 'account/cancel') {
        security.abandon(data.challenge, cookies.proof, session)
        cookies.clearChallenge()
        return reply(res, 200, { ok: true })
      }
      if (op === 'logout') {
        client.expire()
        security?.forget(cookies.proof)
        if (session) await Promise.all([...session.boxes.values()].map(closed))
        return reply(res, 200, { connected: false })
      }
      if (op === 'oauth/start') {
        if (hosted && (data.setup || !hosted.providers.includes(data.provider)))
          throw error('请联系管理员开启此登录方式。', 403)
        const browser = randomBytes(32).toString('hex')
        const result = oauth.start(data, origin, port, browser)
        if (result.url) cookies.setFlow(browser)
        return reply(res, 200, result)
      }
      if (op === 'account/recover') return await accounts.recover(data, res)
      const authorizing = op === 'oauth/finish'
      if (!accountOp && !authorizing) assert(field(id, 80) && /^mail-[a-f\d-]{32,36}$/i.test(id))
      if (op === 'connect' || authorizing || accountOp)
        return await login.run(op, data, client, { req, res, ip })

      const entry = session?.boxes.get(id)
      if (op === 'status') return reply(res, 200, { connected: !!entry, email: entry?.email })
      if (op === 'disconnect') {
        if (entry) security?.endSession(session, entry.email)
        session?.boxes.delete(id)
        if (hosted && session && !session.boxes.size) client.expire()
        if (entry) await closed(entry)
        return reply(res, 200, { connected: false })
      }
      if (!entry || data.email?.toLowerCase?.() !== entry.email) throw expired()
      // A background notification check must not keep an idle session alive.
      if (op !== 'inbox-status' && op !== 'account/alerts' && op !== 'outbox/list') entry.last = Date.now()
      if (hosted && op === 'inbox-status') allowRequest('inbox-status/' + id, 30)
      if (privateActions.includes(op)) allowRequest('password/' + id, 6)
      if (op === 'vault/read' || op === 'vault/save') {
        if (!hosted) throw error('未启用账户存储。', 404)
        return reply(res, 200, op === 'vault/read' ? hosted.vault.read(id) : writeVault(hosted.vault, id, data))
      }
      // Cancellation must not wait behind a slow IMAP download. All state
      // transitions are local to the signed-in account and its durable queue.
      if (outboxActions.has(op)) {
        if (!outbox || entry.closing || entry.revoked) throw expired()
        guard(entry.email)
        if (op === 'outbox/list') return reply(res, 200, { jobs: outbox.list(id) })
        if (op === 'outbox/queue') {
          allowRequest('schedule/' + id, rates.send)
          allowRequest('send-ip/' + ip, rates.send * 5)
          assert((data.at === undefined) !== (data.delay === undefined))
          return reply(res, 200, await outbox.queue(id, entry, validatedDraft(data.draft), { at: data.at, delay: data.delay }))
        }
        assert(field(data.id, 160))
        return reply(res, 200, op === 'outbox/cancel' ? await outbox.cancel(id, data.id) : await outbox.dismiss(id, data.id))
      }
      limitQueued(op, id, ip)
      const { task, release } = client.enqueue(id, entry, ensureActive => {
        if (op === 'account/password') return accounts.password(data, client, entry, res)
        if (accountActions.includes(op))
          return accounts.update(op, data, session, entry, ensureActive, { cookies, ip, origin, port })
        return messages.run(op, data, entry, ensureActive, res)
      })
      try {
        const result = await task
        if (entry.revoked) throw expired()
        reply(res, 200, result)
      } catch (e) {
        if (e.code === 'DISCONNECTED' && session.boxes.get(id) === entry) {
          security?.endSession(session, entry.email)
          session.boxes.delete(id)
          void closed(entry)
        }
        throw e
      } finally { release() }
    } catch (err) {
      const fallback = management ? '管理服务暂时无法响应，请稍后重试。' :
        req.url.endsWith('/connect') ? '连接失败，请检查授权码与服务器设置。' : '邮件服务器暂时无法响应，请稍后重试。'
      if (!res.headersSent && !res.destroyed && err.retry) res.setHeader('Retry-After', String(err.retry))
      if (!res.headersSent && !res.destroyed) reply(res, err.publicMessage ? err.status || 502 : 502, {
        error: err.publicMessage || fallback, code: err.publicMessage ? err.code : 'UNAVAILABLE',
      })
    } finally {
      if (large) largeRequests--
    }
  }
  handle.close = async () => {
    clearInterval(timer)
    admin.close()
    await outbox?.close()
    await security?.close()
    managed?.close()
    oauth.close()
    await sessions.close()
  }
  return handle
}
