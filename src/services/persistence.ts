import { t as tr } from '../locales/i18n.ts'
import { remapItem, type FolderChange } from '../domain/folderChanges.ts'
import type { ConnectionConfig, Draft, Mailbox, MailProfile, Provider } from '../domain/model.ts'
import { MailError, remoteAccount, request } from './remote.ts'
import {
  fromSnapshot, mergeData, mergeDrafts, restoreDraft, restoreFile, reuseFiles, snapshotBytes, storeDraft,
  storeFile, vaultLimit, type Label, type Snapshot, type VaultData,
} from './draftProtection.ts'
import * as local from './storage.ts'

type Identity = { account: string; profile: MailProfile }
export type LoginPolicy = {
  domain: string | null
  domainRecovery?: boolean
  registration: boolean
  inviteRequired: boolean
  approvalRequired?: boolean
  applicationLookup?: boolean
  generatedInvite?: boolean
  allowImap: boolean
  allowCustom: boolean
  presets: Record<string, Pick<MailProfile, 'imapHost' | 'smtpHost' | 'imapPort' | 'smtpPort'>>
}
export type Enrollment = { enroll: string; email: string }
type Runtime = { outbox?: boolean; login?: LoginPolicy; hosted: boolean; domains: string[] | null; providers: Provider[]; accounts: Identity[]; vaultFileRefs?: boolean }
type Revision = {
  version: number
  previous: Mailbox
  client: VaultData
  server: VaultData
  conflict?: boolean
  restored?: boolean
  editor?: string
  labels: Map<string, Label>
  retired: Set<string>
  pending: Promise<void>
  queued?: { box: Mailbox; job: Promise<void> }
}
const revisions = new Map<string, Revision>()
export let runtime: Runtime = { hosted: false, domains: null, providers: ['google','microsoft'], accounts: [] }

// Only keep unsaved draft changes in this page's memory. Never let the
// login page, another address or a new binding for that address read them.
type Pending = { email: string; base: VaultData['drafts']; drafts: Draft[] }
const protectedDrafts = new Map<string, Pending>()
function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}
export function hasProtectedDrafts() { return protectedDrafts.size > 0 }
export function clearProtectedDrafts(id?: string) {
  if (id === undefined) protectedDrafts.clear()
  else protectedDrafts.delete(id)
  if (!hasProtectedDrafts() && typeof window !== 'undefined') window.removeEventListener('beforeunload', warnBeforeLeaving)
}

export function protectDrafts(boxes: Iterable<Mailbox>) {
  for (const box of boxes) {
    const revision = revisions.get(box.id)
    if (!revision) continue
    const known = new Set(revision.previous.drafts)
    const drafts = box.drafts.filter(draft => !known.has(draft))
    if (!drafts.length) continue
    const changed = new Set(drafts.map(d => d.id))
    const base = revision.client.drafts.filter(d => changed.has(d.id))
    protectedDrafts.set(box.id, { email: box.email.toLowerCase(), base, drafts })
  }
  if (!hasProtectedDrafts()) return false
  // Expiry leaves the mailbox entirely. Release previously read messages
  // and snapshots, retaining only the edits needed for draft recovery.
  revisions.clear()
  if (typeof window !== 'undefined') window.addEventListener('beforeunload', warnBeforeLeaving)
  return true
}

export function vaultUsage(box: Mailbox, draft?: Draft) {
  const revision = revisions.get(box.id)
  const drafts = draft ? [draft, ...box.drafts.filter(d => d.id !== draft.id)] : box.drafts
  const bytes = snapshotBytes(box.id, box.email, revision?.version ?? 0, {
    drafts, prefs: box.prefs, contacts: box.contacts, tags: box.tags, labels: [...(revision?.labels.values() ?? [])],
  })
  return { bytes, limit: vaultLimit }
}

