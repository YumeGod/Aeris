import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createMailbox, resetMailboxPassword } from './mailcow.mjs'
import { changeMailboxPassword, verifyMailboxOwner } from './mailcow-password.mjs'

const failure = (publicMessage, status = 400, code = 'INVALID') =>
  Object.assign(new Error(publicMessage), { publicMessage, status, code })
const denied = () => failure('管理员未启用这种登录方式。', 403, 'DISABLED')
const invalid = () => failure('账号或密码不正确。', 401, 'BAD_LOGIN')
const expired = () => failure('授权已过期，请再试一次。', 401, 'OAUTH')
const externalKey = email => 'external/' + email
const valid = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && !/[\x00-\x1f\x7f]/.test(s)
function newPassword(password) {
  if (!valid(password, 256) || Array.from(password).length < 12 || !password.trim())
    throw failure('请设置 12 至 256 个字符的登录密码。')
}
function mailServers({ imapHost, imapPort, smtpHost, smtpPort }) {
  return { imapHost, imapPort, smtpHost, smtpPort }
}
function sameServers(a, b) {
  return ['imapHost','imapPort','smtpHost','smtpPort'].every(key => a[key] === b[key])
}

export function loginOptions({domain, allowExternal, allowImap, allowCustom, presets}) {
  return {
    ...(domain?.recovery && { domainRecovery: true }),
    domain: domain?.name ?? null, registration: domain?.registration === 'mailcow',
    inviteRequired: !!domain?.mailcow?.inviteCode, allowExternal, allowImap, allowCustom, presets,
  }
}

