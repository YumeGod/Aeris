import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { test } from 'node:test'
import { parseConfig, readConfig } from '../../server/config/site.mjs'
import { loginOptions } from '../../server/auth/accounts.mjs'

const example = JSON.parse(fs.readFileSync(new URL('../../config/aeris.config.example.json', import.meta.url)))
const apiKey = randomBytes(24).toString('hex')
const googleId = 'test.apps.googleusercontent.com'
const off = { domain: false, google: false, microsoft: false, imap: false }
const domainOnly = { ...off, domain: true }
const imapOnly = { ...off, imap: true }
const domain = {
  name: 'Company.Example.com',
  imap: { host: 'Mail.Example.com', port: 993 },
  smtp: { host: 'Mail.Example.com', port: 587 },
}
const mailcow = { origin: 'https://Mail.Example.com', apiKey }
const own = domain => ({ login: domainOnly, domain })
const register = fields => own({ ...domain, registration: 'mailcow', mailcow: { ...mailcow, ...fields } })
const oauth = { login: { ...off, google: true } }
const oauthEnv = { AERIS_GOOGLE_CLIENT_ID: googleId, AERIS_GOOGLE_CLIENT_SECRET: apiKey }
const hosted = { AERIS_PUBLIC_ORIGIN: 'https://webmail.example.com' }

test('示例默认只允许外部邮箱，不会自动启用自有域名、注册或 OAuth', () => {
  assert.deepEqual(example.login, imapOnly)
  const config = parseConfig(example, { ...oauthEnv, AERIS_MAILCOW_API_KEY: apiKey })
  assert.equal(config.domain, null)
  assert.equal(config.allowImap, true)
  assert.equal(config.allowExternal, true)
  assert.equal(config.allowCustom, true)
  assert.deepEqual(config.providers, [])
  assert.equal(config.clients.get('google'), undefined)
  assert.equal(config.clients.get('__proto__'), undefined)
  assert.equal(config.presets['qq.com'].smtpPort, 465)
  assert.equal(config.presets['163.com'].imapPort, 993)
  assert.equal(config.presets['icloud.com'].smtpPort, 587)
  assert.equal(config.presets['yahoo.com'].imapHost, 'imap.mail.yahoo.com')
  assert.doesNotMatch(JSON.stringify(example), /"enabled":/)
})

test('四个登录开关的 15 种非空组合各自控制域名、OAuth 和手动 IMAP', () => {
  const env = { ...hosted, ...oauthEnv, AERIS_MICROSOFT_CLIENT_ID: randomUUID(), AERIS_MICROSOFT_CLIENT_SECRET: apiKey }
  const presets = { 'qq.com': example.external.presets['qq.com'] }
  for (let mask = 1; mask < 16; mask++) {
    const login = { domain: !!(mask & 1), google: !!(mask & 2), microsoft: !!(mask & 4), imap: !!(mask & 8) }
    const config = parseConfig({ login, domain: register().domain, external: { allowCustom: true, presets } }, env)
    const description = JSON.stringify(login)
    assert.equal(config.domain?.registration ?? null, login.domain ? 'mailcow' : null, description)
    assert.equal(config.allowImap, login.imap, description)
    assert.equal(config.allowExternal, login.imap || login.google || login.microsoft, description)
    assert.equal(config.allowCustom, login.imap, description)
    assert.deepEqual(config.presets, login.imap ? presets : {}, description)
    const providers = ['google', 'microsoft'].filter(provider => login[provider])
    assert.deepEqual(config.providers, providers, description)
    for (const provider of ['google', 'microsoft']) {
      const prefix = 'AERIS_' + provider.toUpperCase() + '_CLIENT_'
      const expected = login[provider] ? { id: env[prefix + 'ID'], secret: apiKey } : undefined
      assert.deepEqual(config.clients.get(provider), expected, description)
    }
  }
})

test('只用 login 和环境变量即可启用 OAuth，不需要额外的 IMAP 或 OAuth 配置', () => {
  const id = randomUUID()
  const config = parseConfig({ login: { ...off, google: true, microsoft: true } }, {
    ...hosted, ...oauthEnv, AERIS_MICROSOFT_CLIENT_ID: id, AERIS_MICROSOFT_CLIENT_SECRET: apiKey,
  })
  assert.deepEqual(config.providers, ['google', 'microsoft'])
  assert.deepEqual(config.clients.get('google'), { id: googleId, secret: apiKey })
  assert.deepEqual(config.clients.get('microsoft'), { id, secret: apiKey })
  assert.equal(config.allowImap, false)
  assert.equal(config.allowExternal, true)
})

