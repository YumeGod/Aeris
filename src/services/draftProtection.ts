import { defaultPreferences, restorePreferences } from '../domain/model.ts'
import type { Contact, Draft, LegacyPreferences, Message, Preferences, Tag } from '../domain/model.ts'
import { decodeFile, encodeFile, type Envelope } from './remote.ts'
import { localId } from '../domain/mail.ts'

type StoredFile = Envelope['files'][number]
type StoredDraft = Omit<Draft, 'files'> & Pick<Envelope, 'files'>
export type Label = Pick<Message, 'id' | 'tags' | 'previousFolder'>
export type VaultData = {
  contacts?: Contact[]
  prefs: Omit<Preferences, 'wallpaper'> & { wallpaper?: StoredFile }
  drafts: StoredDraft[]
  labels: Label[]
  tags: Tag[]
}
type ReadData = Omit<VaultData, 'prefs'> & {
  prefs: VaultData['prefs'] | (Omit<LegacyPreferences, 'wallpaper'> & { wallpaper?: StoredFile })
}
export type Snapshot = { version: number; data: ReadData | null }
export const vaultLimit = 36 * 1024 ** 2

export function fromSnapshot(data: ReadData | null): VaultData {
  if (!data) return { prefs: { ...defaultPreferences, wallpaper: undefined }, tags: [], labels: [], drafts: [] }
  const { wallpaper, ...prefs } = data.prefs
  return { ...data, prefs: { ...restorePreferences(prefs), wallpaper } }
}

// Browser Files are immutable. Keep their original encoding while the same
// file is still in use, including when a message is opened on another tab.
const encoded = new WeakMap<File, Promise<StoredFile>>()
const decoded = new WeakMap<StoredFile, File>()
export function storeFile(file: File) {
  let value = encoded.get(file)
  if (!value) {
    value = encodeFile(file)
    encoded.set(file, value)
    void value.then(result => decoded.set(result, file), () => encoded.delete(file))
  }
  return value
}

export function restoreFile(value: StoredFile) {
  const known = decoded.get(value)
  if (known) return known
  const file = decodeFile(value)
  encoded.set(file, Promise.resolve(value))
  decoded.set(value, file)
  return file
}

export async function storeDraft(draft: Draft): Promise<StoredDraft> {
  return { ...draft, files: await Promise.all(draft.files.map(storeFile)) }
}

export function restoreDraft(draft: StoredDraft): Draft {
  return { ...draft, files: draft.files.map(restoreFile) }
}

// Same encoding order as the server. Never accept a reference to a file
// from another account, even when names and byte sizes happen to match.
export function reuseFiles(prior: VaultData, data: VaultData) {
  const indices = new Map<StoredFile, number>()
  const drafts = byId(prior.drafts)
  if (prior.prefs.wallpaper) indices.set(prior.prefs.wallpaper, 0)
  let i = 1
  for (const draft of prior.drafts) for (const file of draft.files) indices.set(file, i++)
  function ref(file: StoredFile, original?: StoredFile) {
    // A conflict read creates fresh objects even when the underlying bytes
    // are identical. Only reuse the old slot after an exact content check.
    const reuse = indices.get(file) ?? (original && sameFile(file, original) ? indices.get(original) : undefined)
    return reuse === undefined ? file : { reuse }
  }
  return {
    ...data, prefs: { ...data.prefs, wallpaper: data.prefs.wallpaper && ref(data.prefs.wallpaper, prior.prefs.wallpaper) },
    drafts: data.drafts.map(d => ({ ...d, files: d.files.map((file, index) => ref(file, drafts.get(d.id)?.files[index])) })),
  }
}

