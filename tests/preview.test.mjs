import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createPreviewServer } from '../scripts/preview.mjs'

test('全功能预览在本机完成域名登录、注册、改密、外部绑定和两种 OAuth 授权', async (t) => {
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
    assert.equal(response.status, status, op + ' ' + (body.error ?? ''))
    return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }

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
