import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createPreviewServer } from '../../scripts/preview.mjs'

async function preview(t) {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-preview-'))
  let server
  t.after(async () => {
    if (server?.listening) await new Promise((done) => server.close(done))
    await setImmediate()
    rmSync(directory, { recursive: true, force: true })
  })
  server = await createPreviewServer(directory)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  async function post(op, data = {}, cookie = '', status = 200) {
    const response = await fetch(origin + '/api/mail/' + op, {
      method: 'POST',
      redirect: 'error',
      headers: { Origin: origin, 'X-Aeris': '1', 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(data),
    })
    const body = await response.json()
    assert.ok([status].flat().includes(response.status), op + ' ' + response.status + ' ' + (body.error ?? ''))
    return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }

  return { post, origin }
}

test('全功能预览在本机完成域名登录、注册、改密、外部绑定和两种 OAuth 授权', async (t) => {
  const { post, origin } = await preview(t)
  const {
    body: { login, providers },
  } = await post('bootstrap')
  assert.equal(login.domain, 'yumegod.com')
  assert.ok(login.registration && login.inviteRequired && login.allowImap && login.allowCustom)
  assert.deepEqual(providers.toSorted(), ['google', 'microsoft'])
  const yume = await post('account/login', { email: 'yume', password: 'AerisDemo2026!' })
  const {
    account,
    profile: { email },
  } = yume.body
  assert.equal(email, 'yume@yumegod.com')
  const {
    body: { messages },
  } = await post('sync', { account, email, limit: 50 }, yume.cookie)
  const target = messages.find((m) => m.folder === 'inbox' && m.hasFiles)
  assert.ok(target)
  const mutate = async (id, patch) => (await post('mutate', { account, email, id, patch }, yume.cookie)).body
  const trashed = await mutate(target.id, { folder: 'trash' })
  assert.match(trashed.id, /^trash:/)
  assert.deepEqual(await mutate(trashed.id, { purge: true }), { id: null, purged: true })
  const after = await post('sync', { account, email, limit: 50 }, yume.cookie)
  assert.deepEqual(after.body.messages, messages.filter(m => m.id !== target.id))

  const password = 'PreviewTest2026!'
  const created = await post('account/create', {
    email: 'studio',
    name: '工作室',
    password,
    inviteCode: 'AERIS',
  })
  assert.equal(created.body.profile.email, 'studio@yumegod.com')
  assert.equal(created.body.profile.passwordMode, 'mailbox')
  const newPassword = 'PreviewRevised2026!'
  const change = {
    account: created.body.account, email: created.body.profile.email, currentPassword: password, newPassword,
  }
  const wrong = await post('account/password', { ...change, currentPassword: 'wrong' }, created.cookie, 401)
  assert.equal(wrong.body.code, 'CURRENT_PASSWORD')
  const changed = await post('account/password', change, created.cookie)
  assert.deepEqual(changed.body, { changed: true })
  assert.deepEqual((await post('bootstrap', {}, changed.cookie)).body.accounts, [created.body])
  const mailbox = { account: change.account, email: change.email }
  const draft = {
    to: [mailbox.email], subject: '改密后的本机模拟', body: '仅验证预览环境', files: [], requestId: 'preview-password-2026',
  }
  const sent = await post('send', { ...mailbox, draft }, changed.cookie)
  assert.deepEqual(sent.body.rejected, [])
  const inbox = await post('sync', { ...mailbox, limit: 50 }, changed.cookie)
  assert.ok(inbox.body.messages.some(m => m.folder === 'sent' && m.subject === draft.subject))
  await post('account/login', { email: 'studio', password }, '', 401)
  const updated = await post('account/login', { email: 'studio', password: newPassword })
  assert.equal(updated.body.account, created.body.account)
  const config = {
    email: 'studio@qq.com',
    name: '工作室',
    password: 'DEMO-IMAP',
    ...login.presets['qq.com'],
  }
  const linked = await post('account/link', { config, password })
  const again = await post('account/login', { email: config.email, password })
  assert.equal(again.body.profile.email, config.email)
  assert.equal(again.body.account, linked.body.account)

  for (const provider of providers) {
    const {
      body: { url },
      cookie,
    } = await post('oauth/start', { provider })
    const callback = new URL(url, origin)
    assert.equal(callback.origin, origin)
    assert.equal(callback.pathname, '/api/mail/oauth/' + provider + '/callback')
    assert.ok(callback.searchParams.get('state') && callback.searchParams.get('code'))
    const response = await fetch(callback, { redirect: 'manual' })
    assert.equal(response.status, 303)
    const target = new URL(response.headers.get('location'), origin)
    assert.equal(target.origin, origin)
    const ticket = new URLSearchParams(target.hash.slice(1)).get('aeris-oauth')
    assert.ok(ticket && ticket !== 'expired')
    const {
      body: { enroll, email },
    } = await post('oauth/finish', { ticket }, cookie)
    assert.ok(enroll && email)
    const authorized = await post('account/authorize', { ticket: enroll, password }, cookie)
    assert.equal(authorized.body.profile.provider, provider)
    assert.equal(authorized.body.profile.email, email)
    assert.equal((await post('account/login', { email, password })).body.account, authorized.body.account)
  }
})

const credentials = { email: 'yume@yumegod.com', password: 'AerisDemo2026!' }
const nextPassword = 'PreviewRecovery2027!'
const reference = ({ body }) => ({ account: body.account, email: body.profile.email })

test('设备可单独下线，名称跨会话保留，移除站内资料不删除上游邮箱或同设备的其他账户', async t => {
  const { post } = await preview(t)
  const first = await post('account/login', credentials)
  const id = reference(first)
  const again = await post('account/login', credentials)
  const other = await post('account/create', {
    email: 'test', password: nextPassword, name: '其他邮箱', inviteCode: 'AERIS',
  }, again.cookie)
  const access = (await post('account/devices', id, first.cookie)).body
  assert.equal(access.history.length, 2)
  assert.equal(access.devices.length, 2)
  assert.equal(access.devices[0].current, true)
  assert.equal(access.devices[1].current, false)
  assert.ok(!first.cookie.includes(access.devices[0].id))
  await post('account/revoke', { ...id, device: access.devices[0].id }, first.cookie, 400)
  await post('account/revoke', { ...id, device: access.devices[1].id }, first.cookie)
  assert.deepEqual((await post('bootstrap', {}, again.cookie)).body.accounts, [other.body])
  await post('account/rename', { ...id, name: '  林澈 ' }, first.cookie)
  const third = await post('account/login', credentials)
  assert.equal(third.body.profile.name, '林澈')
  const data = { prefs: { theme: 'system', background: 'dusk', density: 'comfortable',
    fontSize: 16, rain: true, transparency: 100, blur: 0 }, tags: [], labels: [], drafts: [] }
  await post('vault/save', { ...id, version: 0, data }, first.cookie)
  await post('account/remove', { ...id, currentPassword: 'wrong' }, first.cookie, 401)
  assert.equal((await post('vault/read', id, third.cookie)).body.version, 1)
  await post('account/remove', { ...id, currentPassword: credentials.password }, first.cookie)
  assert.equal((await post('bootstrap', {}, third.cookie)).body.accounts.length, 0)
  const reopened = await post('account/login', credentials)
  assert.equal(reopened.body.profile.name, 'yume')
  assert.deepEqual((await post('vault/read', id, reopened.cookie)).body, { version: 0, data: null })
  assert.equal((await post('account/devices', id, reopened.cookie)).body.history.length, 1)
})

for (const local of [true, false]) test((local ? '自有域名' : '外接邮箱') + '密钥须先验证密码，换发、使用、改密后失效', async t => {
  const { post } = await preview(t)
  const { login, vaultFileRefs } = (await post('bootstrap')).body
  assert.equal(login.domainRecovery, true)
  assert.equal(vaultFileRefs, true)
  assert.doesNotMatch(JSON.stringify(login), /simulation-recovery|simulation-only/)
  const { password } = credentials
  const initial = local ? await post('account/login', credentials) : await post('account/link', {
    password, config: { email: 'first@qq.com', ...login.presets['qq.com'], password: 'TestAppCode!2027' },
  })
  const id = reference(initial)
  const { email } = id
  const issue = async (cookie, currentPassword) =>
    (await post('account/recovery-key', { ...id, currentPassword }, cookie)).body.key
  await post('account/recovery-key', { ...id, currentPassword: 'wrong' }, initial.cookie, 401)
  const previous = await issue(initial.cookie, password)
  const key = await issue(initial.cookie, password)
  assert.match(key, /^[A-F0-9]{4}(-[A-F0-9]{4}){7}$/)
  const access = (await post('account/devices', id, initial.cookie)).body
  assert.ok(access.hasRecovery && access.recovery && !access.oauthVerified)
  assert.ok(!JSON.stringify(access).includes(key))
  const change = { email, newPassword: nextPassword, key: key.toLowerCase().replaceAll('-', '') }
  const wrong = await post('account/recover', { ...change, key: previous }, '', 400)
  assert.equal(wrong.body.code, 'RECOVERY_INVALID')
  const mismatch = await post('account/recover', { ...change, email: 'someone@qq.com' }, '', 400)
  assert.deepEqual(mismatch.body, wrong.body)
  if (!local) await post('account/recover', { ...change, newPassword: 'TestAppCode!2027' }, '', 400)
  await post('account/recover', change)
  await post('account/recover', change, '', 400)
  assert.equal((await post('bootstrap', {}, initial.cookie)).body.accounts.length, 0)
  await post('account/login', { email, password }, '', 401)
  const revived = await post('account/login', { email, password: nextPassword })
  assert.equal(revived.body.account, id.account)
  const unused = await issue(revived.cookie, nextPassword)
  const changed = await post('account/password', { ...id, currentPassword: nextPassword, newPassword: password }, revived.cookie)
  await post('account/recover', { ...change, key: unused }, '', 400)
  if (!local) {
    await post('account/remove', { ...id, currentPassword: password }, changed.cookie)
    await post('account/login', { email, password }, '', 401)
  }
})

test('OAuth 找回必须依赖近期重新授权，口令登录和浏览器传参都不能代替，验证只能使用一次', async t => {
  const { post, origin } = await preview(t)
  async function authorize(provider) {
    const { body: { url }, cookie } = await post('oauth/start', { provider })
    const response = await fetch(new URL(url, origin), { redirect: 'manual' })
    const target = new URL(response.headers.get('location'), origin)
    const ticket = new URLSearchParams(target.hash.slice(1)).get('aeris-oauth')
    const result = await post('oauth/finish', { ticket }, cookie)
    if (!result.body.enroll) return result
    return post('account/authorize', { ticket: result.body.enroll, password: credentials.password }, cookie)
  }
  for (const provider of ['google', 'microsoft']) {
    const first = await authorize(provider)
    const account = reference(first)
    const change = { ...account, oauthVerified: true, newPassword: nextPassword }
    const login = await post('account/login', { email: account.email, password: credentials.password })
    const denied = await post('account/password', change, login.cookie, 403)
    assert.equal(denied.body.code, 'OAUTH_EXPIRED')
    const again = await authorize(provider)
    assert.equal((await post('account/devices', account, again.cookie)).body.oauthVerified, true)
    const reset = await post('account/password', change, again.cookie)
    await post('account/password', change, reset.cookie, 403)
    assert.deepEqual((await post('bootstrap', {}, first.cookie)).body.accounts, [])
    await post('account/login', { email: account.email, password: nextPassword })
  }
})

test('登录页修复外接服务器连接不覆盖此前的发件人名称', async t => {
  const { post } = await preview(t)
  const { login } = (await post('bootstrap')).body
  const config = { email: 'hello@qq.com', ...login.presets['qq.com'], password: 'IMAP-preview', name: '演示' }
  const password = credentials.password
  const initial = await post('account/link', { config, password })
  await post('account/rename', { ...reference(initial), name: '小雨' }, initial.cookie)
  const updated = await post('account/update', { config: { ...config, name: '', password: 'changed-code' }, password })
  assert.equal(updated.body.profile.name, '小雨')
  assert.equal((await post('account/login', { email: config.email, password })).body.profile.name, '小雨')
})

test('过期恢复密钥即使内容正确也会拒绝，同一地址的尝试单独限流', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { post } = await preview(t)
  const session = await post('account/login', credentials)
  const id = reference(session)
  const { body: { key } } = await post('account/recovery-key', {
    ...id, currentPassword: credentials.password,
  }, session.cookie)
  t.mock.timers.tick(366 * 86400000)
  const data = { email: id.email, key, newPassword: nextPassword }
  for (let n = 0; n < 6; n++) {
    const rejected = await post('account/recover', data, '', 400)
    assert.equal(rejected.body.code, 'RECOVERY_INVALID')
  }
  await post('account/recover', data, '', 429)
  const stillValid = await post('account/login', credentials)
  assert.equal((await post('account/devices', id, stillValid.cookie)).body.hasRecovery, false)
})

