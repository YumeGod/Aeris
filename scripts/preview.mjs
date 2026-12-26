// Local, disposable simulation. No real runtime configuration or transports.
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createMailApi } from '../server/api.mjs'
import { parseConfig } from '../server/config.mjs'
import { createMailbox } from '../server/mailcow.mjs'
import { createOAuth } from '../server/oauth.mjs'
import { serveApp } from '../server/start.mjs'
import { createVault } from '../server/vault.mjs'
import { createPreviewMail } from './preview-mail.mjs'

const sample = {
  username: 'yume', password: 'AerisDemo2026!', invite: 'AERIS',
  newUser: 'studio', external: 'studio@qq.com', appCode: 'DEMO-IMAP',
}

function previewPolicy(methods) {
  const config = JSON.parse(readFileSync(new URL('../aeris.config.example.json', import.meta.url), 'utf8'))
  const keys = Object.keys(config.login)
  const selected = methods?.split(',').map(value => value.trim()) ?? keys
  if (selected.some(key => !keys.includes(key))) throw new Error('AERIS_PREVIEW_LOGIN 可选 ' + keys.join('、'))
  config.login = Object.fromEntries(keys.map(key => [key, selected.includes(key)]))
  config.domain.registration = 'mailcow'
  config.domain.mailcow.recoveryKey = 'simulation-recovery'
  Object.assign(config.domain.mailcow, { apiKey: 'simulation-only', inviteCode: sample.invite })
  config.oauth.google = { clientId: 'preview.apps.googleusercontent.com', clientSecret: 'simulation-only' }
  config.oauth.microsoft = { clientId: '11111111-2222-3333-4444-555555555555', clientSecret: 'simulation-only' }
  return parseConfig(config, {})
}

function previewOAuth(clients) {
  const engine = createOAuth({
    clients,
    fetcher: async () => Response.json({
      id_token: 'preview', access_token: 'preview', refresh_token: 'preview', expires_in: 3600,
    }),
    verify: async provider => provider === 'google'
      ? { name: '林晓', email: 'aeris.preview@gmail.com', sub: 'preview-google' }
      : { name: '顾言', email: 'aeris.preview@outlook.com', sub: 'preview-microsoft', tid: '9188040d-6c67-4c5b-b112-36a304b66dad' },
  })
  // Retain the real one-use state, browser binding, callback and enrollment.
  // Only the identity provider exchange is simulated, entirely on loopback.
  return {
    ...engine,
    start(data, origin, port, binding) {
      const { url } = engine.start(data, origin, port, binding)
      const params = new URL(url).searchParams
      const callback = new URL('/api/mail/oauth/' + data.provider + '/callback', origin)
      callback.searchParams.set('state', params.get('state'))
      callback.searchParams.set('code', 'preview')
      return { url: callback.href }
    },
    callback(url, provider) {
      url.hostname = provider === 'google' ? '127.0.0.1' : 'localhost'
      return engine.callback(url, provider)
    },
  }
}

export async function createPreviewServer(directory, methods) {
  const policy = previewPolicy(methods)
  const vault = createVault({ directory: join(directory, 'data'), masterKey: randomBytes(32).toString('base64') })
  const hosted = { policy, vault, providers: policy.providers, allow: policy.allowCustom ? null : Object.keys(policy.presets) }
  const mail = createPreviewMail()
  const key = email => 'preview-domain/' + email
  if (policy.domain) await vault.registerLogin(key(sample.username + '@' + policy.domain.name), sample.password, { name: 'Yume' })
  const api = createMailApi({
    hosted, oauth: previewOAuth(policy.clients),
    verifyDomainOwner: (email, current) => vault.loginWithPassword(key(email), current),
    resetDomainPassword: (email, next) => vault.resetLogin(key(email), next, () => {}),
    changeDomainPassword: (email, current, next, ensureActive) =>
      vault.changePassword(key(email), current, next, ensureActive),
    resolve: async () => [{ address: '1.1.1.1', family: 4 }],
    provision: (domain, data) => createMailbox(domain, data, async () => {
      if (vault.hasLogin(key(data.email))) return new Response(null, { status: 409 })
      await vault.registerLogin(key(data.email), data.password, { name: data.name })
      return Response.json([{ type: 'success', msg: ['mailbox_added', data.email] }])
    }),
    async connect({ email, name, password, getAccessToken }) {
      if (policy.domain && email.endsWith('@' + policy.domain.name)) {
        await vault.loginWithPassword(key(email), password)
      } else if (getAccessToken) await getAccessToken()
      return mail({ email, name })
    },
  })
  return serveApp(api, hosted, pathToFileURL(join(directory, 'dist') + '/'))
}

// Rebuild the preview UI independently of the disposable accounts and mail.
export async function buildPreview(directory) {
  const { build } = await import('vite')
  await build({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false, envFile: false, logLevel: 'error',
    define: { 'import.meta.env.AERIS_LOCAL_PREVIEW': JSON.stringify({
      ...sample,
      images: { 'https://images.example.test/covers.jpg': 'data:image/svg+xml;base64,' +
        readFileSync(new URL('./preview-covers.svg', import.meta.url)).toString('base64') },
    }) },
    build: { outDir: join(directory, 'dist'), emptyOutDir: false },
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-preview-'))
  process.once('exit', () => rmSync(directory, { recursive: true, force: true }))
  await buildPreview(directory)
  const server = await createPreviewServer(directory, process.env.AERIS_PREVIEW_LOGIN)
  const port = Number(process.env.AERIS_PREVIEW_PORT || 5174)
  server.listen(port, '127.0.0.1', () => {
    console.log('Aeris 本地模拟 → http://127.0.0.1:' + server.address().port + '/')
    console.log('仅使用测试资料。不会投递邮件，退出进程后重置。')
  })
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close())
}