function hydrate(box: Mailbox, data: VaultData, labels: Map<string, Label>): Mailbox {
  const { wallpaper, ...prefs } = data.prefs
  return {
    ...box, prefs: { ...prefs, wallpaper: wallpaper && restoreFile(wallpaper) },
    contacts: data.contacts, tags: data.tags, drafts: data.drafts.map(restoreDraft),
    messages: box.messages.map(m => {
      const label = labels.get(m.id)
      return { ...m, tags: label?.tags ?? [], previousFolder: label?.previousFolder }
    }),
  }
}

async function restore({ account, profile }: Identity) {
  const identity = remoteAccount(profile, undefined, account)
  const snapshot = await request<Snapshot>(identity, 'vault/read')
  const server = fromSnapshot(snapshot.data)
  const labels = new Map(server.labels.map(m => [m.id, m]))
  const box = hydrate(identity, server, labels)
  const revision: Revision = {
    version: snapshot.version, client: server, server, labels, previous: box, pending: Promise.resolve(), retired: new Set(),
  }
  revisions.set(box.id, revision)
  const pending = protectedDrafts.get(box.id)
  if (!pending || pending.email !== box.email.toLowerCase()) return box
  const drafts = await Promise.all(pending.drafts.map(storeDraft))
  const merged = mergeDrafts(pending.base, drafts, server.drafts)
  revision.restored = true
  revision.conflict = merged.conflict
  return { ...box, drafts: merged.drafts.map(restoreDraft) }
}

