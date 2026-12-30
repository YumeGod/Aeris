import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createMailApi } from './api/router.mjs'
import { runtimeSettings } from './config/setup-store.mjs'
import { createRuntime } from './config/runtime.mjs'

const dist = new URL('../dist/', import.meta.url)
const types = { html:'text/html; charset=utf-8', css:'text/css', js:'text/javascript',
  mjs:'text/javascript', svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', pdf:'application/pdf',
  wasm:'application/wasm', json:'application/json', woff2:'font/woff2' }
const csp = "default-src 'self'; img-src 'self' blob: data:; media-src blob:; font-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

// Only the empty, script-free message shell can be framed. Its default
// policy also blocks remote images unless the account's reading settings allow them.
const messageCsp = "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; img-src blob: data:"

// Only Vite's fingerprinted bundles change URL when their content changes.
const bundle = /^\/assets\/[\w-]+-[\w-]{8}\.(?:js|css|woff2)$/
const image = /^\/[\w-]+\.(?:jpg|png|svg)$/

export function serveApp(api = createMailApi(), hosted, assets = dist) {
  const server = createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const remote = req.url === '/mail-body.html?images=1'
    const reader = req.url === '/mail-body.html' || remote
    res.setHeader('Content-Security-Policy', reader ? messageCsp + (remote ? ' https:' : '') : csp)
    res.setHeader('X-Frame-Options', reader ? 'SAMEORIGIN' : 'DENY')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/readyz')) {
      const ready = req.url === '/healthz' || !hosted || hosted.vault.healthy()
      return res.writeHead(ready ? 200 : 503, { 'Cache-Control': 'no-store' }).end(ready ? 'ok' : 'unavailable')
    }
    if (hosted?.origin) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000')
      if ('https://' + req.headers.host !== hosted.origin || req.headers['x-forwarded-proto'] !== 'https')
        return res.writeHead(403).end()
    }
    api(req, res, () => {
      let path = req.url.split('?')[0]
      if (path === '/' || path === '/admin' || path === '/admin/') path = '/index.html'
      if (!['HEAD', 'GET'].includes(req.method) || !/^\/[\w./-]+$/.test(path) || path.includes('..') || path.includes('//')) {
        res.writeHead(404).end()
        return
      }
      const url = new URL('.' + path, assets)
      const info = statSync(url, { throwIfNoEntry: false })
      if (!info?.isFile()) return res.writeHead(404).end()
      res.setHeader('Cache-Control', bundle.test(path) ? 'private, max-age=31536000, immutable' : 'no-cache')
      if (image.test(path)) {
        const tag = `"${info.size}-${info.mtimeMs}"`
        res.setHeader('ETag', 'W/' + tag)
        const tags = req.headers['if-none-match']
        if (tags === '*' || tags?.split(',').some(value => value.trim().replace(/^W\//, '') === tag))
          return res.writeHead(304).end()
      }
      res.setHeader('Content-Type', types[path.split('.').pop()] ?? 'application/octet-stream')
      res.setHeader('Content-Length', info.size)
      if (req.method === 'HEAD') return res.end()
      createReadStream(url).on('error', () => res.destroy()).pipe(res)
    })
  })
  server.requestTimeout = 90_000
  server.headersTimeout = 15_000
  server.on('close', async () => {
    await api.close()
    hosted?.vault.close()
  })
  return server
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!statSync(new URL('index.html', dist), { throwIfNoEntry: false })) throw new Error('请先运行 npm run build')
  const port = Number(process.env.PORT || 5173)
  const { env, policy } = runtimeSettings()
  const hosted = createRuntime(env, policy)
  const server = serveApp(createMailApi({ hosted }), hosted)
  server.listen(port, hosted.origin ? '0.0.0.0' : '127.0.0.1', () => {
    const url = hosted.origin ? hosted.origin : 'http://127.0.0.1:' + server.address().port + '/'
    console.log('Aeris → ' + url)
    if (process.platform === 'darwin' && process.argv.includes('--open')) {
      execFile('/usr/bin/open', [url], err => { if (err) console.log('请手动打开 ' + url) })
    }
  })
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close())
}
