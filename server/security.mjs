import { createHash, randomBytes } from 'node:crypto'
import { createFactors } from './factors.mjs'

const random = () => randomBytes(32).toString('hex')
const minute = 60_000
const expired = () =>
  Object.assign(new Error('Expired verification'), {
    publicMessage: '登录验证已过期，请返回重新登录。',
    status: 400,
    code: 'CHALLENGE_EXPIRED',
  })
const changeLabels = {
  confirm: '启用双重验证',
  disable: '关闭双重验证',
  rotate: '换发备用恢复码',
}

// A pending connection cannot be retrieved via session APIs. On timeout,
// logout, or an administrative revocation its upstream is closed as well.
export function createSecurity({ managed, audit, limit, invalidate, revokeOthers }) {
  const factors = createFactors({ read: managed.identity, write: managed.identity })
  const challenges = new Map()
  const failures = new Map()
  function drop(handle) {
    const pending = challenges.get(handle)
    if (!pending) return
    challenges.delete(handle)
    return pending.close?.().catch(() => {})
  }
  function prune() {
    factors.prune()
    const now = Date.now()
    for (const [handle, item] of challenges) if (item.expires <= now) void drop(handle)
    for (const [email, item] of failures) if (item.until <= now) failures.delete(email)
  }
  function forget(browser) {
    if (!browser) return
    for (const [handle, item] of challenges) if (item.browser === browser) void drop(handle)
  }
  function endSession(session, email) {
    if (!session) return
    for (const [handle, item] of challenges) {
      if (item.session === session && (!email || item.email === email)) void drop(handle)
    }
  }
  function cancel(email) {
    factors.cancel(email)
    for (const [handle, item] of challenges) if (item.email === email) void drop(handle)
  }
  function start(email, resume, { browser, session, op, close }) {
    prune()
    if (challenges.size >= 48) {
      throw Object.assign(new Error('Pending login limit'), {
        status: 429,
        code: 'RATE_LIMIT',
        publicMessage: '等待验证的登录较多，请稍后再试。',
      })
    }
    const challenge = random()
    challenges.set(challenge, {
      browser,
      session,
      email,
      resume,
      op,
      close,
      attempts: 0,
      expires: Date.now() + 3 * minute,
    })
    return { challenge, email }
  }
  function get(handle, browser, session) {
    const item = challenges.get(handle)
    if (!item || !browser || item.browser !== browser || session !== item.session || item.expires <= Date.now())
      throw expired()
    return item
  }
  function abandon(handle, browser, session) {
    get(handle, browser, session)
    void drop(handle)
  }
  function finish(data, browser, session, ip, guard) {
    const { challenge, code } = data
    const item = get(challenge, browser, session)
    const { email } = item
    guard(email)
    try {
      proof(email, code, ip)
    } catch (err) {
      if (err.code !== 'FACTOR_INVALID') throw err
      audit('双重验证未通过', email, true)
      failed(email)
      if (++item.attempts >= 5) {
        void drop(challenge)
        throw expired()
      }
      throw err
    }
    challenges.delete(challenge)
    return item
  }
  function proof(email, code, ip) {
    limit('factor-ip/' + ip, 24)
    limit('factor/' + email, 8)
    const { backup } = factors.verify(email, code)
    if (backup) {
      notify(email, 'backup')
      audit('使用备用恢复码', email)
    }
  }
  function notify(email, kind, label) {
    const { alerts = [] } = managed.identity(email)
    const at = Date.now()
    const alert = { id: random().slice(0, 24), kind, label, at, read: false }
    managed.identity(email, { alerts: [alert, ...alerts].slice(0, 12) })
  }
  function failed(email) {
    if (!email || !managed.identity(email).history?.length) return
    const now = Date.now()
    const previous = failures.get(email)
    const item = previous && previous.until > now ? previous : { count: 0, until: now + 10 * minute }
    if (++item.count === 3) notify(email, 'failures')
    failures.set(email, item)
  }
  function alerts(email, seen) {
    const rows = managed.identity(email).alerts ?? []
    if (!Array.isArray(seen) || !seen.length) return rows
    const updated = rows.map((row) => (seen.includes(row.id) ? { ...row, read: true } : row))
    managed.identity(email, { alerts: updated })
    return updated
  }
  // Recognize a browser across sessions, not a precise location or an IP.
  // The random marker carries no login authority and is never an MFA bypass.
  function signedIn(email, label, marker, remember, migrated) {
    failures.delete(email)
    const token = /^[a-f0-9]{64}$/.test(marker ?? '') ? marker : random()
    const tag = createHash('sha256')
      .update(email + '/' + token)
      .digest('hex')
    const now = Date.now()
    const { browsers = [], history = [] } = managed.identity(email)
    const recent = browsers.filter((row) => now - row.at < 90 * 86400_000)
    if (history.length && !recent.some((row) => row.tag === tag && row.label === label))
      notify(email, 'device', label)
    if (migrated) notify(email, 'migration', label)
    managed.identity(email, {
      browsers: [{ tag, at: now, label }, ...recent.filter((row) => row.tag !== tag)].slice(0, 12),
    })
    remember(token)
  }
  async function change(action, entry, data, ensureActive, session, ip) {
    const { email } = entry
    limit('factor-ip/' + ip, 24)
    limit('factor/' + email, 8)
    try {
      ensureActive()
      if (action === 'confirm') {
        if (!entry.setup || entry.setup !== data.setup) throw expired()
      } else {
        await managed.verifyOwner(entry, data, ensureActive)
        ensureActive()
      }
      if (action === 'begin') {
        const result = factors.begin(email)
        entry.setup = result.setup
        return result
      }
      const result =
        action === 'confirm'
          ? factors.confirm(email, data)
          : action === 'rotate'
            ? factors.rotate(email, data.code)
            : factors.disable(email, data.code)
      entry.factorEpoch = (entry.factorEpoch ?? 0) + 1
      delete entry.setup
      invalidate(email)
      revokeOthers(session, data.account)
      audit(changeLabels[action], email)
      return result
    } catch (err) {
      audit('双重验证设置失败', email, true)
      throw err
    }
  }
  async function close() {
    factors.close()
    failures.clear()
    await Promise.all([...challenges.keys()].map(drop))
  }
  return {
    forget,
    endSession,
    status: factors.status,
    proof,
    change,
    start,
    finish,
    abandon,
    alerts,
    failed,
    signedIn,
    prune,
    cancel,
    close,
  }
}