export async function bootstrap(onRestore?: () => void) {
  runtime = await request<Runtime>(null, 'bootstrap')
  if (!runtime.hosted) return local.loadAll()
  if (runtime.accounts.length) onRestore?.()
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

// A rename also affects labels on older messages outside the current sync window.
export function remapLabels(account: string, change: FolderChange) {
  const revision = revisions.get(account)
  if (!revision) return
  const labels = new Map<string, Label>()
  for (const row of revision.labels.values()) {
    const updated = remapItem(row, change)
    if (updated && (updated.tags.length || updated.previousFolder)) labels.set(updated.id, updated)
  }
  revision.labels = labels
}

export function applyLabels(box: Mailbox, previous?: Mailbox) {
  const revision = revisions.get(box.id)
  if (!revision) return box
  const known = new Set((previous ?? revision.previous).messages.map(m => m.id))
  for (const item of box.messages) {
    const label = revision.labels.get(item.id)
    if (!revision.retired.has(item.id) && !known.has(item.id) && label && !item.tags.length) {
      item.tags = label.tags
      item.previousFolder = label.previousFolder
    }
  }
  return box
}

export function needsRecovery(box: Mailbox) {
  return revisions.get(box.id)?.restored === true
}

export function watchDraft(account: string, draft: string) {
  const revision = revisions.get(account)
  if (!revision) return
  revision.editor = draft
  return () => { if (revision.editor === draft) revision.editor = undefined }
}

// A keystroke may arrive while we are resolving a conflict. Adopt the
// merged state only at the last acknowledged revision. Earlier batches
// retain their own baseline so a queued edit can't undo another device's.
export function consumeSave(box: Mailbox, current = box) {
  const revision = revisions.get(box.id)
  if (!revision || revision.previous !== box) return
  const { client, server, restored, conflict } = revision
  if (server === client && !restored && !conflict) return
  if (server !== client) {
    revision.labels = new Map(server.labels.map(m => [m.id, m]))
    revision.previous = hydrate(current, server, revision.labels)
    revision.client = server
  }
  revision.conflict = revision.restored = false
  if (restored) clearProtectedDrafts(box.id)
  const notice = conflict ? tr("草稿在其他设备有变动，已保留修改，请到草稿箱核对。")
    : restored ? tr("已将未保存的内容恢复到草稿箱。") : tr("已合并其他设备的更改。")
  return { box: revision.previous, notice }
}

function checkCapacity(box: Mailbox, version: number, data: Parameters<typeof snapshotBytes>[3]) {
  if ((data.contacts?.length ?? 0) > 1000)
    throw new MailError(tr("通讯录最多保存 1000 位联系人。"), 'TOO_LARGE')
  if (data.drafts.length > 500)
    throw new MailError(tr("草稿箱最多保存 500 封，请先清理不再需要的草稿。"), 'TOO_LARGE')
  if (snapshotBytes(box.id, box.email, version, data) > vaultLimit)
    throw new MailError(tr("账户资料将超出 36 MiB，请移除部分附件或清理其他草稿。"), 'TOO_LARGE')
}

async function upload(box: Mailbox, revision: Revision, client: VaultData, explicit: boolean) {
  let { version, server } = revision
  let conflict = !!revision.conflict
  let data = client
  function rebase(base: VaultData) {
    const merged = mergeData(base, data, server, revision.editor)
    data = merged.data
    conflict ||= merged.conflict
  }
  if (server !== revision.client) rebase(revision.client)
  for (let attempt = 0; ; attempt++) {
    if (revisions.get(box.id) !== revision) throw new MailError(tr("请重新登录。"), 'DISCONNECTED')
    if (data !== client) checkCapacity(box, version, data)
    try {
      const result = await request<{version: number}>(box, 'vault/save', {
        version, data: runtime.vaultFileRefs ? reuseFiles(server, data) : data,
      })
      revision.version = result.version
      revision.server = data
      revision.client = client
      revision.conflict = conflict
      return
    } catch (error) {
      if (!(error instanceof MailError) || error.code !== 'CONFLICT' || attempt >= 2) throw error
      const latest = await request<Snapshot>(box, 'vault/read')
      if (latest.version <= version) throw error
      const base = server
      server = fromSnapshot(latest.data)
      version = latest.version
      // Do not silently replay a stale destructive action. A subsequent
      // confirmation uses the updated base and preserves any changed copy.
      if (explicit && !attempt && client.drafts.length < revision.client.drafts.length) {
        revision.version = version
        revision.server = server
        throw new MailError(tr("其他设备已更新草稿箱，请核对后重试。"), 'CONFLICT')
      }
      rebase(base)
    }
  }
}

// IMAP is authoritative for mail and flags. Keep only user-created data in
// the encrypted account store and avoid re-uploading attachments on refresh.
async function write(revision: Revision, box: Mailbox, explicit: boolean) {
  const prior = revision.previous
  const labels = new Map(revision.labels)
  const retired = new Set(revision.retired)
  let changed = prior.contacts !== box.contacts || prior.tags !== box.tags || prior.drafts !== box.drafts || prior.prefs !== box.prefs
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
    const rows = [...labels.values()].slice(-10000)
    // Reject over-budget files before reading a single byte from disk.
    checkCapacity(box, revision.version, { contacts: box.contacts, tags: box.tags, labels: rows, prefs: box.prefs, drafts: box.drafts })
    const { wallpaper, ...prefs } = box.prefs
    const data: VaultData = {
      contacts: box.contacts, tags: box.tags, labels: rows,
      prefs: { ...prefs, wallpaper: wallpaper && await storeFile(wallpaper) },
      drafts: await Promise.all(box.drafts.map(storeDraft)),
    }
    await upload(box, revision, data, explicit)
    revision.labels = labels
  }
  for (const id of retired) revision.retired.delete(id)
  revision.previous = box
}
export function saveBox(box: Mailbox, autosave = false) {
  if (!runtime.hosted) return local.saveBox({ ...box, messages: box.messages.filter(item => !item.searchOnly) })
  const revision = revisions.get(box.id)
  if (!revision) return Promise.reject(new MailError(tr("请重新登录。"), 'DISCONNECTED'))
  // A slow upload must not queue another copy of every attachment per edit.
  // Only merge automatic saves that have not started. Explicit commits and
  // navigation barriers are always ordered after the preceding snapshot.
  if (autosave && revision.queued) {
    revision.queued.box = box
    return revision.queued.job
  }
  const batch: NonNullable<Revision['queued']> = { box, job: revision.pending.then(() => {
    if (revision.queued === batch) revision.queued = undefined
    return write(revision, batch.box, !autosave)
  }) }
  revision.queued = autosave ? batch : undefined
  revision.pending = batch.job.catch(() => {})
  return batch.job
}

