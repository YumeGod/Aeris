import { t as tr } from '../locales/i18n.ts'
import type { Mailbox } from './model.ts'

export const divider = /[,，;；]/
// Match the SMTP address policy in server/mail/delivery.mjs before confirming a send.
export const emailAddress = /^(?=.{1,254}$)(?!\.|.*(?:\.\.|\.@))[\w.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/i

// Select just the offending address so correcting it preserves the rest of the list.
export function recipientError(to: string) {
  let found = false
  let offset = 0
  for (const part of to.split(divider)) {
    const address = part.trim()
    if (address) {
      found = true
      if (!emailAddress.test(address)) {
        const start = offset + part.indexOf(address)
        return { message: tr("请检查邮箱地址，多个收件人用逗号隔开。"), start, end: start + address.length }
      }
    }
    offset += part.length + 1
  }
  if (!found) return { message: tr("请填写收件人邮箱。"), start: 0, end: to.length }
}

export interface Contact {
  name: string
  email: string
  avatar: number
}

// Outgoing mail often has only an address. Prefer the display name and portrait
// from incoming mail, while keeping the most recent conversation first.
export function addressBook(messages: Mailbox['messages'], owner: string, saved: Mailbox['contacts'] = []) {
  const contacts = new Map<string, Contact>()
  // Explicit entries take priority, including a deliberately saved self-address.
  // Do not pass private notes or contact IDs to the recipient picker.
  for (const { email, name } of saved) {
    const key = email.toLowerCase()
    if (emailAddress.test(email) && !contacts.has(key)) contacts.set(key, { email, name, avatar: -1 })
  }
  function add(email: string, name = '', avatar = -1) {
    const key = email.toLowerCase()
    if (key === owner.toLowerCase() || !emailAddress.test(email)) return
    const prev = contacts.get(key)
    if (!prev || (!prev.name && name)) contacts.set(key, { email, name, avatar })
  }
  for (const message of [...messages].sort((a, b) => b.date - a.date)) {
    if (message.folder === 'trash' || message.folder === 'junk') continue
    add(message.email.trim(), message.from, message.avatar)
    for (const address of message.to.split(divider)) add(address.trim())
    for (const address of message.cc?.split(divider) ?? []) add(address.trim())
  }
  return Array.from(contacts.values())
}

// Resolve the token under the caret, including when an earlier address is edited.
export function addressAt(value: string, caret: number) {
  let start = Math.min(value.length, caret)
  let end = start
  while (start > 0 && !divider.test(value[start - 1])) start--
  while (end < value.length && !divider.test(value[end])) end++
  const query = value.slice(start, end).trim().toLowerCase()
  const prefix = value.slice(0, start)
  const suffix = value.slice(end)
  const used = new Set(
    (prefix + suffix)
      .toLowerCase()
      .split(divider)
      .map((s) => s.trim()),
  )
  return { query, prefix, suffix, used }
}

export function suggestions(
  contacts: Contact[],
  token: Pick<ReturnType<typeof addressAt>, 'query' | 'used'>,
  limit = 6,
) {
  const { query, used } = token
  const leading: Contact[] = []
  const other: Contact[] = []
  for (const person of contacts) {
    const name = person.name.toLowerCase(),
      email = person.email.toLowerCase()
    if (email === query) return []
    if (used.has(email)) continue
    if (name.startsWith(query) || email.startsWith(query)) leading.push(person)
    else if (name.includes(query) || email.includes(query)) other.push(person)
  }
  return [...leading, ...other].slice(0, limit)
}

// Each recipient group retains its plain-text value. Only the editor distinguishes
// the text under the caret from the addresses already shown as tokens.
export interface RecipientEntry {
  addresses: string[]
  index: number
  text: string
}

export function beginEntry(value: string, index?: number): RecipientEntry {
  const { addresses } = changeEntry({ addresses: [], index: 0, text: '' }, value, true)
  const edit = index ?? addresses.findIndex((address) => !emailAddress.test(address))
  if (edit < 0 || edit >= addresses.length) return { addresses, index: addresses.length, text: '' }
  const [text] = addresses.splice(edit, 1)
  return { addresses, index: edit, text }
}

export function entryValue(entry: RecipientEntry) {
  const parts = [...entry.addresses]
  const text = entry.text.trim()
  if (text && !parts.some((address) => address.toLowerCase() === text.toLowerCase()))
    parts.splice(entry.index, 0, text)
  return parts.join(', ')
}

export function changeEntry(entry: RecipientEntry, value: string, commit = false): RecipientEntry {
  const parts = value.split(divider)
  const text = commit ? '' : parts.pop()!.trimStart()
  const addresses = [...entry.addresses]
  const seen = new Set(addresses.map((address) => address.toLowerCase()))
  let index = entry.index
  for (const part of parts) {
    const address = part.trim()
    if (!address || seen.has(address.toLowerCase())) continue
    addresses.splice(index++, 0, address)
    seen.add(address.toLowerCase())
  }
  return { addresses, index: commit || (!text && parts.length > 0) ? addresses.length : index, text }
}
