import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { test } from 'node:test'
import { parseConfig, readConfig } from '../server/config.mjs'

const example = JSON.parse(fs.readFileSync(new URL('../aeris.config.example.json', import.meta.url)))
const apiKey = randomBytes(24).toString('hex')
const googleId = 'test.apps.googleusercontent.com'
const domain = {
  enabled: true,
  name: 'Company.Example.com',
  imap: { host: 'Mail.Example.com', port: 993 },
  smtp: { host: 'Mail.Example.com', port: 587 },
}
const mailcow = { origin: 'https://Mail.Example.com', apiKey }
const register = fields => ({ domain: { ...domain, registration: 'mailcow', mailcow: { ...mailcow, ...fields } } })
const oauth = { external: { enabled: true }, oauth: { google: { enabled: true } } }
const oauthEnv = { AERIS_GOOGLE_CLIENT_ID: googleId, AERIS_GOOGLE_CLIENT_SECRET: apiKey }
const hosted = { AERIS_PUBLIC_ORIGIN: 'https://webmail.example.com' }

test('示例默认只允许外部邮箱，不会自动启用自有域名、注册或 OAuth', () => {
  const config = parseConfig(example, { ...oauthEnv, AERIS_MAILCOW_API_KEY: apiKey })
  assert.equal(config.domain, null)
  assert.equal(config.allowExternal, true)
  assert.equal(config.allowCustom, true)
  assert.deepEqual(config.providers, [])
  assert.equal(config.clients.get('google'), undefined)
  assert.equal(config.clients.get('__proto__'), undefined)
  assert.equal(config.presets['qq.com'].smtpPort, 465)
  assert.equal(config.presets['163.com'].imapPort, 993)
  assert.equal(config.presets['icloud.com'].smtpPort, 587)
  assert.equal(config.presets['yahoo.com'].imapHost, 'imap.mail.yahoo.com')
  assert.doesNotMatch(JSON.stringify(example), /"enabled":\s*true.*"enabled":\s*true/)
})

test('自有域名默认关闭注册，禁用外部邮箱时不暴露任何外部入口或凭据', () => {
  const config = parseConfig({ domain, external: { ...example.external, enabled: false }, oauth: oauth.oauth }, oauthEnv)
  assert.deepEqual(config.domain, {
    name: 'company.example.com', registration: 'closed',
    imapHost: 'mail.example.com', imapPort: 993, smtpHost: 'mail.example.com', smtpPort: 587,
  })
  assert.equal(config.allowExternal, false)
  assert.equal(config.allowCustom, false)
  assert.deepEqual(config.presets, {})
  assert.deepEqual(config.providers, [])
  assert.equal(config.clients.get('google'), undefined)
  assert.equal(parseConfig({ domain: { ...domain, mailcow } }, {}).domain.mailcow, undefined)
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
  assert.throws(() => parseConfig({ domain: { ...domain, registration: 'mailcow' } }, {}), /mailcow/)
})

test('外部预设独立于自定义入口，域名统一为小写且禁止冲突', () => {
  const known = example.external.presets['qq.com']
  const input = presets => ({ external: { enabled: true, presets } })
  const config = parseConfig(input({ 'QQ.COM': { ...known, imapHost: 'IMAP.QQ.COM' } }), {})
  assert.equal(config.allowCustom, false)
  assert.deepEqual(config.presets, { 'qq.com': known })
  assert.throws(() => parseConfig(input({ 'QQ.COM': known, 'qq.com': known }), {}), /重复/)
  assert.throws(() => parseConfig({ domain, ...input({ [domain.name]: known }) }, {}), /冲突/)
  assert.throws(() => parseConfig(input({ ['__proto__']: known }), {}), /presets/)
  assert.equal(parseConfig({ external: { enabled: true, allowCustom: true } }, {}).allowCustom, true)
})

test('拒绝非公网主机名、URL、未加密端口、未知字段和没有可用登录方式的配置', () => {
  for (const bad of ['127.0.0.1', '192.168.0.20', '::1', 'fake.localhost', 'mail.local', 'https://smtp.qq.com', 'mail.qq.com:465', 'a..com']) {
    assert.throws(() => parseConfig({ domain: { ...domain, imap: { host: bad, port: 993 } } }, {}))
    const presets = { 'qq.com': { ...example.external.presets['qq.com'], smtpHost: bad } }
    assert.throws(() => parseConfig({ external: { enabled: true, presets } }, {}))
  }
  for (const bad of [
    { ...domain, imap: { ...domain.imap, port: 143 } }, { ...domain, smtp: { ...domain.smtp, port: 25 } },
    { ...domain, name: 'foo@bar.com' }, { enabled: true }, { ...domain, registration: 'webhook' },
    { ...domain, smpt: domain.smtp }, { ...domain, enabled: 'true' },
  ]) assert.throws(() => parseConfig({ domain: bad }, {}))
  for (const bad of [{}, { external: { enabled: true } }, { external: { enabled: false }, oauth: oauth.oauth }])
    assert.throws(() => parseConfig(bad, oauthEnv), /登录方式/)
})

test('OAuth 仅列出启用的提供商，验证应用格式，环境变量可覆盖内联配置', () => {
  const id = randomUUID()
  const raw = { ...oauth, oauth: {
    google: { enabled: true, clientId: googleId, clientSecret: apiKey },
    microsoft: { enabled: true, clientId: id },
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
  return t.mock.method(fs, 'readFileSync', file => {
    const path = file instanceof URL ? file.pathname.split('/').at(-1) : file
    if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return files[path]
  })
}

test('只有默认文件不存在才回退到模板，指定文件缺失或错误均停止且不泄露内容', t => {
  const files = { 'aeris.config.example.json': JSON.stringify(example), '/custom.json': JSON.stringify({ domain }) }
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
    'aeris.config.json': JSON.stringify({ ...oauth, ...register() }),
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
