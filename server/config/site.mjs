import fs from 'node:fs'
import { parseEnv } from 'node:util'
import { z } from 'zod'
import { validClient } from '../auth/oauth.mjs'

// Config accepts DNS names only. The network layer must additionally check
// every resolved address and connect to the validated IP rather than re-resolve.
const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/i
const privateSuffix = /\.(?:localhost|local|localdomain|internal|lan|home|intranet|arpa|invalid|onion|corp|private)$/i
const publicName = value => value.length <= 253 && dnsName.test(value) && !privateSuffix.test(value)
const host = z.string().refine(publicName).toLowerCase()
const imap = z.literal(993)
const smtp = z.literal([465, 587])
const preset = z.strictObject({ imapHost: host, imapPort: imap, smtpHost: host, smtpPort: smtp })
const client = z.strictObject({ clientId: z.string().optional(), clientSecret: z.string().optional() })
const mailcow = z.strictObject({
  origin: z.string().refine(value => {
    const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/?$/i.exec(value)
    return !!match && publicName(match[1]) && URL.canParse(value)
  }).transform(value => new URL(value).origin),
  recoveryKey: z.string().optional(),
  adminKey: z.string().optional(),
  apiKey: z.string().optional(),
  quotaMiB: z.int().positive().max(Math.floor(Number.MAX_SAFE_INTEGER / 1024 ** 2)).default(1024),
  inviteCode: z.string().optional(),
})
const rates = z.strictObject({
  registration: z.int().min(1).max(1000).default(5),
  login: z.int().min(1).max(1000).default(24),
  send: z.int().min(1).max(1000).default(15),
})
export const defaultRateLimits = Object.freeze(rates.parse({}))
const schema = z.strictObject({
  rateLimits: rates.optional(),
  login: z.strictObject({
    domain: z.boolean(),
    google: z.boolean(),
    microsoft: z.boolean(),
    imap: z.boolean(),
  }),
  domain: z.strictObject({
    name: host.optional(),
    imap: z.strictObject({ host, port: imap }).optional(),
    smtp: z.strictObject({ host, port: smtp }).optional(),
    registration: z.enum(['closed', 'mailcow']).default('closed'),
    passwordRecovery: z.enum(['mailcow', 'disabled']).default('mailcow'),
    passwordChange: z.enum(['mailcow', 'disabled']).optional(),
    mailcow: mailcow.optional(),
  }).optional(),
  external: z.strictObject({
    allowCustom: z.boolean().default(false),
    presets: z.record(z.string(), preset).optional(),
  }).optional(),
  oauth: z.strictObject({ google: client.optional(), microsoft: client.optional() }).optional(),
})

