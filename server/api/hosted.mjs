import { rulesSchema } from '../mail/mail-rules.mjs'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { address } from '../mail/delivery.mjs'
import { validClient } from '../auth/oauth.mjs'
import { restoreVaultFiles } from '../storage/vault-files.mjs'

const policyError = (publicMessage, status = 400, code = 'INVALID') =>
  Object.assign(new Error(publicMessage), { publicMessage, status, code })

const domains = ['qq.com', '163.com', '126.com', 'yeah.net', 'icloud.com', 'me.com', 'mac.com', 'yahoo.com', 'ymail.com']
export function hosting(env, vault) {
  const origin = env.AERIS_PUBLIC_ORIGIN
  if (!origin || !origin.startsWith('https://') || origin !== new URL(origin).origin || !vault)
    throw new Error('AERIS_PUBLIC_ORIGIN 必须是 HTTPS 来源，且必须启用加密存储')
  const allow = (env.AERIS_IMAP_DOMAINS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  if (allow.some(domain => !domains.includes(domain))) throw new Error('AERIS_IMAP_DOMAINS 有不支持的服务商')
  const clients = {}
  for (const provider of ['google', 'microsoft']) {
    const prefix = 'AERIS_' + provider.toUpperCase() + '_CLIENT_'
    const id = env[prefix + 'ID'], secret = env[prefix + 'SECRET']
    if (id || secret) {
      if (!id || !secret) throw new Error(prefix + 'ID 和 SECRET 必须同时配置')
      if (!validClient(provider, { id, secret })) throw new Error(prefix + 'ID 或 SECRET 格式错误')
      clients[provider] = { id, secret }
    }
  }
  const providers = Object.keys(clients)
  if (!providers.length && !allow.length) throw new Error('托管模式需要至少一个已配置的登录方式')
  return { vault, origin, allow, providers, clients: { get(provider) { return clients[provider] } } }
}

// Never trust a user-specified upstream in hosted mode. Derive the account
// identity only from a mailbox authenticated against approved endpoints.
export function manualIdentity(input, allow) {
  const email = String(input?.email ?? '').trim()
  const domain = email.split('@')[1]?.toLowerCase()
  if (!allow.includes(domain)) throw policyError('这个邮箱域名暂未开放登录。', 403)
  const zone = ['icloud.com', 'me.com', 'mac.com'].includes(domain) ? 'mail.me.com'
    : ['ymail.com', 'yahoo.com'].includes(domain) ? 'mail.yahoo.com' : domain
  const imapHost = 'imap.' + zone, smtpHost = 'smtp.' + zone, smtpPort = zone === 'mail.me.com' ? 587 : 465
  if (input.imapHost !== imapHost || input.smtpHost !== smtpHost || input.imapPort !== 993 || input.smtpPort !== smtpPort)
    throw policyError('请使用邮箱服务商的默认服务器。', 403)
  const profile = { email, name: input.name, imapHost, smtpHost, imapPort: 993, smtpPort }
  const id = 'mail-' + createHash('sha256').update('imap/' + email.toLowerCase()).digest('hex').slice(0, 32)
  return { profile, id }
}

const id = z.string().min(1).max(128)
const file = z.strictObject({
  name: z.string().min(1).max(512), type: z.string().max(200),
  base64: z.string().max(28 * 1024 ** 2).refine(s => s.length % 4 === 0 && !/[^a-z\d+/=]/i.test(s)
    && Buffer.from(s, 'base64').toString('base64') === s),
})
const percent = z.number().min(0).max(100)
const uniqueIds = list => new Set(list.map(item => item.id)).size === list.length
const preferences = z.strictObject({
  syncDrafts: z.boolean().optional(),
  undoSeconds: z.union([z.literal(0), z.int().min(5).max(30)]).optional(),
  rules: rulesSchema.optional(),
  templates: z.array(z.strictObject({
    id, name: z.string().trim().min(1).max(60), subject: z.string().max(998),
    body: z.string().max(50000), html: z.string().max(150000).optional(),
  })).max(60).refine(uniqueIds).optional(),
  reminders: z.array(z.strictObject({
    id, messageId: id, internetId: z.string().max(1000).optional(),
    subject: z.string().max(256), from: z.string().max(128), at: z.int().positive().max(8640000000000000),
  })).max(200).refine(uniqueIds).optional(),
  theme: z.enum(['light','dark','system']), background: z.enum(['glow','aurora','mist','dusk','plain','wallpaper']),
  fontSize: z.number().min(12).max(24), density: z.enum(['comfortable','compact']), rain: z.boolean(),
  signature: z.string().max(2000).optional(), signatureReplies: z.boolean().optional(),
  readingFormat: z.enum(['html','plain']).optional(), externalImages: z.boolean().optional(),
  notifications: z.enum(['off','inbox','desktop']).optional(), notificationPreview: z.boolean().optional(),
  transparency: percent, blur: percent, wallpaper: file.optional(),
})
const schema = z.strictObject({
  prefs: z.discriminatedUnion('glassVersion', [
    preferences.extend({ glassVersion: z.undefined().optional() }),
    preferences.extend({ glassVersion: z.literal(2), waveStrength: percent, highlightStrength: percent }),
  ]),
  contacts: z.array(z.strictObject({
    id, name: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/),
    email: z.string().refine(address), note: z.string().max(200).regex(/^[^\x00-\x1f\x7f]*$/).optional(),
  })).max(1000).refine(rows => new Set(rows.map(c => c.id)).size === rows.length &&
    new Set(rows.map(c => c.email.toLowerCase())).size === rows.length).optional(),
  tags: z.array(z.strictObject({ id, name: z.string().max(100), color: z.string().regex(/^#[a-f\d]{6}$/i) })).max(300),
  labels: z.array(z.strictObject({ id, tags: z.array(id).max(300), previousFolder: z.union([z.enum(['inbox','sent','archive','junk']), z.string().regex(/^custom-[a-f0-9]{24}$/)]).optional() })).max(10000),
  drafts: z.array(z.strictObject({
    imap: z.strictObject({
      state: z.enum(['queued', 'synced', 'conflict', 'uncertain']),
      scope: z.string().regex(/^[a-f0-9]{24}$/).optional(),
      remoteId: z.string().max(128).regex(/^d:[a-f0-9]{24}:[1-9]\d{0,9}:[1-9]\d{0,9}$/).optional(),
    }).optional(),
    id, mode: z.enum(['reply','replyAll','new','forward']), threadId: z.string().max(1500).optional(),
    inReplyTo: z.string().max(1000).optional(), originalId: id.optional(),
    to: z.string().max(50000), cc: z.string().max(50000).optional(), bcc: z.string().max(50000).optional(),
    html: z.string().max(1_000_000).optional(), subject: z.string().max(4096), body: z.string().max(2 * 1024 ** 2),
    files: z.array(file).max(100), date: z.number().int().nonnegative(),
  })).max(500),
})
export function writeVault(vault, account, { version, data }) {
  if (!Number.isSafeInteger(version) || version < 0) throw policyError('无效的账户版本。')
  const checked = schema.safeParse(restoreVaultFiles(vault, account, version, data))
  if (!checked.success)
    throw policyError('无法保存，请检查草稿、附件及设置。')
  return vault.save(account, version, checked.data)
}
