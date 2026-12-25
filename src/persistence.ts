import { restorePreferences, type LegacyPreferences } from './model.ts'
import type { ConnectionConfig, Draft, Mailbox, MailProfile, Message, Preferences, Provider, Tag } from './model.ts'
import { decodeFile, encodeFile, MailError, remoteAccount, request, type Envelope } from './remote.ts'
import * as local from './storage.ts'

type Identity = { account: string; profile: MailProfile }
export type LoginPolicy = {
  domain: string | null
  registration: boolean
  inviteRequired: boolean
  allowExternal: boolean
  allowCustom: boolean
  presets: Record<string, Pick<MailProfile, 'imapHost' | 'smtpHost' | 'imapPort' | 'smtpPort'>>
}
export type Enrollment = { enroll: string; email: string }
type Runtime = { login?: LoginPolicy; hosted: boolean; domains: string[] | null; providers: Provider[]; accounts: Identity[] }
type Label = Pick<Message, 'id' | 'tags' | 'previousFolder'>
type Data = {
  prefs: (Omit<Preferences, 'wallpaper'> | Omit<LegacyPreferences, 'wallpaper'>) & { wallpaper?: Envelope['files'][number] }
  drafts: (Omit<Draft,'files'> & Pick<Envelope,'files'>)[]
  labels: Label[]
  tags: Tag[]
}
type Revision = {
  version: number
  previous: Mailbox
  labels: Map<string, Label>
  retired: Set<string>
  pending: Promise<void>
  queued?: { box: Mailbox; job: Promise<void> }
}
const revisions = new Map<string, Revision>()
export let runtime: Runtime = { hosted: false, domains: null, providers: ['google','microsoft'], accounts: [] }

async function restore({ account, profile }: Identity) {
  const box = remoteAccount(profile, undefined, account)
  const { version, data } = await request<{ version: number; data: Data | null }>(box, 'vault/read')
  if (data) {
    const { wallpaper, ...prefs } = data.prefs
    box.prefs = restorePreferences({ ...prefs, wallpaper: wallpaper && decodeFile(wallpaper) })
    box.tags = data.tags
    box.drafts = data.drafts.map(d => ({ ...d, files: d.files.map(decodeFile) }))
  }
  revisions.set(box.id, { version, previous: box, pending: Promise.resolve(), retired: new Set(),
    labels: new Map(data?.labels.map(m => [m.id, m])) })
  return box
}

export async function bootstrap() {
  runtime = await request<Runtime>(null, 'bootstrap')
  if (!runtime.hosted) return local.loadAll()
  const accounts: Mailbox[] = []
  for (const profile of runtime.accounts) {
    try { accounts.push(await restore(profile)) }
    catch (e) { if (!(e instanceof MailError && e.code === 'DISCONNECTED')) throw e }
  }
  return accounts
}

// Only an acknowledged MOVE or permanent deletion retires a UID. A sync
// page omitting an older message must not discard its labels.
export function retireMessage(account: string, id: string) {
  revisions.get(account)?.retired.add(id)
}

export function applyLabels(box: Mailbox) {
  const revision = revisions.get(box.id)
  if (!revision) return box
  const known = new Set(revision.previous.messages.map(m => m.id))
  for (const item of box.messages) {
    const label = revision.labels.get(item.id)
    if (!revision.retired.has(item.id) && !known.has(item.id) && label && !item.tags.length) {
      item.tags = label.tags
      item.previousFolder = label.previousFolder
    }
  }
  return box
}

