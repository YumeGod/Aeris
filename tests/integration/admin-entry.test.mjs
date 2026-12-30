import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { createPreviewServer } from '../../scripts/preview.mjs'

test('站长入口与邮箱共用受保护的应用外壳，管理接口和页面不泄露预览密钥', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-admin-entry-'))
  mkdirSync(join(directory, 'dist'))
  const shell = '<html lang="zh-CN"><div id="root"></div></html>'
  writeFileSync(join(directory, 'dist/index.html'), shell)
  const server = await createPreviewServer(directory, 'google')
  t.after(async () => {
    await new Promise((done) => server.close(done))
    await setImmediate()
    rmSync(directory, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  for (const path of ['/', '/admin', '/admin/', '/admin?view=users']) {
    const response = await fetch(origin + path)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal(await response.text(), shell)
  }
  assert.equal((await fetch(origin + '/admin/secret')).status, 404)
  const post = async (path) =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      body: '{}',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Aeris': '1' },
    })
  const session = await post('admin/session')
  assert.deepEqual(await session.json(), { enabled: true, authenticated: false })
  const bootstrap = await post('mail/bootstrap')
  assert.doesNotMatch(await bootstrap.text(), /adminKey|simulation-only|[a-f0-9]{64}/i)
  for (const page of ['users', 'registration', 'system', 'overview', 'mailboxes', 'config', 'events']) {
    const response = await post('admin/' + page)
    assert.equal(response.status, 401)
    assert.match(response.headers.get('cache-control'), /no-store/)
  }
})
