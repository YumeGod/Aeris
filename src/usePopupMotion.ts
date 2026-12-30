import { useLayoutEffect, useRef, type RefObject } from 'react'
import { inertia, playInertia, sampleInertia, type Momentum } from './inertia.ts'
import { motion } from './motion.ts'

// The surface is inert from the first frame of dismissal. Keep it mounted
// through the brief coast preceding a reversal, even if opened again.
export const popupExitMs = motion.quick + 80
type Kind = 'menu' | 'notice' | 'hint' | 'contacts'
type Popup = { node: HTMLElement; open: boolean; interrupt?: () => Momentum }

export function movePopup(node: HTMLElement | null, open: boolean, kind: Kind, last?: Popup, trigger?: HTMLElement | null) {
  if (last && last.node === node && last.open === open) return last
  const current = last?.interrupt?.()
  if (!node) return
  const next: Popup = { node, open }
  const quiet = matchMedia('(prefers-reduced-motion: reduce)')
  if (quiet.matches || !node.animate || (!open && last?.node !== node)) return next

  // Scale about the menu's actual anchor. Other feedback uses transform
  // so the independent translate that centres the text remains untouched.
  const dy = kind === 'contacts' ? -3 : kind === 'notice' ? 7 : 3
  const travel = kind === 'menu' ? Math.max(1, node.offsetHeight, node.offsetWidth) * .045 : Math.abs(dy)
  const duration = open && kind !== 'hint' ? motion.smooth : motion.quick
  const flight = inertia(open, { duration, travel }, last?.node === node ? current : undefined)
  const animation = playInertia(node, flight, t => ({
    opacity: t,
    transform: kind === 'menu' ? 'scale(' + (.955 + .045 * t) + ')' : 'translateY(' + dy * (1 - t) + 'px)',
  }))
  const icon = trigger?.matches('.current-folder,.glass-select,.scope-picker') && trigger.querySelector('.lucide-chevron-down')
  const arrow = icon ? playInertia(icon, flight, t => ({ rotate: t * 180 + 'deg' })) : undefined
  function release() {
    next.interrupt = undefined
    quiet.removeEventListener('change', release)
    animation.onfinish = animation.oncancel = null
    animation.cancel()
    arrow?.cancel()
  }
  next.interrupt = () => {
    const momentum = sampleInertia(flight, Number(animation.currentTime ?? 0))
    release()
    return momentum
  }
  animation.onfinish = animation.oncancel = release
  quiet.addEventListener('change', release)
  return next
}

export function usePopupMotion(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  kind: Kind,
  trigger?: HTMLElement | RefObject<HTMLElement | null>,
) {
  const last = useRef<Popup>(undefined)
  // A keyed notification can replace its node while staying open. A content
  // change on the same node, e.g. filtering contacts, must not replay entry.
  useLayoutEffect(() => {
    last.current = movePopup(ref.current, open, kind, last.current, trigger && 'current' in trigger ? trigger.current : trigger)
  })
  useLayoutEffect(() => () => {
    last.current?.interrupt?.()
    last.current = undefined
  }, [])
}