test('同一密钥收到并行重设请求时只有一次成功，不能重复更改密码', async t => {
  const { post } = await preview(t)
  const { login } = (await post('bootstrap')).body
  const config = { email: 'two@qq.com', ...login.presets['qq.com'], password: 'IMAP-preview' }
  const session = await post('account/link', { config, password: credentials.password })
  const { body: { key } } = await post('account/recovery-key', {
    ...reference(session), currentPassword: credentials.password,
  }, session.cookie)
  const changes = [nextPassword, nextPassword + '2']
  const requests = await Promise.all(changes.map(newPassword =>
    post('account/recover', { email: config.email, key, newPassword }, '', [200, 400, 409])))
  const successes = requests.map(r => r.body.changed === true)
  assert.equal(successes.filter(Boolean).length, 1)
  assert.ok(['CONFLICT', 'RECOVERY_INVALID'].includes(requests[successes.indexOf(false)].body.code))
  await post('account/login', { email: config.email, password: changes[successes.indexOf(true)] })
})

test('预览 HTTP 操作串联文件夹、正文检索、HTML、垃圾邮件、抄密送和加密草稿', async t => {
  const { post } = await preview(t)
  const session = await post('account/login', credentials)
  const account = reference(session)
  const run = async (op, params, status) => (await post(op, { ...account, ...params }, session.cookie, status)).body
  const list = await run('sync', { limit: 50 })
  const proof = list.messages.find(m => m.subject === '第一批样书到了')
  assert.ok(proof && !proof.html)
  assert.match((await run('read', { id: proof.id })).html, /潮汐来信/)
  await run('folders', { action: 'delete', id: 'inbox' }, 400)
  await run('folders', { action: 'rename', id: 'junk', name: '改名' }, 400)
  await run('sync', { limit: 50, focus: '../test' }, 400)
  await run('search', { query: '太阳', scope: 'drafts' }, 400)
  const first = await run('folders', { action: 'create', name: '装帧' })
  const moved = await run('mutate', { id: proof.id, patch: { folder: first.id } })
  assert.ok(moved.id.startsWith(first.id + ':'))
  assert.equal((await run('folders', { action: 'delete', id: first.id }, 409)).code, 'FOLDER_NOT_EMPTY')
  const next = await run('folders', { action: 'rename', id: first.id, name: '二校' })
  assert.notEqual(next.id, first.id)
  const found = await run('search', { query: '蓝封面 太阳', scope: next.id })
  assert.equal(found.messages.length, 1)
  assert.equal(found.messages[0].id, moved.id.replace(first.id, next.id))
  const junk = await run('mutate', { id: found.messages[0].id, patch: { folder: 'junk' } })
  assert.deepEqual((await run('search', { query: '蓝封面', scope: 'all' })).messages, [])
  assert.equal((await run('search', { query: '蓝封面', scope: 'junk' })).messages[0].id, junk.id)
  await run('mutate', { id: junk.id, patch: { folder: 'inbox' } })
  const final = await run('folders', { action: 'delete', id: next.id })
  assert.deepEqual(final.folders, list.folders)

  const draft = { subject: '二校', to: [], cc: ['a@example.test'], bcc: ['hidden@example.test'],
    body: '校对完成', files: [], requestId: 'outgoing:2' }
  await run('send', { draft: { ...draft, cc: ['Hidden@example.test'] } }, 400)
  await run('send', { draft: { ...draft, bcc: ['hidden@example.test\r\nFrom: a@b.test'] } }, 400)
  const submitted = await run('send', { draft })
  assert.deepEqual(await run('send', { draft }), submitted)
  const copies = (await run('search', { query: '校对完成', scope: 'sent' })).messages
  assert.equal(copies.length, 1)
  assert.equal(copies[0].cc, draft.cc[0])
  assert.equal(copies[0].bcc, draft.bcc[0])
  const data = { prefs: { theme: 'system', background: 'dusk', density: 'comfortable',
    fontSize: 16, rain: true, transparency: 100, blur: 0 }, tags: [],
    labels: [{ id: junk.id, tags: [], previousFolder: list.folders[0].id }],
    drafts: [{ id: 'draft-2', mode: 'replyAll', to: '', cc: draft.cc[0], bcc: draft.bcc[0],
      subject: draft.subject, body: draft.body, files: [], date: Date.now() }] }
  await run('vault/save', { version: 0, data })
  assert.deepEqual((await run('vault/read')).data, data)
})

