import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createAccounts } from '../../server/auth/accounts.mjs'
import { domainAccountId } from '../../server/admin/registration.mjs'
import { address } from '../../server/mail/delivery.mjs'
import { createOutbox } from '../../server/mail/outbox.mjs'
import { createVault } from '../../server/storage/vault.mjs'

const email = 'owner@example.test'
const password = 'private-domain-pass'
const id = domainAccountId(email)
const draft = {
  requestId: 'draft-1:1', subject: 'private-subject', body: 'private-content', html: '<strong>private-html</strong>',
  to: ['recipient@example.test'], cc: ['copy@example.test'], bcc: ['hidden@example.test'],
  inReplyTo: '<previous@example.test>',
  files: [{ name: 'private-attachment.txt', type: 'text/plain', base64: 'YWVyaXM=' }],
}
const digest = createHash('sha256').update(JSON.stringify(draft)).digest('hex')
const delay = { delay: 5 }
const carried = { internetId: '<accepted@example.test>', rejected: [] }
const conflict = { code: 'CONFLICT' }

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-outbox-'))
  const masterKey = randomBytes(32).toString('base64')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const policy = {
    domain: { name: 'example.test', imapHost: 'imap.example.test', imapPort: 993, smtpHost: 'smtp.example.test', smtpPort: 465 },
    providers: ['google', 'microsoft'], allowExternal: true, allowImap: true, allowCustom: true, presets: {},
  }
  const limit = t.mock.fn()
  const guard = t.mock.fn()
  const send = t.mock.fn(async () => carried)
  const close = t.mock.fn(async () => {})
  const open = t.mock.fn(async (profile, auth) => {
    if (auth.getAccessToken) await auth.getAccessToken()
    return { send, close }
  })
  const oauth = { resume: t.mock.fn((profile, token, rotate) => async () => {
    await rotate('private-new-token')
    return 'private-access'
  }) }
  const deliver = async ({ mail }, data, receipts, account) => {
    const args = [account, data.requestId, createHash('sha256').update(JSON.stringify(data)).digest('hex')]
    assert.equal(receipts.beginDelivery(...args).fresh, true)
    const result = await mail.send(data)
    receipts.finishDelivery(...args, result)
    return result
  }
  let vault, worker, managed
  async function reopen() {
    await worker?.close()
    vault?.close()
    vault = createVault({ directory, masterKey })
    managed = createAccounts({ vault, policy, guard, address, open, oauth, changeDomainPassword: async () => {} })
    worker = createOutbox({ vault, managed, guard, deliver, limit, interval: 0 })
  }
  t.after(async () => {
    await worker?.close()
    vault?.close()
    rmSync(directory, { recursive: true, force: true })
  })
  function inspect() {
    const db = new DatabaseSync(join(directory, 'aeris.sqlite'))
    try {
      return db.prepare('SELECT status, length(content) AS bytes, length(permit) AS grantSize FROM outbox').all()
    } finally { db.close() }
  }
  await reopen()
  const owner = await managed.authenticate('account/login', { email, password }, undefined, undefined, () => {})
  const entry = { ...owner, email }
  open.mock.resetCalls()
  return {
    get vault() { return vault }, get worker() { return worker }, get managed() { return managed },
    directory, policy, advance: ms => { now += ms }, entry, reopen, inspect, send, open, close, guard, limit, oauth,
    queue: (message = draft, timing = delay) => worker.queue(id, entry, message, timing),
    list: () => worker.list(id),
  }
}

test('域名定时任务密封保存，重启后按时投递一份，清除临时密码及附件', async t => {
  const f = await fixture(t)
  const at = Date.now() + 45000
  const item = f.queue(draft, { at })
  assert.equal(item.status, 'pending')
  assert.equal(item.at, at)
  assert.doesNotMatch(JSON.stringify(item), /private-domain|private-content|private-html|hidden@|private-attachment/)
  for (const filename of readdirSync(f.directory))
    assert.doesNotMatch(readFileSync(join(f.directory, filename)).toString(), /private-|recipient@|hidden@|owner@|smtp.example/)
  assert.ok(f.inspect()[0].grantSize > 0)
  await f.reopen()
  f.advance(44999)
  await f.worker.runDue()
  assert.equal(f.open.mock.callCount(), 0)
  f.advance(1)
  await Promise.all([f.worker.runDue(), f.worker.runDue()])
  assert.equal(f.open.mock.callCount(), 1)
  assert.ok(f.open.mock.calls[0].arguments[1].password === password)
  assert.deepEqual(f.send.mock.calls[0].arguments[0], draft)
  assert.equal(f.close.mock.callCount(), 1)
  assert.equal(f.list()[0].status, 'sent')
  assert.equal(f.inspect()[0].grantSize, null)
  assert.equal(f.inspect()[0].bytes, null)
  assert.deepEqual(f.vault.beginDelivery(id, draft.requestId, digest), { fresh: false, result: carried })
  await f.reopen()
  await f.worker.runDue()
  assert.equal(f.send.mock.callCount(), 1)
})

