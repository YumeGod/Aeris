import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject, type TouchEvent } from 'react'
import type { Session } from '../domain/mail'
import type { Preferences } from '../domain/model'
import type { MailboxView } from '../features/mailbox/useMailboxView'
import { createGlass } from '../glass/renderer/glass'
import { revealRow } from '../motion/listLayout'
import {
  focusResult, restoreListPosition, saveListPosition, useListLayout, useListMotion, useReversal, useRowCount,
  type ListPosition, type useListMode,
} from '../motion/transitions'

export const compact = matchMedia('(max-width:685px)')
function observeCompact(update: () => void) {
  compact.addEventListener('change', update)
  return () => compact.removeEventListener('change', update)
}
const isCompact = () => compact.matches

export function useCompact() {
  return useSyncExternalStore(observeCompact, isCompact)
}

type Host = RefObject<HTMLElement | null>
export type ReturnIndex = RefObject<number | 'compose' | undefined>

export function useKeyboardViewport(root: Host, writing: Session['writing'], searchOnPhone: boolean) {
  // Safari may pan the visual viewport without changing the layout height
  // while a software keyboard is open. Preserve the mounted editor and caret.
  useLayoutEffect(() => {
    const screen = window.visualViewport,
      el = root.current!
    if (!screen || !(writing || searchOnPhone)) return
    const fit = () => {
      if (screen.scale !== 1) return
      el.style.height = Math.round(screen.height) + 'px'
      el.style.top = Math.round(screen.offsetTop) + 'px'
    }
    fit()
    screen.addEventListener('resize', fit)
    screen.addEventListener('scroll', fit)
    return () => {
      screen.removeEventListener('resize', fit)
      screen.removeEventListener('scroll', fit)
      el.style.removeProperty('height')
      el.style.removeProperty('top')
    }
  }, [writing?.id, searchOnPhone])
}

interface LayoutOptions {
  root: Host
  pane: Host
  list: RefObject<HTMLDivElement | null>
  mode: ReturnType<typeof useListMode>
  model: MailboxView
  returnIndex: ReturnIndex
  id: string
  session: Session
  spread: boolean
  single: boolean
  prefs: Preferences
  night: boolean
  opaque: boolean
  moving: boolean
  discarding: boolean
}

