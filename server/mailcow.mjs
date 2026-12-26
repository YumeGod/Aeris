import { createHash, timingSafeEqual } from 'node:crypto'

const reserved = new Set([
  'admin', 'administrator', 'root', 'postmaster', 'abuse', 'hostmaster', 'webmaster',
  'mailer-daemon', 'security', 'support', 'noc', 'noreply', 'no-reply', 'mailcow',
])
const addressDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
const localName = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/i
const digest = value => createHash('sha256').update(value).digest()
const fail = (code, status, publicMessage) => Object.assign(new Error(publicMessage), { code, status, publicMessage })
const unavailable = () => fail('REGISTER_UNAVAILABLE', 503, '邮箱注册服务暂不可用，请联系管理员。')
const unknown = () => fail('REGISTER_UNKNOWN', 502, '无法确认邮箱是否已创建，请先用刚填写的密码尝试登录，避免重复注册。')
const exists = () => fail('MAILBOX_EXISTS', 409, '这个邮箱地址已被使用，请直接登录或换一个地址。')
const invalid = () => fail('INVALID', 400, '请检查邮箱地址。用户名只能包含字母、数字、点、下划线和连字符，首尾使用字母或数字。')

function configuration(domain) {
  if (domain?.registration !== 'mailcow') throw fail('REGISTER_DISABLED', 403, '此域名未开放邮箱注册。')
  const { origin, apiKey, quotaMiB, inviteCode = '' } = domain.mailcow ?? {}
  if (typeof domain.name !== 'string' || !addressDomain.test(domain.name) ||
      typeof origin !== 'string' || typeof apiKey !== 'string' || !/^[!-~]{1,1024}$/.test(apiKey) ||
      !Number.isSafeInteger(quotaMiB) || quotaMiB <= 0 || typeof inviteCode !== 'string') throw unavailable()
  let base
  try { base = new URL(origin) } catch { throw unavailable() }
  if (base.protocol !== 'https:' || base.port || !addressDomain.test(base.hostname) ||
      base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw unavailable()
  return { endpoint: base.origin + '/api/v1/add/mailbox', apiKey, quotaMiB, inviteCode }
}

// mailcow write endpoints also report failures inside HTTP 200. Inspect only
// documented message codes. The log and substitution values may be sensitive.
function checkResult(body, address) {
  let added = false
  for (const row of Array.isArray(body) ? body : [body]) {
    const [key, target] = Array.isArray(row?.msg) ? row.msg : [row?.msg]
    if (['object_exists', 'is_alias', 'is_spam_alias'].includes(key)) throw exists()
    if (key === 'mailbox_invalid') throw invalid()
    if (key === 'password_complexity' || key === 'password_mismatch')
      throw fail('PASSWORD_POLICY', 400, '密码未满足邮箱服务的要求，请更换更强的密码。')
    if (['max_mailbox_exceeded', 'mailbox_quota_exceeded', 'mailbox_quota_left_exceeded'].includes(key))
      throw fail('MAILBOX_QUOTA', 503, '该域名的邮箱数量或存储配额不足，请联系管理员。')
    if (row?.type === 'danger' || row?.type === 'error') throw unavailable()
    if (row?.type === 'success' && key === 'mailbox_added') {
      if (target !== undefined && (typeof target !== 'string' || target.toLowerCase() !== address)) throw unknown()
      added = true
    }
  }
  // When there are no individual messages the documented TaskResult is a single object.
  if (!added && !(body?.type === 'success' && body.msg === 'Task completed')) throw unknown()
}

export async function createMailbox(domain, { email, name, password, inviteCode } = {}, fetcher = fetch) {
  const config = configuration(domain)
  if (config.inviteCode && !timingSafeEqual(digest(config.inviteCode), digest(typeof inviteCode === 'string' ? inviteCode : '')))
    throw fail('INVALID_INVITE', 403, '邀请码不正确，请向管理员确认。')
  if (typeof email !== 'string' || email.length > 254 || !/^[\x21-\x7e]+$/.test(email)) throw invalid()
  const address = email.toLowerCase()
  const [local, host, extra] = address.split('@')
  if (extra !== undefined || host !== domain.name || !localName.test(local) || local.includes('..')) throw invalid()
  if (reserved.has(local)) throw fail('RESERVED', 400, '该地址为系统保留地址，请换一个用户名。')
  if (typeof name !== 'string' || !name.trim() || /[\x00-\x1f\x7f]/.test(name) ||
      typeof password !== 'string' || !password) throw fail('INVALID', 400, '请填写显示名称和邮箱密码。')

  // Exactly one create request. Never follow a redirect, retry a lost response,
  // or modify an existing address to recover from a failed registration.
  let result
  try {
    result = await fetcher(config.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { 'X-API-Key': config.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        domain: domain.name, local_part: local, name: name.trim(), password, password2: password,
        quota: config.quotaMiB, active: 1, force_pw_update: 0, imap_access: 1, smtp_access: 1,
      }),
    })
  } catch { throw unknown() }
  if (result?.redirected) throw unknown()
  if (result?.status === 409) throw exists()
  if (result?.status === 429) throw fail('RATE_LIMIT', 429, '注册请求过多，请稍后再试。')
  if (result?.status >= 400 && result.status < 500 && result.status !== 408) throw unavailable()
  if (!result?.ok) throw unknown()
  let body
  try { body = await result.json() } catch { throw unknown() }
  checkResult(body, address)
}

// Separate opt-in administrator operation, after proof with a recovery key.
// Never fall back to the provisioning credential or retry a lost response.
export async function resetMailboxPassword(domain, email, password, fetcher = fetch) {
  const { origin, apiKey } = domain?.recovery ?? {}
  const [local, host, extra] = email.split('@')
  if (!apiKey || !/^https:\/\/[a-z0-9.-]+$/i.test(origin) || !addressDomain.test(domain.name) ||
      extra !== undefined || host !== domain.name || !localName.test(local) || local.includes('..') ||
      !password) throw fail('MANAGED_PASSWORD', 403, '此邮箱暂不支持重设密码，请联系管理员。')
  const uncertain = () => fail('PASSWORD_UNKNOWN', 502, '无法确认重设结果，恢复密钥已作废。请先尝试用新密码登录，或联系管理员。')
  let result
  try {
    result = await fetcher(origin + '/api/v1/edit/mailbox', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ items: [email], attr: { password, password2: password } }),
    })
  } catch { throw uncertain() }
  if (result?.redirected || !result?.ok) throw uncertain()
  let body
  try { body = await result.json() } catch { throw uncertain() }
  if (body?.type === 'success' && body.msg === 'Task completed') return
  const rows = Array.isArray(body) ? body : [body]
  if (rows.length !== 1) throw uncertain()
  const [code, target] = Array.isArray(rows[0]?.msg) ? rows[0].msg : [rows[0]?.msg]
  if (code === 'password_complexity' || code === 'password_mismatch')
    throw fail('PASSWORD_POLICY', 400, '密码未满足邮箱服务的要求，请更换更强的密码。')
  if (rows[0]?.type !== 'success' || code !== 'mailbox_modified' ||
      typeof target !== 'string' || target.toLowerCase() !== email) throw uncertain()
}
