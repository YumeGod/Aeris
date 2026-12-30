import { useLayoutEffect, useRef, type RefObject } from 'react'
import { changeQuery, type Session } from '../domain/mail'
import type { Draft, Folder, Message } from '../domain/model'
import type { MailFilter } from '../features/mailbox/useMailboxView'
import { focusResult } from '../motion/transitions'
import { compact } from './useMailboxLayout'

interface SearchOptions {
  id: string
  session: Session
  message?: Message
  spread: boolean
  narrow: boolean
  root: RefObject<HTMLElement | null>
  list: RefObject<HTMLDivElement | null>
  rows: (Message | Draft)[]
  setSuggestion: (n: number) => void
  navigate: (changes: Partial<Session>) => void
  open: (item: Message | Draft) => void
}

export function useMailboxSearch({
  id, session, message, spread, narrow, root, list, rows, setSuggestion, navigate, open,
}: SearchOptions) {
  const { searching, query } = session
  const single = narrow && spread
  const search = useRef<HTMLInputElement>(null)
  const focusSearch = useRef(false)

  function chooseScope(next: Folder | 'all') {
    // Changing scope, like changing a keyword, only updates the results.
    // Keep the reader in place until the user opens another result.
    navigate({ searchScope: next })
    if (!query.trim()) search.current?.focus({ preventScroll: true })
  }
  function filter(scope: MailFilter) {
    navigate({
      unread: scope === 'unread',
      withFiles: scope === 'files',
      selected: undefined,
      writing: undefined,
    })
  }
  function changeSearch(value: string) {
    navigate(changeQuery(session, message, value))
  }
  function clearSearch() {
    changeSearch('')
    search.current?.focus({ preventScroll: true })
  }
  function exitSearch() {
    search.current?.blur()
    navigate({ ...changeQuery(session, message, ''), searching: false })
    requestAnimationFrame(() => {
      const icon = root.current?.querySelector<HTMLButtonElement>('.heading .search-icon')
      if (icon?.offsetWidth) icon.focus({ preventScroll: true })
    })
  }
  function find() {
    if (searching && !single) {
      search.current?.focus({ preventScroll: true })
      search.current?.select()
      return
    }
    focusSearch.current = true
    navigate({ searching: true, ...(compact.matches ? { writing: undefined, selected: undefined } : {}) })
  }
  useLayoutEffect(() => {
    if (!focusSearch.current || !searching) return
    focusSearch.current = false
    search.current?.focus({ preventScroll: true })
    search.current?.select()
  }, [searching, spread, id])
  function suggest(cursor: number) {
    setSuggestion(cursor)
    if (cursor >= 0) list.current?.querySelector('#result-' + cursor)?.scrollIntoView({ block: 'nearest' })
  }
  function openResult(item: Message | Draft) {
    // Enter leaves focus on the chosen result or the single-column reader.
    open(item)
    if ('mode' in item) return
    if (!narrow) focusResult(list.current, rows.indexOf(item))
    else requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.front .back')?.focus({ preventScroll: true }))
  }

  return { search, chooseScope, filter, changeSearch, clearSearch, exitSearch, find, suggest, openResult }
}
