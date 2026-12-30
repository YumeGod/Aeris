import type { Job, Schedule } from './planner'
import { applyMailRules, type ApplyExistingRule } from './mailRules'
import { arrivalText, desktopAvailable, incomingMail, showDesktop } from './incoming'
import { changedFolders, type FolderAction, type FolderResult } from './folderChanges'
import { useEffect, useRef, useState } from 'react'
import { isCustom, moveTo, patchMessage, withoutMessage, type Session } from './mail'
import { useRemoteSearch } from './useRemoteSearch'
import type { CustomFolderId, Draft, Folder, Mailbox, Message } from './model'
import {
  decodeMessage, encodeDraft, MailError, maxLimit, mergeSnapshot, pageSize, recordDelivery,
  purgeFromTrash, request, type Delivery, type Envelope, type Snapshot,
} from './remote'
import { applyLabels, remapLabels, retireMessage, runtime } from './persistence'
import type { useMailbox } from './useMailbox'

type State = {
  connected?: boolean
  syncing?: boolean
  error?: string
  reading?: string
  readError?: string
}
export const errorText = (error: unknown) => error instanceof Error ? error.message : '连接失败，请稍后重试。'

export function useWebmail(store: ReturnType<typeof useMailbox>, notify: (text: string) => void, session: Session,
  arrival: (ids: string[]) => void) {
  const { box, edit, get } = store
  const { id } = box
  const [states, setStates] = useState<Record<string, State>>({})
  const [sending, setSending] = useState(false)
  const sendLock = useRef(false)
  const active = useRef(id)
  active.current = id
  const state = states[id] ?? {}
  const queues = useRef(new Map<string, Promise<unknown>>())
  const syncing = useRef(new Set<string>())
  const cursors = useRef(new Map<string, string>())
  const desktop = useRef<Notification | undefined>(undefined)
  const lastRead = useRef(new Map<string, string>())
  function update(account: string, changes: State) {
    setStates(old => ({ ...old, [account]: { ...old[account], ...changes } }))
  }
  function report(e: unknown) {
    if (e instanceof MailError && e.code === 'DISCONNECTED') update(id, { connected: false })
    if (active.current === id) notify(errorText(e))
  }

  // The sequence includes applying the result locally. A later refresh must
  // never undo a more recent flag change, or race a move to a new IMAP UID.
  function enqueue<T>(run: (current: Mailbox) => Promise<T>): Promise<T> {
    const queue = queues.current
    const job = (queue.get(id) ?? Promise.resolve()).then(() => {
      const current = get(id)
      if (!current) throw new Error('此账户已移除。')
      return run(current)
    })
    const done = job.then(() => {}, () => {})
    queue.set(id, done)
    void done.then(() => { if (queue.get(id) === done) queue.delete(id) })
    return job
  }

  const search = useRemoteSearch(store, session, enqueue, state.connected === false || store.expired,
    () => update(id, { connected: false }))
  const hits = useRef(search.ids)
  hits.current = search.ids

  const focus = useRef<CustomFolderId | undefined>(undefined)
  focus.current = isCustom(session.view) ? session.view : undefined
  useEffect(() => {
    if (focus.current && box.skippedFolders?.includes(focus.current) &&
      !state.syncing && !state.error && state.connected) void sync(false, true)
  }, [id, session.view, state.syncing, state.connected])

  async function sync(more = false, silent = false) {
    if (syncing.current.has(id)) return
    syncing.current.add(id)
    update(id, { syncing: true, error: undefined })
    try {
      await enqueue(async current => {
        const limit = Math.min(maxLimit, (current.syncLimit ?? pageSize) + (more ? pageSize : 0))
        const folder = active.current === id ? focus.current : undefined
        const snapshot = await request<Snapshot>(current, 'sync', { limit, focus: folder }).catch(error => {
          // A folder renamed elsewhere can no longer be the priority folder.
          if (folder && error instanceof MailError && error.code === 'FOLDER_STALE')
            return request<Snapshot>(current, 'sync', { limit })
          throw error
        })
        const latest = get(id)
        let announced = false
        if (latest) {
          const next = mergeSnapshot(latest, snapshot, limit, active.current === id ? hits.current : undefined)
          edit(applyLabels(next, latest))
          const automated = await applyMailRules({ ...snapshot, previous: latest.messages }, () => get(id), edit, retireMessage)
          if (automated.problem && active.current === id) {
            notify(automated.problem)
            announced = true
          }
          const previous = cursors.current.get(id)
          if (snapshot.inboxCursor) cursors.current.set(id, snapshot.inboxCursor)
          else cursors.current.delete(id)
          if (active.current === id && snapshot.inboxCursor) {
            const incoming = incomingMail(previous, latest, snapshot).filter(m => !automated.moved.has(m.id))
            const text = arrivalText(latest.prefs, incoming)
            if (text) {
              if (latest.prefs.notifications === 'desktop' && document.hidden) {
                desktop.current?.close()
                desktop.current = showDesktop(text, id, snapshot.inboxCursor)
              }
              if (!desktop.current || !document.hidden) arrival(incoming.map(m => m.id))
              announced = true
            }
          }
        }
        update(id, { connected: true, error: undefined })
        if (!announced && !silent && active.current === id) notify(more ? '已载入更早的邮件' : '邮件已同步')
      })
    } catch (e) {
      update(id, { error: errorText(e) })
      if (!silent) report(e)
      else if (e instanceof MailError && e.code === 'DISCONNECTED') update(id, { connected: false })
    } finally {
      syncing.current.delete(id)
      update(id, { syncing: false })
    }
  }
  async function check() {
    if (document.hidden || active.current !== id || sendLock.current) return
    try {
      const status = await request<{ connected: boolean; email: string }>(box, 'status')
      const connected = status.connected && status.email === box.email.toLowerCase()
      if (active.current !== id || !get(id)) return
      update(id, { connected, error: undefined })
      if (connected) void sync(false, true)
    } catch (e) {
      update(id, { connected: runtime.hosted ? undefined : false, error: errorText(e) })
    }
  }
  useEffect(() => {
    void check()
    const timer = window.setInterval(check, 120_000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [id])

  // STATUS returns only UIDVALIDITY and UIDNEXT. No repeated full-folder
  // reads when idle, no second check while a mail operation is in flight.
  const mode = box.prefs.notifications ?? 'inbox'
  useEffect(() => {
    if (!state.connected || store.expired || mode === 'off') return
    const controller = new AbortController()
    let checking = false
    async function poll() {
      if (checking || !navigator.onLine || sendLock.current || queues.current.has(id) ||
          (document.hidden && (mode !== 'desktop' || !desktopAvailable()))) return
      const cursor = cursors.current.get(id)
      if (!cursor) return
      checking = true
      try {
        const status = await request<Pick<Snapshot, 'inboxCursor'>>(box, 'inbox-status', {}, controller.signal)
        if (!controller.signal.aborted && active.current === id && cursor === cursors.current.get(id) &&
            status.inboxCursor && cursor !== status.inboxCursor) void sync(false, true)
      } catch (error) {
        // The existing full refresh handles temporary connection errors.
        if (!controller.signal.aborted && error instanceof MailError && error.code === 'DISCONNECTED')
          update(id, { connected: false })
      } finally { checking = false }
    }
    const timer = window.setInterval(poll, 20_000)
    return () => {
      controller.abort()
      clearInterval(timer)
      desktop.current?.close()
      desktop.current = undefined
    }
  }, [id, mode, store.expired, state.connected])

  async function disconnect() {
    await enqueue(async current => {
      await store.settle()
      await request(current, 'disconnect')
      cursors.current.delete(id)
      if (!runtime.hosted) update(id, { connected: false, error: undefined })
    })
  }
  async function remove() {
    await disconnect()
    await store.remove(id)
    lastRead.current.delete(id)
  }
  async function flag(item: Message, key: 'starred' | 'unread', value: boolean, silent = false) {
    const local = item.localSent
    const apply = () => {
      const latest = get(id)
      if (latest) edit(patchMessage(latest, item.id, { [key]: value }))
    }
    if (local) return apply()
    try {
      await enqueue(async current => {
        await request(current, 'mutate', { id: item.id, patch: { [key]: value } })
        apply()
      })
    } catch (e) {
      if (silent) {
        if (e instanceof MailError && e.code === 'DISCONNECTED') update(id, { connected: false })
        throw e
      }
      report(e)
    }
  }
  // Both the reader and the list's attachment preview use IMAP PEEK. Only the
  // reader follows it with a Seen update, after readable text has arrived.
  async function loadContents(current: Mailbox, item: Message) {
    const cached = current.messages.find(m => m.id === item.id)
    if (!cached) throw new Error('这封邮件已变动，请同步后再试。')
    if (cached.loaded) return cached
    const message = decodeMessage(await request<Envelope>(current, 'read', { id: item.id }))
    const latest = get(id)
    const prior = latest?.messages.find(m => m.id === item.id)
    if (!latest || !prior) throw new Error('这封邮件已变动，请同步后再试。')
    const loaded = {
      ...prior, body: message.body, files: message.files, hasFiles: !!message.hasFiles || message.files.length > 0,
      html: message.html, hasRemoteImages: message.hasRemoteImages,
      bcc: prior.folder === 'sent' ? message.bcc ?? prior.bcc : undefined,
      partial: message.partial, cc: message.cc ?? prior.cc, loaded: true,
      references: message.references ?? prior.references, internetId: message.internetId ?? prior.internetId,
      replyTo: message.replyTo || prior.replyTo,
    }
    edit(patchMessage(latest, item.id, loaded))
    return loaded
  }
  async function fetchFiles(item: Message) {
    try {
      const loaded = await enqueue(current => loadContents(current, item))
      if (loaded.partial) throw new Error('邮件超过 30 MiB，请在原邮箱下载附件。')
      if (!loaded.files.length) throw new Error('这封邮件中没有可下载的附件。')
      return active.current === id
    } catch (e) {
      report(e)
      return false
    }
  }
  async function read(item: Message) {
    if (!box.remote || item.loaded !== false) return
    lastRead.current.set(id, item.id)
    update(id, { reading: item.id, readError: undefined })
    try {
      await enqueue(async current => {
        if (lastRead.current.get(id) !== item.id || active.current !== id) return
        const loaded = await loadContents(current, item)
        if (!loaded.unread || lastRead.current.get(id) !== item.id || active.current !== id) return
        try {
          await request(current, 'mutate', { id: item.id, patch: { unread: false } })
          const latest = get(id)
          if (latest) edit(patchMessage(latest, item.id, { unread: false }))
        } catch (e) { report(e) }
      })
    } catch (e) {
      if (lastRead.current.get(id) === item.id) update(id, { readError: errorText(e) })
      if (e instanceof MailError && e.code === 'DISCONNECTED') update(id, { connected: false })
    } finally {
      if (lastRead.current.get(id) === item.id) update(id, { reading: undefined })
    }
  }

  async function manageFolder(action: FolderAction, folder?: CustomFolderId, name?: string) {
    try {
      return await enqueue(async current => {
        await store.settle()
        const result = await request<FolderResult>(current, 'folders', { action, id: folder, name })
        // Never retire local metadata when the server's acknowledgement is incomplete.
        if (!Array.isArray(result?.folders) || (action !== 'delete' &&
            (!result.id || !result.folders.some(f => f.id === result.id))) ||
            (folder && result.folders.some(f => f.id === folder)))
          throw new MailError('未能确认文件夹操作结果，请同步后再检查。', 'FOLDER_UNKNOWN')
        const latest = get(id)
        if (!latest || active.current !== id) throw new Error('邮箱连接已变更。')
        const change = folder ? { from: folder, to: result.id } : undefined
        if (change) remapLabels(id, change)
        edit(changedFolders(latest, result, change))
        return result
      })
    } catch (error) {
      if (error instanceof MailError) {
        if (error.code === 'DISCONNECTED') update(id, { connected: false })
        if (error.code === 'FOLDER_STALE' || error.code === 'FOLDER_UNKNOWN') void sync(false, true)
      }
      throw error
    }
  }

  async function move(item: Message, to: Folder, previous?: Message['previousFolder']) {
    return enqueue(async current => {
      if (item.localSent) throw new Error('这封信的已发送副本尚未同步，请稍后重试。')
      const source = current.messages.find(m => m.id === item.id)
      if (!source || source.folder !== item.folder) throw new Error('这封邮件已变动，请同步后再试。')
      const result = await request<{ id: string | null }>(current, 'mutate', { id: item.id, patch: { folder: to } })
      const latest = get(id)!
      const next = moveTo(latest, source, to)
      if (result.id !== item.id) retireMessage(id, item.id)
      if (result.id) {
        const newId = result.id
        const updated = patchMessage(next, item.id, { id: newId, searchOnly: undefined,
          ...(previous ? { previousFolder: previous } : {}) })
        if (updated.drafts.some(d => d.originalId === item.id))
          updated.drafts = updated.drafts.map(d => d.originalId === item.id ? { ...d, originalId: newId } : d)
        if (updated.prefs.reminders?.some(r => r.messageId === item.id)) {
          updated.prefs = { ...updated.prefs, reminders: updated.prefs.reminders.map(r =>
            r.messageId === item.id ? { ...r, messageId: newId } : r) }
        }
        edit(updated)
      } else {
        edit(withoutMessage(next, item.id))
        void sync(false, true)
      }
      return result.id
    })
  }

  function purge(item: Message) {
    return enqueue(async current => {
      try {
        await purgeFromTrash(current, item.id)
      } catch (error) {
        if (error instanceof MailError && (error.code === 'DELETE_UNKNOWN' || error.code === 'UNAVAILABLE')) {
          void sync(false, true)
          throw new MailError('删除结果未确认，请同步回收站后查看。', 'DELETE_UNKNOWN')
        }
        throw error
      }
      const latest = get(id)
      if (!latest) return
      if (lastRead.current.get(id) === item.id) lastRead.current.delete(id)
      retireMessage(id, item.id)
      const next = withoutMessage(latest, item.id)
      if (next.prefs.reminders) next.prefs = { ...next.prefs, reminders: next.prefs.reminders.filter(r => r.messageId !== item.id) }
      edit(next)
    })
  }

  function discard(draft: Draft) {
    return enqueue(current => store.commit({
      ...current, drafts: current.drafts.filter(d => d.id !== draft.id),
    }))
  }

  async function send(draft: Draft): Promise<Delivery>
  async function send(draft: Draft, schedule: Schedule): Promise<Job>
  async function send(draft: Draft, schedule?: Schedule): Promise<Delivery | Job> {
    if (sendLock.current) throw new Error('邮件正在发送中。')
    sendLock.current = true
    setSending(true)
    try {
      return await enqueue(async current => {
        if (schedule) {
          await store.settle()
          const job = await request<Job>(current, 'outbox/queue', { draft: await encodeDraft(draft), ...schedule })
          const latest = get(id)
          if (latest) edit({ ...latest, drafts: latest.drafts.filter(d => d.id !== draft.id || d.date !== draft.date) })
          return job
        }
        const result = await request<Delivery>(current, 'send', { draft: await encodeDraft(draft) })
        // SMTP acceptance is final. A subsequent local storage error may be
        // retried as a local save, never as a second submission.
        edit(recordDelivery(get(id)!, draft, result))
        return result
      })
    } catch (e) {
      if (e instanceof MailError && e.code === 'DISCONNECTED') update(id, { connected: false })
      throw e
    } finally {
      setSending(false)
      sendLock.current = false
    }
  }
  const applyExistingRule: ApplyExistingRule = (ruleId, ids, progress) => enqueue(current =>
    applyMailRules({ messages: current.messages }, () => get(id), edit, retireMessage, ruleId, ids, undefined, progress))
  return { ...state, applyExistingRule, search, manageFolder, sync, disconnect, remove, flag, read, fetchFiles, move, purge, discard, send, sending, report }
}
