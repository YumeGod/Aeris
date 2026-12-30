import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serveApp } from '../../server/start.mjs'

async function fixture(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'aeris-static-'))
  mkdirSync(join(dir, 'assets'))
  for (const file of files) writeFileSync(join(dir, file), 'original')
  const server = serveApp(undefined, undefined, pathToFileURL(dir + '/'))
  t.after(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  return { dir, request: (path, options) => fetch(base + path, options) }
}

test('only fingerprinted Vite scripts, styles and fonts have immutable private caching', async t => {
  const bundles = ['assets/index-BEe15zR0.js', 'assets/Admin-D_Rk-X9q.css', 'assets/Nunito-BEe15zR0.woff2']
  const other = ['index.html', 'mail-body.html', 'assets/index.js', 'assets/a-1234567.js',
    'assets/app-123456789.css', 'assets/app-12345678.json', 'assets/Nunito.woff2', 'index-12345678.js']
  const { request } = await fixture(t, [...bundles, ...other])
  for (const path of [...bundles, ...other, '', 'admin', 'admin/', 'mail-body.html?images=1']) {
    const res = await request('/' + path, { method: 'HEAD', headers: { 'If-None-Match': '*' } })
    assert.equal(res.status, 200, path)
    if (path.endsWith('.woff2')) assert.equal(res.headers.get('content-type'), 'font/woff2')
    assert.equal(res.headers.get('cache-control'),
      bundles.includes(path) ? 'private, max-age=31536000, immutable' : 'no-cache', path)
    assert.equal(res.headers.get('etag'), null)
  }
  const bundle = await request('/' + bundles[0])
  assert.equal(bundle.headers.get('cache-control'), 'private, max-age=31536000, immutable')
  assert.equal(await bundle.text(), 'original')
  for (const path of ['/api/mail/file.jpg', '/api/admin/status', '/healthz']) {
    const res = await request(path, { headers: { 'If-None-Match': '*' } })
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('etag'), null)
    await res.text()
  }
})

test('background GET and HEAD revalidate weak tags and return the new image when replaced', async t => {
  const { dir, request } = await fixture(t, ['evening-tide.jpg'])
  const path = '/evening-tide.jpg'
  const first = await request(path)
  const tag = first.headers.get('etag')
  assert.match(tag, /^W\/"[^"]+"$/)
  assert.equal(first.headers.get('cache-control'), 'no-cache')
  assert.equal(await first.text(), 'original')
  for (const [method, value] of [['GET', tag], ['HEAD', '"other", ' + tag.slice(2)], ['GET', '*']]) {
    const res = await request(path, { method, headers: { 'If-None-Match': value } })
    assert.equal(res.status, 304)
    assert.equal(res.headers.get('etag'), tag)
    assert.equal(res.headers.get('cache-control'), 'no-cache')
    assert.equal(await res.text(), '')
  }
  writeFileSync(join(dir, path), 'replacement')
  const changed = await request(path, { headers: { 'If-None-Match': tag } })
  assert.equal(changed.status, 200)
  assert.notEqual(changed.headers.get('etag'), tag)
  assert.equal(await changed.text(), 'replacement')
})