function ownDomain(domain, env) {
  if (!domain?.name || !domain.imap || !domain.smtp)
    throw new Error('开启域名邮箱需要配置 domain.name、domain.imap 和 domain.smtp。')
  const entry = {
    name: domain.name, registration: domain.registration, passwordRecovery: domain.passwordRecovery,
    imapHost: domain.imap.host, imapPort: domain.imap.port,
    smtpHost: domain.smtp.host, smtpPort: domain.smtp.port,
  }
  // Keep explicit management access independent of public registration.
  const adminKey = env.AERIS_MAILCOW_ADMIN_KEY || domain.mailcow?.adminKey
  if (adminKey) {
    if (!domain.mailcow || typeof adminKey !== 'string' || !/^[!-~]{1,1024}$/.test(adminKey))
      throw new Error('请检查 domain.mailcow.origin、adminKey 或 AERIS_MAILCOW_ADMIN_KEY。')
    entry.management = { origin: domain.mailcow.origin, quotaMiB: domain.mailcow.quotaMiB, apiKey: adminKey }
  }
  if (domain.registration === 'mailcow') {
    if (!domain.mailcow) throw new Error('开启注册需要配置 domain.mailcow。')
    const apiKey = env.AERIS_MAILCOW_API_KEY || domain.mailcow.apiKey
    const inviteCode = env.AERIS_INVITE_CODE || domain.mailcow.inviteCode || ''
    if (typeof apiKey !== 'string' || !/^[!-~]{1,1024}$/.test(apiKey))
      throw new Error('请检查 domain.mailcow.apiKey 或 AERIS_MAILCOW_API_KEY。')
    if (typeof inviteCode !== 'string' || inviteCode.length > 256 || inviteCode.trim() !== inviteCode ||
        /[\x00-\x1f\x7f]/.test(inviteCode))
      throw new Error('请检查 domain.mailcow.inviteCode 或 AERIS_INVITE_CODE。')
    entry.mailcow = { origin: domain.mailcow.origin, quotaMiB: domain.mailcow.quotaMiB, apiKey, inviteCode }
  }
  if ((domain.passwordChange ?? domain.registration) === 'mailcow') {
    if (!domain.mailcow) throw new Error('启用域名改密需要配置 domain.mailcow.origin。')
    // Self-service uses the mailbox owner's own session, never the provisioning key.
    entry.passwordOrigin = domain.mailcow.origin
  }
  if (domain.passwordRecovery === 'mailcow') {
    const apiKey = env.AERIS_MAILCOW_RECOVERY_KEY || domain.mailcow?.recoveryKey
    // Keep ordinary IMAP login available while recovery is being configured.
    // Only advertise a usable reset path with its own administrator credential.
    if (apiKey && (typeof apiKey !== 'string' || !/^[!-~]{1,1024}$/.test(apiKey)))
      throw new Error('请检查 domain.mailcow.recoveryKey 或 AERIS_MAILCOW_RECOVERY_KEY。')
    if (domain.mailcow && apiKey) entry.recovery = { origin: domain.mailcow.origin, apiKey }
  }
  return entry
}

export function parseConfig(rawObject, env = process.env) {
  // Validate the original keys before object parsing can drop a special key.
  const names = Object.keys(rawObject?.external?.presets ?? {})
  if (!names.every(publicName)) throw new Error('external.presets 的键必须是完整的公网域名。')
  const parsed = schema.safeParse(rawObject)
  if (!parsed.success) {
    // Neither Zod errors nor JSON syntax excerpts may include secrets in logs.
    const field = parsed.error.issues[0].path.join('.') || '根节点'
    throw new Error('Aeris 配置格式错误，请检查 ' + field + '。')
  }
  const { login, domain: source, external, oauth } = parsed.data
  if (!Object.values(login).some(Boolean)) throw new Error('请在 login 中至少开启一种登录方式。')
  const domain = login.domain ? ownDomain(source, env) : null
  const allowCustom = login.imap && external?.allowCustom === true
  const presets = {}
  if (login.imap) {
    for (const [name, endpoints] of Object.entries(external?.presets ?? {})) {
      const key = name.toLowerCase()
      if (domain?.name === key || Object.hasOwn(presets, key))
        throw new Error('external.presets 存在重复域名或与自有域名冲突。')
      presets[key] = endpoints
    }
    if (!allowCustom && !Object.keys(presets).length)
      throw new Error('开启 login.imap 需要配置 external.presets 或开启 external.allowCustom。')
  }
  const credentials = new Map()
  for (const provider of ['google', 'microsoft']) {
    if (!login[provider]) continue
    const settings = oauth?.[provider]
    const prefix = 'AERIS_' + provider.toUpperCase() + '_CLIENT_'
    const id = env[prefix + 'ID'] || settings?.clientId || ''
    const secret = env[prefix + 'SECRET'] || settings?.clientSecret || ''
    if ((env.AERIS_PUBLIC_ORIGIN && !secret) || !validClient(provider, { id, secret }))
      throw new Error('请检查 oauth.' + provider + ' 的凭据或 ' + prefix + 'ID 和 SECRET。')
    credentials.set(provider, { id, secret })
  }
  const providers = [...credentials.keys()]
  return {
    rateLimits: parsed.data.rateLimits ?? defaultRateLimits,
    domain, allowImap: login.imap, allowExternal: login.imap || providers.length > 0,
    allowCustom, presets, providers,
    clients: { get: provider => credentials.get(provider) },
  }
}