test('同一请求不能同时立即投递和入队，重复预订不延长撤销时限，跨账号不可取回', async t => {
  const f = await fixture(t)
  for (const timing of [{}, { delay: 1 }, { delay: 31 }, { delay: 5.5 }, { at: 1 }, { at: Date.now() + 367 * 86400000 },
    { at: Date.now() + 60000, delay: 10 }]) assert.throws(() => f.queue(draft, timing), { code: 'INVALID' })
  const item = f.queue()
  f.advance(1500)
  assert.deepEqual(f.queue(), item)
  assert.throws(() => f.queue(draft, { delay: 10 }), conflict)
  assert.throws(() => f.queue({ ...draft, body: 'changed' }), conflict)
  assert.throws(() => f.vault.beginDelivery(id, draft.requestId, digest), conflict)
  assert.deepEqual(f.worker.list('other'), [])
  assert.throws(() => f.worker.cancel('other', draft.requestId), conflict)
  assert.throws(() => f.worker.dismiss(id, draft.requestId), conflict)
  const prior = { ...draft, requestId: 'draft-2:1' }
  f.vault.beginDelivery(id, prior.requestId, digest)
  assert.throws(() => f.queue(prior), conflict)
  assert.deepEqual(f.worker.cancel(id, item.id), { draft })
  assert.equal(f.inspect()[0].grantSize, null)
  assert.equal(f.list()[0].status, 'cancelled')
  await f.reopen()
  f.advance(5000)
  await f.worker.runDue()
  assert.equal(f.send.mock.callCount(), 0)
  assert.deepEqual(f.worker.cancel(id, item.id), { draft })
  f.worker.dismiss(id, item.id)
  assert.deepEqual(f.list(), [])
  assert.equal(f.inspect()[0].bytes, null)
  assert.throws(() => f.worker.cancel(id, item.id), conflict)
})

test('连接期间仍可撤销，SMTP 提交中不可取回，后台同一账户不会并行投递', async t => {
  const f = await fixture(t)
  const item = f.queue()
  const deferred = Promise.withResolvers()
  f.open.mock.mockImplementationOnce(() => deferred.promise)
  f.advance(5000)
  const first = f.worker.runDue()
  assert.ok(f.worker.busy(id))
  assert.deepEqual(f.worker.cancel(id, item.id), { draft })
  deferred.resolve({ send: f.send, close: f.close })
  await first
  assert.equal(f.send.mock.callCount(), 0)
  assert.equal(f.close.mock.callCount(), 1)
  const second = f.queue({ ...draft, requestId: 'draft-2:2' })
  const started = Promise.withResolvers()
  const sent = Promise.withResolvers()
  f.send.mock.mockImplementationOnce(() => { started.resolve(); return sent.promise })
  f.advance(5000)
  const run = f.worker.runDue()
  await started.promise
  assert.equal(f.list()[0].status, 'sending')
  assert.throws(() => f.worker.cancel(id, second.id), conflict)
  await f.worker.runDue()
  sent.resolve(carried)
  await run
  assert.equal(f.send.mock.callCount(), 1)
})

test('部分拒收时只能取回未接受的地址，密送保留在密送栏', async t => {
  const f = await fixture(t)
  f.send.mock.mockImplementationOnce(async () => ({ ...carried, rejected: ['HIDDEN@example.test'] }))
  const item = f.queue()
  f.advance(5000)
  await f.worker.runDue()
  assert.equal(f.list()[0].status, 'failed')
  assert.deepEqual(f.worker.cancel(id, item.id).draft, { ...draft, to: [], cc: [] })
})

test('取回但尚未保存的邮件仍占用额度，确认保存后才允许追加排期', async t => {
  const f = await fixture(t)
  for (let i = 0; i < 100; i++) f.queue({ ...draft, requestId: 'quota-' + i })
  const full = { code: 'TOO_LARGE' }
  assert.throws(() => f.queue(), full)
  f.worker.cancel(id, 'quota-0')
  assert.throws(() => f.queue(), full)
  f.worker.dismiss(id, 'quota-0')
  f.queue()
  assert.equal(f.list().length, 100)
})

test('应用关闭时正在建立连接的任务保留为待发送，重启后只投递一次', async t => {
  const f = await fixture(t)
  const job = f.queue()
  const connecting = Promise.withResolvers()
  f.open.mock.mockImplementationOnce(() => connecting.promise)
  f.advance(5000)
  const running = f.worker.runDue()
  const stopping = f.worker.close()
  connecting.resolve({ send: f.send, close: f.close })
  await Promise.all([running, stopping])
  assert.deepEqual(f.list(), [job])
  assert.equal(f.send.mock.callCount(), 0)
  assert.equal(f.close.mock.callCount(), 1)
  await f.reopen()
  await f.worker.runDue()
  assert.equal(f.list()[0].status, 'sent')
  assert.equal(f.send.mock.callCount(), 1)
})

