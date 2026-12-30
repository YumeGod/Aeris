import { useEffect, type RefObject } from 'react'
import type { Session } from '../domain/mail'
import type { Draft, Message } from '../domain/model'
import { keyboardStrips, filterStrip } from '../glass/surfaces/mailbox'
import { focusResult } from '../motion/transitions'
import type { Notice } from './useMailboxAlerts'
import type { useMailboxSearch } from './useMailboxSearch'

interface KeyOptions {
  blocked: boolean
  session: Session
  message?: Message
  rows: (Message | Draft)[]
  list: RefObject<HTMLDivElement | null>
  searchActions: Pick<ReturnType<typeof useMailboxSearch>, 'search' | 'exitSearch' | 'find'>
  notice?: Notice
  undo: () => void
  handleJob: (job: NonNullable<Notice['job']>) => void
  back: () => void
  open: (item: Message | Draft) => void
  step: (delta: number) => void
  startDraft: (mode: Draft['mode']) => void
  star: () => void
}

export function useMailboxKeys({
  blocked, session, message, rows, list, searchActions, notice, undo, handleJob, back, open, step, startDraft, star,
}: KeyOptions) {
  const { searching, writing } = session
  const { search, exitSearch, find } = searchActions
  const spread = !!(writing || message)
  useEffect(() => {
    // A held Escape belongs to the topmost layer that handled the first
    // press. It must not also close the draft or reader underneath.
    const ignoreRepeat = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !event.repeat || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', ignoreRepeat, true)
    return () => window.removeEventListener('keydown', ignoreRepeat, true)
  }, [])
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        blocked ||
        document.querySelector('dialog[open], .pop-select:not([inert])') ||
        e.defaultPrevented
      )
        return
      const field = (e.target as HTMLElement)?.closest('input,textarea,[contenteditable]')
      if (e.key === 'Escape') {
        if (searching && e.target === search.current) exitSearch()
        else if (spread) back()
        else if (searching) exitSearch()
        return
      }
      if ((e.key === '/' && !field) || ((e.metaKey || e.ctrlKey) && e.key === 'k')) {
        if (!writing) {
          e.preventDefault()
          find()
        }
        return
      }
      if (!field && (notice?.undo || notice?.job) && !e.shiftKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (notice.job) void handleJob(notice.job)
        else undo()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey || field) return
      const target = e.target as HTMLElement
      const strip = target.closest(keyboardStrips)
      if (strip && e.key.startsWith('Arrow')) {
        const items = [...strip.querySelectorAll<HTMLButtonElement>('button:enabled')].filter(
          (b) => b.offsetWidth && !b.closest('[inert]') && getComputedStyle(b).visibility === 'visible',
        )
        const cursor = items.indexOf(target as HTMLButtonElement)
        const delta = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
        items[(cursor + delta + items.length) % items.length]?.focus()
        e.preventDefault()
        return
      }
      const scope = target.closest(filterStrip)
      if (scope && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        const items = [...scope.querySelectorAll('button')]
        const i = items.indexOf(target as HTMLButtonElement)
        const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1
        e.preventDefault()
        items[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (i + delta + items.length) % items.length
        ]?.focus()
        return
      }
      if (writing) return
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (target.closest('.heading, .bottom, .notice, .empty, .header')) return
        const article = target.closest('article')
        if (article && article.scrollHeight > article.clientHeight) return
        e.preventDefault()
        const n = e.key === 'ArrowDown' ? 1 : -1
        if (target.closest('.row')) {
          const active = rows.findIndex(
            (m) => m.id === (e.target as HTMLElement).closest<HTMLElement>('[data-record]')?.dataset.record,
          )
          const next = active + n
          if (spread && target.matches('.open-message') && rows[next]) open(rows[next])
          focusResult(list.current, next)
        } else {
          step(n)
        }
      } else if (e.key === 'c') startDraft('new')
      else if (message && e.key.toLowerCase() === 'r') startDraft(e.shiftKey ? 'replyAll' : 'reply')
      else if (message && e.key === 's') star()
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
}
