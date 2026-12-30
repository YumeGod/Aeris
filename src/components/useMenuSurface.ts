import type { RefObject } from 'react'
import { usePopupMotion } from '../motion/usePopupMotion'

type MenuStep = (current: number, count: number) => number

// Each menu supplies its own eligible items and focus/scroll policy.
const steps = new Map<string, MenuStep>([
  ['Home', () => 0],
  ['End', (_, count) => count - 1],
  ['ArrowUp', (current, count) => (current - 1 + count) % count],
  ['ArrowDown', (current, count) => (current + 1) % count],
])

export function menuStep(key: string) {
  return steps.get(key)
}

// Placement must run before measuring the menu for its animated entry.
// On exit the same surface stays mounted, but cannot accept input.
export function useMenuSurface(
  panel: RefObject<HTMLDivElement | null>,
  open: boolean,
  trigger: HTMLElement | RefObject<HTMLElement | null>,
) {
  usePopupMotion(panel, open, 'menu', trigger)
  return { ref: panel, inert: !open, 'data-leaving': !open }
}
