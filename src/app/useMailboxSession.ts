import { useRef, useState } from 'react'
import type { Menu } from '../components/Controls'
import { start, type Session } from '../domain/mail'
import type { Notice } from './useMailboxAlerts'

// Each mailbox keeps its own selection, search and draft. Transient controls
// belong to the active view and are reset when switching accounts.
export function useMailboxSession(
  id: string,
  select: (account: string) => void,
  notice: Notice | undefined,
  setNotice: (value?: Notice) => void,
) {
  const [sessions, setSessions] = useState<Record<string, Session>>({})
  const session = sessions[id] ?? start
  const [menu, setMenu] = useState<Menu>()
  // Late draft loads must not reopen a pane after the user has moved on.
  const draftTicket = useRef(0)
  const activeId = useRef(id)
  activeId.current = id
  const [sendError, setSendError] = useState<string>()
  const [suggestion, setSuggestion] = useState(-1)
  const [showReply, setShowReply] = useState(false)
  const returnIndex = useRef<number | 'compose' | undefined>(undefined)

  function forgetSession(account: string) {
    setSessions(old => {
      const next = { ...old }
      delete next[account]
      return next
    })
    if (account === id) setSendError(undefined)
  }
  function transition(changes: Partial<Session>) {
    draftTicket.current++
    if ('writing' in changes) setSendError(undefined)
    if (notice?.resumeId) setNotice(undefined)
    setMenu(undefined)
    setSuggestion(-1)
    setShowReply(false)
    patchSession(changes)
  }
  function patchSession(changes: Partial<Session>) {
    setSessions((old) => ({ ...old, [id]: { ...session, ...changes } }))
  }
  function toggle(type: Menu['type'], anchor: HTMLElement) {
    setMenu(menu?.type === type ? undefined : { type, anchor })
  }
  function choose(next: string) {
    if (next === id) {
      setMenu(undefined)
      return
    }
    setNotice(undefined)
    setSuggestion(-1)
    setMenu(undefined)
    setShowReply(false)
    setSendError(undefined)
    draftTicket.current++
    select(next)
  }

  return {
    session, transition, patchSession, choose, forgetSession, activeId, draftTicket, returnIndex,
    menu, setMenu, toggle, suggestion, setSuggestion, showReply, setShowReply, sendError, setSendError,
  }
}
