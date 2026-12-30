export const domain = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/i
export const address = (s) => typeof s === 'string' && s.length <= 254 && /^[\w.!#$%&'*+/=?^_`{|}~-]+@[^@]+$/.test(s) &&
  domain.test(s.split('@')[1]) && !/(^\.|\.\.|\.@)/.test(s)

// A blind recipient must never be promoted to a visible header, including
// when a client submits the same address with different capitalization.
export function groupedRecipients({ to, cc = [], bcc = [] }) {
  if (![to, cc, bcc].every(Array.isArray) || to.length + cc.length + bcc.length > 100) return
  const seen = new Map()
  const groups = { to: [] }
  for (const [key, list] of Object.entries({ to, cc, bcc })) {
    for (const value of list) {
      if (!address(value)) return
      const lower = value.toLowerCase()
      if (seen.has(lower)) {
        if (key === 'bcc' && seen.get(lower) !== 'bcc') return
        continue
      }
      seen.set(lower, key)
      groups[key] ??= []
      groups[key].push(value)
    }
  }
  if (seen.size) return groups
}

// The draft editor keeps addresses as text. Blank headers are fine in an
// unsent message, but never silently discard a partially typed recipient.
export function draftRecipients({ to, cc = '', bcc = '' }) {
  if (![to, cc, bcc].every(s => typeof s === 'string' && s.length <= 50000 && !/[\x00-\x1f\x7f]/.test(s))) return
  const split = s => s.split(/[,，;；]/).map(a => a.trim()).filter(Boolean)
  const groups = { to: split(to), cc: split(cc), bcc: split(bcc) }
  if (!groups.to.length && !groups.cc.length && !groups.bcc.length) return { to: [] }
  return groupedRecipients(groups)
}