test('login 必须提供四个布尔值且至少开启一项，拒绝混用旧版 enabled 字段', () => {
  assert.throws(() => parseConfig({ domain }, {}))
  assert.throws(() => parseConfig({ ...example, login: off }, oauthEnv))
  const all = { domain: true, google: true, microsoft: true, imap: true }
  const env = { ...oauthEnv, AERIS_MICROSOFT_CLIENT_ID: randomUUID() }
  for (const key of Object.keys(all)) {
    const login = { ...all }
    delete login[key]
    assert.throws(() => parseConfig({ ...example, login }, env))
    assert.throws(() => parseConfig({ ...example, login: { ...all, [key]: 'true' } }, env))
  }
  assert.throws(() => parseConfig({ ...example, login: { ...imapOnly, other: true } }, {}))
  for (const extra of [
    { domain: { ...domain, enabled: true } },
    { external: { ...example.external, enabled: true } },
    { oauth: { google: { enabled: false } } },
    { oauth: { microsoft: { enabled: false } } },
  ]) assert.throws(() => parseConfig({ ...example, ...extra }, oauthEnv))
})

test('其他登录方式可用时，仍拒绝缺少服务器的域名或没有可用预设和自定义入口的 IMAP', () => {
  assert.throws(() => parseConfig({ login: { ...domainOnly, google: true } }, oauthEnv))
  for (const external of [undefined, {}, { allowCustom: false, presets: {} }]) {
    assert.throws(() => parseConfig({ login: { ...imapOnly, google: true }, external }, oauthEnv))
  }
})

test('自有域名默认关闭注册，禁用外部邮箱时不暴露任何外部入口或凭据', () => {
  const config = parseConfig({ ...example, ...own(domain) }, oauthEnv)
  assert.deepEqual(config.domain, {
    name: 'company.example.com', registration: 'closed', passwordRecovery: 'mailcow',
    imapHost: 'mail.example.com', imapPort: 993, smtpHost: 'mail.example.com', smtpPort: 587,
  })
  assert.equal(config.allowExternal, false)
  assert.equal(config.allowCustom, false)
  assert.deepEqual(config.presets, {})
  assert.deepEqual(config.providers, [])
  assert.equal(config.clients.get('google'), undefined)
  assert.equal(parseConfig(own({ ...domain, mailcow }), {}).domain.mailcow, undefined)
})

test('自助改密与公开注册独立，只在服务端保留管理员指定的 HTTPS 来源', () => {
  const closed = { ...domain, passwordChange: 'mailcow', mailcow: { origin: mailcow.origin } }
  const self = parseConfig(own(closed), {}).domain
  assert.equal(self.registration, 'closed')
  assert.equal(self.mailcow, undefined)
  assert.equal(self.passwordOrigin, 'https://mail.example.com')
  assert.equal(parseConfig(register(), {}).domain.passwordOrigin, 'https://mail.example.com')
  const disabled = { ...register().domain, passwordChange: 'disabled' }
  assert.equal(parseConfig(own(disabled), {}).domain.passwordOrigin, undefined)
  assert.throws(() => parseConfig(own({ ...domain, passwordChange: 'mailcow' }), {}), /mailcow/)
  assert.throws(() => parseConfig(own({ ...closed, mailcow: { origin: 'http://mail.example.com' } }), {}))
  assert.throws(() => parseConfig(own({ ...domain, passwordChange: 'custom' }), {}))
})

test('mailcow 注册允许内联凭据和环境变量覆盖，空环境变量不会意外开启公开注册', () => {
  assert.deepEqual(parseConfig(register(), {}).domain.mailcow, {
    origin: 'https://mail.example.com', apiKey, quotaMiB: 1024, inviteCode: '',
  })
  const invitation = randomUUID()
  const override = randomUUID()
  const value = register({ apiKey: '', quotaMiB: 2048, inviteCode: invitation })
  const env = { AERIS_MAILCOW_API_KEY: override, AERIS_INVITE_CODE: '' }
  assert.deepEqual(parseConfig(value, env).domain.mailcow, {
    origin: 'https://mail.example.com', apiKey: override, quotaMiB: 2048, inviteCode: invitation,
  })
  assert.equal(parseConfig(register(), { AERIS_INVITE_CODE: invitation }).domain.mailcow.inviteCode, invitation)
})

