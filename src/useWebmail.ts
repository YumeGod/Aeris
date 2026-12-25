import { useEffect, useRef, useState } from 'react'
import { moveTo, patchMessage, withoutMessage } from './mail'
import type { Draft, Folder, Mailbox, Message } from './model'
import {
  decodeMessage, encodeDraft, MailError, maxLimit, mergeSnapshot, pageSize, recordDelivery,
  purgeFromTrash, request, type Delivery, type Envelope, type Snapshot,
} from './remote'
import { applyLabels, retireMessage, runtime } from './persistence'
import type { useMailbox } from './useMailbox'

type State = {
  connected?: boolean
  syncing?: boolean
  error?: string
  reading?: string
  readError?: string
}
export const errorText = (error: unknown) => error instanceof Error ? error.message : '连接失败，请稍后重试。'

export function useWebmail(store: ReturnType<typeof useMailbox>, notify: (text: string) => void) {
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

  async function sync(more = false, silent = false) {
    if (syncing.current.has(id)) return
    syncing.current.add(id)
    update(id, { syncing: true, error: undefined })
    try {
      await enqueue(async current => {
        const limit = Math.min(maxLimit, (current.syncLimit ?? pageSize) + (more ? pageSize : 0))
        const snapshot = await request<Snapshot>(current, 'sync', { limit })
        const latest = get(id)
        if (latest) edit(applyLabels(mergeSnapshot(latest, snapshot, limit)))
        update(id, { connected: true, error: undefined })
        if (!silent && active.current === id) notify(more ? '已载入更早的邮件' : '邮件已同步')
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

  async function disconnect() {
    await enqueue(async current => {
      await store.settle()
      await request(current, 'disconnect')
      if (!runtime.hosted) update(id, { connected: false, error: undefined })
    })
  }
  async function remove() {
    await disconnect()
    await store.remove(id)
    lastRead.current.delete(id)
  }
  async function flag(item: Message, key: 'starred' | 'unread', value: boolean) {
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
    } catch (e) { report(e) }
  }
  // Both the reader and the list's attachment preview use IMAP PEEK. Only the
  // reader follows it with a Seen update, after the complete body has arrived.
  async function loadContents(current: Mailbox, item: Message) {
    const cached = current.messages.find(m => m.id === item.id)
    if (!cached) throw new Error('这封邮件已变动，请同步后再试。')
    if (cached.loaded) return cached
    const message = decodeMessage(await request<Envelope>(current, 'read', { id: item.id }))
    const latest = get(id)
    const prior = latest?.messages.find(m => m.id === item.id)
    if (!latest || !prior) throw new Error('这封邮件已变动，请同步后再试。')
    const loaded = {
      ...prior, body: message.body, files: message.files, hasFiles: message.files.length > 0, loaded: true,
      replyTo: message.replyTo || prior.replyTo,
    }
    edit(patchMessage(latest, item.id, loaded))
    return loaded
  }
  async function fetchFiles(item: Message) {
    try {
      const loaded = await enqueue(current => loadContents(current, item))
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
        const updated = patchMessage(next, item.id, { id: newId, ...(previous ? { previousFolder: previous } : {}) })
        if (updated.drafts.some(d => d.originalId === item.id))
          updated.drafts = updated.drafts.map(d => d.originalId === item.id ? { ...d, originalId: newId } : d)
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
      edit(withoutMessage(latest, item.id))
    })
  }

  function discard(draft: Draft) {
    return enqueue(current => store.commit({
      ...current, drafts: current.drafts.filter(d => d.id !== draft.id),
    }))
  }

  async function send(draft: Draft): Promise<Delivery> {
    if (sendLock.current) throw new Error('邮件正在发送中。')
    sendLock.current = true
    setSending(true)
    try {
      return await enqueue(async current => {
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
  return { ...state, sync, disconnect, remove, flag, read, fetchFiles, move, purge, discard, send, sending, report }
}
