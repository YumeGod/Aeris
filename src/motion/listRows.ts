import { useLayoutEffect, useRef, type RefObject } from 'react'
import { rowPitch, visibleRows } from './listLayout.ts'
import { cssCurve, motion, prefersReducedMotion, releaseCurve, sampleFlight, tangentCurve, type Flight } from './motion.ts'

type Layout = { group: string; filter: string; layout: string; indices: Map<string, number> }
type RowFlight = { animation: Animation; opacity: number; flight: Flight }

// All rows in a view have the same pitch. Only read the first row's
// geometry and animate the visible range, even in a 500-message folder.
export function useListMotion(
  ref: RefObject<HTMLElement | null>,
  group: string,
  filter: string,
  ids: string,
  layout: string,
) {
  const before = useRef<Layout>(undefined)
  const running = useRef(new Map<HTMLElement, RowFlight>())
  useLayoutEffect(() => {
    const host = ref.current!
    const rows = host.querySelectorAll<HTMLElement>('[data-record]')
    const previous = before.current
    const indices = new Map<string, number>()
    rows.forEach((row, index) => indices.set(row.dataset.record!, index))
    before.current = { group, filter, layout, indices }
    const switching = previous?.group !== group
    const changingLayout = previous?.layout !== layout
    const height = host.clientHeight
    const skip = !height || prefersReducedMotion() || !rows.length
    const active = running.current
    for (const [row, { animation }] of active) {
      if (skip || changingLayout || !row.isConnected || animation.playState === 'finished') {
        animation.cancel()
        active.delete(row)
      }
    }
    if (skip || (!switching && changingLayout)) return
    const searching = previous?.filter !== filter
    const pitch = rowPitch(host, rows[0])
    if (!(pitch > 0)) return
    const first = Math.floor(Math.max(0, host.scrollTop) / pitch)
    const last = Math.min(rows.length, Math.ceil((host.scrollTop + height) / pitch))
    for (let i = first; i < last; i++) {
      const row = rows[i]
      const index = previous?.indices.get(row.dataset.record!)
      if (!switching && index === i) continue // keep the existing fade in flight
      const entering = switching || index === undefined
      const duration = entering ? (switching ? motion.smooth : motion.quick) : (searching ? motion.quick : motion.smooth)
      const delay = switching ? Math.min(i - first, 7) * 14 : 0
      const travel = searching ? 5 : pitch
      let dy = entering ? (switching ? 6 : 4) : Math.max(-travel, Math.min(travel, (index - i) * pitch))
      let opacity = entering ? (previous ? .44 : 0) : (searching ? .5 : 1)
      let curve: Flight['curve'] = releaseCurve
      const old = active.get(row)
      if (old) {
        const timing = old.animation.effect!.getComputedTiming()
        const remaining = 1 - (timing.progress ?? 1)
        const elapsed = Number(old.animation.currentTime) - (timing.delay ?? 0)
        // On a second filter change keep the still-visible offset, without
        // sending a subject across all the rows that just disappeared.
        dy += old.flight.from * remaining
        opacity = 1 - (1 - old.opacity) * remaining
        if (elapsed > 0 && Math.abs(dy) > .5) {
          const { velocity } = sampleFlight(old.flight, elapsed)
          curve = tangentCurve(-velocity * duration / dy)
        }
        old.animation.cancel()
      }
      const animation = row.animate([
        { transform: 'translateY(' + dy + 'px)', opacity },
        { transform: 'translateY(0)', opacity: 1 },
      ], { duration, delay, easing: cssCurve(curve), fill: 'backwards' })
      active.set(row, { animation, opacity, flight: { from: dy, to: 0, duration, curve } })
    }
  }, [group, filter, ids, layout, ref])
  useLayoutEffect(() => {
    const active = running.current
    return () => {
      for (const { animation } of active.values()) animation.cancel()
      active.clear()
    }
  }, [])
}

// Fit full rows to the available height in the wide table, split view and phone list.
export function useRowCount(
  ref: RefObject<HTMLElement | null>,
  reading: boolean,
  dense: boolean,
  refresh: () => void,
) {
  const repaint = useRef(refresh)
  repaint.current = refresh
  useLayoutEffect(() => {
    const list = ref.current!
    let count = 0
    function measure() {
      if (!list.clientHeight) return
      const wide = window.matchMedia('(min-width: 686px)').matches
      const rows = visibleRows(list.clientHeight, dense, reading, wide)
      if (rows === count) return
      count = rows
      list.style.setProperty('--visible-rows', String(rows))
      repaint.current()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [ref, reading, dense])
}
