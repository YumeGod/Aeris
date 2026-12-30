import { address, domain, draftRecipients, groupedRecipients } from './delivery.mjs'
import { validDraftId, validDraftVersion } from './drafts.mjs'
import { customFolder, validFolder } from './folders.mjs'
import { randomBytes, createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'
import { outgoingHtml, prepareHtml } from './html.mjs'
import { connectMailbox, validHistory, validMessageId } from './mail.mjs'
import { createOAuth } from './oauth.mjs'
import { createAccounts, loginOptions } from './accounts.mjs'
import { manualIdentity, writeVault } from './hosted.mjs'
import { defaultRateLimits } from './config.mjs'
import { createOutbox } from './outbox.mjs'
import { createVacation } from './vacation.mjs'
import { createSecurity } from './security.mjs'
import { createAdmin } from './admin.mjs'
import { createRegistration } from './admin-registration.mjs'

const idle = 30 * 60 * 1000
const sessionLife = 12 * 60 * 60 * 1000
const field = (text, max) => typeof text === 'string' && text.length > 0 &&
  text.length <= max && !/[\0-\x1f\x7f]/.test(text)
function error(publicMessage, status = 400, code = 'INVALID') {
  return Object.assign(new Error(publicMessage), { publicMessage, status, code })
}
function assert(valid, message = '请求参数不完整，请检查后重试。') {
  if (!valid) throw error(message)
}

// Check all answers, then pin the connection to a checked IP. TLS still uses the
// original DNS name for the server certificate and SNI.
async function resolveHost(host, resolve) {
  assert(field(host, 253) && domain.test(host), '请使用邮件服务器的完整域名。')
  const answers = await resolve(host, { all: true })
  assert(answers.length && answers.every(({ address }) => {
    const ip = ipaddr.parse(address)
    return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3))
  }), '只能连接公网邮件服务器。')
  return (answers.find(a => a.family === 4) ?? answers[0]).address
}

export async function settings(config, resolve = lookup) {
  const { email, name, password, imapHost, smtpHost, imapPort, smtpPort } = config ?? {}
  assert(field(password, 1024), '请检查邮箱地址、显示名称和授权码。')
  return { ...await endpoints({ email, name, imapHost, smtpHost, imapPort, smtpPort }, resolve), password }
}

async function endpoints({ email, name, imapHost, smtpHost, imapPort, smtpPort }, resolve) {
  assert(address(email) && field(name, 128), '请检查邮箱地址和显示名称。')
  assert(imapPort === 993 && [465, 587].includes(smtpPort), '收信端口请使用 993，发信端口请使用 465 或 587。')
  const [incoming, outgoing] = await Promise.all([resolveHost(imapHost, resolve), resolveHost(smtpHost, resolve)])
  return { email, name, imapPort, smtpPort, imapHost: incoming, smtpHost: outgoing,
    imapServername: imapHost, smtpServername: smtpHost }
}

function validatedDraft(draft, saving = false) {
  const { subject, body, html, inReplyTo, requestId, files, id, date, to, cc, bcc } = draft ?? {}
  const groups = saving ? draftRecipients(draft ?? {}) : groupedRecipients(draft ?? {})
  assert(groups, '请检查收件地址，密送请单独填写，合计最多 100 人。')
  assert(typeof subject === 'string' && (!subject || field(subject, 998)), '主题不能包含换行或超过 998 字符。')
  assert(typeof body === 'string' && Buffer.byteLength(body) <= 2 * 1024 ** 2, '正文超过 2 MB。')
  assert(html === undefined || typeof html === 'string' && html.length <= 1_000_000, '富文本过长，请缩短后重试。')
  if (saving) assert(validDraftVersion({ id, date }))
  else assert(field(requestId, 150) && /^[a-z0-9:-]+$/i.test(requestId))
  assert(inReplyTo === undefined || field(inReplyTo, 998) && /^<[^<>\s]+>$/.test(inReplyTo))
  assert(Array.isArray(files) && files.length <= 100, '每封邮件最多可添加 100 个附件。')
  let bytes = 0
  const attachments = files.map(file => {
    const { name, type, base64 } = file ?? {}
    assert(field(name, 255) && !/[\\/]/.test(name) && typeof type === 'string' &&
      typeof base64 === 'string' && base64.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(base64),
      '附件名称或内容无效。')
    const pad = base64.indexOf('=')
    assert(pad < 0 || pad === base64.length - 1 || (pad === base64.length - 2 && base64.endsWith('==')),
      '附件编码无效，请重新选择。')
    bytes += Buffer.byteLength(base64, 'base64')
    assert(bytes <= 20 * 1024 ** 2, '附件总大小不能超过 20 MB。')
    return { name, base64, type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream' }
  })
  if (saving) return { id, date, to, cc, bcc, subject, body, html, inReplyTo, files: attachments }
  return { ...groups, subject, body, ...(html && { html }), requestId, inReplyTo, files: attachments }
}

async function parse(req, max) {
  if (Number(req.headers['content-length']) > max) throw error('请求体过大。', 413)
  const parts = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > max) throw error('请求体过大。', 413)
    parts.push(part)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString())
  } catch {
    throw error('无效的请求。')
  }
}

