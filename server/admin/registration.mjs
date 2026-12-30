import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { createMailbox, listMailboxes, mailboxAddress, resetMailboxPassword, setMailboxQuota } from '../mailcow/client.mjs'

const day = 86_400_000
const lifetime = 30 * day
const maximum = 500
const digest = value => createHash('sha256').update(value).digest('hex')
const unique = () => randomBytes(16).toString('hex')
export const domainAccountId = email => 'mail-' + digest('domain/' + email).slice(0, 32)
const failure = (publicMessage, status = 400, code = 'INVALID') =>
  Object.assign(new Error(publicMessage), { publicMessage, status, code })
const disabled = () => failure('本站暂未开放此注册方式。', 403, 'REGISTER_DISABLED')
const missing = () => failure('记录已更新，请刷新后再操作。', 409, 'CONFLICT')
const unavailable = () => failure('请先配置自有域名和 mailcow 管理凭据。', 403, 'MANAGEMENT_DISABLED')
const invalidCode = () => failure('邀请码不正确、已失效或不适用于该地址。', 403, 'INVALID_INVITE')
const invalidReceipt = () => failure('查询码无效或记录已过期，请检查后重试。', 403, 'INVALID_APPLICATION')
const normalize = code => code.replace(/[\s-]/g, '').toUpperCase()
const format = token => token.match(/.{4}/g).join('-')
const modes = ['configured', 'closed', 'invite', 'review']
const actions = new Map([
  ['registration-mode', '修改注册方式'], ['invite-create', '创建邀请码'], ['invite-revoke', '撤销邀请码'],
  ['registration-review', '处理注册申请'], ['mailbox-create', '开通域名邮箱'],
  ['mailbox-quota', '调整邮箱配额'], ['mailbox-reset', '重置域名邮箱密码'],
])

const email = z.string().trim().min(1).max(254)
const name = z.string().trim().max(128).regex(/^[^\x00-\x1f\x7f]*$/).optional()
const password = z.string().max(256).refine(value =>
  value.isWellFormed() && Array.from(value).length >= 12 && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value))
const quotaMiB = z.int().min(1).max(1048576)
const id = z.string().regex(/^[a-f0-9]{32}$/)
const message = z.string().trim().max(240).regex(/^[^\x00-\x09\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]*$/)
  .refine(text => text.isWellFormed()).optional()
function checked(data, fields) {
  const result = z.strictObject(fields).safeParse(data)
  if (result.success) return result.data
  const path = result.error.issues[0].path[0]
  if (path === 'password') throw failure('请设置 12 至 256 个字符的邮箱密码。')
  if (path === 'quotaMiB') throw failure('请设置 1 至 1048576 MiB 的整数配额。')
  if (path === 'message') throw failure('审核留言最多 240 个字符，请检查后重试。')
  throw failure('提交内容不完整或格式有误，请检查后重试。')
}
function address(domain, email, creating = true) {
  return mailboxAddress(domain, email.includes('@') ? email : email + '@' + domain.name, creating)
}

// Use one sealed record per served domain. Read-modify-write is synchronous
// on the single server process, including reserving a use before the network.
const storeKey = domain => 'admin/registration/' + domain.name
function state(vault, domain) {
  const key = storeKey(domain)
  const { mode = 'configured', invites = [], applications = [], reviews = [], receipts = [] } = vault.identityData?.(key) ?? {}
  const cutoff = Date.now() - lifetime
  const expired = applications.filter(item => item.createdAt <= cutoff && item.createdAt + lifetime > cutoff)
    .map(item => ({ ...item, status: 'expired', expiresAt: item.createdAt + lifetime }))
  const record = {
    mode,
    invites: invites.filter(item => item.expiresAt > cutoff),
    applications: applications.filter(item => item.createdAt > cutoff),
    reviews: [...expired, ...reviews.filter(item => (item.reviewedAt ?? item.expiresAt) > cutoff)].slice(0, maximum),
    receipts: receipts.filter(item => item.createdAt + lifetime > cutoff),
  }
  if (invites.length !== record.invites.length || applications.length !== record.applications.length ||
      reviews.length !== record.reviews.length || receipts.length !== record.receipts.length)
    vault.identityData(key, record)
  return record
}
const valid = item => !item.revoked && item.uses < item.maxUses && item.expiresAt > Date.now()
function finish(record, item, status) {
  const reviewedAt = Date.now()
  record.reviews.unshift({ ...item, status, reviewedAt, expiresAt: reviewedAt + lifetime })
  record.reviews.length = Math.min(maximum, record.reviews.length)
}