test('注册需要有效的 mailcow HTTPS 来源、API 密钥和正整数配额', () => {
  for (const origin of [
    'http://mail.example.com', 'https://localhost', 'https://mail.internal',
    'https://127.0.0.1', 'https://[::1]', 'https://0x7f000001', 'https://10.0.0.1',
    'https://mail.example.com:8443', 'https://mail.example.com/api',
    'https://mail.example.com#key', 'https://mail.example.com?secret', 'https://user:pass@mail.example.com',
  ]) assert.throws(() => parseConfig(register({ origin }), {}), /origin/)
  for (const fields of [
    { apiKey: '' }, { apiKey: 'bad\r\nheader' }, { quotaMiB: 0 }, { quotaMiB: 2.5 },
    { quotaMiB: '10' }, { inviteCode: '  ' }, { inviteCode: 'a\nb' },
  ]) assert.throws(() => parseConfig(register(fields), {}), /mailcow/)
  assert.throws(() => parseConfig(own({ ...domain, registration: 'mailcow' }), {}), /mailcow/)
})

test('外部预设独立于自定义入口，域名统一为小写且禁止冲突', () => {
  const known = example.external.presets['qq.com']
  const input = presets => ({ login: imapOnly, external: { presets } })
  const config = parseConfig(input({ 'QQ.COM': { ...known, imapHost: 'IMAP.QQ.COM' } }), {})
  assert.equal(config.allowCustom, false)
  assert.deepEqual(config.presets, { 'qq.com': known })
  assert.throws(() => parseConfig(input({ 'QQ.COM': known, 'qq.com': known }), {}), /重复/)
  assert.throws(() => parseConfig({ domain, ...input({ [domain.name]: known }), login: { ...domainOnly, imap: true } }, {}), /冲突/)
  assert.throws(() => parseConfig(input({ ['__proto__']: known }), {}), /presets/)
  assert.equal(parseConfig({ login: imapOnly, external: { allowCustom: true } }, {}).allowCustom, true)
})

test('拒绝非公网主机名、URL、未加密端口、未知字段和没有可用登录方式的配置', () => {
  for (const bad of ['127.0.0.1', '192.168.0.20', '::1', 'fake.localhost', 'mail.local', 'https://smtp.qq.com', 'mail.qq.com:465', 'a..com']) {
    assert.throws(() => parseConfig(own({ ...domain, imap: { host: bad, port: 993 } }), {}))
    const presets = { 'qq.com': { ...example.external.presets['qq.com'], smtpHost: bad } }
    assert.throws(() => parseConfig({ login: imapOnly, external: { presets } }, {}))
  }
  for (const bad of [
    { ...domain, imap: { ...domain.imap, port: 143 } }, { ...domain, smtp: { ...domain.smtp, port: 25 } },
    { ...domain, name: 'foo@bar.com' }, {}, { ...domain, registration: 'webhook' },
    { ...domain, smpt: domain.smtp },
  ]) assert.throws(() => parseConfig(own(bad), {}))
  for (const bad of [{}, { login: off }, { login: imapOnly }])
    assert.throws(() => parseConfig(bad, oauthEnv))
})

test('OAuth 仅列出启用的提供商，验证应用格式，环境变量可覆盖内联配置', () => {
  const id = randomUUID()
  const raw = { login: { ...oauth.login, microsoft: true }, oauth: {
    google: { clientId: googleId, clientSecret: apiKey },
    microsoft: { clientId: id },
  } }
  const local = parseConfig(raw, {})
  assert.deepEqual(local.providers, ['google', 'microsoft'])
  assert.deepEqual(local.clients.get('google'), { id: googleId, secret: apiKey })
  assert.equal(local.clients.get('microsoft').id, id)
  assert.ok(!JSON.stringify(local).includes(apiKey))
  assert.throws(() => parseConfig(raw, hosted), /MICROSOFT_CLIENT_/)
  const secret = randomUUID()
  const clients = parseConfig(raw, {
    ...hosted, AERIS_GOOGLE_CLIENT_SECRET: secret, AERIS_MICROSOFT_CLIENT_SECRET: secret,
  }).clients
  assert.deepEqual(clients.get('microsoft'), { id, secret })
  assert.deepEqual(clients.get('google'), { id: googleId, secret })
  assert.throws(() => parseConfig(oauth, { ...oauthEnv, AERIS_GOOGLE_CLIENT_ID: 'bad' }), /GOOGLE_CLIENT_/)
  assert.throws(() => parseConfig(raw, { AERIS_MICROSOFT_CLIENT_ID: 'bad' }), /MICROSOFT_CLIENT_/)
})

function mockFiles(t, files) {
  const root = new URL('../../', import.meta.url)
  return t.mock.method(fs, 'readFileSync', file => {
    const path = file instanceof URL ? file.href.replace(root.href, '') : file
    if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return files[path]
  })
}

