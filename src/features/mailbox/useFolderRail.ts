import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { folderScroll, revealFolder } from '../../motion/listLayout'
import type { View } from '../../domain/model'

const wide = matchMedia('(min-width:940px)')
const observe = (update: () => void) => {
  wide.addEventListener('change', update)
  return () => wide.removeEventListener('change', update)
}
const expandedWidth = () => wide.matches

// Remember the wide list independently of the compact icon strip. The latter
// can lose most of its scroll range while opening a message or rotating a tablet.
export function useFolderRail(account: string, view: View, split: boolean) {
  const rail = useRef<HTMLDivElement>(null)
  const positions = useRef(new Map<string, { top: number; end: boolean; view: View }>())
  const expanded = useSyncExternalStore(observe, expandedWidth) && !split
  useLayoutEffect(() => {
    const el = rail.current!
    const last = expanded ? positions.current.get(account) : undefined
    if (el.clientHeight && last?.view === view) el.scrollTop = last.end ? el.scrollHeight : last.top
    else if (el.clientHeight) {
      const active = el.querySelector<HTMLElement>('.active:not([inert] *)')
      if (active?.offsetHeight && !active.closest('[inert]')) revealFolder(el, active, !!last)
      else el.scrollTop = 0
    }
    if (!expanded) return
    const remember = () => {
      if (wide.matches && el.clientHeight) positions.current.set(account, { ...folderScroll(el), view })
    }
    remember()
    el.addEventListener('scroll', remember, { passive: true })
    // The viewport and button heights finish their transitions independently.
    // Once the user scrolls away from the end, leave the offset alone.
    const resize = new ResizeObserver(() => {
      if (!wide.matches || !el.clientHeight) return
      if (positions.current.get(account)?.end && !folderScroll(el).end) el.scrollTop = el.scrollHeight
      remember()
    })
    resize.observe(el)
    if (el.firstElementChild) resize.observe(el.firstElementChild)
    return () => {
      resize.disconnect()
      el.removeEventListener('scroll', remember)
    }
  }, [account, view, expanded])
  return rail
}
