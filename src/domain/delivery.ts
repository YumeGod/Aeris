import { t as tr } from '../locales/i18n.ts'
import type { Draft, Message } from './model.ts'
import { emailAddress, divider } from './recipients.ts'

export const recipientFields = ['to', 'cc', 'bcc'] as const
export type RecipientField = typeof recipientFields[number]
export const recipientLabels = { get to() { return tr("收件人") }, get cc() { return tr("抄送") }, get bcc() { return tr("密送") } }
type Addresses = Pick<Draft, RecipientField>
type Groups = Record<RecipientField, string[]>
interface Problem {
  field: RecipientField
  message: string
  start: number
  end: number
}

// The confirmation, SMTP envelope and retry draft all use the same ordering.
// Preserve the original spelling of each address, including the local part.
function collect(draft: Addresses) {
  const groups: Groups = { to: [], cc: [], bcc: [] }
  const seen = new Map<string, RecipientField>()
  let error: Problem | undefined
  for (const field of recipientFields) {
    let offset = 0
    for (const part of (draft[field] || '').split(divider)) {
      const address = part.trim()
      const start = offset + part.indexOf(address)
      offset += part.length + 1
      if (!address) continue
      const key = address.toLowerCase()
      const prior = seen.get(key)
      let message: string | undefined
      if (!emailAddress.test(address)) message = tr('请检查{field}地址，多个地址用逗号隔开。', { field: recipientLabels[field] })
      else if (field === 'bcc' && prior && prior !== 'bcc')
        message = tr('这个密送地址也在{field}中。为保护隐私，请只保留一处。', { field: recipientLabels[prior] })
      else if (!prior && seen.size >= 100) message = tr("收件人、抄送和密送合计最多 100 人。")
      if (message && !error) error = { field, message, start, end: start + address.length }
      if (!prior) {
        groups[field].push(address)
        seen.set(key, field)
      }
    }
  }
  if (!seen.size) error = { field: 'to', message: tr("请至少填写一位收件人、抄送人或密送人。"), start: 0, end: draft.to.length }
  return { groups, error }
}

export function deliveryGroups(draft: Addresses) {
  return collect(draft).groups
}

export function deliveryError(draft: Addresses) {
  return collect(draft).error
}

// Never promote a rejected blind copy into a public recipient on retry.
export function splitDelivery(draft: Addresses, rejected: string[]) {
  const failed = new Set(rejected.map(address => address.trim().toLowerCase()))
  const groups = deliveryGroups(draft)
  const delivered = { to: '', cc: '', bcc: '' }
  const retry = { ...delivered }
  for (const field of recipientFields) {
    const accepted: string[] = []
    const pending: string[] = []
    for (const address of groups[field]) {
      const list = failed.has(address.toLowerCase()) ? pending : accepted
      list.push(address)
    }
    delivered[field] = accepted.join(', ')
    retry[field] = pending.join(', ')
  }
  return { delivered, retry }
}

export function replyAllRecipients(original: Message, owner: string) {
  const self = owner.trim().toLowerCase()
  const outgoing = original.email.trim().toLowerCase() === self
  const groups = deliveryGroups({
    to: outgoing ? original.to : original.replyTo?.trim() || original.email,
    cc: outgoing ? original.cc : [original.to, original.cc].filter(Boolean).join(', '),
  })
  const other = (address: string) => address.toLowerCase() !== self
  const to = groups.to.filter(other)
  const cc = groups.cc.filter(other)
  // If the owner is the only primary recipient, put the first remaining
  // participant on the To line. Never inherit a previous blind copy.
  if (!to.length && cc.length) to.push(cc.shift()!)
  return { to: to.join(', '), cc: cc.join(', ') }
}