// Only these four fields may be inherited from a developer's local file.
// In particular it must never turn on hosting or change the invitation policy.
function oauthEnv(env) {
  if (env.AERIS_PUBLIC_ORIGIN) return env
  let local
  try {
    local = parseEnv(fs.readFileSync(new URL('../../.env.local', import.meta.url), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return env
    throw new Error('无法读取本机 OAuth 配置 .env.local。')
  }
  const result = { ...env }
  for (const key of Object.keys(local)) {
    if (/^AERIS_(GOOGLE|MICROSOFT)_CLIENT_(ID|SECRET)$/.test(key) && !result[key])
      result[key] = local[key]
  }
  return result
}

// Setup and the disposable preview always start from the bundled template.
const exampleFile = new URL('../../config/aeris.config.example.json', import.meta.url)

export function readExampleConfig() {
  return JSON.parse(fs.readFileSync(exampleFile, 'utf8'))
}

export function readConfig(env = process.env) {
  const file = env.AERIS_CONFIG_FILE
  if (file !== undefined && (typeof file !== 'string' || !file.trim()))
    throw new Error('AERIS_CONFIG_FILE 必须是有效的配置文件路径。')
  let text
  try {
    text = fs.readFileSync(file ?? new URL('../../aeris.config.json', import.meta.url), 'utf8')
  } catch (error) {
    if (file !== undefined || error.code !== 'ENOENT')
      throw new Error('无法读取 ' + (file === undefined ? 'aeris.config.json' : 'AERIS_CONFIG_FILE 指定的文件') + '。')
    text = fs.readFileSync(exampleFile, 'utf8')
  }
  let raw
  try { raw = JSON.parse(text) }
  catch { throw new Error('Aeris 配置文件不是有效的 JSON。') }
  return parseConfig(raw, oauthEnv(env))
}

// Also used by the deployment preflight without opening an account database.
export function adminSettings(policy, env = process.env) {
  const adminKey = env.AERIS_ADMIN_KEY || undefined
  if (adminKey && !/^[a-f0-9]{64}$/i.test(adminKey))
    throw Error('AERIS_ADMIN_KEY 须为独立生成的 32 字节随机密钥（64 位十六进制）。')
  if (adminKey) {
    const { domain, providers, clients } = policy
    const existing = [domain?.management?.apiKey, domain?.recovery?.apiKey,
      domain?.mailcow?.apiKey, domain?.mailcow?.inviteCode, ...providers.map(p => clients.get(p)?.secret)]
    if (existing.some(value => value?.toLowerCase() === adminKey.toLowerCase()))
      throw Error('AERIS_ADMIN_KEY 不能复用 mailcow、OAuth 密钥或邀请码。')
  }
  const backupAt = env.AERIS_BACKUP_AT ? Date.parse(env.AERIS_BACKUP_AT) : null
  if (backupAt !== null && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(env.AERIS_BACKUP_AT) ||
    !Number.isFinite(backupAt) || backupAt <= 0 || backupAt > Date.now() ||
    new Date(backupAt).toISOString().slice(0, 19) !== env.AERIS_BACKUP_AT.slice(0, 19)))
    throw Error('AERIS_BACKUP_AT 须为最近一次完成备份的 UTC 时间，例如 2026-01-01T00:00:00Z。')
  if (adminKey && Buffer.from(adminKey, 'hex').toString('base64') === env.AERIS_MASTER_KEY)
    throw Error('AERIS_ADMIN_KEY 不能与账户库主密钥相同。')
  return { adminKey, backupAt }
}
