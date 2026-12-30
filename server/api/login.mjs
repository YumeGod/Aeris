import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'
import { address, domain } from '../mail/delivery.mjs'
import { manualIdentity } from './hosted.mjs'
import { assert, error, expired, field, reply } from './http.mjs'
import { closed } from './sessions.mjs'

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

export async function endpoints({ email, name, imapHost, smtpHost, imapPort, smtpPort }, resolve) {
  assert(address(email) && field(name, 128), '请检查邮箱地址和显示名称。')
  assert(imapPort === 993 && [465, 587].includes(smtpPort), '收信端口请使用 993，发信端口请使用 465 或 587。')
  const [incoming, outgoing] = await Promise.all([resolveHost(imapHost, resolve), resolveHost(smtpHost, resolve)])
  return { email, name, imapPort, smtpPort, imapHost: incoming, smtpHost: outgoing,
    imapServername: imapHost, smtpServername: smtpHost }
}

const auditLabels = {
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

// Connection attempts span direct mail, managed credentials, OAuth and
// challenge resumption. Never attach an upstream until the last session check.
export function createLogin({ connect, resolve, hosted, oauth, managed, guard, sessions }) {
  const { security, disconnectOthers } = sessions
  const directory = hosted?.policy && hosted.vault.admin
  const attempts = new Map()

  function prune(now) {
    for (const [email, attempt] of attempts) if (now > attempt.until) attempts.delete(email)
  }

  function failed(err, loginAddress) {
    if (!directory) return
    try {
      if (err.code === 'BAD_LOGIN') security?.failed(loginAddress)
      directory.audit('邮箱登录未成功', { kind: 'alert', failed: true, target: loginAddress })
    } catch { /* retain the original failure without leaking storage details */ }
  }

  async function run(op, data, client, { req, res, ip }) {
    const { cookies } = client
    let { session } = client
    const verifying = op === 'account/verify'
    let authorizing = op === 'oauth/finish'
    let id = data.account
    let loginAddress, failure
    let loggingIn = false
    function throttle(addr) {
      assert(address(addr), '请检查邮箱地址。')
      loginAddress = addr
      const attempt = attempts.get(addr) ?? { count: 0, until: Date.now() + 60_000 }
      if (++attempt.count > 6) throw error('连接过于频繁，请稍后再试。', 429)
      attempts.set(addr, attempt)
    }
    const attempt = client.beginLogin(op, id)
    const { blocked } = attempt
    try {
      let profile, mail, addr, updated, migrated
      let loginOp = op
      if (managed) {
        const activeEntry = account => session && !res.destroyed && client.current()
          ? session.boxes.get(account) : undefined
        function validateUpdate(email, account, source) {
          guard(email)
          if (blocked.has(email) || res.destroyed || (session && !client.current()) ||
              (account && (source?.closing || activeEntry(account) !== source))) throw expired()
        }
        function defer(email, resume, close) {
          guard(email)
          if (!security?.status(email).enabled) return resume(validateUpdate)
          if (blocked.has(email) || res.destroyed) throw expired()
          const browser = randomBytes(32).toString('hex')
          security.forget(cookies.proof)
          const result = security.start(email, resume, { browser, session, op, close })
          cookies.setChallenge(browser)
          return result
        }
        let result
        if (verifying) {
          const pending = security.finish(data, cookies.proof, session, ip, guard)
          loginOp = pending.op
          authorizing = loginOp === 'oauth/finish'
          loginAddress = pending.email
          loggingIn = true
          result = await pending.resume(validateUpdate)
        } else {
          loggingIn = true
          result = await managed.authenticate(op, data, cookies.binding, session?.boxes.get(id), throttle, activeEntry, defer, validateUpdate)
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
        const identity = authorizing ? await oauth.finish(data.ticket, cookies.binding) : undefined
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
      if (res.destroyed || (session && !client.current())) {
        await mail.close()
        throw expired()
      }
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
          security?.signedIn(addr, label, migrated)
          const history = [{ createdAt, label }, ...(prior.history ?? [])].slice(0, 10)
          // Discard obsolete browser marker hashes on the next login.
          managed.identity(addr, { name, history, browsers: undefined })
          const provider = profile.provider ?? (profile.passwordMode ? 'domain' : 'imap')
          directory?.user({ id, email: addr, name, provider, lastLogin: createdAt })
          directory?.audit(migrated ? '迁移登录方式' : auditLabels[loginOp] ?? '邮箱登录', { kind: 'login', target: id, at: createdAt })
        } catch (err) {
          await mail.close().catch(() => {})
          throw err
        }
      }
      if (!session) session = attempt.establish()
      // Keep the session cookie first when adding a second account in
      // clients that only retain the first Set-Cookie header.
      if (verifying && !res.hasHeader('Set-Cookie') && cookies.key)
        cookies.setSession(cookies.key)
      if (verifying) cookies.clearChallenge()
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
    } catch (err) {
      if (loggingIn) failure = err
      throw err
    } finally {
      attempt.finish()
      if (failure) failed(failure, loginAddress)
    }
  }

  return { run, prune }
}