function sameFile(a?: StoredFile, b?: StoredFile) {
  return a === b || !!(a && b && a.name === b.name && a.type === b.type && a.base64 === b.base64)
}
function sameDraft(a?: StoredDraft, b?: StoredDraft) {
  if (!a || !b) return a === b
  return a === b || (a.id === b.id && a.mode === b.mode && a.originalId === b.originalId &&
    a.inReplyTo === b.inReplyTo && a.threadId === b.threadId && a.to === b.to &&
    (a.cc || '') === (b.cc || '') && (a.bcc || '') === (b.bcc || '') && a.subject === b.subject &&
    a.body === b.body && (a.html || '') === (b.html || '') &&
    a.files.length === b.files.length && a.files.every((file, i) => sameFile(file, b.files[i])))
}
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map(item => [item.id, item]))

// Never let two independently editable copies point at the same IMAP UID.
function conflictCopy({ imap: _link, ...draft }: StoredDraft): StoredDraft {
  return { ...draft, id: 'copy-' + localId() }
}

// A draft is one unit: combining a recipient from one device with a body
// from another could send the wrong text. Keep the local editor's id stable.
export function mergeDrafts(base: StoredDraft[], mine: StoredDraft[], theirs: StoredDraft[], editor?: string) {
  const old = byId(base), remote = byId(theirs)
  const drafts: StoredDraft[] = []
  let conflict = false
  for (const draft of mine) {
    const prior = old.get(draft.id), other = remote.get(draft.id)
    remote.delete(draft.id)
    // Even an unchanged open editor must not be replaced underneath the
    // user's caret: subsequent typing would overwrite the incoming letter.
    const unchangedLink = draft.imap?.state === prior?.imap?.state &&
      draft.imap?.remoteId === prior?.imap?.remoteId && draft.imap?.scope === prior?.imap?.scope
    // A successful APPEND changes only the pointer. A concurrent preference
    // edit must not restore a queued upload or a UID that no longer exists.
    if (unchangedLink && sameDraft(draft, prior) && (draft.id !== editor || sameDraft(draft, other))) {
      if (other) drafts.push(other)
    } else {
      drafts.push(draft)
      if (!sameDraft(prior, other) && !sameDraft(draft, other)) {
        conflict = true
        if (other) drafts.push(conflictCopy(other))
      }
    }
  }
  for (const other of remote.values()) {
    const prior = old.get(other.id)
    if (!prior) drafts.push(other)
    else if (!sameDraft(prior, other)) {
      // The local user discarded or sent a draft while a different device
      // edited it. Keep that edit separate from the submitted message.
      drafts.push(conflictCopy(other))
      conflict = true
    }
  }
  drafts.sort((a, b) => b.date - a.date)
  return { drafts, conflict }
}

function mergeTags(base: Tag[], mine: Tag[], theirs: Tag[]) {
  const old = byId(base), result = byId(theirs)
  for (const tag of mine) {
    const prior = old.get(tag.id), other = result.get(tag.id)
    if (!prior) result.set(tag.id, tag)
    else if (other) result.set(tag.id, {
      id: tag.id, name: tag.name === prior.name ? other.name : tag.name,
      color: tag.color === prior.color ? other.color : tag.color,
    })
    old.delete(tag.id)
  }
  for (const id of old.keys()) result.delete(id)
  return [...result.values()]
}

function mergeLabels(base: Label[], mine: Label[], theirs: Label[], valid: Set<string>) {
  const old = byId(base), local = byId(mine), remote = byId(theirs)
  const labels: Label[] = []
  // Apply the local tag additions/removals to the remote set. Two devices
  // can assign different tags to the same UID without losing either edit.
  for (const id of new Set([...remote.keys(), ...local.keys()])) {
    const previous = old.get(id), left = local.get(id), right = remote.get(id)
    const before = new Set(previous?.tags), after = new Set(left?.tags)
    const tags = new Set(right?.tags)
    for (const tag of before) if (!after.has(tag)) tags.delete(tag)
    for (const tag of after) if (!before.has(tag)) tags.add(tag)
    for (const tag of tags) if (!valid.has(tag)) tags.delete(tag)
    const previousFolder = left?.previousFolder === previous?.previousFolder ? right?.previousFolder : left?.previousFolder
    if (tags.size || previousFolder) labels.push({ id, tags: [...tags], previousFolder })
  }
  return labels
}