test('只有默认文件不存在才回退到模板，指定文件缺失或错误均停止且不泄露内容', t => {
  const files = { 'config/aeris.config.example.json': JSON.stringify(example), '/custom.json': JSON.stringify(own(domain)) }
  mockFiles(t, files)
  assert.equal(readConfig({}).domain, null)
  assert.throws(() => readConfig({ AERIS_CONFIG_FILE: '/missing.json' }), /AERIS_CONFIG_FILE/)
  assert.throws(() => readConfig({ AERIS_CONFIG_FILE: '' }), /AERIS_CONFIG_FILE/)
  files['aeris.config.json'] = '{"secret":' + apiKey
  assert.throws(() => readConfig({}), e => /JSON/.test(e.message) && !e.message.includes(apiKey))
  assert.equal(readConfig({ AERIS_CONFIG_FILE: '/custom.json' }).domain.name, 'company.example.com')
})

test('仅本机继承 .env.local 的 OAuth 字段，进程环境优先，托管完全跳过该文件', t => {
  const read = mockFiles(t, {
    'aeris.config.json': JSON.stringify({ ...register(), login: { ...domainOnly, google: true } }),
    '.env.local': [
      'AERIS_GOOGLE_CLIENT_ID=' + googleId, 'AERIS_GOOGLE_CLIENT_SECRET=' + apiKey,
      'AERIS_INVITE_CODE=must-not-load', 'AERIS_MAILCOW_API_KEY=must-not-load',
    ].join('\n'),
  })
  assert.equal(readConfig({}).clients.get('google').secret, apiKey)
  const secret = randomUUID()
  const config = readConfig({ AERIS_GOOGLE_CLIENT_SECRET: secret })
  assert.deepEqual(config.clients.get('google'), { id: googleId, secret })
  assert.equal(config.domain.mailcow.apiKey, apiKey)
  assert.equal(config.domain.mailcow.inviteCode, '')
  read.mock.resetCalls()
  assert.throws(() => readConfig(hosted), /GOOGLE_CLIENT_/)
  assert.equal(read.mock.callCount(), 1)
})

test('自有邮箱默认开启密码找回，示例和省略开关的配置行为一致，凭据只保留在服务端', () => {
  const raw = structuredClone(example)
  raw.login = domainOnly
  assert.equal(raw.domain.passwordRecovery, 'mailcow')
  const env = { AERIS_MAILCOW_RECOVERY_KEY: 'test-env' }
  const fromExample = parseConfig(raw, env)
  assert.equal(loginOptions(fromExample).domainRecovery, true)
  assert.doesNotMatch(JSON.stringify(loginOptions(fromExample)), /test-env|recoveryKey/)
  delete raw.domain.passwordRecovery
  raw.domain.mailcow.recoveryKey = 'test-config'
  const setup = parseConfig(raw, env)
  assert.deepEqual(setup.domain, fromExample.domain)
  assert.deepEqual(setup.domain.recovery, { origin: raw.domain.mailcow.origin, apiKey: 'test-env' })
  assert.equal(setup.domain.mailcow, undefined)
  assert.equal(setup.domain.passwordOrigin, undefined)
  assert.equal(parseConfig(raw, {}).domain.recovery.apiKey, 'test-config')
})

test('没有独立找回密钥或 mailcow 地址时保留域名登录，不借用注册密钥或展示不可用表单', () => {
  for (const policy of [
    parseConfig(own(domain), { AERIS_MAILCOW_RECOVERY_KEY: 'test-env' }),
    parseConfig(register(), { AERIS_MAILCOW_API_KEY: apiKey }),
    parseConfig(own({ ...domain, mailcow, passwordRecovery: 'mailcow' }), {}),
  ]) {
    assert.equal(policy.domain.passwordRecovery, 'mailcow')
    assert.equal(policy.domain.recovery, undefined)
    assert.equal(loginOptions(policy).domain, 'company.example.com')
    assert.equal(loginOptions(policy).domainRecovery, undefined)
  }
  assert.throws(() => parseConfig(register({ recoveryKey: 'bad\nvalue' }), {}), /recoveryKey/)
})

test('显式关闭找回时，已配置的密钥也不启用重设，注册与修改密码不受影响', () => {
  const raw = register({ recoveryKey: 'test-config' })
  raw.domain.passwordRecovery = 'disabled'
  const policy = parseConfig(raw, { AERIS_MAILCOW_RECOVERY_KEY: 'test-env' })
  assert.equal(policy.domain.passwordRecovery, 'disabled')
  assert.equal(policy.domain.recovery, undefined)
  assert.equal(loginOptions(policy).domainRecovery, undefined)
  assert.equal(loginOptions(policy).registration, true)
  assert.equal(policy.domain.passwordOrigin, 'https://mail.example.com')
  assert.doesNotMatch(JSON.stringify(policy), /test-env|test-config/)
})