// A managed domain authenticates directly against the administrator's servers.
// A linked mailbox uses an independent login secret. These namespaces never mix.
export function createAccounts({ policy, vault, oauth, open, address, provision = createMailbox, changeDomainPassword, resetDomainPassword, verifyDomainOwner }) {
  const { domain, allowExternal, allowImap, allowCustom, providers, presets } = policy
  const changeDomain = changeDomainPassword ?? (domain?.passwordOrigin &&
    ((...args) => changeMailboxPassword(domain.passwordOrigin, ...args)))
  const enrollments = new Map()
  const opening = new Set()
  const updatingKeys = new Set()
  const isDomain = email => domain && email.endsWith('@' + domain.name)
  const checkExternal = email => { if (!allowExternal || isDomain(email)) throw denied() }
  function normalize(value) {
    if (!valid(value, 254)) throw failure('请输入邮箱地址。')
    let email = value.trim().toLowerCase()
    if (domain && !email.includes('@')) email += '@' + domain.name
    if (!address(email)) throw failure('请检查邮箱地址。')
    return email
  }
  function profileFor(email, input, editing = false) {
    checkExternal(email)
    if (!allowImap) throw denied()
    const suffix = email.split('@')[1]
    const known = presets[suffix]
    if (!allowCustom && !known) throw denied()
    const hosts = input?.imapHost ? mailServers(input) : known
    if (!hosts || (!allowCustom && !sameServers(hosts, known))) throw denied()
    // Only trusted presets may bind an unrelated domain on first use. An
    // arbitrary IMAP server cannot prove ownership of another domain's address.
    if (!editing && !(known && sameServers(hosts, known))) {
      for (const value of [hosts.imapHost, hosts.smtpHost]) {
        if (typeof value !== 'string' || (value !== suffix && !value.endsWith('.' + suffix)))
          throw failure('首次绑定请使用邮箱同域的服务器。跨域托管请让管理员添加服务商预设。')
      }
    }
    const name = input?.name || email.split('@')[0]
    if (!valid(name, 128)) throw failure('请检查显示名称。')
    return { email, name, ...hosts }
  }
  function rotation(login, token) {
    return async next => {
      if (!vault.rotateToken(login, token, next)) throw failure('邮箱授权已变更，请重新登录。', 401, 'DISCONNECTED')
      token = next
    }
  }
  async function commit(mail, save) {
    try { await save() }
    catch (e) { await mail.close().catch(() => {}); throw e }
  }
  // A verified login can still be waiting for IMAP when credentials change.
  function invalidateOpening(login) {
    for (const pending of opening) if (pending.login === login) pending.stale = true
  }
  async function openLogin(id, profile, auth) {
    const attempt = { login: profile.email, stale: false }
    opening.add(attempt)
    try {
      const mail = await open(profile, auth)
      if (attempt.stale) {
        await mail.close().catch(() => {})
        throw failure('账号信息刚刚更新，请重新登录。', 409, 'CONFLICT')
      }
      return { id, profile, mail }
    } finally { opening.delete(attempt) }
  }
  const identity = (email, changes) => vault.identityData(isDomain(email) ? 'domain/' + email : externalKey(email), changes)
  const recoveryAllowed = email => !isDomain(email) || !!domain.recovery
  const recoveryHash = key => createHash('sha256').update(key.replace(/[\s-]/g, '').toUpperCase()).digest()
  const busy = () => failure('该邮箱正在更新，请稍后再试。', 409, 'CONFLICT')
  async function exclusive(email, work) {
    const login = externalKey(email)
    if (updatingKeys.has(login)) throw busy()
    updatingKeys.add(login)
    try { return await work(login) } finally { updatingKeys.delete(login) }
  }
  function validateReset(record, account, email, next) {
    if (record.id !== account || record.profile.email !== email) throw denied()
    if (record.profile.provider ? !providers.includes(record.profile.provider) : !allowImap) throw denied()
    if (record.password === next) throw failure('请使用与邮箱授权码不同的登录密码。')
  }
  async function verifyOwner(entry, currentPassword, login, account, ensureActive) {
    if (!valid(currentPassword, 1024) || !currentPassword.isWellFormed()) throw invalid()
    try {
      if (isDomain(entry.email)) {
        if (domain.recovery) {
          if (verifyDomainOwner) return await verifyDomainOwner(entry.email, currentPassword, ensureActive)
          return await verifyMailboxOwner(domain.recovery.origin, entry.email, currentPassword, ensureActive)
        }
        const check = await open(entry.profile, { password: currentPassword })
        await check.close().catch(() => {})
      } else {
        const record = await vault.loginWithPassword(login, currentPassword)
        if (record.id !== account || record.profile.email !== entry.email) throw denied()
      }
    } catch (err) {
      if (['AUTH', 'BAD_LOGIN'].includes(err.code)) throw failure('当前密码不正确。', 401, 'CURRENT_PASSWORD')
      throw err
    }
  }
  async function manage(entry, data, remove, ensureActive) {
    const { email } = entry
    return exclusive(email, async login => {
      if (!remove && !recoveryAllowed(email)) throw denied()
      await verifyOwner(entry, data.currentPassword, login, data.account, ensureActive)
      ensureActive()
      if (remove) {
        vault.removeIdentity(isDomain(email) ? 'domain/' + email : login, data.account, !isDomain(email))
        invalidateOpening(email)
        return { removed: true }
      }
      const key = randomBytes(16).toString('hex').toUpperCase().match(/.{4}/g).join('-')
      identity(email, { recovery: {
        digest: recoveryHash(key).toString('hex'), expires: Date.now() + 365 * 86400000, account: data.account,
      } })
      return { key }
    })
  }
  async function recover(data, throttle, disconnect) {
    const email = normalize(data.email)
    throttle(email)
    const next = data.newPassword
    newPassword(next)
    if (!next.isWellFormed()) throw failure('请检查新密码中的字符。')
    const badKey = () => failure('邮箱地址或恢复密钥无效，或密钥已过期。', 400, 'RECOVERY_INVALID')
    if (!valid(data.key, 128) || !recoveryAllowed(email)) throw badKey()
    return exclusive(email, async login => {
      const saved = identity(email).recovery
      const matches = timingSafeEqual(recoveryHash(data.key), saved ? Buffer.from(saved.digest, 'hex') : Buffer.alloc(32))
      if (!matches || !saved || saved.expires <= Date.now()) throw badKey()
      if (isDomain(email)) {
        // Consume before crossing the network. A crash or an ambiguous response
        // must not leave a reusable key after an upstream password change.
        identity(email, { recovery: undefined })
        try {
          if (resetDomainPassword) await resetDomainPassword(email, next)
          else await resetMailboxPassword(domain, email, next)
        } catch (err) {
          if (err.code === 'PASSWORD_POLICY') identity(email, { recovery: saved })
          else { invalidateOpening(email); disconnect(saved.account) }
          throw err
        }
      } else {
        checkExternal(email)
        await vault.resetLogin(login, next, record => validateReset(record, saved.account, email, next))
      }
      invalidateOpening(email)
      disconnect(saved.account)
      return { changed: true }
    })
  }
  async function changePassword(email, { account, currentPassword, newPassword: next, oauthVerified }, ensureActive, proof) {
    const domainLogin = isDomain(email)
    if (domainLogin && !changeDomain)
      throw failure('管理员尚未启用此邮箱的密码修改功能。', 403, 'MANAGED_PASSWORD')
    if (!domainLogin) checkExternal(email)
    const byOAuth = oauthVerified === true
    const checkProof = () => {
      if (domainLogin || !proof?.()) throw failure('授权已过期，请重新使用 Google 或 Microsoft 登录。', 403, 'OAUTH_EXPIRED')
    }
    if (byOAuth) checkProof()
    else if (!valid(currentPassword, 1024) || !currentPassword.isWellFormed()) throw failure('请填写当前密码。')
    newPassword(next)
    if (!next.isWellFormed()) throw failure('请检查新密码中的字符。')
    if (currentPassword === next) throw failure('新密码不能与当前密码相同。')
    return exclusive(email, async login => {
      ensureActive()
      try {
        if (domainLogin) {
          await changeDomain(email, currentPassword, next, ensureActive)
          identity(email, { recovery: undefined })
        } else {
          const validate = record => {
            ensureActive()
            validateReset(record, account, email, next)
            if (byOAuth) {
              checkProof()
              if (!record.profile.provider || !record.refreshToken) throw denied()
            }
          }
          if (byOAuth) await vault.resetLogin(login, next, validate)
          else await vault.changePassword(login, currentPassword, next, validate)
        }
        invalidateOpening(email)
      } catch (e) {
        if (e.code === 'PASSWORD_UNKNOWN') {
          invalidateOpening(email)
          identity(email, { recovery: undefined })
        }
        if (e.code === 'BAD_LOGIN') throw failure('当前密码不正确。', 401, 'CURRENT_PASSWORD')
        throw e
      }
    })
  }
  async function fromOAuth(identity, binding, password) {
    const { id, profile, getAccessToken } = identity
    const email = normalize(profile.email)
    checkExternal(email)
    if (!providers.includes(profile.provider)) throw denied()
    const login = externalKey(email)
    if (!identity.getRefreshToken()) throw failure('未获得持续访问权限，请重新授权邮箱。', 400, 'OAUTH')
    if (!password && !vault.hasLogin(login)) {
      if (!binding || enrollments.size >= 64) throw expired()
      const ticket = randomBytes(32).toString('base64url')
      enrollments.set(ticket, { identity, binding, expires: Date.now() + 300_000 })
      return { enroll: ticket, email }
    }
    return exclusive(email, async () => {
      const mail = await open(profile, { getAccessToken })
      await commit(mail, async () => {
        const refreshToken = identity.getRefreshToken()
        if (password) await vault.registerLogin(login, password, { id, profile, refreshToken })
        else if (!vault.reauthorize(login, id, refreshToken))
          throw failure('此地址已通过其他方式绑定，请使用原账号登录。', 409, 'ACCOUNT_EXISTS')
        identity.onRefresh(rotation(login, refreshToken))
      })
      return { id, profile, mail }
    })
  }
  async function authenticate(op, data, binding, entry, throttle) {
    if ((op === 'account/link' || op === 'account/update') && !allowImap) throw denied()
    if ((op === 'oauth/finish' || op === 'account/authorize') && !providers.length) throw denied()
    if (op === 'oauth/finish') {
      return fromOAuth(await oauth.finish(data.ticket, binding), binding)
    }
    const { password } = data
    if (op === 'account/authorize') {
      newPassword(password)
      const pending = enrollments.get(data.ticket)
      if (!pending || !binding || pending.binding !== binding || pending.expires <= Date.now()) throw expired()
      enrollments.delete(data.ticket)
      return fromOAuth(pending.identity, binding, password)
    }
    const email = normalize(data.config?.email ?? data.email)
    throttle(email)
    if (!valid(password, 1024)) throw invalid()
    if (op === 'account/create' || (op === 'account/login' && isDomain(email))) {
      if (!isDomain(email)) throw denied()
      const name = data.name?.trim?.() || email.split('@')[0]
      if (!valid(name, 128)) throw failure('请检查显示名称。')
      if (updatingKeys.has(externalKey(email))) throw failure('该邮箱正在更新，请稍后再试。', 409, 'CONFLICT')
      const profile = { email, name, ...mailServers(domain), passwordMode: changeDomain ? 'mailbox' : 'unavailable' }
      const id = 'mail-' + createHash('sha256').update('domain/' + email).digest('hex').slice(0, 32)
      if (op === 'account/create') {
        if (domain.registration !== 'mailcow') throw denied()
        newPassword(password)
        await provision(domain, { email, name, password, inviteCode: data.inviteCode })
      }
      try { return await openLogin(id, profile, { password }) }
      catch (e) {
        if (op === 'account/create')
          throw failure('邮箱已开通，服务器暂时未能连接。请稍后用新账号登录。', 503, 'CREATED')
        if (e.code === 'AUTH') throw invalid()
        throw e
      }
    }
    checkExternal(email)
    const login = externalKey(email)
    if (op === 'account/login') {
      const { id, profile, refreshToken, password: secret } = await vault.loginWithPassword(login, password)
      if (profile.email !== email) throw invalid()
      if (profile.provider) {
        if (!providers.includes(profile.provider)) throw denied()
        const getAccessToken = oauth.resume(profile, refreshToken, rotation(login, refreshToken))
        return openLogin(id, profile, { getAccessToken })
      }
      profileFor(email, profile, true)
      try { return await openLogin(id, profile, { password: secret }) }
      catch (e) {
        if (e.code === 'AUTH') throw failure('邮箱授权已失效，请更新服务器或授权码。', 401, 'RELINK')
        if (e.code === 'UNAVAILABLE' || !e.publicMessage)
          throw failure('邮件服务器暂时无法连接。请稍后重试，或更新连接设置。', 502, 'RELINK')
        throw e
      }
    }
    const updating = op === 'account/update'
    if (op !== 'account/link' && !updating) throw denied()
    if (!updating) newPassword(password)
    const old = updating ? await vault.loginWithPassword(login, password) : undefined
    if (updating && (old.profile.provider || old.profile.email !== email ||
        (data.account && (!entry || data.account !== old.id || entry.email !== email)))) throw denied()
    if (!valid(data.config?.password, 1024)) throw failure('请填写邮箱授权码或应用专用密码。')
    if (password === data.config.password) throw failure('请为 Aeris 设置与邮箱授权码不同的登录密码。')
    // The repair form only edits transport settings. Keep an existing
    // sender name when no explicit replacement was submitted.
    const config = updating && !data.config.name
      ? { ...data.config, name: identity(email).name || old.profile.name }
      : data.config
    const profile = profileFor(email, config, updating)
    // Restore legacy managed data only for a matching historical preset.
    const zone = email.split('@')[1]
    const host = ['icloud.com','me.com','mac.com'].includes(zone) ? 'mail.me.com' :
      ['ymail.com','yahoo.com'].includes(zone) ? 'mail.yahoo.com' : zone
    const legacy = ['qq.com','163.com','126.com','yeah.net','icloud.com','me.com','mac.com','ymail.com','yahoo.com'].includes(zone)
      && sameServers(profile, { imapHost: 'imap.' + host, imapPort: 993, smtpHost: 'smtp.' + host,
        smtpPort: host === 'mail.me.com' ? 587 : 465 })
    const id = old?.id ?? 'mail-' + (legacy
      ? createHash('sha256').update('imap/' + email).digest('hex').slice(0, 32)
      : randomBytes(16).toString('hex'))
    if (updatingKeys.has(login)) throw failure('该邮箱正在更新，请稍后再试。', 409, 'CONFLICT')
    updatingKeys.add(login)
    try {
      const mail = await open(profile, { password: data.config.password })
      const record = { id, profile, password: data.config.password }
      await commit(mail, () => updating ? vault.replaceLogin(login, password, record) : vault.registerLogin(login, password, record))
      if (updating) invalidateOpening(email)
      return { id, profile, mail, updated: updating }
    } finally { updatingKeys.delete(login) }
  }
  function prune() {
    for (const [key, flow] of enrollments) if (flow.expires <= Date.now()) enrollments.delete(key)
  }
  return { authenticate, changePassword, manage, recover, identity, recoveryAllowed, prune, close() { enrollments.clear() } }
}