function reply(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  res.end(JSON.stringify(data))
}

const expired = () => error('登录已过期，请重新登录。', 401, 'DISCONNECTED')
const closed = async entry => {
  entry.closing = true
  await entry.queue
  try { await entry.mail.close() } catch { /* the server may already have closed the stream */ }
}

// Reserve before contacting SMTP. A crash after DATA leaves an indeterminate
// receipt. Only release a reservation when delivery definitely did not occur.
const uncertain = () => error('服务器未确认上次投递结果，请先核对已发送，避免重复发送。', 409, 'SEND_UNKNOWN')
const notSubmitted = new Set(['REJECTED', 'DISCONNECTED', 'AUTH', 'TOO_LARGE', 'INVALID_DRAFT', 'UNAVAILABLE'])
async function deliver(entry, data, vault, account) {
  const draft = validatedDraft(data)
  const digest = createHash('sha256').update(JSON.stringify(draft)).digest('hex')
  const sent = entry.sent
  const previous = sent.get(draft.requestId)
  if (previous) {
    assert(previous.digest === digest, '这封草稿已有发送记录，请先查看已发送。')
    if (previous.result) return previous.result
    throw uncertain()
  }
  if (vault) {
    const prior = vault.beginDelivery(account, draft.requestId, digest)
    if (!prior.fresh) {
      if (prior.result) return prior.result
      throw uncertain()
    }
  }
  let result
  try {
    result = await entry.mail.send(draft)
  } catch (err) {
    if (notSubmitted.has(err.code)) {
      vault?.rejectDelivery(account, draft.requestId, digest)
    } else {
      sent.set(draft.requestId, { digest })
      if (err.code !== 'SEND_UNKNOWN') throw uncertain()
    }
    throw err
  } finally {
    if (sent.size >= 200) sent.delete(sent.keys().next().value)
  }
  try {
    vault?.finishDelivery(account, draft.requestId, digest, result)
  } catch {
    result = { ...result, warning: '邮件已提交，未能保存投递回执，请勿重复发送。' }
  }
  sent.set(draft.requestId, { digest, result })
  return result
}

const factorActions = ['begin','confirm','disable','rotate'].map(action => 'account/factor-' + action)
const privateActions = ['account/migrate','account/password', 'account/recovery-key', 'account/remove']
const outboxActions = new Set(['outbox/list', 'outbox/queue', 'outbox/cancel', 'outbox/dismiss'])
const draftActions = new Set(['drafts/list', 'drafts/read', 'drafts/check', 'drafts/save', 'drafts/delete'])
const accountActions = [...privateActions, ...factorActions, 'account/vacation', 'account/alerts', 'account/recover', 'account/devices', 'account/revoke', 'account/rename']
const loginActions = {
  'account/create': '注册域名邮箱', 'account/link': '绑定邮箱',
  'account/authorize': '绑定邮箱', 'account/update': '更新连接',
}

// Keep coarse browser/OS labels only. A public device handle never grants access.
function deviceLabel(ua = '') {
  const browser = /Edg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '浏览器'
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'macOS'
    : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? browser + ' · ' + os : browser
}