// IMAP is authoritative for mail and flags. Keep only user-created data in
// the encrypted account store and avoid re-uploading attachments on refresh.
async function write(revision: Revision, box: Mailbox) {
  const prior = revision.previous
  const labels = new Map(revision.labels)
  const retired = new Set(revision.retired)
  let changed = prior.tags !== box.tags || prior.drafts !== box.drafts || prior.prefs !== box.prefs
  for (const message of box.messages) {
    // A queued save can still refer to the snapshot before the operation.
    retired.delete(message.id)
    const label = labels.get(message.id)
    if (!message.tags.length && !message.previousFolder) {
      if (labels.delete(message.id)) changed = true
    } else if (label?.tags !== message.tags || label.previousFolder !== message.previousFolder) {
      labels.set(message.id, { id: message.id, tags: message.tags, previousFolder: message.previousFolder })
      changed = true
    }
  }
  for (const id of retired) if (labels.delete(id)) changed = true
  if (prior.tags !== box.tags) {
    const valid = new Set(box.tags.map(t => t.id))
    for (const [id, label] of labels) {
      const tags = label.tags.filter(t => valid.has(t))
      if (!tags.length && !label.previousFolder) labels.delete(id)
      else if (tags.length !== label.tags.length) labels.set(id, { ...label, tags })
    }
  }
  if (changed) {
    const { wallpaper, ...prefs } = box.prefs
    const data: Data = {
      tags: box.tags, labels: [...labels.values()].slice(-10000),
      prefs: { ...prefs, wallpaper: wallpaper && await encodeFile(wallpaper) },
      drafts: await Promise.all(box.drafts.map(async draft =>
        ({ ...draft, files: await Promise.all(draft.files.map(encodeFile)) }))),
    }
    const result = await request<{version: number}>(box, 'vault/save', { version: revision.version, data })
    revision.version = result.version
    revision.labels = labels
  }
  for (const id of retired) revision.retired.delete(id)
  revision.previous = box
}
export function saveBox(box: Mailbox, autosave = false) {
  if (!runtime.hosted) return local.saveBox(box)
  const revision = revisions.get(box.id)
  if (!revision) return Promise.reject(new MailError('请重新登录。', 'DISCONNECTED'))
  // A slow upload must not queue another copy of every attachment per edit.
  // Only merge automatic saves that have not started. Explicit commits and
  // navigation barriers are always ordered after the preceding snapshot.
  if (autosave && revision.queued) {
    revision.queued.box = box
    return revision.queued.job
  }
  const batch: NonNullable<Revision['queued']> = { box, job: revision.pending.then(() => {
    if (revision.queued === batch) revision.queued = undefined
    return write(revision, batch.box)
  }) }
  revision.queued = autosave ? batch : undefined
  revision.pending = batch.job.catch(() => {})
  return batch.job
}

export async function forget(id: string) {
  if (!runtime.hosted) await local.removeAccount(id)
  revisions.delete(id)
}

async function complete(identity: Identity, boxes: Mailbox[]) {
  const previous = boxes.find(box => box.id === identity.account)
  const box = remoteAccount(identity.profile, previous, identity.account)
  if (previous && previous.email.toLowerCase() !== box.email.toLowerCase()) {
    await request(box, 'disconnect').catch(() => {})
    throw new Error('账户地址已变更，请确认原账户和本地草稿。')
  }
  if (!previous && boxes.some(b => b.email.toLowerCase() === box.email.toLowerCase())) {
    await request(box, 'disconnect').catch(() => {})
    throw new Error('此邮箱已通过其他方式添加，请切换至原来的账户。')
  }
  try {
    if (runtime.hosted) return await restore(identity)
    await local.saveBox(box)
    return box
  } catch (e) {
    await request(box, 'disconnect').catch(() => {})
    throw e instanceof MailError ? e : new Error('无法保存邮箱，请检查设备的可用空间。')
  }
}
export async function passwordLogin(config: ConnectionConfig, boxes: Mailbox[], previous?: Mailbox) {
  const exists = boxes.find(b => b.email.toLowerCase() === config.email.toLowerCase())
  if (exists && exists.id !== previous?.id) throw new Error('此邮箱已添加，请切换到该账户重新连接。')
  const box = remoteAccount(config, previous)
  const result = await request<Identity>(box, 'connect', { config })
  return complete(runtime.hosted ? result : { account: box.id, profile: box.remote! }, boxes)
}
export async function finishOAuth(ticket: string, boxes: Mailbox[]) {
  const result = await request<Identity | Enrollment>(null, 'oauth/finish', { ticket })
  if ('enroll' in result) return result
  return complete(result, boxes)
}
export async function signIn(action: 'login' | 'create' | 'link' | 'authorize' | 'update',
  data: { password: string; email?: string; name?: string; config?: ConnectionConfig;
    inviteCode?: string; ticket?: string }, boxes: Mailbox[], current?: Mailbox) {
  const input = data.email || data.config?.email || ''
  const email = (input.includes('@') ? input : input + '@' + runtime.login?.domain).toLowerCase()
  if (email && boxes.some(box => box.email.toLowerCase() === email && box.id !== current?.id))
    throw new Error('该邮箱已登录，请通过账户菜单切换。')
  const result = await request<Identity>(current ?? null, 'account/' + action, data)
  return complete(result, boxes)
}
export function selectOnLogin(box: Mailbox) {
  try { localStorage.setItem('aeris-current-account', box.id) } catch { /* optional */ }
}