export async function forget(id: string) {
  if (!runtime.hosted) await local.removeAccount(id)
  clearProtectedDrafts(id)
  revisions.delete(id)
}

async function complete(identity: Identity, boxes: Mailbox[]) {
  const previous = boxes.find(box => box.id === identity.account)
  const box = remoteAccount(identity.profile, previous, identity.account)
  if (previous && previous.email.toLowerCase() !== box.email.toLowerCase()) {
    await request(box, 'disconnect').catch(() => {})
    throw new Error(tr("账户地址已变更，请确认原账户和本地草稿。"))
  }
  if (!previous && boxes.some(b => b.email.toLowerCase() === box.email.toLowerCase())) {
    await request(box, 'disconnect').catch(() => {})
    throw new Error(tr("此邮箱已通过其他方式添加，请切换至原来的账户。"))
  }
  try {
    if (runtime.hosted) return await restore(identity)
    await local.saveBox(box)
    return box
  } catch (e) {
    await request(box, 'disconnect').catch(() => {})
    throw e instanceof MailError ? e : new Error(tr("无法保存邮箱，请检查设备的可用空间。"))
  }
}
export async function passwordLogin(config: ConnectionConfig, boxes: Mailbox[], previous?: Mailbox) {
  const exists = boxes.find(b => b.email.toLowerCase() === config.email.toLowerCase())
  if (exists && exists.id !== previous?.id) throw new Error(tr("此邮箱已添加，请切换到该账户重新连接。"))
  const box = remoteAccount(config, previous)
  const result = await request<Identity>(box, 'connect', { config })
  return complete(runtime.hosted ? result : { account: box.id, profile: box.remote! }, boxes)
}
type PendingLogin = { challenge: string; email: string }
export class FactorRequired extends Error {
  private pending: PendingLogin
  private boxes: Mailbox[]
  constructor(pending: PendingLogin, boxes: Mailbox[]) {
    super(tr("请完成双重验证。"))
    this.pending = pending
    this.boxes = boxes
  }
  get email() { return this.pending.email }
  async verify(code: string) {
    const identity = await request<Identity>(null, 'account/verify', { challenge: this.pending.challenge, code })
    return complete(identity, this.boxes)
  }
  cancel() {
    void request(null, 'account/cancel', { challenge: this.pending.challenge }).catch(() => {})
  }
}

export async function finishOAuth(ticket: string, boxes: Mailbox[]) {
  const result = await request<Identity | Enrollment | PendingLogin>(null, 'oauth/finish', { ticket })
  if ('challenge' in result) throw new FactorRequired(result, boxes)
  if ('enroll' in result) return result
  return complete(result, boxes)
}
export async function signIn(action: 'login' | 'create' | 'link' | 'authorize' | 'update',
  data: { password: string; email?: string; name?: string; config?: ConnectionConfig;
    inviteCode?: string; ticket?: string }, boxes: Mailbox[], current?: Mailbox) {
  const input = data.email || data.config?.email || ''
  const email = (input.includes('@') ? input : input + '@' + runtime.login?.domain).toLowerCase()
  if (email && boxes.some(box => box.email.toLowerCase() === email && box.id !== current?.id))
    throw new Error(tr("该邮箱已登录，请通过账户菜单切换。"))
  const result = await request<Identity | PendingLogin>(current ?? null, 'account/' + action, data)
  if ('challenge' in result) throw new FactorRequired(result, boxes)
  return complete(result, boxes)
}
export function selectOnLogin(box: Mailbox) {
  try { localStorage.setItem('aeris-current-account', box.id) } catch { /* optional */ }
}
