import { t as tr } from '../locales/i18n.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Draft, Mailbox } from '../domain/model'
import type { DraftProgress } from '../features/composer/ComposeHeader'
import type { Session } from '../domain/mail'
import type { useMailbox } from './useMailbox'
import { MailError, request } from '../services/remote'
import {
  acknowledgeDraft, draftPayload, draftRows, incompleteAddresses, readDraft, reconcileDrafts, stageDraft,
  type DraftPage, type IncomingDraft,
} from '../services/imapDrafts'

type Queue = <T>(run: (current: Mailbox) => Promise<T>) => Promise<T>
type Listing = { account: string; connection: Mailbox['remote']; page?: DraftPage; error?: boolean }
const enabled = (box: Mailbox) => !!box.remote && box.prefs.syncDrafts !== false
const local = (box: Mailbox, item: Draft) => box.drafts.find(d => d.id === item.id) ?? item

export function useImapDrafts(store: ReturnType<typeof useMailbox>, session: Session, enqueue: Queue,
  connected: boolean, notify: (text: string) => void) {
  const { box, edit, get } = store
  const { id, remote } = box
  const [listing, setListing] = useState<Listing>()
  const [refresh, setRefresh] = useState(0)
  const [opening, setOpening] = useState<string>()
  const [uploading, setUploading] = useState<Draft>()
  const failures = useRef(new WeakMap<Draft, string>())
  // A queued revision may also be visible in another window's vault.
  // Only the editor that staged this exact revision may auto-append it.
  const pending = useRef(new WeakMap<Draft, Mailbox['remote']>())
  const staged = (d: Draft) => !!remote && pending.current.get(d) === remote
  const active = useRef(id)
  const editing = useRef(session.writing?.id)
  active.current = id
  editing.current = session.writing?.id
  const showing = session.view === 'drafts'
  const on = enabled(box)
  const live = on && connected
  const info = on && listing?.account === id && listing.connection === remote ? listing : undefined
  const page = info?.page
  const writable = on && !page?.readOnly && page?.supported !== false
  const list = useMemo(() => draftRows(box.drafts, page), [box.drafts, page])
  const reload = () => setRefresh(n => n + 1)

  useEffect(() => {
    setOpening(undefined)
    setListing(undefined)
    if (!on) box.drafts.forEach(d => pending.current.delete(d))
  }, [id, on, remote])

  useEffect(() => {
    if (!live || (!showing && !box.lastSync)) return
    let cancelled = false
    void enqueue(async current => {
      if (cancelled || !enabled(current) || current.remote !== remote) return
      const page = await request<DraftPage>(current, 'drafts/list', {})
      const latest = get(id)
      if (cancelled || !latest || !enabled(latest) || latest.remote !== remote) return
      setListing({ account: id, connection: remote, page })
      const drafts = reconcileDrafts(latest.drafts, page, editing.current)
      if (drafts.length !== latest.drafts.length || drafts.some((d, i) => latest.drafts[i] !== d))
        edit({ ...latest, drafts })
    }).catch(() => {
      if (!cancelled) setListing(old => ({ account: id, connection: remote, page: old?.account === id && old.connection === remote ? old.page : undefined, error: true }))
    })
    return () => { cancelled = true }
  }, [id, remote, live, showing, box.lastSync, refresh])

  function forget(remoteId: string) {
    setListing(old => old?.account === id && old.page
      ? { ...old, page: { ...old.page, drafts: old.page.drafts.filter(d => d.remoteId !== remoteId) } }
      : old)
  }

  function protect(item: Draft, error: unknown) {
    if (!(error instanceof MailError && ['DRAFT_STALE', 'DRAFT_UNKNOWN'].includes(error.code))) return false
    const latest = get(id)
    if (latest && !item.envelopeOnly) {
      const d = local(latest, item)
      if (d.imap && d.imap.remoteId === item.imap?.remoteId) {
        const copy: Draft = { ...d, imap: { state: error.code === 'DRAFT_STALE' ? 'conflict' : 'uncertain' } }
        edit({ ...latest, drafts: [copy, ...latest.drafts.filter(x => x.id !== item.id)] })
      }
    }
    if (active.current === id) reload()
    return true
  }

  // Queue only edited drafts. Opening a mailbox must not upload old,
  // untouched letters or retry an APPEND whose outcome is unknown.
  useEffect(() => {
    if (!live || !writable || store.state !== 'saved' || uploading) return
    const target = box.drafts.find(d => d.imap?.state === 'queued' && staged(d))
    if (!target) return
    const timer = window.setTimeout(() => {
      void enqueue(async current => {
        if (!enabled(current) || current.remote !== remote || !current.drafts.includes(target) || !pending.current.delete(target)) return
        setUploading(target)
        const previous = target.imap?.remoteId
        try {
          const draft = await draftPayload(target)
          const ready = get(id)
          if (!ready || ready.remote !== remote || !enabled(ready) || !ready.drafts.includes(target)) return
          const result = await request<{ remoteId: string; scope: string }>(current, 'drafts/save', { draft, remoteId: previous })
          if (!result?.remoteId || !result.scope) throw new MailError(tr("无法确认原邮箱中的草稿状态。"), 'DRAFT_UNKNOWN')
          if (previous) forget(previous)
          const latest = get(id)
          if (!latest) return
          const drafts = latest.drafts.map(d => {
            const next = acknowledgeDraft(d, target, result.remoteId, result.scope)
            if (next !== d && staged(d)) pending.current.set(next, remote)
            return next
          })
          if (drafts.some((d, i) => d !== latest.drafts[i])) edit({ ...latest, drafts })
        } catch (error) {
          if (protect(target, error) || active.current !== id) return
          failures.current.set(target, error instanceof Error ? error.message : tr("草稿同步失败。"))
          if (error instanceof MailError && error.code === 'DRAFT_UNSUPPORTED')
            setListing({ account: id, connection: remote, page: { supported: false, drafts: [] } })
        } finally {
          setUploading(undefined)
        }
      }).catch(() => {})
    }, target.id === editing.current ? 1200 : 80)
    return () => window.clearTimeout(timer)
  }, [id, remote, live, writable, box.drafts, session.writing?.id, store.state, uploading])

  async function open(item: Draft) {
    const remoteId = item.imap?.remoteId
    if (!item.envelopeOnly || !remoteId) return item
    setOpening(item.id)
    try {
      return await enqueue(async current => {
        const { draft } = await request<{ draft: IncomingDraft }>(current, 'drafts/read', { remoteId })
        if (draft.remoteId !== remoteId) throw new MailError(tr("草稿已变化，请重新打开。"), 'DRAFT_STALE')
        if (page?.readOnly && active.current === id) notify(tr("原邮箱草稿只读，编辑后将保存为 Aeris 副本"))
        return readDraft(item.id, draft, page)
      })
    } catch (error) {
      protect(item, error)
      throw error
    } finally {
      if (active.current === id) setOpening(old => old === item.id ? undefined : old)
    }
  }

  function linked(current: Mailbox, draft: Draft) {
    return writable && enabled(current) && !!local(current, draft).imap?.remoteId
  }
  async function check(current: Mailbox, draft: Draft) {
    const d = local(current, draft)
    if (!linked(current, d)) return
    try {
      const result = await request<{ current: boolean }>(current, 'drafts/check', { remoteId: d.imap!.remoteId })
      if (result?.current !== true) throw new MailError(tr("请同步草稿箱后重新确认发送。"), 'DRAFT_STALE')
    } catch (error) {
      protect(d, error)
      throw error
    }
  }
  async function erase(current: Mailbox, draft: Draft, delivered = false) {
    const d = local(current, draft)
    const remoteId = d.imap?.remoteId
    if (!remoteId || !linked(current, d)) return
    try {
      const result = await request<{ deleted: boolean }>(current, 'drafts/delete', { remoteId })
      if (result?.deleted !== true) throw new MailError(tr("请核对原邮箱中的草稿。"), 'DRAFT_UNKNOWN')
      forget(remoteId)
    } catch (error) {
      if (delivered) {
        if (active.current === id) reload()
        return tr("原邮箱里的草稿未确认清除，请核对草稿箱")
      }
      protect(d, error)
      throw error
    }
  }

  function stage(current: Mailbox, draft: Draft) {
    const next = stageDraft(current, draft, writable)
    if (next.imap?.state === 'queued' && !incompleteAddresses(next)) pending.current.set(next, remote)
    return next
  }

  function retry(item: Draft) {
    const d = local(box, item)
    if (!live || !writable || !d.imap || d.imap.state === 'synced' || incompleteAddresses(d) ||
        staged(d) || uploading === d || store.state !== 'saved') return
    const isCopy = d.imap.state !== 'queued'
    return {
      label: isCopy ? tr("同步副本") : tr("重试同步"),
      hint: failures.current.get(d) || (isCopy ? tr("以独立副本存入原邮箱，保留已有版本") : tr("将这封草稿同步到原邮箱")),
      run() {
        const latest = get(id)
        if (!latest?.drafts.includes(d) || !enabled(latest)) return
        const next: Draft = { ...d, imap: isCopy ? { state: 'queued' } : d.imap }
        pending.current.set(next, remote)
        edit({ ...latest, drafts: latest.drafts.map(row => row === d ? next : row) })
      },
    }
  }

  function status(item: Draft): DraftProgress {
    const d = local(box, item)
    if (!box.drafts.includes(d) && !d.imap) return 'empty'
    if (!writable) return 'saved'
    switch (d.imap?.state) {
      case 'synced': return 'synced'
      case 'queued':
        if (incompleteAddresses(d)) return 'address'
        if (failures.current.has(d)) return 'failed'
        if (!live) return 'offline'
        return uploading === d ? 'syncing' : 'queued'
      case 'conflict': return 'conflict'
      case 'uncertain': return 'uncertain'
      default: return 'saved'
    }
  }
  return {
    list, open, opening, check, erase, status, reload,
    stage, retry,
    linked: (draft: Draft) => linked(box, draft), truncated: !!page?.truncated,
    readOnly: !!page?.readOnly, loading: live && !info, error: live && info?.error,
  }
}
