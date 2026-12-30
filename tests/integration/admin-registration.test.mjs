import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createRegistration, registerMailbox } from '../../server/admin/registration.mjs'
import { createMailApi } from '../../server/api/router.mjs'
import { parseConfig } from '../../server/config/site.mjs'
import { createMailbox, listMailboxes, setMailboxQuota } from '../../server/mailcow/client.mjs'
import { serveApp } from '../../server/start.mjs'
import { createVault } from '../../server/storage/vault.mjs'

const domain = 'team.example.test'
const email = 'ling@' + domain
const password = 'private-mail-password'
const account = { email, name: '凌', password }
const origin = 'https://mx.' + domain
const adminKey = randomBytes(32).toString('hex')
function config(registration = 'mailcow', env = {}) {
  return parseConfig({
    login: { domain: true, imap: false, microsoft: false, google: false },
    domain: {
      name: domain, registration, passwordRecovery: 'disabled',
      imap: { host: 'mx.' + domain, port: 993 }, smtp: { host: 'mx.' + domain, port: 465 },
      mailcow: { origin, apiKey: 'private-register', inviteCode: 'private-static', quotaMiB: 2048 },
    },
  }, env)
}

// Only the mail provider is simulated. Use the actual encrypted vault,
// browser cookies, public application and authenticated administrator APIs.
async function fixture(t, policy = config('mailcow', { AERIS_MAILCOW_ADMIN_KEY: 'private-manage' })) {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-registration-'))
  const vault = createVault({ directory, masterKey: randomBytes(32).toString('base64') })
  const boxes = new Map()
  const hosted = {
    policy, vault, providers: [], adminKey,
    mailcowAdmin: {
      list: () => [...boxes.values()].map(({ password, ...visible }) => visible),
      quota: (target, quotaMiB) => { boxes.get(target).quotaMiB = quotaMiB },
    },
  }
  const provision = t.mock.fn((domain, data) => createMailbox(domain, data, async () => {
    const { email, password, name } = data
    if (boxes.has(email)) return new Response(null, { status: 409 })
    boxes.set(email, { email, password, name, quotaMiB: domain.mailcow.quotaMiB, active: true, usedBytes: 0 })
    return Response.json([{ type: 'success', msg: ['mailbox_added', email] }])
  }))
  const reset = t.mock.fn(async (target, next) => { boxes.get(target).password = next })
  const connect = t.mock.fn(async ({ email, password }) => {
    if (boxes.get(email)?.password !== password) throw Object.assign(Error(), { code: 'AUTH' })
    return { close: async () => {} }
  })
  const api = createMailApi({
    hosted, provision, resetDomainPassword: reset, connect,
    resolve: async () => [{ address: '1.1.1.1', family: 4 }],
  })
  const server = serveApp(api, hosted)
  t.after(async () => {
    await new Promise(done => server.close(done))
    await setImmediate()
    rmSync(directory, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  async function post(path, data = {}, expected = 200, cookie = '') {
    const res = await fetch(base + '/api/' + path, {
      method: 'POST', redirect: 'error',
      headers: { Origin: base, Cookie: cookie, 'X-Aeris': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const text = await res.text()
    assert.equal(res.status, expected, path + ' ' + text)
    assert.doesNotMatch(text, /private-|apiKey|digest|adminKey/)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    return { body: JSON.parse(text), cookie: res.headers.get('set-cookie')?.split(';')[0] }
  }
  const { cookie } = await post('admin/login', { key: adminKey })
  const admin = async (op, data, status) => (await post('admin/' + op, data, status, cookie)).body
  return { admin, post, boxes, provision, reset, connect, vault }
}

test('审批不收密码，不泄露重复申请。审核后仅本人地址可兑换一次，旧的共享码不能绕过', async t => {
  const { admin, post, provision } = await fixture(t)
  await post('admin/registration', {}, 401)
  assert.equal((await admin('registration')).mode, 'configured')
  await admin('registration-mode', { mode: 'review' })
  const { login } = (await post('mail/bootstrap')).body
  assert.ok(login.registration && login.inviteRequired && login.approvalRequired)
  await post('mail/account/apply', account, 400)
  assert.equal((await admin('overview')).pending, 0)
  const first = (await post('mail/account/apply', { email: 'Ling' })).body
  const again = (await post('mail/account/apply', { email, name: '重复' })).body
  for (const receipt of [first, again]) {
    assert.deepEqual(Object.keys(receipt).sort(), ['code', 'expiresAt', 'submitted'])
    assert.equal(receipt.submitted, true)
    assert.match(receipt.code, /^([A-F0-9]{4}-){7}[A-F0-9]{4}$/)
    const result = (await post('mail/account/application', { code: receipt.code })).body
    assert.equal(result.status, 'pending')
    assert.equal(result.expiresAt, receipt.expiresAt)
  }
  assert.notEqual(first.code, again.code)
  assert.equal((await admin('overview')).pending, 1)
  const [request] = (await admin('registration')).applications
  assert.equal(request.name, 'ling')
  assert.equal(request.email, email)
  const review = { id: request.id, approve: true }
  const { code } = await admin('registration-review', review)
  await admin('registration-review', review, 409)
  const updated = await admin('registration')
  assert.equal(updated.applications.length, 0)
  assert.equal(updated.invites[0].email, email)
  assert.equal(updated.invites[0].maxUses, 1)
  assert.ok(!JSON.stringify(updated).includes(code))
  assert.equal((await post('mail/account/application', { code: again.code })).body.status, 'pending')
  assert.equal((await post('mail/account/application', { code: first.code })).body.status, 'approved')
  await post('mail/account/create', { ...account, inviteCode: 'private-static' }, 403)
  const result = await post('mail/account/create', { ...account, inviteCode: code })
  assert.equal(result.body.profile.email, email)
  assert.equal(provision.mock.callCount(), 1)
  assert.equal(provision.mock.calls[0].arguments[0].mailcow.apiKey, 'private-register')
  assert.deepEqual(provision.mock.calls[0].arguments[1], account)
  assert.equal((await admin('registration')).invites[0].uses, 1)
  assert.equal((await post('mail/account/application', { code: first.code })).body.status, 'used')
  assert.ok(!JSON.stringify(await admin('events')).includes(code))
})

test('私密回执可领取审批结果，不能拿记录编号、管理员邀请码或邮箱查询，设密后两个凭据同时失效', async t => {
  const { admin, post, vault, provision } = await fixture(t)
  const status = async (code, expected) => (await post('mail/account/application', { code }, expected)).body
  await admin('registration-mode', { mode: 'review' })
  const { code, expiresAt } = (await post('mail/account/apply', { email, name: '凌' })).body
  const pending = await status(code)
  assert.deepEqual(pending, { status: 'pending', name: '凌', email, createdAt: expiresAt - 30 * 86400000, expiresAt })
  const [{ id }] = (await admin('registration')).applications
  for (const input of [{ email }, { email, code }, { code: id }, { code: '0'.repeat(32) }, { code: false }, {}])
    assert.equal((await post('mail/account/application', input, 403)).body.code, 'INVALID_APPLICATION')
  await post('mail/account/create', { ...account, inviteCode: code }, 403)
  for (const message of ['x'.repeat(241), 'a\u202eb', 'a\0b', 42])
    await admin('registration-review', { id, approve: true, message }, 400)
  const message = '欢迎加入\n请在七天内完成注册。'
  const { code: adminCode } = await admin('registration-review', { id, approve: true, message: '  ' + message })
  assert.notEqual(code, adminCode)
  await status(adminCode, 403)
  const approved = await status(code.toLowerCase().replaceAll('-', ''))
  assert.equal(approved.status, 'approved')
  assert.equal(approved.message, message)
  assert.equal(approved.expiresAt - approved.reviewedAt, 7 * 86400000)
  const data = await admin('registration')
  assert.equal(approved.inviteId, undefined)
  assert.deepEqual(data.reviews, [{ id, inviteId: data.invites[0].id, ...approved }])
  const saved = vault.identityData('admin/registration/' + domain)
  const publicData = JSON.stringify([data, await admin('events'), approved])
  assert.ok(!publicData.includes(saved.invites[0].application.proof))
  for (const token of [code, adminCode]) {
    for (const value of [token, token.replaceAll('-', '')])
      assert.ok(!JSON.stringify([saved, publicData]).includes(value))
  }
  await post('mail/account/create', { ...account, email: 'other', inviteCode: code }, 403)
  await post('mail/account/create', { ...account, inviteCode: code })
  await post('mail/account/create', { ...account, inviteCode: adminCode }, 403)
  assert.equal((await status(code)).status, 'used')
  assert.equal(provision.mock.callCount(), 1)
  assert.deepEqual(provision.mock.calls[0].arguments[1], account)
})

test('审核结果跨模式可查，暂停时禁止兑换，撤销不影响新申请，拒绝反馈仅旧回执可见', async t => {
  const { admin, post } = await fixture(t, { ...config(), rateLimits: { ...config().rateLimits, registration: 20 } })
  const status = async code => (await post('mail/account/application', { code })).body
  async function apply() {
    const { code } = (await post('mail/account/apply', { email })).body
    const [item] = (await admin('registration')).applications
    return { code, id: item.id }
  }
  await admin('registration-mode', { mode: 'review' })
  const first = await apply()
  await admin('registration-review', { id: first.id, approve: false, message: '资料不足' })
  const second = await apply()
  assert.equal((await status(first.code)).status, 'rejected')
  assert.equal((await status(first.code)).message, '资料不足')
  assert.equal((await status(second.code)).message, undefined)
  await admin('registration-review', { id: second.id, approve: true })
  for (const mode of ['closed', 'invite', 'configured']) {
    await admin('registration-mode', { mode })
    assert.equal((await post('mail/bootstrap')).body.login.applicationLookup, true)
    assert.equal((await status(second.code)).paused, true)
    await post('mail/account/create', { ...account, inviteCode: second.code }, 403)
  }
  await admin('registration-mode', { mode: 'review' })
  assert.ok(!(await status(second.code)).paused)
  const [offer] = (await admin('registration')).invites
  await admin('invite-revoke', { id: offer.id })
  assert.equal((await status(second.code)).status, 'revoked')
  await post('mail/account/create', { ...account, inviteCode: second.code }, 403)
  const third = await apply()
  await admin('mailbox-create', { ...account, quotaMiB: 1024 })
  assert.equal((await status(third.code)).status, 'revoked')
  assert.equal((await admin('overview')).pending, 0)
  const duplicate = (await post('mail/account/apply', { email })).body
  assert.equal((await status(duplicate.code)).status, 'pending')
  assert.equal((await admin('overview')).pending, 0)
})

test('查询频率与注册预算分离，查询码不能跨域，重启可查，过期申请和审批结果会被清理', async t => {
  const { post } = await fixture(t)
  for (let i = 0; i < 30; i++) await post('mail/account/application', { code: 'bad' }, 403)
  await post('mail/account/application', { code: 'bad' }, 429)
  const directory = mkdtempSync(join(tmpdir(), 'aeris-reviews-'))
  const masterKey = randomBytes(32).toString('base64')
  let vault = createVault({ directory, masterKey })
  t.after(() => { vault.close(); rmSync(directory, { recursive: true, force: true }) })
  const policy = config()
  const service = (domain = policy.domain) => createRegistration({
    hosted: { vault, policy: { domain }, adminKey }, audit: vault.admin.audit, managed: { identity: () => ({}) },
  })
  const start = Date.now()
  let now = start
  t.mock.method(Date, 'now', () => now)
  const registration = service()
  await registration.run('registration-mode', { mode: 'review' })
  const pending = registration.apply({ email: 'kai' })
  const approved = registration.apply({ email })
  const [{ id }] = (await registration.run('registration', {})).applications
  await registration.run('registration-review', { id, approve: true })
  vault.close()
  vault = createVault({ directory, masterKey })
  const next = service()
  const query = ({ code }) => next.application({ code })
  assert.equal(query(approved).status, 'approved')
  assert.throws(() => service({ ...policy.domain, name: 'other.example.test' }).application({ code: approved.code }),
    { code: 'INVALID_APPLICATION' })
  now = start + 7 * 86400000
  assert.equal(query(approved).status, 'expired')
  await assert.rejects(registerMailbox(vault, policy.domain, assert.fail, { ...account, inviteCode: approved.code }),
    { code: 'INVALID_INVITE' })
  now = pending.expiresAt
  assert.equal(query(pending).status, 'expired')
  assert.equal(next.pending(), 0)
  now = start + 60 * 86400000
  assert.throws(() => query(approved), { code: 'INVALID_APPLICATION' })
  assert.throws(() => query(pending), { code: 'INVALID_APPLICATION' })
  assert.deepEqual((await next.run('registration', {})).reviews, [])
})

test('已拒绝申请可重新提交，地址不匹配或跨模式的审批码无法使用，已登记的地址不会再次排队', async t => {
  const { admin, post, provision } = await fixture(t)
  await admin('mailbox-create', { ...account, quotaMiB: 512 })
  await admin('registration-mode', { mode: 'review' })
  await post('mail/account/apply', { email })
  assert.equal((await admin('overview')).pending, 0)
  const apply = async approve => {
    await post('mail/account/apply', { email: 'kai', name: '凯' })
    const [{ id }] = (await admin('registration')).applications
    return admin('registration-review', { id, approve })
  }
  assert.deepEqual(await apply(false), { ok: true })
  const { code } = await apply(true)
  await post('mail/account/create', { email: 'other', password, inviteCode: code }, 403)
  await admin('registration-mode', { mode: 'invite' })
  await post('mail/account/create', { email: 'kai', password, inviteCode: code }, 403)
  assert.equal(provision.mock.callCount(), 1)
  assert.equal((await admin('registration')).invites[0].uses, 0)
})

test('开通成功但初次登录失败仍进入目录，稍后登录不重复开通', async t => {
  const { admin, post, connect, provision } = await fixture(t)
  connect.mock.mockImplementationOnce(async () => { throw Error('private-imap-failure') })
  const created = await post('mail/account/create', { ...account, inviteCode: 'private-static' }, 503)
  assert.equal(created.body.code, 'CREATED')
  const [user] = (await admin('users')).items
  assert.equal(user.email, email)
  assert.equal(user.lastLogin, null)
  const session = await post('mail/account/login', { email, password })
  assert.equal(session.body.profile.name, account.name)
  assert.equal(session.body.account, user.id)
  assert.equal(provision.mock.callCount(), 1)
})

test('公开注册关闭时，站长可直接开通、调整配额和重置密码，旧会话和恢复密钥均失效', async t => {
  const { admin, post, provision, reset, vault } = await fixture(t)
  await admin('registration-mode', { mode: 'closed' })
  assert.equal((await post('mail/bootstrap')).body.login.registration, false)
  await post('mail/account/create', { ...account, inviteCode: 'private-static' }, 403)
  await post('mail/account/apply', { email }, 403)
  await admin('mailbox-create', { ...account, quotaMiB: 0 }, 400)
  await admin('mailbox-create', { ...account, quotaMiB: 256, password: 'short' }, 400)
  await admin('mailbox-create', { ...account, quotaMiB: 256, email: 'root' }, 400)
  await admin('mailbox-create', { ...account, quotaMiB: 256, email: 'a@elsewhere.test' }, 400)
  assert.equal(provision.mock.callCount(), 0)
  await admin('mailbox-create', { ...account, quotaMiB: 256 })
  assert.equal(provision.mock.calls[0].arguments[0].mailcow.apiKey, 'private-manage')
  assert.equal((await admin('users')).items[0].name, account.name)
  const { mailboxes, canReset } = await admin('mailboxes')
  assert.equal(canReset, true)
  assert.deepEqual(mailboxes, [{ email, name: account.name, active: true, quotaMiB: 256, usedBytes: 0 }])
  await admin('mailbox-quota', { email, quotaMiB: 512, admin: true }, 400)
  await admin('mailbox-quota', { email: 'ling', quotaMiB: 512 })
  assert.equal((await admin('mailboxes')).mailboxes[0].quotaMiB, 512)
  const first = await post('mail/account/login', { email, password })
  assert.equal(first.body.profile.name, account.name)
  const next = 'private-new-password'
  vault.identityData('domain/' + email, { recovery: { digest: 'old' } })
  await admin('mailbox-reset', { email: 'ling@other.test', password: next }, 400)
  await admin('mailbox-reset', { email, password: next })
  assert.equal(reset.mock.callCount(), 1)
  assert.equal(vault.identityData('domain/' + email).recovery, undefined)
  assert.deepEqual((await post('mail/bootstrap', {}, 200, first.cookie)).body.accounts, [])
  await post('mail/account/login', { email, password }, 401)
  assert.equal((await post('mail/account/login', { email, password: next })).body.account, first.body.account)
  assert.ok(!JSON.stringify(await admin('events')).includes(email))
})

test('注册用 API 密钥不能重置密码。关闭配置中的注册后，管理密钥仍能开通邮箱但不能开放注册', async t => {
  const { admin, reset } = await fixture(t, config())
  assert.equal((await admin('mailboxes')).canReset, false)
  await admin('mailbox-reset', { email, password }, 403)
  assert.equal(reset.mock.callCount(), 0)
  const closed = await fixture(t, config('closed', { AERIS_MAILCOW_ADMIN_KEY: 'private-manage' }))
  await closed.admin('registration-mode', { mode: 'invite' }, 403)
  assert.equal((await closed.admin('registration')).enabled, false)
  await closed.admin('mailbox-create', { ...account, quotaMiB: 128 })
  assert.equal((await closed.admin('mailboxes')).mailboxes.length, 1)
  assert.throws(() => config('closed', { AERIS_MAILCOW_ADMIN_KEY: 'invalid key' }), /AERIS_MAILCOW_ADMIN_KEY/)
})

test('仅提供外接邮箱时不允许启用域名开户、审核或管理', async t => {
  const policy = parseConfig({
    login: { domain: false, google: false, microsoft: false, imap: true },
    external: { allowCustom: true },
  }, {})
  const { admin, post, provision, reset } = await fixture(t, policy)
  assert.equal((await admin('registration')).enabled, false)
  assert.equal((await admin('mailboxes')).enabled, false)
  await admin('registration-mode', { mode: 'review' }, 403)
  await admin('mailbox-create', { ...account, quotaMiB: 512 }, 403)
  await admin('mailbox-reset', { email, password }, 403)
  await post('mail/account/apply', { email }, 403)
  assert.equal(provision.mock.callCount() + reset.mock.callCount(), 0)
})

test('重置时明确拒绝弱密码保留会话；结果不明时使旧密钥、在线会话和进行中的旧密码登录失效', async t => {
  const { admin, post, connect, reset, vault } = await fixture(t)
  await admin('mailbox-create', { ...account, quotaMiB: 128 })
  const previous = await post('mail/account/login', { email, password })
  const sessions = async () => (await post('mail/bootstrap', {}, 200, previous.cookie)).body.accounts.length
  const recovery = { digest: 'prior' }
  vault.identityData('domain/' + email, { recovery })
  const next = { email, password: 'private-new-password' }
  reset.mock.mockImplementationOnce(async () => {
    throw Object.assign(Error(), { code: 'PASSWORD_POLICY', status: 400, publicMessage: '密码未满足要求。' })
  })
  await admin('mailbox-reset', next, 400)
  assert.deepEqual(vault.identityData('domain/' + email).recovery, recovery)
  assert.equal(await sessions(), 1)

  const opening = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  const close = t.mock.fn(async () => {})
  connect.mock.mockImplementationOnce(async () => {
    opening.resolve()
    await waiting.promise
    return { close }
  })
  const delayed = post('mail/account/login', { email, password }, 409)
  await opening.promise
  reset.mock.mockImplementationOnce(async () => { throw Error('private-failure') })
  try {
    assert.equal((await admin('mailbox-reset', next, 502)).code, 'PASSWORD_UNKNOWN')
  } finally { waiting.resolve() }
  await delayed
  assert.equal(reset.mock.callCount(), 2)
  assert.equal(close.mock.callCount(), 1)
  assert.equal(await sessions(), 0)
  assert.equal(vault.identityData('domain/' + email).recovery, undefined)
})

test('多次邀请重启后继续计数，不能跨域，管理入口关闭后也不会退回原始共享邀请码', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-invites-'))
  const masterKey = randomBytes(32).toString('base64')
  let vault = createVault({ directory, masterKey })
  t.after(() => { vault.close(); rmSync(directory, { recursive: true, force: true }) })
  const policy = config()
  const registration = createRegistration({ hosted: { vault, policy, adminKey }, audit: vault.admin.audit })
  await registration.run('registration-mode', { mode: 'invite' })
  const { code } = await registration.run('invite-create', { days: 3, maxUses: 2 })
  const provision = t.mock.fn(async () => {})
  const redeem = (email, inviteCode) => registerMailbox(vault, policy.domain, provision, { ...account, email, inviteCode })
  await redeem(email, code.toLowerCase().replaceAll('-', ''))
  vault.close()
  vault = createVault({ directory, masterKey })
  const restored = createRegistration({ hosted: { vault, policy } })
  assert.equal(restored.options().inviteRequired, true)
  assert.equal((await restored.run('registration', {})).invites[0].uses, 1)
  const other = createRegistration({ hosted: { vault, policy: { domain: { ...policy.domain, name: 'other.test' } } } })
  assert.equal((await other.run('registration', {})).invites.length, 0)
  await assert.rejects(redeem('second@' + domain, 'private-static'), { code: 'INVALID_INVITE' })
  await redeem('second@' + domain, code)
  await assert.rejects(redeem('third@' + domain, code), { code: 'INVALID_INVITE' })
  assert.equal(provision.mock.callCount(), 2)
})

test('并发兑换先预留次数，明确失败归还次数，保留并发撤销，结果未知不重发也不退还次数', async t => {
  const { vault } = await fixture(t)
  const policy = config()
  const hosted = { vault, policy, adminKey }
  const { run } = createRegistration({ hosted, audit: vault.admin.audit })
  await run('registration-mode', { mode: 'invite' })
  const offer = () => run('invite-create', { days: 1, maxUses: 1 })
  const { code } = await offer()
  const redeem = (inviteCode, provision, email = account.email) =>
    registerMailbox(vault, policy.domain, provision, { ...account, email, inviteCode })
  const first = Promise.withResolvers()
  const waiting = redeem(code, () => first.promise)
  await assert.rejects(redeem(code, assert.fail, 'second@' + domain), { code: 'INVALID_INVITE' })
  const [invite] = (await run('registration', {})).invites
  await run('invite-revoke', { id: invite.id })
  first.reject(Object.assign(Error(), { code: 'MAILBOX_EXISTS' }))
  await assert.rejects(waiting, { code: 'MAILBOX_EXISTS' })
  const [revoked] = (await run('registration', {})).invites
  assert.equal(revoked.uses, 0)
  assert.equal(revoked.revoked, true)
  await assert.rejects(redeem(code, assert.fail), { code: 'INVALID_INVITE' })
  const another = await offer()
  await assert.rejects(redeem(another.code, async () => { throw Error('unknown') }), /unknown/)
  await assert.rejects(redeem(another.code, assert.fail), { code: 'INVALID_INVITE' })
  const expiring = await offer()
  const [latest] = (await run('registration', {})).invites
  t.mock.method(Date, 'now', () => latest.expiresAt)
  await assert.rejects(redeem(expiring.code, assert.fail), { code: 'INVALID_INVITE' })
})

test('Mailcow 按域名读取并再次过滤，换算配额，只提交目标邮箱的配额，不接受其他地址的成功回执', async t => {
  const settings = config().domain
  const provider = t.mock.fn(async () => Response.json([
    { username: email.toUpperCase(), domain, quota: '1073741824', quota_used: '123', name: '凌', active_int: 1, secret: 'private' },
    { username: 'other@elsewhere.test', domain: 'elsewhere.test' },
    { username: 'wrong@' + domain, domain: 'elsewhere.test' },
    { username: 'another@elsewhere.test', domain },
  ]))
  assert.deepEqual(await listMailboxes(settings, provider), [
    { email, name: '凌', active: true, quotaMiB: 1024, usedBytes: 123 },
  ])
  const [url, options] = provider.mock.calls[0].arguments
  assert.equal(url, origin + '/api/v1/get/mailbox/reduced/' + domain)
  assert.equal(options.headers['X-API-Key'], 'private-register')
  assert.equal(options.redirect, 'error')
  await assert.rejects(listMailboxes(settings, async () => Response.json({ type: 'danger' })), { code: 'MAILBOX_LIST' })
  const edit = t.mock.fn(async () => Response.json([{ type: 'success', msg: ['mailbox_modified', email] }]))
  await setMailboxQuota(settings, email, 4096, edit)
  assert.equal(edit.mock.calls[0].arguments[0], origin + '/api/v1/edit/mailbox')
  assert.deepEqual(JSON.parse(edit.mock.calls[0].arguments[1].body), { items: [email], attr: { quota: 4096 } })
  await assert.rejects(setMailboxQuota(settings, 'other@elsewhere.test', 10, edit), { code: 'INVALID' })
  await assert.rejects(setMailboxQuota(settings, email, -1, edit), { code: 'INVALID' })
  assert.equal(edit.mock.callCount(), 1)
  const reply = msg => setMailboxQuota(settings, email, 10, async () => Response.json([{ type: 'success', msg }]))
  await assert.rejects(reply(['mailbox_modified', 'another@' + domain]), { code: 'QUOTA_UNKNOWN' })
  await assert.rejects(reply('mailbox_quota_exceeded'), { code: 'MAILBOX_QUOTA' })
})
