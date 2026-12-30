// A receipt is a bearer credential. Persist only the code and its lifetime
// within this tab, never the applicant identity, review notes or password.
export type Receipt = { code: string; expiresAt: number }
export type Application = {
  email: string
  name: string
  createdAt: number
  reviewedAt?: number
  expiresAt: number
  message?: string
  status: 'pending' | 'approved' | 'rejected' | 'used' | 'revoked' | 'expired'
  paused?: boolean
}

export function reviewCode(raw: string) {
  const key = raw.replace(/[\s-]/g, '').toUpperCase()
  return /^[A-F0-9]{32}$/.test(key) ? key.match(/.{4}/g)!.join('-') : undefined
}

const storageKey = (domain: string) => 'aeris-application:' + domain.toLowerCase()
export function saveReceipt(domain: string, receipt?: Receipt) {
  if (!domain) return
  const key = storageKey(domain)
  try {
    if (receipt) sessionStorage.setItem(key, JSON.stringify({ code: receipt.code, expiresAt: receipt.expiresAt }))
    else sessionStorage.removeItem(key)
  } catch { /* Manual entry still works when session storage is disabled. */ }
}

export function loadReceipt(domain: string, now = Date.now()): Receipt | undefined {
  if (!domain) return
  try {
    const saved = sessionStorage.getItem(storageKey(domain))
    if (!saved) return
    const data = JSON.parse(saved)
    const code = typeof data?.code === 'string' && reviewCode(data.code)
    // Approval close to the review deadline starts a fresh seven-day window.
    if (code && Number.isSafeInteger(data.expiresAt) && data.expiresAt + 7 * 86400000 > now)
      return { code, expiresAt: data.expiresAt }
  } catch { /* Discard malformed entries. */ }
  saveReceipt(domain)
}

export function canRegister(result?: Application, now = Date.now()) {
  return result?.status === 'approved' && !result.paused && result.expiresAt > now
}
