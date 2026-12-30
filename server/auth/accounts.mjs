import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createMailbox, resetMailboxPassword } from '../mailcow/client.mjs'
import { changeMailboxPassword, verifyMailboxOwner } from '../mailcow/password.mjs'
import { domainAccountId, registerMailbox } from '../admin/registration.mjs'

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
export function createAccounts({ policy, vault, oauth, open, address, provision = createMailbox, changeDomainPassword,
  resetDomainPassword, verifyDomainOwner, guard = () => {} }) {
  const { domain, allowExternal, allowImap, allowCustom, providers, presets } = policy
  const changeDomain = changeDomainPassword ?? (domain?.passwordOrigin &&
    ((...args) => changeMailboxPassword(domain.passwordOrigin, ...args)))
  const enrollments = new Map()
  // Domain IMAP connections already hold the user's password. Keep it tied
  // to that connection only, never to a serializable session/profile field.
  const domainSecrets = new WeakMap()
  function rememberDomain(mail, password) {
    domainSecrets.set(mail, password)
  }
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
      if (profile.passwordMode) rememberDomain(mail, auth.password)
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
  // A queued delivery is an authorization to submit exactly one immutable
  // message. External accounts rely on their existing encrypted login record.
  // Only a hosted domain needs a task-scoped credential. Bind it to the
  // original endpoints so a future deployment cannot redirect the password.
  function deliveryPermit(account, { email, profile, mail }) {
    guard(email)
    if (profile.email !== email) throw denied()
    if (!isDomain(email)) {
      checkExternal(email)
      return null
    }
    const password = domainSecrets.get(mail)
    if (!valid(password, 1024) || domainAccountId(email) !== account ||
        !profile.passwordMode || !sameServers(profile, domain)) throw denied()
    return { password, ...mailServers(domain) }
  }
  async function scheduledDelivery(account, email, permit, submit) {
    return exclusive(email, async login => {
      guard(email)
      let profile, auth
      if (isDomain(email)) {
        if (account !== domainAccountId(email) || !valid(permit?.password, 1024) ||
            !sameServers(permit, domain)) throw denied()
        profile = { email, name: email.split('@')[0], ...mailServers(domain) }
        auth = { password: permit.password }
      } else {
        checkExternal(email)
        if (permit) throw denied()
        const record = vault.deliveryLogin(login, account)
        profile = record.profile
        if (profile?.email !== email) throw denied()
        if (profile.provider) {
          if (!providers.includes(profile.provider)) throw denied()
          const token = record.refreshToken
          auth = { getAccessToken: oauth.resume(profile, token, rotation(login, token)) }
        } else {
          profileFor(email, profile, true)
          auth = { password: record.password }
        }
      }
      const name = identity(email).name || profile.name
      const mail = await open({ ...profile, name }, auth)
      try {
        guard(email)
        return await submit(mail)
      } finally {
        try { await mail.close() } catch { /* Never turn an accepted send into a retry. */ }
      }
    })
  }
  function validateReset(record, account, email, next) {
    if (record.id !== account || record.profile.email !== email) throw denied()
    if (record.profile.provider ? !providers.includes(record.profile.provider) : !allowImap) throw denied()
    if (record.password === next) throw failure('请使用与邮箱授权码不同的登录密码。')
  }
  async function verifyPassword(entry, currentPassword, login, account, ensureActive) {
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
  async function manage(entry, data, remove, ensureActive, proof) {
    const { email } = entry
    return exclusive(email, async login => {
      if (!remove && !recoveryAllowed(email)) throw denied()
      await verifyPassword(entry, data.currentPassword, login, data.account, ensureActive)
      ensureActive()
      if (remove) {
        proof?.()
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
    guard(email)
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
          else {
            vault.outbox?.revoke(email)
            invalidateOpening(email)
            disconnect(saved.account)
          }
          throw err
        }
      } else {
        checkExternal(email)
        await vault.resetLogin(login, next, record => validateReset(record, saved.account, email, next))
      }
      vault.outbox?.revoke(email)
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
        vault.outbox?.revoke(email)
        invalidateOpening(email)
      } catch (e) {
        if (e.code === 'PASSWORD_UNKNOWN') {
          vault.outbox?.revoke(email)
          invalidateOpening(email)
          identity(email, { recovery: undefined })
        }
        if (e.code === 'BAD_LOGIN') throw failure('当前密码不正确。', 401, 'CURRENT_PASSWORD')
        throw e
      }
    })
  }
  async function fromOAuth(identity, binding, password, validate) {
    const { id: subject, profile, getAccessToken } = identity
    const email = normalize(profile.email)
    guard(email)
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
      let id = subject
      const mail = await open(profile, { getAccessToken })
      await commit(mail, async () => {
        const refreshToken = identity.getRefreshToken()
        if (password) await vault.registerLogin(login, password, { id, profile, refreshToken })
        else {
          validate?.(email)
          id = vault.reauthorizeAccount(login, subject, refreshToken, profile.provider)
          if (!id) throw failure('此地址已通过其他方式绑定，请使用原账号登录。', 409, 'ACCOUNT_EXISTS')
        }
        identity.onRefresh(rotation(login, refreshToken))
      })
      return { id, profile, mail }
    })
  }

  // A factor change revokes pre-redirect approvals. Subsequent legitimate
  // authenticator codes for the same enrollment do not affect the binding.
  const factorVersion = email => createHash('sha256').update(identity(email).factor?.secret ?? '').digest('hex')
  async function startMigration(entry, { account, email, currentPassword, provider }, ensureActive, origin, port, browser, proof = () => {}) {
    if (!entry?.device || !browser || entry.closing || entry.email !== email ||
        entry.profile.provider || entry.profile.passwordMode || !allowImap ||
        !['google', 'microsoft'].includes(provider) || !providers.includes(provider)) throw denied()
    checkExternal(email)
    guard(email)
    return exclusive(email, async login => {
      ensureActive()
      let version
      try { version = await vault.migrationVersion(login, currentPassword, account, email) }
      catch (err) {
        if (err.code === 'BAD_LOGIN') throw failure('当前密码不正确。', 401, 'CURRENT_PASSWORD')
        throw err
      }
      ensureActive()
      proof()
      const migration = { account, email, provider, device: entry.device, version,
        factor: factorVersion(email), epoch: entry.factorEpoch, expires: Date.now() + 600_000 }
      return oauth.start({ provider, expected: email }, origin, port, browser, migration)
    })
  }

  async function finishMigration(grant, activeEntry) {
    const { account, email, provider, device, version, expires } = grant.migration
    const current = () => {
      guard(email)
      const entry = activeEntry?.(account)
      if (!entry || entry.closing || entry.device !== device || entry.email !== email ||
          entry.profile.provider || entry.factorEpoch !== grant.migration.epoch || grant.migration.factor !== factorVersion(email) || expires <= Date.now()) throw expired()
      return entry
    }
    checkExternal(email)
    if (!allowImap || !providers.includes(provider) || provider !== grant.profile.provider ||
        email !== grant.profile.email || !grant.getRefreshToken()) throw expired()
    return exclusive(email, async login => {
      const entry = current()
      const profile = { ...grant.profile, name: entry.profile.name }
      const mail = await open(profile, { getAccessToken: grant.getAccessToken })
      await commit(mail, () => {
        current()
        profile.name = identity(email).name || entry.profile.name
        const refreshToken = grant.getRefreshToken()
        grant.onRefresh(rotation(login, refreshToken))
        vault.migrateLogin(login, version, { id: account, profile, oauthId: grant.id, refreshToken })
        invalidateOpening(email)
      })
      return { id: account, profile, mail, updated: true, migrated: true }
    })
  }

  async function authenticate(op, data, binding, entry, throttle, activeEntry, defer, validateUpdate) {
    if ((op === 'account/link' || op === 'account/update') && !allowImap) throw denied()
    if ((op === 'oauth/finish' || op === 'account/authorize') && !providers.length) throw denied()
    if (op === 'oauth/finish') {
      const grant = await oauth.finish(data.ticket, binding)
      if (grant.migration) return finishMigration(grant, activeEntry)
      const resume = validate => fromOAuth(grant, binding, undefined, validate)
      return defer ? defer(normalize(grant.profile.email), resume) : resume()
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
    guard(email)
    if (!valid(password, 1024)) throw invalid()
    if (op === 'account/create' || (op === 'account/login' && isDomain(email))) {
      if (!isDomain(email)) throw denied()
      const name = data.name?.trim?.() || email.split('@')[0]
      if (!valid(name, 128)) throw failure('请检查显示名称。')
      if (updatingKeys.has(externalKey(email))) throw failure('该邮箱正在更新，请稍后再试。', 409, 'CONFLICT')
      const profile = { email, name, ...mailServers(domain), passwordMode: changeDomain ? 'mailbox' : 'unavailable' }
      const id = domainAccountId(email)
      if (op === 'account/create') {
        if (domain.registration !== 'mailcow') throw denied()
        newPassword(password)
        await exclusive(email, () => registerMailbox(vault, domain, provision, { email, name, password, inviteCode: data.inviteCode }))
        guard(email)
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
    if (updating && defer && identity(email).factor)
      return defer(email, validate => authenticate(op, data, binding, entry, () => {}, activeEntry, undefined, validate))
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
      await commit(mail, () => updating ? vault.replaceLogin(login, password, record, () => validateUpdate?.(email, data.account, entry)) : vault.registerLogin(login, password, record))
      if (updating) invalidateOpening(email)
      return { id, profile, mail, updated: updating }
    } finally { updatingKeys.delete(login) }
  }
  function prune() {
    for (const [key, flow] of enrollments) if (flow.expires <= Date.now()) enrollments.delete(key)
  }
  return {
    authenticate, startMigration, changePassword, manage, recover, identity, recoveryAllowed, prune, invalidateOpening,
    rememberDomain, deliveryPermit, scheduledDelivery,
    async verifyOwner(entry, { account, currentPassword }, ensureActive) {
      await verifyPassword(entry, currentPassword, externalKey(entry.email), account, ensureActive)
      ensureActive()
    },
    // Serialize administrator resets against signup, password changes, account
    // removal and recovery, without exposing the external credential namespace.
    withDomainUpdate(email, work) {
      if (!isDomain(email)) throw denied()
      return exclusive(email, () => work())
    },
    close() { enrollments.clear() },
  }
}
