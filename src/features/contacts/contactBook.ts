import { t as tr } from '../../locales/i18n.ts'
import type { Contact } from '../../domain/model.ts'
import { emailAddress } from '../../domain/recipients.ts'

export const contactLimit = 1000
export const contactLengths = { name: 80, email: 254, note: 200 }
export type Correspondent = Pick<Contact, 'name' | 'email' | 'note'>

export function matchesContact(person: Correspondent, query: string) {
  const key = query.trim().toLowerCase()
  return !key || [person.name, person.email, person.note].some(value => value?.toLowerCase().includes(key))
}

// Untrusted display names may contain line breaks or simply repeat the address.
export function contactDetails(person?: Correspondent): Correspondent {
  const email = person?.email.trim() ?? ''
  const name = person?.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() ?? ''
  const display = name && name.toLowerCase() !== email.toLowerCase() ? name : email.split('@')[0]
  return { name: display.slice(0, contactLengths.name), email }
}

export function cleanContact({ name, email, note }: Correspondent): Correspondent {
  return { name: name.trim(), email: email.trim(), ...(note?.trim() && { note: note.trim() }) }
}

export function sameDetails(a: Correspondent, b?: Correspondent) {
  return a.name === b?.name && a.email === b.email && (a.note ?? '') === (b.note ?? '')
}

export function contactIssue(details: Correspondent, saved: Contact[], original?: Contact) {
  const { name, email, note } = details
  if (original && !sameDetails(original, saved.find(c => c.id === original.id)))
    return { field: 'record', message: tr("联系人已更改，请返回列表后重新打开。") }
  if (!original && saved.length >= contactLimit)
    return { field: 'record', message: tr("通讯录已满，最多保存") + " " + contactLimit + " " + tr("位联系人。") }
  if (!name || name.length > contactLengths.name || /[\u0000-\u001f\u007f]/.test(name))
    return { field: 'name', message: tr("请填写联系人姓名。") }
  if (!emailAddress.test(email)) return { field: 'email', message: tr("请检查邮箱地址。") }
  if (saved.some(c => c.id !== original?.id && c.email.toLowerCase() === email.toLowerCase()))
    return { field: 'email', message: tr("此邮箱已在通讯录中。") }
  if (note && (note.length > contactLengths.note || /[\u0000-\u001f\u007f]/.test(note)))
    return { field: 'note', message: tr("备注须在") + " " + contactLengths.note + " " + tr("字以内，且不能换行。") }
}
