import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createPreviewServer } from '../../scripts/preview.mjs'
import { defaultPreferences } from '../../src/domain/model.ts'
import { applyMailRules } from '../../src/services/mailRules.ts'
import { mergeSnapshot, remoteAccount } from '../../src/services/remote.ts'

test('预览中通过同一登录会话写入自动回复，保存规则，自发新邮件并同步归档，外部邮箱不能写域名设置', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-automation-'))
  let server
  t.after(async () => {
    if (server?.listening) await new Promise((resolve) => server.close(resolve))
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
      headers: { Origin: origin, Cookie: cookie, 'X-Aeris': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const body = await response.json()
    assert.equal(response.status, status, op + ' ' + (body.error ?? ''))
    return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const {
    body: { profile, account },
    cookie,
  } = await post('account/login', { email: 'yume', password: 'AerisDemo2026!' })
  const email = profile.email
  const run = async (op, data = {}, status) => (await post(op, { ...data, account, email }, cookie, status)).body
  const before = await run('account/vacation')
  assert.equal(before.enabled, false)
  const settings = { version: before.version, message: '周一再联系。', enabled: true }
  const saved = await run('account/vacation', { settings })
  assert.equal(saved.enabled, true)
  assert.deepEqual(await run('account/vacation'), saved)
  await run('account/vacation', { settings }, 409)
  const initial = await run('sync', { limit: 50 })
  const prefs = {
    ...defaultPreferences,
    rules: [
      {
        id: 'test',
        field: 'subject',
        contains: '模拟分类',
        folder: 'archive',
        enabled: true,
        cursor: initial.inboxCursor,
      },
    ],
  }
  const data = { prefs, drafts: [], tags: [], labels: [] }
  await run('vault/save', { version: 0, data })
  const vault = await run('vault/read')
  assert.deepEqual(vault.data.prefs.rules, prefs.rules)
  let box = mergeSnapshot({ ...remoteAccount(profile, undefined, account), prefs: vault.data.prefs }, initial, 50)
  const draft = { subject: '模拟分类', to: [email], body: '仅预览', files: [], requestId: 'automation:demo' }
  await run('send', { draft })
  const next = await run('sync', { limit: 50 })
  const previous = box.messages
  box = mergeSnapshot(box, next, 50)
  const result = await applyMailRules(
    { ...next, previous },
    () => box,
    (value) => {
      box = value
    },
    () => {},
    undefined,
    undefined,
    (_, id, folder) => run('mutate', { id, patch: { folder } }),
  )
  assert.equal(result.problem, '')
  assert.equal(result.matched, 1)
  const changed = box.messages.find((m) => m.subject === draft.subject && m.folder === 'archive')
  assert.ok(changed)
  const { base64 } = await run('source', { id: changed.id })
  const raw = Buffer.from(base64, 'base64').toString('utf8')
  assert.match(raw, /^Message-ID:/mi)
  assert.doesNotMatch(raw, /^Bcc:/mi)
  await post('source', { id: changed.id, email, account }, '', 401)
  await post('source', { id: changed.id, email: 'wrong@example.test', account }, cookie, 401)
  const final = await run('sync', { limit: 50 })
  assert.ok(final.messages.some((m) => m.id === changed.id && m.folder === 'archive'))
  assert.ok(!final.messages.some((m) => m.subject === draft.subject && m.folder === 'inbox'))
  const {
    body: { login },
  } = await post('bootstrap')
  const external = await post('account/link', {
    config: { email: 'studio@qq.com', name: '测试', password: 'DEMO-IMAP', ...login.presets['qq.com'] },
    password: 'PreviewTest2026!',
  })
  await post(
    'account/vacation',
    { account: external.body.account, email: external.body.profile.email, settings },
    external.cookie,
    403,
  )
  assert.deepEqual(await run('account/vacation'), saved)
})