test('预览可给自己模拟发送富文本和内嵌图片，新邮件只提醒一次，密送字段仅自己已发送可见', async t => {
  const { post } = await preview(t)
  const session = await post('account/login', credentials)
  const account = reference(session)
  const run = async (op, params, status) => (await post(op, { ...account, ...params }, session.cookie, status)).body
  const before = await run('sync', { limit: 50 })
  assert.equal((await run('inbox-status')).inboxCursor, before.inboxCursor)
  const draft = { subject: '第三次校样', to: [account.email], bcc: ['secret@example.test'],
    body: '正文', html: '<strong>正文</strong><img src="cid:aeris-0@inline"><script>alert(1)</script>',
    files: [{ name: 'p.png', base64: 'aGk=', type: 'image/png' }], requestId: 'rich:1' }
  await run('send', { draft: { ...draft, html: {} } }, 400)
  await run('send', { draft: { ...draft, html: 'x'.repeat(1000001) } }, 400)
  const result = await run('send', { draft })
  assert.match(result.html, /<strong>正文<\/strong>/)
  assert.match(result.html, /data-file="0"/)
  assert.doesNotMatch(result.html, /script|alert|cid:/)
  assert.deepEqual(await run('send', { draft }), result)
  await run('send', { draft: { ...draft, html: '<i>正文</i>' } }, 400)
  const status = await run('inbox-status')
  assert.notEqual(status.inboxCursor, before.inboxCursor)
  const after = await run('sync', { limit: 50 })
  assert.equal(status.inboxCursor, after.inboxCursor)
  const copies = after.messages.filter(m => m.subject === draft.subject)
  assert.equal(copies.length, 2)
  assert.equal(copies.find(m => m.folder === 'sent').bcc, draft.bcc[0])
  const self = copies.find(m => m.folder === 'inbox')
  assert.equal(self.unread, true)
  const read = await run('read', { id: self.id })
  assert.equal(read.bcc, undefined)
  assert.equal(read.html, result.html)
})
