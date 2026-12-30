import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Secret, TOTP } from 'otpauth'

const ttl = 5 * 60_000
const settings = { algorithm: 'SHA1', digits: 6, period: 30 }
const fail = (code, publicMessage, status = 400) => Object.assign(new Error(publicMessage), { code, publicMessage, status })
const invalid = () => fail('FACTOR_INVALID', '验证码无效或已使用，请输入新的动态验证码或备用恢复码。')
const expired = () => fail('FACTOR_EXPIRED', '此设置已失效，请重新开始设置双重验证。')
const enabled = () => fail('FACTOR_ENABLED', '双重验证已启用，请刷新后重试。', 409)
const digest = code => createHash('sha256').update('aeris/backup/v1/' + code).digest()

function backups() {
  const codes = Array.from({ length: 10 }, () => randomBytes(10).toString('hex').toUpperCase())
  return {
    hashes: codes.map(code => digest(code).toString('hex')),
    codes: codes.map(code => code.match(/.{5}/g).join('-')),
  }
}

function normalize(code) {
  if (typeof code !== 'string' || code.length > 64 || !/^[a-fA-F0-9\s-]+$/.test(code)) throw invalid()
  return code.replace(/[\s-]/g, '').toUpperCase()
}

function validate(secret, token, afterCounter) {
  const otp = new TOTP({ ...settings, secret })
  const timestamp = Date.now()
  const delta = otp.validate({ token, timestamp, window: 1, afterCounter })
  if (delta === null && afterCounter === undefined)
    throw fail('FACTOR_INVALID', '验证码无效，请检查设备时间并输入当前的 6 位动态验证码。')
  if (delta === null) throw invalid()
  return otp.counter({ timestamp }) + delta
}

// The caller authenticates the primary credential and rate-limits requests.
// Both callbacks are synchronous, as is the entire read/consume/write path.
// On the single Aeris server a concurrent attempt cannot reuse a step or code
// while another request is awaiting a mailbox, an OAuth token or a password.
export function createFactors({ read, write, issuer = 'Aeris' }) {
  const pending = new Map()
  function prune() {
    const now = Date.now()
    for (const [key, value] of pending) if (value.expires <= now) pending.delete(key)
  }
  function status(principal) {
    const factor = read(principal).factor
    return { enabled: !!factor, remaining: factor?.backups.length ?? 0 }
  }
  function begin(principal) {
    if (read(principal).factor) throw enabled()
    prune()
    if (!pending.has(principal) && pending.size >= 256)
      throw fail('RATE_LIMIT', '同时设置双重验证的用户较多，请稍后重试。', 429)
    const label = principal === 'admin' ? 'Aeris Admin' : principal
    const otp = new TOTP({ ...settings, issuer, label, secret: new Secret({ size: 20 }) })
    const setup = randomBytes(32).toString('base64url')
    const secret = otp.secret.base32
    pending.set(principal, { setup, secret, expires: Date.now() + ttl })
    return { secret, uri: otp.toString(), setup }
  }
  function confirm(principal, input) {
    if (read(principal).factor) throw enabled()
    prune()
    const item = pending.get(principal)
    const setup = input?.setup
    if (!item || typeof setup !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(setup) ||
      !timingSafeEqual(Buffer.from(setup), Buffer.from(item.setup))) throw expired()
    const counter = validate(item.secret, normalize(input.code))
    const { hashes, codes } = backups()
    write(principal, { factor: { secret: item.secret, counter, backups: hashes } })
    pending.delete(principal)
    return { codes }
  }

  // Build the next state without mutating the previous record. Rotation and
  // disabling must commit in the same write as consuming the submitted proof.
  function consume(principal, code) {
    const current = read(principal).factor
    if (!current) throw invalid()
    const token = normalize(code)
    if (/^\d{6}$/.test(token)) {
      const counter = validate(current.secret, token, current.counter)
      return { factor: { ...current, counter }, backup: false }
    }
    if (!/^[A-F0-9]{20}$/.test(token)) throw invalid()
    const hash = digest(token)
    const remaining = current.backups.filter(value => !timingSafeEqual(Buffer.from(value, 'hex'), hash))
    if (remaining.length === current.backups.length) throw invalid()
    return { factor: { ...current, backups: remaining }, backup: true }
  }
  function verify(principal, code) {
    const { factor, backup } = consume(principal, code)
    write(principal, { factor })
    return { backup }
  }
  function rotate(principal, code) {
    const { factor } = consume(principal, code)
    const { hashes, codes } = backups()
    write(principal, { factor: { ...factor, backups: hashes } })
    return { codes }
  }
  function disable(principal, code) {
    consume(principal, code)
    write(principal, { factor: undefined })
    pending.delete(principal)
    return { ok: true }
  }
  return {
    status, begin, confirm, verify, rotate, disable, prune,
    cancel(principal) { pending.delete(principal) },
    close() { pending.clear() },
  }
}