export function createMailApi({ connect = connectMailbox, resolve = lookup, hosted, provision, changeDomainPassword, resetDomainPassword, verifyDomainOwner, oauth = createOAuth({ clients: hosted?.clients }) } = {}) {
  const secure = !!hosted?.origin
  const directory = hosted?.policy && hosted.vault.admin
  const opening = new Set()
  const pendingTasks = new Map()
  const guard = email => {
    // Do not disclose the existence or suspension status of any address.
    if (directory?.suspended(email)) throw error('账号或密码不正确。', 401, 'BAD_LOGIN')
  }
  const open = async (profile, auth) => connect({ ...await endpoints(profile, resolve), ...auth })
  const managed = hosted?.policy && createAccounts({
    policy: hosted.policy, vault: hosted.vault, oauth, address, provision, changeDomainPassword, resetDomainPassword, verifyDomainOwner, open, guard,
  })
  const sessions = new Map()
  const sending = new Map()
  const draftWrites = new Set()
  function liveUsers() {
    const users = new Map()
    for (const session of sessions.values()) {
      for (const [id, box] of session.boxes) {
        if (!box.closing) users.set(id, (users.get(id) ?? 0) + 1)
      }
    }
    return users
  }
  function invalidate(email) {
    // An OAuth response may be in flight before we know the final address.
    // Mark every concurrent opening, including attempts with no cookie yet.
    const address = email.toLowerCase()
    for (const blocked of opening) blocked.add(address)
    managed.invalidateOpening(address)
    security?.cancel(address)
  }
  function disconnect(email) {
    outbox?.revoke(email)
    invalidate(email)
    const address = email.toLowerCase()
    // A replaced connection can still be draining its previous request.
    for (const entry of pendingTasks.values()) {
      if (entry.email === address) entry.revoked = true
    }
    for (const session of sessions.values()) {
      for (const [id, entry] of session.boxes) {
        if (entry.email !== address) continue
        session.boxes.delete(id)
        void closed(entry)
      }
    }
  }
  const rates = hosted?.policy?.rateLimits ?? defaultRateLimits
  const outbox = managed && hosted.vault.outbox ? createOutbox({
    vault: hosted.vault, managed, guard, deliver, limit: id => allowRequest('send/' + id, rates.send),
  }) : undefined
  const vacation = createVacation(hosted?.policy?.domain, hosted?.vacationFetch)
  const security = directory && createSecurity({ managed, audit: userEvent, limit: allowRequest,
    invalidate, revokeOthers: disconnectOthers })
  const registration = directory && createRegistration({
    hosted, managed, disconnect, provision, resetDomainPassword, reportUser: directory.user, audit: directory.audit,
  })
  const admin = createAdmin({ hosted, registration, disconnect, liveUsers })
  // Never invite a retry of a completed credential change or replace its
  // original upstream error just because recording the event failed.
  function userEvent(action, target, failed = false) {
    try { directory?.audit(action, { target, failed, kind: failed ? 'alert' : 'admin', mailbox: false }) }
    catch { /* the mailbox operation has already completed */ }
  }
  function disconnectOthers(session, id, device = 'others') {
    for (const active of sessions.values()) {
      const prior = active.boxes.get(id)
      if (active !== session && prior && (device === 'others' || device === prior.device)) {
        security?.endSession(active, prior.email)
        active.boxes.delete(id)
        void closed(prior)
      }
    }
  }
  function deviceList(id, entry) {
    const devices = []
    for (const session of sessions.values()) {
      const box = session.boxes.get(id)
      if (!box || box.closing) continue
      devices.push({ id: box.device, current: box === entry, label: box.label,
        createdAt: box.createdAt, lastActiveAt: box.last })
    }
    const { history, recovery } = managed.identity(entry.email)
    return { devices: devices.sort((a,b) => Number(b.current) - Number(a.current) || b.lastActiveAt - a.lastActiveAt),
      ...(security && { factor:security.status(entry.email), alerts:security.alerts(entry.email) }),
      history: history ?? [], recovery: managed.recoveryAllowed(entry.email),
      hasRecovery: recovery?.expires > Date.now(), oauthVerified: entry.oauthVerifiedUntil > Date.now() }
  }
  const attempts = new Map()
  let connecting = 0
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

  function prune() {
    managed?.prune()
    security?.prune()
    oauth.prune()
    const now = Date.now()
    for (const [key, session] of sessions) {
      for (const [id, entry] of session.boxes) {
        if (now - entry.last > idle || now - session.created > sessionLife) {
          security?.endSession(session, entry.email)
          session.boxes.delete(id)
          void closed(entry)
        }
      }
      // Receipts survive re-authentication, without retaining a connection,
      // credentials, draft text or files. Drop them at the session deadline.
      const receipts = !hosted && [...session.receipts.values()].some(sent => sent.size)
      if (!session.boxes.size && !session.pending && (!receipts || now - session.created > sessionLife)) {
        security?.endSession(session)
        sessions.delete(key)
      }
    }
    for (const [ip, item] of limits) if (now > item.until) limits.delete(ip)
    for (const [email, attempt] of attempts) if (now > attempt.until) attempts.delete(email)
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
    let loggingIn = false
    let loginAddress
    try {
      const port = req.socket.localPort
      const host = req.headers.host
      const allowed = ['127.0.0.1', 'localhost'].some(h => host === h + ':' + port)
      const origin = hosted?.origin ?? 'http://' + host
      const op = req.url.slice(management ? '/api/admin/'.length : '/api/mail/'.length)
      const verifying = !!security && op === 'account/verify'
      const accountOp = verifying || ['account/login', 'account/create', 'account/link', 'account/update', 'account/authorize'].includes(op)
      if (secure) {
        if (origin !== 'https://' + host || req.headers['x-forwarded-proto'] !== 'https')
          throw error('请求来源不正确。', 403)
      } else if (!allowed || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress))
        throw error('仅允许本机 Aeris 发起请求。', 403)
      const ip = secure && req.headers['x-real-ip'] || req.socket.remoteAddress
      const validRequest = req.method === 'POST' && req.headers.origin === origin &&
        req.headers['x-aeris'] === '1' && req.headers['content-type']?.split(';')[0] === 'application/json'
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
      if (hosted) {
        allowRequest('all/' + ip, 360)
        // Keep the first credential, OAuth callback and second factor on separate budgets.
        if (['account/login', 'account/update', 'account/recover', 'connect', 'oauth/start'].includes(op))
          allowRequest('login/' + ip, rates.login)
        if (op === 'oauth/finish' || privateActions.includes(op)) allowRequest(op + '/' + ip, rates.login)
        if (['account/create','account/apply','account/link','account/authorize'].includes(op))
          allowRequest('create/' + ip, rates.registration)
        if (op === 'account/application') allowRequest('application/' + ip, 30)
      }
      const callback = /^oauth\/(google|microsoft)\/callback(?:\?|$)/.exec(op)
      if (req.method === 'GET' && callback) {
        if (hosted && !hosted.providers.includes(callback[1])) throw error('管理员未启用这种登录方式。', 403)
        const location = oauth.callback(new URL(req.url, origin), callback[1])
        res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
        return res.end()
      }
      if (!validRequest) throw error('请求来源不正确。', 403)
      if (managed && op === 'connect') throw error('请使用账号密码登录或绑定已有邮箱。', 403)
      assert(draftActions.has(op) || (outbox && outboxActions.has(op)) || (security && op === 'account/cancel') ||
        (registration && ['account/apply', 'account/application'].includes(op)) ||
        (managed && (accountOp || accountActions.includes(op))) || ['connect', 'status', 'disconnect', 'sync', 'inbox-status', 'quota', 'folders', 'read', 'source', 'search', 'mutate', 'send', 'oauth/start', 'oauth/finish', 'bootstrap', 'vault/read', 'vault/save', 'logout'].includes(op))
      prune()
      const prefix = secure ? '__Host-aeris=' : 'aeris_' + port + '='
      const flowPrefix = secure ? '__Host-aeris-flow=' : 'aeris_flow_' + port + '='
      const attributes = secure ? '; Secure; HttpOnly; SameSite=Strict; Path=/' : '; HttpOnly; SameSite=Strict; Path=/api/mail/'
      const cookie = key => req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(key))?.slice(key.length)
      const expireSession = () => {
        security?.endSession(session)
        sessions.delete(cookie(prefix))
        res.setHeader('Set-Cookie', [prefix + attributes + '; Max-Age=0', flowPrefix + ((secure || managed) ? attributes : attributes + 'oauth/') + '; Max-Age=0'])
      }
      const binding = cookie(flowPrefix)
      const factorCookie = secure ? '__Host-aeris-factor=' : 'aeris_factor_' + port + '='
      const markerCookie = secure ? '__Host-aeris-browser=' : 'aeris_browser_' + port + '='
      const proofCookie = cookie(factorCookie)
      const clearChallenge = () => res.appendHeader('Set-Cookie', factorCookie + attributes + '; Max-Age=0')
      let session = sessions.get(cookie(prefix))
      if (['send','vault/save','vault/read','read','source','outbox/queue','outbox/cancel','drafts/save','drafts/read'].includes(op)) {
        if (!session?.boxes.size) throw expired()
        // Parsing a large message can temporarily require several times its
        // wire size. Keep slow mail servers from accumulating queued uploads.
        if (hosted) {
          if (largeRequests >= 4) throw error('正在处理较大的邮件，请稍后再试。', 429, 'RATE_LIMIT')
          large = true
          largeRequests++
        }
      }
      const data = await parse(req, op === 'send' || op === 'outbox/queue' || op === 'drafts/save' ? 34 * 1024 ** 2 : op === 'vault/save' ? 36 * 1024 ** 2 : 8192)
      if (session && sessions.get(cookie(prefix)) !== session) throw expired()
      assert(data && typeof data === 'object' && !Array.isArray(data))
      let id = data.account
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
        security.abandon(data.challenge, proofCookie, session)
        clearChallenge()
        return reply(res, 200, { ok: true })
      }
      if (op === 'logout') {
        expireSession()
        security?.forget(proofCookie)
        if (session) await Promise.all([...session.boxes.values()].map(closed))
        return reply(res, 200, { connected: false })
      }
      if (op === 'oauth/start') {
        if (hosted && (data.setup || !hosted.providers.includes(data.provider)))
          throw error('请联系管理员开启此登录方式。', 403)
        const browser = randomBytes(32).toString('hex')
        const result = oauth.start(data, origin, port, browser)
        if (result.url) res.setHeader('Set-Cookie', flowPrefix + browser + ((secure || managed) ? attributes : attributes + 'oauth/') + '; Max-Age=720')
        return reply(res, 200, result)
      }
      if (op === 'account/recover') {
        let target
        try {
          const result = await managed.recover(data, addr => {
            target = addr
            allowRequest('recover/' + addr, 6)
          }, account => {
            invalidate(target)
            disconnectOthers(null, account)
          })
          userEvent('用户自助找回密码', target)
          return reply(res, 200, result)
        } catch (err) {
          userEvent('密码找回未成功', target, true)
          if (err.code === 'BAD_LOGIN') throw error('邮箱地址或恢复密钥无效，或密钥已过期。', 400, 'RECOVERY_INVALID')
          throw err
        }
      }
      let authorizing = op === 'oauth/finish'
      if (!accountOp && !authorizing) assert(field(id, 80) && /^mail-[a-f\d-]{32,36}$/i.test(id))
      if (op === 'connect' || authorizing || accountOp) {
        if (connecting >= 4) throw error('正在连接其他邮箱，请稍后再试。', 429)
        if (session && session.boxes.size >= 10 && !session.boxes.has(id) && op !== 'account/update' && !authorizing && !verifying)
          throw error('同时连接的邮箱过多，请先断开不使用的邮箱。', 429)
        function throttle(addr) {
          assert(address(addr), '请检查邮箱地址。')
          loginAddress = addr
          const attempt = attempts.get(addr) ?? { count: 0, until: Date.now() + 60_000 }
          if (++attempt.count > 6) throw error('连接过于频繁，请稍后再试。', 429)
          attempts.set(addr, attempt)
        }
        connecting++
        const blocked = new Set()
        opening.add(blocked)
        if (session) session.pending++
        try {
          let profile, mail, addr, updated, migrated
          let loginOp = op
          if (managed) {
            const activeEntry = account => session && !res.destroyed && sessions.get(cookie(prefix)) === session
              ? session.boxes.get(account) : undefined
            function validateUpdate(email, account, source) {
              guard(email)
              if (blocked.has(email) || res.destroyed || (session && sessions.get(cookie(prefix)) !== session) ||
                  (account && (source?.closing || activeEntry(account) !== source))) throw expired()
            }
            function defer(email, resume, close) {
              guard(email)
              if (!security?.status(email).enabled) return resume(validateUpdate)
              if (blocked.has(email) || res.destroyed) throw expired()
              const browser = randomBytes(32).toString('hex')
              security.forget(proofCookie)
              const result = security.start(email, resume, { browser, session, op, close })
              res.setHeader('Set-Cookie', factorCookie + browser + attributes + '; Max-Age=180')
              return result
            }
            let result
            if (verifying) {
              const pending = security.finish(data, proofCookie, session, ip, guard)
              loginOp = pending.op
              authorizing = loginOp === 'oauth/finish'
              loginAddress = pending.email
              loggingIn = true
              result = await pending.resume(validateUpdate)
            } else {
              loggingIn = true
              result = await managed.authenticate(op, data, binding, session?.boxes.get(id), throttle, activeEntry, defer, validateUpdate)
              if (!result.enroll && !result.challenge && ['account/login', 'account/create', 'account/link', 'account/authorize'].includes(op)) {
                const ready = result
                try { result = await defer(ready.profile.email, () => ready, () => ready.mail.close()) }
                catch (err) { await ready.mail.close().catch(() => {}); throw err }
              }
            }
            loggingIn = false
            if (result.enroll || result.challenge) return reply(res, 200, result)
            migrated = result.migrated
            ;({ id, profile, mail, updated } = result)
            addr = profile.email.toLowerCase()
          } else {
            const identity = authorizing ? await oauth.finish(data.ticket, binding) : undefined
            const manual = hosted && !identity ? manualIdentity(data.config, hosted.allow) : null
            id = identity?.id ?? manual?.id ?? id
            profile = identity?.profile ?? manual?.profile
            addr = identity?.profile.email ?? data.config?.email?.toLowerCase?.()
            throttle(addr)
            const config = identity
              ? { ...await endpoints(identity.profile, resolve), getAccessToken: identity.getAccessToken }
              : await settings(data.config, resolve)
            mail = await connect(config)
          }
          if (session && session.boxes.size >= 10 && !session.boxes.has(id)) {
            await mail.close().catch(() => {})
            throw error('同时连接的邮箱过多，请先断开不使用的邮箱。', 429)
          }
          // A new upstream invalidates all older connections for this account.
          if (updated) {
            security?.cancel(addr)
            disconnectOthers(session, id)
          }
          if (res.destroyed || (session && sessions.get(cookie(prefix)) !== session)) {
            await mail.close()
            throw expired()
          }
          let marker
          const createdAt = Date.now()
          const label = deviceLabel(req.headers['user-agent'])
          if (managed) {
            try {
              if (blocked.has(addr)) throw expired()
              guard(addr)
              const prior = managed.identity(addr)
              const name = (!updated && loginOp !== 'account/create' && loginOp !== 'account/link' && prior.name) || profile.name
              profile = { ...profile, name }
              mail.setName?.(name)
              security?.signedIn(addr, label, cookie(markerCookie), value => { marker = value }, migrated)
              const history = [{ createdAt, label }, ...(prior.history ?? [])].slice(0, 10)
              managed.identity(addr, { name, history })
              const provider = profile.provider ?? (profile.passwordMode ? 'domain' : 'imap')
              directory?.user({ id, email: addr, name, provider, lastLogin: createdAt })
              directory?.audit(migrated ? '迁移登录方式' : loginActions[loginOp] ?? '邮箱登录', { kind: 'login', target: id, at: createdAt })
            } catch (err) {
              await mail.close().catch(() => {})
              throw err
            }
          }
          if (!session) {
            const key = randomBytes(32).toString('hex')
            session = { created: Date.now(), boxes: new Map(), receipts: new Map(), pending: 1 }
            sessions.set(key, session)
            res.setHeader('Set-Cookie', prefix + key + attributes)
          }
          // Keep the session cookie first when adding a second account in
          // clients that only retain the first Set-Cookie header.
          if (!res.hasHeader('Set-Cookie') && cookie(prefix) && (verifying || marker && marker !== cookie(markerCookie)))
            res.setHeader('Set-Cookie', prefix + cookie(prefix) + attributes)
          if (marker && marker !== cookie(markerCookie))
            res.appendHeader('Set-Cookie', markerCookie + marker + attributes + '; Max-Age=7776000')
          if (verifying) clearChallenge()
          const old = session.boxes.get(id)
          const key = id + '/' + addr
          const sent = session.receipts.get(key) ?? new Map()
          session.receipts.set(key, sent)
          // Finish an in-flight submission before the replacement can retry it.
          const queue = old ? closed(old) : Promise.resolve()
          session.boxes.set(id, { mail, profile, email: addr, queue, last: createdAt, sent,
            device: randomBytes(16).toString('hex'), createdAt, label,
            oauthVerifiedUntil: authorizing && profile?.provider ? createdAt + 300_000 : 0 })
          attempts.delete(addr)
          return reply(res, 200, profile
            ? { account: id, profile }
            : { connected: true })
        } finally {
          opening.delete(blocked)
          connecting--
          if (session) session.pending--
        }
      }
      const entry = session?.boxes.get(id)
      if (op === 'status') return reply(res, 200, { connected: !!entry, email: entry?.email })
      if (op === 'disconnect') {
        if (entry) security?.endSession(session, entry.email)
        session?.boxes.delete(id)
        if (hosted && session && !session.boxes.size) expireSession()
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
      const task = entry.queue.then(async () => {
        if (entry.closing) throw expired()
        function ensureActive() {
          if (res.destroyed || entry.closing || sessions.get(cookie(prefix)) !== session || session.boxes.get(id) !== entry)
            throw expired()
        }
        if (op === 'quota') return entry.mail.quota ? entry.mail.quota() : { unavailable:true }
        if (draftActions.has(op)) {
          ensureActive()
          const { mail } = entry
          if (op === 'drafts/list') return mail.listDrafts ? mail.listDrafts() : { supported: false, drafts: [] }
          assert(op === 'drafts/save' && data.remoteId === undefined || validDraftId(data.remoteId))
          if (!mail.listDrafts) throw error('原邮箱不支持草稿同步。', 409, 'DRAFT_UNSUPPORTED')
          if (op === 'drafts/read') return mail.readDraft(data.remoteId)
          if (op === 'drafts/check') return mail.checkDraft(data.remoteId)
          // entry.queue serializes one connection. Do not let two sessions
          // both begin an APPEND + UID EXPUNGE on the same revision.
          if (draftWrites.has(id)) throw error('另一台设备正在同步草稿，请稍后再试。', 409, 'DRAFT_BUSY')
          draftWrites.add(id)
          try {
            if (op === 'drafts/delete') return await mail.deleteDraft(data.remoteId)
            return await mail.saveDraft(validatedDraft(data.draft, true), data.remoteId)
          } finally { draftWrites.delete(id) }
        }
        if (op === 'account/vacation') {
          ensureActive()
          if (!entry.profile?.passwordMode) throw error('自动回复仅适用于自有域名邮箱。', 403)
          return vacation(entry.email, data.settings, ensureActive)
        }
        if (op === 'account/alerts') {
          assert(security && (data.seen === undefined || (Array.isArray(data.seen) && data.seen.length <= 12 &&
            data.seen.every(id=>typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)))))
          return { alerts: security.alerts(entry.email, data.seen) }
        }
        if (factorActions.includes(op)) {
          assert(security)
          return security.change(op.slice('account/factor-'.length), entry, data, ensureActive, session, ip)
        }
        if (op === 'account/migrate') {
          ensureActive()
          const browser = randomBytes(32).toString('hex')
          const result = await managed.startMigration(entry, data, ensureActive, origin, port, browser, () => {
            if (security?.status(entry.email).enabled) security.proof(entry.email, data.code, ip)
          })
          ensureActive()
          if (result.url) res.setHeader('Set-Cookie', flowPrefix + browser + attributes + '; Max-Age=720')
          return result
        }
        if (op === 'account/devices' || op === 'account/revoke') {
          if (op === 'account/revoke') {
            assert(data.device === 'others' || (field(data.device, 32) && /^[a-f0-9]{32}$/.test(data.device) && data.device !== entry.device))
            disconnectOthers(session, id, data.device)
          }
          return deviceList(id, entry)
        }
        if (op === 'account/rename') {
          assert(field(data.name, 128) && data.name.trim() && data.name.isWellFormed(), '请检查显示名称。')
          const name = data.name.trim()
          managed.identity(entry.email, { name })
          const user = directory?.account(id)
          if (user) directory.user({ ...user, name })
          for (const active of sessions.values()) {
            const other = active.boxes.get(id)
            if (!other) continue
            other.profile = { ...other.profile, name }
            other.mail.setName?.(name)
          }
          return { name }
        }
        if (op === 'account/remove' || op === 'account/recovery-key') {
          const remove = op === 'account/remove'
          const result = await managed.manage(entry, data, remove, () => {
            if (remove && (sending.has(id) || outbox?.busy(id))) throw error('邮件正在发送，请稍后再移除。', 409, 'CONFLICT')
            ensureActive()
          }, () => {
            if (security?.status(entry.email).enabled) security.proof(entry.email, data.code, ip)
          })
          if (remove) {
            invalidate(entry.email)
            disconnectOthers(null, id)
            userEvent('用户移除账户资料', id)
            for (const active of sessions.values()) active.receipts.delete(id + '/' + entry.email)
          } else userEvent('用户生成恢复密钥', id)
          return result
        }
        if (op === 'account/password') {
          const previous = cookie(prefix)
          const key = randomBytes(32).toString('hex')
          const active = () => !res.destroyed && sessions.get(previous) === session &&
            session.boxes.get(id) === entry && !entry.closing
          try {
            await managed.changePassword(entry.email, data, () => { if (!active()) throw expired() },
              () => entry.oauthVerifiedUntil > Date.now())
            invalidate(entry.email)
            userEvent('用户修改密码', id)
            entry.oauthVerifiedUntil = 0
          } catch (err) {
            userEvent('修改密码未成功', id, true)
            // A lost response after submitting a remote change is not safe to retry.
            if (err.code === 'PASSWORD_UNKNOWN') {
              invalidate(entry.email)
              disconnectOthers(null, id)
            }
            throw err
          }
          disconnectOthers(active() ? session : null, id)
          if (!active()) return { changed: true, relogin: true }
          if (entry.profile.passwordMode === 'mailbox') {
            // Both transports captured the previous secret. Swap them inside
            // the mailbox queue so an in-flight SMTP delivery finishes first.
            let replacement
            try { replacement = await open(entry.profile, { password: data.newPassword }) }
            catch { /* The password changed even if the new connection failed. */ }
            if (!replacement || !active()) {
              if (replacement) void replacement.close().catch(() => {})
              if (!entry.closing && session.boxes.get(id) === entry) {
                session.boxes.delete(id)
                void closed(entry)
              }
              return { changed: true, relogin: true }
            }
            const old = entry.mail
            entry.mail = replacement
            managed.rememberDomain(replacement, data.newPassword)
            void old.close().catch(() => {})
          }
          sessions.delete(previous)
          sessions.set(key, session)
          res.setHeader('Set-Cookie', prefix + key + attributes)
          return { changed: true }
        }
        if (op === 'inbox-status') return entry.mail.inboxStatus()
        if (op === 'sync') {
          assert(Number.isInteger(data.limit) && data.limit >= 1 && data.limit <= 500)
          assert(data.focus === undefined || customFolder(data.focus))
          if (data.before !== undefined) {
            assert(data.focus === undefined && validHistory(data.before))
            return entry.mail.sync(data.limit, undefined, data.before)
          }
          return data.focus ? entry.mail.sync(data.limit, data.focus) : entry.mail.sync(data.limit)
        }
        if (op === 'folders') {
          const { action, id, name } = data
          assert(['list', 'create', 'rename', 'delete'].includes(action))
          assert(action === 'rename' || action === 'delete' ? customFolder(id) : id === undefined)
          assert(action === 'rename' || action === 'create' ? field(name, 255) : name === undefined)
          return entry.mail.folders(action, id, name)
        }
        if (op === 'search') {
          assert(data.scope === undefined || data.scope === 'all' || validFolder(data.scope))
          return entry.mail.search(data.query, data.trash, data.cursor, () => res.destroyed || entry.closing, data.scope)
        }
        if (op === 'send') {
          sending.set(id, (sending.get(id) ?? 0) + 1)
          try {
            const result = await deliver(entry, data.draft, hosted?.vault, id)
            // Keep the formatted copy out of the idempotency log. Rendering the
            // local Sent row must never turn SMTP success into a retry.
            if (data.draft.html) {
              try {
                const { html, parts } = outgoingHtml(data.draft.html, data.draft.files)
                return { ...result, ...prepareHtml(html, parts) }
              } catch { /* The text alternative is still available. */ }
            }
            return result
          }
          finally {
            const remaining = sending.get(id) - 1
            if (remaining) sending.set(id, remaining)
            else sending.delete(id)
          }
        }
        assert(validMessageId(data.id))
        if (op === 'read') return entry.mail.read(data.id)
        if (op === 'source') return entry.mail.source(data.id)
        const patch = data.patch ?? {}
        const keys = Object.keys(patch)
        assert(keys.length === 1 && (['unread', 'starred'].includes(keys[0]) && typeof patch[keys[0]] === 'boolean' ||
          keys[0] === 'purge' && patch.purge === true && data.id.startsWith('trash:') ||
          keys[0] === 'folder' && validFolder(patch.folder)))
        return entry.mail.mutate(data.id, patch)
      })
      entry.queue = task.then(() => {}, () => {})
      if (directory) pendingTasks.set(task, entry)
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
      } finally { pendingTasks.delete(task) }
    } catch (err) {
      if (loggingIn && directory) {
        try {
          if (err.code === 'BAD_LOGIN') security?.failed(loginAddress)
          directory.audit('邮箱登录未成功', { kind: 'alert', failed: true, target: loginAddress }) }
        catch { /* retain the original failure without leaking storage details */ }
      }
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
    const entries = [...sessions.values()].flatMap(s => [...s.boxes.values()])
    sessions.clear()
    await Promise.all(entries.map(closed))
  }
  return handle
}
