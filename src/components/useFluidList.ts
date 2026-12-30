import { useLayoutEffect, useRef } from 'react'
import { motion } from '../motion/motion'

export function useFluidList(items: unknown) {
  const list = useRef<HTMLUListElement>(null)
  const stack = useRef<HTMLDivElement>(null)
  const layout = useRef<{ height: number; rows: Map<Element, number>; resize?: Animation }>(undefined)
  const revealLast = useRef(false)
  useLayoutEffect(() => {
    const host = stack.current!, scroller = list.current!
    const previous = layout.current
    const from = previous?.resize?.playState === 'running' ? host.offsetHeight : previous?.height
    previous?.resize?.cancel()
    // Keep focus and the dialog's scroll position on the field when the keyboard is open.
    if (revealLast.current) scroller.scrollTop = scroller.scrollHeight
    revealLast.current = false
    const rows = new Map<Element, number>()
    const height = host.offsetHeight
    const live = previous && !matchMedia('(prefers-reduced-motion: reduce)').matches
    const curve = { duration: motion.smooth, easing: motion.ease }
    // Grow the centred dialog around the list. Only move surviving rows
    // within the scroller, never scale the text, caret or glass controls.
    const resize = live && from !== undefined && from !== height
      ? host.animate([{ height: from + 'px' }, { height: height + 'px' }], curve) : undefined
    for (const row of scroller.querySelectorAll('li')) {
      const top = row.offsetTop
      const before = previous?.rows.get(row)
      rows.set(row, top)
      if (live && before !== undefined && before !== top && !scroller.scrollTop)
        row.animate([{ translate: '0 ' + (before - top) + 'px' }, { translate: '0 0' }], curve)
    }
    layout.current = { height, rows, resize }
  }, [items])

  return { list, stack, revealLast }
}
