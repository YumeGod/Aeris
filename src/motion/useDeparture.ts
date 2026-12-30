import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { motion, popupExitMs, prefersReducedMotion } from './motion.ts'

// A departing menu is inert immediately. It can finish fading, but never
// follow a user into a different account.
export function useDeparture<T>(value: T | undefined, account: string, exitMs: number = motion.quick) {
  const [last, remember] = useState({ value, account })
  useLayoutEffect(() => {
    if (value || account !== last.account || prefersReducedMotion()) {
      remember({ value, account })
      return
    }
    if (!last.value) return
    const id = setTimeout(() => remember({ value: undefined, account }), exitMs)
    return () => clearTimeout(id)
  }, [value, account, exitMs])
  return value ?? (last.account === account ? last.value : undefined)
}

// Keep the visible letter in the glass during the panel's short closing
// movement. Inert and aria-hidden are applied to the panel immediately.
// A different account always mounts its own boundary.
export function DepartingPane({ children }: { children: ReactNode }) {
  const cached = useRef<typeof children>(null)
  const showing = !!children
  const present = useDeparture(showing ? true : undefined, 'pane', popupExitMs)
  useLayoutEffect(() => {
    if (showing || !present) cached.current = children
  }, [children, present, showing])
  return showing ? children : present ? cached.current : null
}