// Only public fields are projected. In particular no digest, grant or
// internal applicant identifier may reach the unauthenticated status API.
function progress(mode, item, invite) {
  const { email, name, createdAt, message } = item
  const reviewedAt = invite?.createdAt ?? item.reviewedAt
  const expiresAt = invite?.expiresAt ?? item.expiresAt ?? createdAt + lifetime
  const status = invite ? invite.uses ? 'used' : invite.revoked ? 'revoked'
    : expiresAt <= Date.now() ? 'expired' : 'approved'
    : item.status ?? (expiresAt <= Date.now() ? 'expired' : 'pending')
  return { email, name, createdAt, status, expiresAt, ...(reviewedAt !== undefined && { reviewedAt }),
    ...(message && { message }), ...(mode !== 'review' && ['pending', 'approved'].includes(status) && { paused: true }) }
}

function created(vault, domain, { email, name }, reportUser = vault.admin?.user) {
  if (!vault.identityData) return
  try {
    // Don't leave an earlier recovery grant usable if the provider has since
    // removed and reissued this address. A direct creation supersedes a request.
    vault.identityData('domain/' + email, { name, recovery: undefined })
    // Track a confirmed mailbox even when IMAP isn't ready for the first login.
    reportUser?.({ email, name, id: domainAccountId(email), provider: 'domain' })
    const record = state(vault, domain)
    const { applications, invites } = record
    const pending = applications.filter(item => item.email !== email)
    const superseded = invites.filter(item => item.kind === 'review' && item.email === email && valid(item))
    if (pending.length !== applications.length || superseded.length) {
      for (const item of superseded) item.revoked = true
      for (const item of applications) if (item.email === email) finish(record, item, 'revoked')
      vault.identityData(storeKey(domain), { applications: pending, invites, reviews: record.reviews })
    }
  } catch {
    throw failure('邮箱已开通，但站内资料暂未同步。请先用新账号登录核对。', 503, 'CREATED')
  }
}
function issue(record, kind, days, maxUses, email) {
  if (record.invites.length >= maximum) {
    const last = record.invites.findLastIndex(item => !valid(item))
    if (last < 0) throw failure('有效邀请码数量已达上限，请先撤销不用的邀请码。', 409)
    record.invites.splice(last, 1)
  }
  const token = unique().toUpperCase()
  const createdAt = Date.now()
  record.invites.unshift({
    id: unique(), hint: '•••• · ' + token.slice(-4), digest: digest(token), kind, email,
    createdAt, expiresAt: createdAt + days * day, maxUses, uses: 0, revoked: false,
  })
  return format(token)
}

// The dynamic modes replace the shared configuration code entirely. A
// stale login screen or a direct account/create call must follow today's policy.
export async function registerMailbox(vault, domain, provision, data) {
  if (domain?.registration !== 'mailcow') throw disabled()
  const record = state(vault, domain)
  if (record.mode === 'configured') {
    await provision(domain, data)
    return created(vault, domain, data)
  }
  if (!['invite', 'review'].includes(record.mode)) throw disabled()
  if (typeof data.inviteCode !== 'string' || data.inviteCode.length > 256) throw invalidCode()
  const hash = digest(normalize(data.inviteCode))
  // The applicant's receipt and the operator's code unlock *one* grant.
  // Both share the same address, expiry, revocation and use reservation.
  const invite = record.invites.find(item => item.digest === hash ||
    (item.kind === 'review' && item.application?.proof === hash))
  if (!invite || invite.kind !== record.mode || !valid(invite) ||
      (invite.email && invite.email !== data.email)) throw invalidCode()
  mailboxAddress(domain, data.email)
  invite.uses++
  vault.identityData(storeKey(domain), { invites: record.invites })
  try {
    // The upstream never receives even the digest of a dynamic invitation.
    const { email, name, password } = data
    await provision({ ...domain, mailcow: { ...domain.mailcow, inviteCode: '' } }, { email, name, password })
  } catch (error) {
    // Re-read after I/O so concurrent revocations and other redemptions survive.
    // Ambiguous outcomes (including a crash) consume the reserved use.
    if (['MAILBOX_EXISTS', 'PASSWORD_POLICY', 'MAILBOX_QUOTA', 'INVALID', 'RESERVED', 'RATE_LIMIT'].includes(error.code)) {
      const { invites } = state(vault, domain)
      const current = invites.find(item => item.id === invite.id)
      if (current?.uses) {
        current.uses--
        vault.identityData(storeKey(domain), { invites })
      }
    }
    throw error
  }
  created(vault, domain, data)
}