// Measure and restore the list before the pane transition and final glass sync.
// These layout effects must run in one commit, in this order.
export function useMailboxLayout({
  root, pane, list, mode, model, returnIndex, id, session, spread, single, prefs, night, opaque, moving, discarding,
}: LayoutOptions) {
  const { split, pending: pendingLayout } = mode
  const { current, listKey, rowIds, searchScope } = model
  const { view, query, unread, withFiles, writing } = session
  const glass = useRef<ReturnType<typeof createGlass> | null>(null)
  const positions = useRef(new Map<string, ListPosition>())
  const location = (split ? 'split/' : 'list/') + listKey

  // A horizontal phone dock has different geometry from the desktop rail.
  // Don't interpolate its padding through the desktop buttons on rotation.
  useLayoutEffect(() => {
    const host = root.current!
    const wide = matchMedia('(min-width:940px)')
    let frame = 0
    function realign() {
      cancelAnimationFrame(frame)
      host.dataset.realign = ''
      frame = requestAnimationFrame(() => {
        glass.current?.refresh()
        frame = requestAnimationFrame(() => { delete host.dataset.realign })
      })
    }
    compact.addEventListener('change', realign)
    wide.addEventListener('change', realign)
    return () => {
      cancelAnimationFrame(frame)
      compact.removeEventListener('change', realign)
      wide.removeEventListener('change', realign)
    }
  }, [])
  useLayoutEffect(() => {
    const gl = (glass.current = createGlass(root.current!, opaque))
    return () => gl.destroy()
  }, [opaque])
  useRowCount(list, split, prefs.density === 'compact', () => glass.current?.refresh())
  useLayoutEffect(() => {
    const el = list.current!
    const anchor = () =>
      positions.current.get(location) ?? (split ? positions.current.get('list/' + listKey) : undefined)
    restoreListPosition(el, anchor())
    const restore = () =>
      requestAnimationFrame(() => {
        restoreListPosition(el, anchor())
      })
    compact.addEventListener('change', restore)
    return () => compact.removeEventListener('change', restore)
  }, [location, split, prefs.density])
  useLayoutEffect(() => {
    const el = list.current!
    const row = el.querySelector<HTMLElement>('.row[aria-current=true]')
    if (!row) return
    const reveal = () => {
      if (!el.clientHeight || compact.matches) return
      revealRow(el, row)
    }
    reveal()
    const onResize = () => requestAnimationFrame(reveal)
    compact.addEventListener('change', onResize)
    return () => compact.removeEventListener('change', onResize)
  }, [current, id, prefs.density, location])
  // Restore keyboard focus and scroll before measuring the returning rows.
  useLayoutEffect(() => {
    if (split !== spread || moving || discarding) return
    const target = returnIndex.current
    returnIndex.current = undefined
    if (target === undefined || (spread && view !== 'drafts')) return
    if (target === 'compose') {
      root.current?.querySelector<HTMLElement>('.dock .compose')?.focus({ preventScroll: true })
      return
    }
    const el = list.current!
    if (el.querySelector('.open-message')) return focusResult(el, target)
    const actions = root.current!.querySelectorAll<HTMLElement>(
      '.scope [aria-pressed=true], .filter-icon, .current-folder, .heading .find input',
    )
    const visible = [...actions].filter((e) => e.offsetWidth && getComputedStyle(e).visibility === 'visible')
    const action =
      visible.find((e) => e.matches(query.trim() ? '.find input' : '.scope button, .filter-icon')) ?? visible[0]
    action?.focus({ preventScroll: true })
  }, [split, spread, id, moving, discarding])
  useListMotion(
    list,
    id + '/' + view,
    unread + '/' + withFiles + '/' + searchScope + '/' + query,
    rowIds,
    prefs.density + '/' + split,
  )
  useListLayout(list, split, listKey, pendingLayout)
  useReversal(pane, split && spread, 'transform')
  useLayoutEffect(() => {
    glass.current?.sync(prefs, night, id, !!writing)
  })

  function rememberScroll(el: HTMLDivElement) {
    if (el.clientHeight && !single) saveListPosition(positions.current, location, el)
  }
  return { glass, rememberScroll }
}

export function useSwipeBack(root: Host, glass: ReturnType<typeof useMailboxLayout>['glass'],
  enabled: boolean, back: () => void) {
  const touch = useRef<{ x: number; y: number } | null>(null)
  const cancelSwipe = () => {
    touch.current = null
    const el = root.current!
    el.removeAttribute('data-swiping')
    el.style.removeProperty('--drag')
    el.style.removeProperty('--drag-alpha')
  }

  function onTouchMove(e: TouchEvent<HTMLElement>) {
    const start = touch.current
    if (!start) return
    const { clientX, clientY } = e.touches[0]
    const dx = clientX - start.x,
      dy = Math.abs(clientY - start.y)
    if (e.touches.length > 1 || dy > Math.max(11, dx * 0.72) || dx < -5) {
      cancelSwipe()
      return
    }
    if (dx < 6) return
    const el = e.currentTarget
    const offset = 86 * (1 - Math.exp(-dx / 130))
    el.dataset.swiping = 'true'
    el.style.setProperty('--drag', offset + 'px')
    el.style.setProperty('--drag-alpha', String(1 - offset / 230))
    glass.current?.refresh()
  }
  function onTouchStart(e: TouchEvent<HTMLElement>) {
    const p = e.touches[0]
    touch.current =
      compact.matches &&
      enabled &&
      e.touches.length === 1 &&
      p.clientX < 56 &&
      !(e.target as Element).closest('textarea,input,button,[contenteditable]') &&
      !document.querySelector('dialog[open]')
        ? { x: p.clientX, y: p.clientY }
        : null
  }
  function onTouchEnd(e: TouchEvent<HTMLElement>) {
    const initial = touch.current,
      p = e.changedTouches[0]
    cancelSwipe()
    if (
      initial &&
      p.clientX - initial.x > 70 &&
      Math.abs(p.clientY - initial.y) < 45 &&
      !document.querySelector('dialog[open]')
    )
      back()
  }
  return { onTouchCancel: cancelSwipe, onTouchMove, onTouchStart, onTouchEnd }
}