test('进程在 SMTP 前后中断，重启时仅恢复已确认回执，未知结果不自动重发', async t => {
  const f = await fixture(t)
  const accepted = f.queue()
  const pending = f.queue({ ...draft, requestId: 'draft-2:2' })
  f.advance(5000)
  for (const item of [accepted, pending]) {
    const { row } = f.vault.outbox.pending(id, item.id)
    f.vault.outbox.claim(row)
    f.vault.beginDelivery(id, item.id, row.digest, true)
    if (item === accepted) f.vault.finishDelivery(id, item.id, row.digest, carried)
  }
  await f.reopen()
  await f.worker.runDue()
  assert.equal(f.send.mock.callCount(), 0)
  assert.equal(f.list().find(item => item.id === accepted.id).status, 'sent')
  assert.equal(f.list().find(item => item.id === pending.id).status, 'unknown')
  assert.throws(() => f.worker.cancel(id, pending.id), conflict)
})

test('发送频率受限只顺延检查，超过一天后不补发，终态记录 30 天后清理', async t => {
  const f = await fixture(t)
  const item = f.queue()
  f.advance(5000)
  f.limit.mock.mockImplementationOnce(() => { throw Object.assign(Error(), { code: 'RATE_LIMIT', retry: 12 }) })
  await f.worker.runDue()
  assert.deepEqual(f.list(), [item])
  f.advance(11999)
  await f.worker.runDue()
  assert.equal(f.open.mock.callCount(), 0)
  f.advance(1)
  await f.worker.runDue()
  assert.equal(f.send.mock.callCount(), 1)
  f.queue({ ...draft, requestId: 'draft-2:2' })
  f.advance(86400000 + 5001)
  await f.worker.runDue()
  assert.equal(f.list()[0].status, 'failed')
  assert.equal(f.send.mock.callCount(), 1)
  f.advance(30 * 86400000)
  await f.worker.runDue()
  assert.deepEqual(f.list(), [])
})

test('密码变动、停用、部署端点变更都清除待发送授权且不向新主机提交旧密码', async t => {
  const f = await fixture(t)
  f.queue()
  await f.managed.changePassword(email, { account: id, currentPassword: password, newPassword: 'private-next-pass' }, () => {})
  assert.equal(f.list()[0].status, 'failed')
  assert.equal(f.inspect()[0].grantSize, null)
  f.queue({ ...draft, requestId: 'draft-2:2' })
  f.worker.revoke(email)
  f.queue({ ...draft, requestId: 'draft-3:3' })
  f.policy.domain.smtpHost = 'changed.example.test'
  f.advance(5000)
  await f.worker.runDue()
  assert.ok(f.list().every(item => item.status === 'failed'))
  assert.ok(f.inspect().every(row => row.grantSize === null))
  assert.equal(f.open.mock.callCount(), 0)
  f.vault.removeIdentity('domain/' + email, id, false)
  assert.deepEqual(f.inspect(), [])
})

test('外接账户读取执行时的 IMAP 授权，迁移后走 OAuth 并持久化令牌轮换', async t => {
  const f = await fixture(t)
  const email = 'linked@external.test'
  const account = 'mail-' + '1'.repeat(32)
  const login = 'external/' + email
  const profile = { name: '林晓', email, imapHost: 'imap.external.test', imapPort: 993, smtpHost: 'smtp.external.test', smtpPort: 465 }
  const entry = { profile, email }
  const record = { id: account, profile, password: 'private-original' }
  await f.vault.registerLogin(login, password, record)
  f.worker.queue(account, entry, draft, delay)
  assert.equal(f.inspect()[0].grantSize, null)
  await f.vault.replaceLogin(login, password, { ...record, password: 'private-replaced' })
  f.advance(5000)
  await f.worker.runDue()
  assert.ok(f.open.mock.calls[0].arguments[1].password === 'private-replaced')
  f.worker.queue(account, entry, { ...draft, requestId: 'draft-2:2' }, delay)
  const version = await f.vault.migrationVersion(login, password, account, email)
  f.vault.migrateLogin(login, version, {
    id: account, profile: { ...profile, provider: 'microsoft' }, oauthId: 'subject', refreshToken: 'private-token',
  })
  await f.reopen()
  f.advance(5000)
  await f.worker.runDue()
  assert.equal(f.send.mock.callCount(), 2)
  assert.equal(f.oauth.resume.mock.callCount(), 1)
  assert.equal((await f.vault.loginWithPassword(login, password)).refreshToken, 'private-new-token')
})