export function createRegistration({ hosted, provision = createMailbox, resetDomainPassword, disconnect, managed, reportUser, audit }) {
  const { policy: { domain }, vault, mailcowAdmin } = hosted
  const enabled = domain?.registration === 'mailcow'
  const manage = domain?.management ?? domain?.mailcow
  const upstream = manage && {
    name: domain.name, registration: 'mailcow', mailcow: { ...manage, inviteCode: '' },
    recovery: domain.management ?? domain.recovery,
  }
  const read = () => enabled ? state(vault, domain) : { mode: 'closed', invites: [], applications: [], reviews: [] }
  const write = patch => vault.identityData(storeKey(domain), patch)
  function options() {
    if (!enabled) return {}
    const { mode, applications, reviews, invites, receipts } = read()
    const lookup = (mode !== 'review' || !hosted.adminKey) &&
      (applications.length || reviews.length || receipts.length || invites.some(item => item.application))
      ? { applicationLookup: true } : {}
    if (mode === 'configured') return lookup
    return {
      ...lookup,
      registration: mode === 'invite' || mode === 'review',
      inviteRequired: mode !== 'closed', generatedInvite: mode === 'review' || mode === 'invite',
      approvalRequired: mode === 'review' && !!hosted.adminKey,
    }
  }

  // Enrollment never accepts a password. Store the receipt digest only.
  function apply(data) {
    const record = read()
    if (record.mode !== 'review' || !hosted.adminKey) throw disabled()
    const input = checked(data, { email, name })
    const target = address(domain, input.email)
    if (record.applications.length >= maximum)
      throw failure('待审核申请较多，请稍后再试。', 429, 'RATE_LIMIT')
    const existing = managed.identity(target)
    const token = unique().toUpperCase()
    const item = { proof: digest(token), email: target, name: input.name || target.split('@')[0], createdAt: Date.now() }
    if (!existing.name && !existing.history?.length && !vault.admin?.account?.(domainAccountId(target)) &&
      !record.applications.some(item => item.email === target) &&
      !record.invites.some(item => item.kind === 'review' && item.email === target && valid(item))) {
      record.applications.unshift({ id: unique(), ...item })
    } else {
      // A second receipt can only echo its own submission. Returning an
      // invalid code or the first applicant's status would expose an address.
      record.receipts.unshift(item)
      if (record.receipts.length > maximum) record.receipts.pop()
    }
    write(record)
    return { submitted: true, code: format(token), expiresAt: item.createdAt + lifetime }
  }
  function application(data) {
    if (!enabled) throw disabled()
    if (Object.keys(data).length !== 1 || typeof data.code !== 'string' || data.code.length > 128)
      throw invalidReceipt()
    const code = normalize(data.code)
    if (!/^[A-F0-9]{32}$/.test(code)) throw invalidReceipt()
    const hash = digest(code)
    const { mode, applications, reviews, invites, receipts } = read()
    const grant = invites.find(row => row.kind === 'review' && row.application?.proof === hash)
    const item = grant?.application ?? [...applications, ...reviews, ...receipts].find(row => row.proof === hash)
    if (!item) throw invalidReceipt()
    return progress(mode, item, grant)
  }
  function registration() {
    const { mode, invites, applications, reviews } = read()
    const processed = reviews.map(item => ({ id: item.id, ...progress(mode, item) }))
    for (const grant of invites) if (grant.application)
      processed.push({ id: grant.application.id, inviteId: grant.id, ...progress(mode, grant.application, grant) })
    return {
      enabled, mode, domain: domain?.name ?? null, configuredInvite: !!domain?.mailcow?.inviteCode,
      invites: invites.map(({ id, hint, kind, email, createdAt, expiresAt, maxUses, uses, revoked }) =>
        ({ id, hint, kind, email, createdAt, expiresAt, maxUses, uses, revoked })),
      applications: applications.map(({ id, email, name, createdAt }) => ({ id, email, name, createdAt })),
      reviews: processed.sort((a, b) => (b.reviewedAt ?? b.expiresAt) - (a.reviewedAt ?? a.expiresAt)),
    }
  }
  function editRegistration(op, data) {
    if (!enabled) throw disabled()
    if (op === 'registration-mode') {
      const { mode } = checked(data, { mode: z.enum(modes) })
      write({ mode })
      return { ok: true }
    }
    const record = read()
    let code
    if (op === 'invite-create') {
      if (record.mode !== 'invite') throw disabled()
      const input = checked(data, {
        maxUses: z.int().min(1).max(1000), days: z.int().min(1).max(365), email: email.or(z.literal('')).optional(),
      })
      code = issue(record, 'invite', input.days, input.maxUses, input.email ? address(domain, input.email) : undefined)
    } else if (op === 'invite-revoke') {
      const input = checked(data, { id })
      const item = record.invites.find(row => row.id === input.id)
      if (!item || item.revoked) throw missing()
      item.revoked = true
    } else {
      const input = checked(data, { id, approve: z.boolean(), message })
      const index = record.applications.findIndex(row => row.id === input.id)
      if (index < 0) throw missing()
      const [applicant] = record.applications.splice(index, 1)
      if (input.message) applicant.message = input.message
      if (input.approve) {
        if (record.mode !== 'review') throw disabled()
        code = issue(record, 'review', 7, 1, applicant.email)
        record.invites[0].application = applicant
      } else finish(record, applicant, 'rejected')
    }
    write(record)
    return code ? { ok: true, code } : { ok: true }
  }

  async function mailboxes() {
    return {
      enabled: !!upstream, domain: domain?.name ?? null, canReset: !!upstream?.recovery,
      quotaMiB: manage?.quotaMiB ?? 1024,
      mailboxes: !upstream ? [] : mailcowAdmin ? await mailcowAdmin.list() : await listMailboxes(upstream),
    }
  }
  async function editMailbox(op, data, ensureActive) {
    if (!upstream) throw unavailable()
    const creating = op === 'mailbox-create'
    const input = checked(data, creating ? { email, password, name, quotaMiB }
      : op === 'mailbox-quota' ? { email, quotaMiB } : { email, password })
    const target = address(domain, input.email, creating)
    await managed.withDomainUpdate(target, async () => {
      ensureActive()
      if (creating) {
        const name = input.name || target.split('@')[0]
        const options = { ...upstream, mailcow: { ...upstream.mailcow, quotaMiB: input.quotaMiB } }
        await provision(options, { email: target, name, password: input.password })
        created(vault, domain, { email: target, name }, reportUser)
      } else if (op === 'mailbox-quota') {
        if (mailcowAdmin) await mailcowAdmin.quota(target, input.quotaMiB)
        else await setMailboxQuota(upstream, target, input.quotaMiB)
      } else {
        if (!upstream.recovery) throw failure('请先配置 mailcow 管理密钥或密码恢复密钥。', 403, 'MANAGED_PASSWORD')
        // Clear a user's old recovery grant *before* the irreversible change.
        const { recovery } = managed.identity(target)
        if (recovery) managed.identity(target, { recovery: undefined })
        try {
          if (resetDomainPassword) await resetDomainPassword(target, input.password)
          else await resetMailboxPassword(upstream, target, input.password)
        } catch (error) {
          if (error.code === 'PASSWORD_POLICY') {
            if (recovery) managed.identity(target, { recovery })
            throw error
          }
          disconnect(target)
          throw failure('无法确认密码是否重置，已下线该邮箱的 Aeris 会话。请先用新密码登录核对。', 502, 'PASSWORD_UNKNOWN')
        }
        disconnect(target)
      }
    })
    return { ok: true }
  }

  async function run(op, data, ensureActive = () => {}) {
    if (op === 'registration' || op === 'mailboxes') {
      checked(data, {})
      return op === 'registration' ? registration() : mailboxes()
    }
    const action = actions.get(op)
    if (!action) return
    const mailbox = op.startsWith('mailbox-')
    let result
    try {
      ensureActive()
      result = mailbox ? await editMailbox(op, data, ensureActive) : editRegistration(op, data)
    } catch (error) {
      audit(action, { failed: true })
      throw error
    }
    const target = mailbox ? domainAccountId(address(domain, data.email.trim(), false)) : data.id
    audit(op === 'registration-review' ? data.approve ? '通过注册申请' : '拒绝注册申请' : action, { target })
    return result
  }
  return { run, options, apply, application, pending: () => read().applications.length }
}