function mergeContacts(base: Contact[] = [], mine: Contact[] = [], theirs: Contact[] = []) {
  const old = byId(base), result = byId(theirs)
  for (const contact of mine) {
    const prior = old.get(contact.id), other = result.get(contact.id)
    if (!prior) result.set(contact.id, contact)
    else if (other) result.set(contact.id, {
      id: contact.id,
      name: contact.name === prior.name ? other.name : contact.name,
      email: contact.email === prior.email ? other.email : contact.email,
      note: contact.note === prior.note ? other.note : contact.note,
    })
    old.delete(contact.id)
  }
  for (const id of old.keys()) result.delete(id)
  // Simultaneous additions of one address should still give a single suggestion.
  return [...new Map([...result.values()].map(c => [c.email.toLowerCase(), c])).values()]
}

// Merge individual entries across tabs without reviving deleted items.
function mergeEntries<T extends { id: string }>(base: T[] = [], mine: T[] = [], theirs: T[] = []) {
  const old = byId(base), remote = byId(theirs)
  const rows: T[] = []
  for (const item of mine) {
    const prior = old.get(item.id), other = remote.get(item.id)
    if (!prior || other) rows.push(other && JSON.stringify(item) === JSON.stringify(prior) ? other : item)
    remote.delete(item.id)
  }
  for (const item of remote.values()) if (!old.has(item.id)) rows.push(item)
  return rows
}

export function mergeData(base: VaultData, mine: VaultData, theirs: VaultData, editor?: string) {
  const { drafts, conflict } = mergeDrafts(base.drafts, mine.drafts, theirs.drafts, editor)
  const prefs = { ...theirs.prefs }
  for (const key of Object.keys(mine.prefs) as (keyof VaultData['prefs'])[]) {
    if (key === 'wallpaper' ? !sameFile(mine.prefs.wallpaper, base.prefs.wallpaper) : mine.prefs[key] !== base.prefs[key])
      Object.assign(prefs, { [key]: mine.prefs[key] })
  }
  if (mine.prefs.templates) prefs.templates = mergeEntries(base.prefs.templates, mine.prefs.templates, theirs.prefs.templates)
  if (mine.prefs.rules) prefs.rules = mergeEntries(base.prefs.rules, mine.prefs.rules, theirs.prefs.rules)
  if (mine.prefs.reminders) prefs.reminders = mergeEntries(base.prefs.reminders, mine.prefs.reminders, theirs.prefs.reminders)
  const tags = mergeTags(base.tags, mine.tags, theirs.tags)
  const labels = mergeLabels(base.labels, mine.labels, theirs.labels, new Set(tags.map(tag => tag.id)))
  const data: VaultData = { drafts, prefs, tags, labels }
  if (mine.contacts || theirs.contacts) data.contacts = mergeContacts(base.contacts, mine.contacts, theirs.contacts)
  return { data, conflict }
}

// Size the JSON envelope, not just the raw files. Base64 grows by exactly
// four characters per group of three bytes. No file I/O on the render path.
export function snapshotBytes(account: string, email: string, version: number, data: {
  prefs: Preferences | VaultData['prefs']; drafts: (Draft | StoredDraft)[]; labels: Label[]; tags: Tag[]; contacts?: Contact[]
}) {
  let extra = 0
  function count(file: File | StoredFile) {
    extra += 'base64' in file ? file.base64.length : 4 * Math.ceil(file.size / 3)
    return { name: file.name, type: file.type, base64: '' }
  }
  const prefs = { ...data.prefs, wallpaper: data.prefs.wallpaper && count(data.prefs.wallpaper) }
  const drafts = data.drafts.map(d => ({ ...d, files: d.files.map(count) }))
  const json = JSON.stringify({ account, email, version, data: { ...data, prefs, drafts } })
  return new TextEncoder().encode(json).length + extra
}
