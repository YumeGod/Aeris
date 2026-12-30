import { t as tr } from '../../locales/i18n.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { scopeFor, type Session } from '../../domain/mail'
import type { Mailbox } from '../../domain/model'
import { MailError, mergeSearch, request, type SearchPage } from '../../services/remote'
import { applyLabels } from '../../services/persistence'
import type { useMailbox } from '../../app/useMailbox'

interface Results {
  key: string
  ids: ReadonlySet<string>
  busy: boolean
  cursor?: SearchPage['cursor']
  error?: string
  invalid?: boolean
}

type Enqueue = (run: (current: Mailbox) => Promise<void>) => Promise<void>

export function useRemoteSearch(store: ReturnType<typeof useMailbox>, session: Session, enqueue: Enqueue,
  offline: boolean, disconnected: () => void) {
  const { box, get, replace } = store
  const { id } = box
  const query = session.query.trim()
  const scope = scopeFor(session)
  const trash = scope === 'trash'
  const active = !!(query && box.remote && session.view !== 'drafts')
  const key = active ? JSON.stringify([id, box.email, query, scope]) : ''
  const [results, setResults] = useState<Results>()
  const job = useRef<AbortController | null>(null)
  const current = key && results?.key === key ? results : undefined

  async function load(previous?: Results) {
    if (job.current) return
    const controller = new AbortController()
    const { signal } = controller
    job.current = controller
    const pending = { key, ids: previous?.ids ?? new Set<string>(), cursor: previous?.cursor, busy: true }
    setResults(pending)
    try {
      await enqueue(async account => {
        if (signal.aborted) return
        const page = await request<SearchPage>(account, 'search', { query, trash, scope, cursor: pending.cursor }, signal)
        const latest = get(id)
        if (signal.aborted || !latest || account.email !== latest.email) return
        const next = mergeSearch(latest, page)
        if (next !== latest) replace(applyLabels(next, latest))
        const ids = new Set(pending.ids)
        for (const item of page.messages) ids.add(item.id)
        setResults({ key, ids, cursor: page.cursor, busy: false })
      })
    } catch (e) {
      if (signal.aborted) return
      if (e instanceof MailError && e.code === 'DISCONNECTED') return disconnected()
      const invalid = e instanceof MailError && e.code === 'SEARCH_QUERY'
      setResults({ ...pending, busy: false, invalid, error: invalid ? e.message :
        pending.cursor ? tr("未能载入更多结果") : tr("服务器搜索暂不可用，仅显示已同步的结果") })
    } finally {
      if (job.current === controller) job.current = null
    }
  }

  // Only keep old hits needed by an open reader when changing the search.
  // Neither the sync limit nor the account's unread counters should grow.
  useLayoutEffect(() => {
    const latest = get(id)
    if (!latest) return
    const messages = latest.messages.filter(m => !m.searchOnly || m.id === session.selected)
    if (messages.length !== latest.messages.length) replace({ ...latest, messages })
  }, [id, key, active ? undefined : session.selected])

  useLayoutEffect(() => {
    setResults(undefined)
    if (!active || offline) return
    const timer = window.setTimeout(() => void load(), 350)
    return () => {
      clearTimeout(timer)
      job.current?.abort()
      job.current = null
    }
  }, [key, offline])

  return {
    active, ids: current?.ids, busy: active && !offline && (current?.busy ?? true), more: !!current?.cursor,
    error: active && offline ? tr("邮箱已断开，仅搜索已同步的邮件") : current?.error,
    invalid: current?.invalid, offline, loadMore: () => void load(current),
  }
}
