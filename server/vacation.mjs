import { createHash } from 'node:crypto'
import { z } from 'zod'
import { mailboxAddress } from './mailcow.mjs'

const name = 'Aeris vacation v1'
const type = 'postfilter'
const max = 1500
const text = z
  .string()
  .max(max)
  .refine((s) => s.isWellFormed() && !/[\x00-\x08\x0b-\x1f\x7f]/.test(s))
const input = z.strictObject({
  message: text,
  enabled: z.boolean(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
})
const fail = (code, status, publicMessage) => Object.assign(new Error(publicMessage), { code, status, publicMessage })
const disabled = () => fail('VACATION_DISABLED', 403, '此邮箱尚未开通自动回复，请联系站长。')
const invalid = () => fail('INVALID', 400, '请检查自动回复内容，最多可输入 1,500 个字符。')
const unavailable = () => fail('VACATION_UNAVAILABLE', 502, '无法读取自动回复，请检查邮件服务及筛选权限。')
const stale = () => fail('VACATION_CHANGED', 409, '邮箱的筛选设置已更改，请重新读取后再试。')
const unknown = () => fail('VACATION_UNKNOWN', 502, '暂时无法确认结果，请重新读取服务器设置。')

// RFC 5228 §2.4.2. The only user-controlled part is a dot-stuffed literal.
// No quoted interpolation, arbitrary sieve, recipient or forward command.
const header = [
  'require "vacation";',
  'if not anyof (exists ["List-Id"], exists ["List-Unsubscribe"],',
  '  header :is "Precedence" ["bulk","junk","list"],',
  '  header :is "X-Spam-Flag" "YES",',
  '  allof (exists "Auto-Submitted", not header :is "Auto-Submitted" "no")) {',
  '  vacation :days 1 text:',
  '',
].join('\n')
const trailer = '\n.\n;\n}'
function script(message) {
  return (header + message.replace(/^\./gm, '..') + trailer).replaceAll('\n', '\r\n')
}

function parse(source) {
  const normalized = source.replaceAll('\r\n', '\n')
  if (!normalized.startsWith(header) || !normalized.endsWith(trailer)) throw stale()
  const message = normalized.slice(header.length, -trailer.length).replace(/^\.\./gm, '.')
  if (!text.safeParse(message).success || script(message).replaceAll('\r\n', '\n') !== normalized) throw stale()
  return message
}

function rows(data) {
  if (Array.isArray(data)) return data
  if (data && typeof data === 'object' && !Object.keys(data).length) return []
  throw unavailable()
}
function inspect(email, data) {
  const filters = rows(data)
  let owner
  let blocked = false
  // Enabling a mailcow filter disables every other active filter of this
  // type. Refuse the change instead of displacing someone else's script.
  for (const row of filters) {
    if (
      typeof row?.username !== 'string' ||
      row.username.toLowerCase() !== email ||
      !['prefilter', 'postfilter'].includes(row.filter_type) ||
      ![0, 1, '0', '1'].includes(row.active) ||
      typeof row.script_data !== 'string'
    )
      throw unavailable()
    if (row.filter_type === type && row.script_desc === name) {
      if (owner || !/^[1-9]\d*$/.test(String(row.id)) || !Number.isSafeInteger(Number(row.id))) throw stale()
      owner = { id: Number(row.id), enabled: Number(row.active) === 1, message: parse(row.script_data) }
    } else if (Number(row.active) === 1 && (row.filter_type === type || /\bvacation\b/i.test(row.script_data))) {
      blocked = true
    }
  }
  // The client cannot choose an upstream ID. Only our exact generated script
  // may be edited, and another browser cannot silently replace a newer version.
  const version = createHash('sha256')
    .update(JSON.stringify([email, owner, blocked]))
    .digest('hex')
  return {
    id: owner?.id,
    settings: { enabled: owner?.enabled ?? false, message: owner?.message ?? '', version, blocked },
  }
}

export function createVacation(domain, fetcher = fetch) {
  const pending = new Set()
  return async function vacation(address, settings, ensureActive) {
    const { origin, apiKey } = domain?.management ?? {}
    if (!origin || !apiKey || !/^https:\/\/[a-z0-9.-]+$/i.test(origin)) throw disabled()
    const email = mailboxAddress(domain, address, false)
    if (
      settings !== undefined &&
      (!input.safeParse(settings).success || (settings.enabled && !settings.message.trim()))
    )
      throw invalid()
    if (pending.has(email)) throw fail('VACATION_BUSY', 409, '正在更新自动回复，请稍后再试。')
    pending.add(email)
    try {
      async function call(endpoint, body) {
        ensureActive()
        try {
          const response = await fetcher(origin + '/api/v1/' + endpoint, {
            method: body ? 'POST' : 'GET',
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
            headers: {
              'X-API-Key': apiKey,
              Accept: 'application/json',
              ...(body && { 'Content-Type': 'application/json' }),
            },
            body: body && JSON.stringify(body),
          })
          if (!response.ok || response.redirected) throw unavailable()
          return await response.json()
        } catch {
          throw body ? unknown() : unavailable()
        }
      }
      const path = encodeURIComponent(email)
      const read = async () => inspect(email, await call('get/filters/' + path))
      const current = await read()
      if (settings === undefined) return current.settings
      if (settings.version !== current.settings.version || (settings.enabled && current.settings.blocked))
        throw stale()
      if (!settings.enabled && !current.id && !settings.message) return current.settings
      if (settings.enabled) {
        const user = rows(await call('get/active-user-sieve/' + path))
        if (user.some((script) => typeof script !== 'string' || /\bvacation\b/i.test(script)))
          throw fail('VACATION_CONFLICT', 409, '原邮箱已配置自动回复，请先在原邮箱关闭，避免重复回复。')
        // A separate mailcow client may have modified filters while waiting
        // on SOGo. Check again before enabling our postfilter.
        if ((await read()).settings.version !== settings.version) throw stale()
      }
      const attr = {
        active: Number(settings.enabled),
        filter_type: type,
        script_desc: name,
        script_data: script(settings.message),
      }
      const result = current.id
        ? await call('edit/filter', { items: [current.id], attr })
        : await call('add/filter', { username: email, ...attr })
      // HTTP 200 also carries upstream errors. Never return logs or scripts.
      const list = Array.isArray(result) ? result : [result]
      if (list.length !== 1 || list[0]?.type !== 'success') throw unknown()
      const msg = list[0].msg
      if (msg !== 'Task completed' && (!Array.isArray(msg) || msg[0] !== 'mailbox_modified' || msg[1] !== email))
        throw unknown()
      let saved
      try {
        saved = await read()
      } catch {
        throw unknown()
      }
      if (
        !saved.id ||
        (current.id && saved.id !== current.id) ||
        saved.settings.enabled !== settings.enabled ||
        saved.settings.message !== settings.message
      )
        throw unknown()
      return saved.settings
    } finally {
      pending.delete(email)
    }
  }
}
