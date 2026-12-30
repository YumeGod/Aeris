import { randomBytes, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import { parseConfig } from './config/site.mjs'
import { serveApp } from './start.mjs'
import { freshSite, installSite, validateSite } from './config/setup-store.mjs'

const ttl = 30 * 60_000
const secret = () => randomBytes(32).toString('base64url')
const authorized = (input, expected) => {
  if (typeof input !== 'string' || !expected) return false
  const a = Buffer.from(input), b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function parse(req) {
  const max = 64 * 1024
  if (Number(req.headers['content-length']) > max) throw Error()
  let bytes = 0
  const parts = []
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > max) throw Error()
    parts.push(chunk)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}

// The temporary process never opens a mailbox or an existing account DB.
// No wizard handler is registered in either the mail or admin server.
export function createSetupServer({ env = process.env, now = Date.now, assets } = {}) {
  const path = freshSite(env)
  const template = JSON.parse(readFileSync(new URL('../aeris.config.example.json', import.meta.url), 'utf8'))
  const presets = parseConfig(template, {}).presets
  const expires = now() + ttl
  let key = randomBytes(16).toString('hex')
  let session, adminKey, done = false, failures = 0
  const server = serveApp(Object.assign(handle, { close() {} }), undefined, assets)
  const timer = setTimeout(() => server.close(), ttl)
  timer.unref()
  server.once('close', () => clearTimeout(timer))
  async function handle(req, res, next) {
    const host = '127.0.0.1:' + req.socket.localPort
    const reply = (status, data) => res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
    }).end(JSON.stringify(data))

    if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== host ||
        Object.keys(req.headers).some(h => h.startsWith('x-forwarded-') || h === 'forwarded'))
      return reply(403, { code: 'ORIGIN' })
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (req.url === '/setup') req.url = '/index.html'
      if (req.url === '/' || req.url.startsWith('/admin') || req.url.startsWith('/api/'))
        return reply(404, { code: 'NOT_FOUND' })
      return next()
    }
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + host ||
        !/^application\/json(?:;|$)/i.test(req.headers['content-type']) ||
        !['/api/setup/unlock','/api/setup/check','/api/setup/install'].includes(req.url))
      return reply(403, { code: 'ORIGIN' })
    let data
    try { data = await parse(req) }
    catch { return reply(400, { code: 'CONFIG' }) }
    if (done || now() >= expires || failures >= 8) return reply(410, { code: 'EXPIRED' })
    const token = req.headers['x-aeris-setup']
    if (req.url === '/api/setup/unlock') {
      if (!key) return reply(410, { code: 'EXPIRED' })
      if (!authorized(token, key)) {
        failures++
        return reply(403, { code: 'TOKEN' })
      }
      key = undefined
      session = secret()
      adminKey = randomBytes(32).toString('hex')
      return reply(200, { session, adminKey, path, presets })
    }
    if (!authorized(token, session)) return reply(403, { code: 'TOKEN' })
    try {
      if (req.url === '/api/setup/check') {
        validateSite(data, adminKey)
        return reply(200, { valid: true })
      }
      if (path !== freshSite(env)) throw Error()
      installSite(path, data, adminKey)
      done = true
      session = adminKey = undefined
      res.once('finish', () => server.close())
      return reply(201, { installed: true })
    } catch (err) {
      const code = err.setupCode ?? 'WRITE'
      return reply(code === 'EXISTS' ? 409 : code === 'WRITE' ? 500 : 400, { code })
    }
  }

  return { server, key, path }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(new URL('../dist/index.html', import.meta.url))) throw new Error('请先运行 npm run build')
  const { server, key, path } = createSetupServer()
  const port = Number(process.env.AERIS_SETUP_PORT ?? 0)
  server.listen(port, '127.0.0.1', () => {
    console.log('Aeris 安装向导 → http://127.0.0.1:' + server.address().port + '/setup')
    console.log('一次性安装码（30 分钟内有效） ' + key)
    console.log('仅限本机。请勿分享安装码。')
    console.log('安装目录 ' + path)
  })
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close())
}
