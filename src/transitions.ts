import { cssCurve, foldFlight, motion, releaseCurve, sampleFlight, tangentCurve, turnFlight, type Flight } from './motion'
import { foldWindow, revealRow, seam, subjectPath, visibleRows } from './listLayout'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const ease = motion.ease

// A departing menu is inert immediately. It can finish fading, but never
// follow a user into a different account.
export function useDeparture<T>(value: T | undefined, account: string) {
  const [last, remember] = useState({ value, account })
  useLayoutEffect(() => {
    if (value || account !== last.account || reduce()) {
      remember({ value, account })
      return
    }
    if (!last.value) return
    const id = setTimeout(() => remember({ value: undefined, account }), motion.quick)
    return () => clearTimeout(id)
  }, [value, account])
  return value ?? (last.account === account ? last.value : undefined)
}

// Capture only the visible mail and its neighbours, including the actual
// in-flight positions when someone reverses the fold before it settles.
function mailLayout(list: HTMLElement) {
  const viewport = list.getBoundingClientRect()
  const heading = list.previousElementSibling!
  const title = heading.querySelector('h2')!
  const rows = new Map<
    HTMLElement,
    {
      center: number
      visible: boolean
      face: DOMRect
      sender: DOMRect
      subject: DOMRect
    }
  >()
  const records = list.querySelectorAll<HTMLElement>('[data-record]')
  const pitch = records.length
    ? records[0].getBoundingClientRect().height + parseFloat(getComputedStyle(list).rowGap)
    : 0
  const { first, last } = foldWindow(records.length, list.scrollTop, viewport.height, pitch)
  for (let i = first; i < last; i++) {
    const row = records[i]
    const rect = row.getBoundingClientRect()
    rows.set(row, {
      center: rect.top + rect.height / 2,
      visible: rect.bottom >= viewport.top && rect.top <= viewport.bottom,
      face: row.querySelector('.face')!.getBoundingClientRect(),
      sender: row.querySelector('strong')!.getBoundingClientRect(),
      subject: row.querySelector('.subject')!.getBoundingClientRect(),
    })
  }
  return {
    viewport,
    rows,
    title: title.getBoundingClientRect(),
    width: list.parentElement!.getBoundingClientRect().width,
  }
}

// Route and focus the reader immediately. Keep the outgoing column geometry
// just long enough to let its captions dissolve before reflowing the list.
export function useListMode(
  ref: RefObject<HTMLElement | null>,
  reading: boolean,
  narrow: boolean,
  id: string,
) {
  const [split, setSplit] = useState(reading)
  const pending = useRef<FoldSnapshot>(undefined)
  const account = useRef(id)
  useLayoutEffect(() => {
    const switched = account.current !== id
    account.current = id
    if (split === reading) return
    const list = ref.current!
    if (narrow || reduce() || switched) {
      setSplit(reading)
      return
    }
    const change = () => {
      pending.current = mailLayout(list)
      // Enable rail geometry transitions before React changes data-spread.
      // A viewport resize alone should never animate the folder row heights.
      list.parentElement!.previousElementSibling!.setAttribute('data-rail-fold', '')
      setSplit(reading)
    }
    if (list.parentElement!.hasAttribute('data-folding')) return change()
    const timer = window.setTimeout(change, motion.foldLead)
    return () => window.clearTimeout(timer)
  }, [reading, split, narrow, id, ref])
  return { split, pending }
}

type FoldSnapshot = ReturnType<typeof mailLayout> & { momentum?: ReturnType<typeof sampleFlight> }

function redirect(animation: Animation, flight: Flight) {
  if (!(animation.effect instanceof KeyframeEffect)) return
  const effect = animation.effect
  // Browsers can store the transition's ease on its first keyframe.
  // Apply the new curve once, to the entire effect.
  const frames = effect.getKeyframes()
  if (frames.some(frame => frame.easing !== 'linear')) {
    for (const frame of frames) frame.easing = 'linear'
    effect.setKeyframes(frames)
  }
  effect.updateTiming({ delay: 0, duration: flight.duration, easing: cssCurve(flight.curve) })
  animation.currentTime = 0
}

// Let CSS determine real endpoints (including swipes and auto-sized content).
// A replacement transition already starts at the current value. Supply its
// missing tangent only when the previous transition is still in flight.
export function useReversal(ref: RefObject<HTMLElement | null>, open: boolean, property: string) {
  const active = useRef<{ start: number; flight: Flight }>(undefined)
  useLayoutEffect(() => {
    const last = active.current
    active.current = undefined
    const node = ref.current
    if (!node || reduce()) return
    const transitions = node.getAnimations()
    const track = transitions.find(a => 'transitionProperty' in a && a.transitionProperty === property)
    if (!track?.effect) return
    const now = Number(document.timeline.currentTime)
    const elapsed = last ? now - last.start : 0
    if (last && elapsed > 0 && elapsed < last.flight.duration && last.flight.to !== +open) {
      const flight = turnFlight(+open, sampleFlight(last.flight, elapsed), motion.smooth)
      redirect(track, flight)
      active.current = { start: now, flight }
      // Reopening a still-visible pane should not pause at half opacity.
      if (open && elapsed < motion.quick) {
        for (const a of transitions) {
          if ('transitionProperty' in a && a.transitionProperty === 'opacity') a.effect?.updateTiming({ delay: 0 })
        }
      }
    } else {
      const { delay, duration } = track.effect.getTiming()
      active.current = {
        start: now + (delay ?? 0),
        flight: { from: +!open, to: +open, duration: Number(duration), curve: releaseCurve },
      }
    }
  }, [ref, open, property])
}

// CSS normally shortens a reversed transition in proportion to the distance
// already covered. Use the list's clock for the rail too, without affecting
// hover, focus, selection or the visibility of the labels.
function alignRail(rail: Element, flight: Flight) {
  for (const animation of rail.getAnimations({ subtree: true })) {
    if (!('transitionProperty' in animation) || !(animation.effect instanceof KeyframeEffect)) continue
    if (!/^(width|height|left|bottom|padding-|margin-|row-gap|column-gap|border-)/.test(String(animation.transitionProperty))) continue
    redirect(animation, flight)
  }
}

export function useListLayout(
  ref: RefObject<HTMLElement | null>,
  spread: boolean,
  group: string,
  pending: RefObject<FoldSnapshot | undefined>,
) {
  useLayoutEffect(() => {
    const list = ref.current
    const before = pending.current
    pending.current = undefined
    if (!list) return
    const pile = list.parentElement!
    const rail = pile.previousElementSibling!
    if (!before || reduce() || matchMedia('(max-width:685px)').matches) {
      rail.removeAttribute('data-rail-fold')
      return
    }
    const head = list.previousElementSibling!
    // Visibility transitions from search belong to the old column width.
    for (const item of head.children) {
      for (const effect of item.getAnimations()) {
        if ('transitionProperty' in effect) effect.finish()
      }
    }
    pile.dataset.folding = ''
    const after = mailLayout(list)
    const playing: Animation[] = []
    const flight = foldFlight(spread, before.momentum)
    const curve = { duration: flight.duration, easing: cssCurve(flight.curve) }
    if (before.momentum) alignRail(rail, flight)
    const shift = (x: number, y: number) => x + 'px ' + y + 'px'
    const move = (el: Element, x: number, y: number) => {
      const animation = el.animate([{ translate: shift(x, y) }, { translate: '0px 0px' }], curve)
      playing.push(animation)
      return animation
    }
    const reveal = (el: Element, delay: number) => {
      playing.push(
        el.animate([{ opacity: 0, translate: spread ? '9px 0' : '-9px 0' }, {}], {
          delay,
          duration: curve.duration - delay,
          easing: ease,
          fill: 'backwards',
        }),
      )
    }

    // Move the scroller itself so the leading edge of the glass follows the
    // rail. Animate its contents relative to that edge, never scale the text.
    const dx = before.viewport.left - after.viewport.left
    const dy = before.viewport.top - after.viewport.top
    // Move the column on the same layout clock as the canvas that samples
    // the filter and search bounds. A compositor-only translate could put
    // the letters a frame ahead of their glass during a fast return.
    const inset = (x: number, y: number) => ({
      marginLeft: x + 'px', marginRight: -x + 'px', marginTop: y + 'px', marginBottom: -y + 'px',
    })
    const track = pile.animate([inset(dx, dy), inset(0, 0)], curve)
    playing.push(track)
    if (spread) {
      const extra = Math.max(0, before.viewport.width - after.viewport.width)
      playing.push(
        pile.animate(
          [
            { width: after.width + extra + 'px' },
            { width: after.width + 'px', offset: seam },
            { width: after.width + 'px' },
          ],
          curve,
        ),
      )
    }
    move(head.querySelector('h2')!, before.title.x - after.title.x - dx, before.title.y - after.title.y - dy)
    const delay = curve.duration * (spread ? 280 : 95) / motion.fold
    for (const el of head.querySelectorAll('.actions,.search-lane')) reveal(el, delay)
    for (const [row, end] of after.rows) {
      const start = before.rows.get(row)
      if (!end.visible && !start?.visible) continue
      if (!start) {
        reveal(row, delay)
        continue
      }
      const travel = start.center - end.center
      move(row, 0, travel - dy)
      move(row.querySelector('.face')!, start.face.x - end.face.x - dx, start.face.y - end.face.y - travel)
      move(
        row.querySelector('strong')!,
        start.sender.x - end.sender.x - dx,
        start.sender.y - end.sender.y - travel,
      )

      // Round the sender's corner: descend before moving left, and move
      // right before rising. Long subjects must not run across the reader.
      const subject = row.querySelector('.subject')!
      const path = subjectPath(start.subject, end.subject, dx, travel, spread)
      const frames = path.map(({ x, y, offset }) => ({ translate: shift(x, y), offset }))
      playing.push(
        subject.animate(
          frames.map((frame, i) => ({
            ...frame,
            maxWidth: path[i].width + 'px',
          })),
          curve,
        ),
      )
      if (!spread) {
        const preview = row.querySelector('.tease')!
        playing.push(
          preview.animate(
            frames.map((frame) => (frame.offset === 1 ? frame : { ...frame, opacity: 0 })),
            curve,
          ),
        )
      }
      for (const el of row.querySelectorAll('time,.row-tag,.row-star,.row-file')) reveal(el, delay)
    }
    const finish = () => {
      // React also runs cleanup on the next layout after onfinish or resize.
      // An already released track must not lend a stale velocity to that fold.
      if (!playing.length) return
      if (pending.current && track.playState === 'running') {
        pending.current.momentum = sampleFlight(flight, Number(track.currentTime ?? 0))
      }
      track.onfinish = null
      delete pile.dataset.folding
      if (!pending.current) rail.removeAttribute('data-rail-fold')
      for (const animation of playing) animation.cancel()
      playing.length = 0
      window.removeEventListener('resize', finish)
    }
    track.onfinish = finish
    window.addEventListener('resize', finish)
    return finish
  }, [ref, spread, group, pending])
}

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
    const skip = !height || reduce() || !rows.length
    const active = running.current
    for (const [row, { animation }] of active) {
      if (skip || changingLayout || !row.isConnected || animation.playState === 'finished') {
        animation.cancel()
        active.delete(row)
      }
    }
    if (skip || (!switching && changingLayout)) return
    const searching = previous?.filter !== filter
    const pitch = rows[0].getBoundingClientRect().height + parseFloat(getComputedStyle(host).rowGap)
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

// Keep keyboard navigation in the same list when rows are recycled.
export function focusResult(list: HTMLElement | null, index: number) {
  const rows = list?.querySelectorAll<HTMLElement>('.open-message')
  if (!list || !rows?.length) return
  const button = rows[Math.max(0, Math.min(index, rows.length - 1))]
  button.focus({ preventScroll: true })
  revealRow(list, button.parentElement!)
}

// Keep the visible letter in the glass during the panel's short closing
// movement. Inert and aria-hidden are applied to the panel immediately.
// A different account always mounts its own boundary.
export function DepartingPane({ children }: { children: import('react').ReactNode }) {
  const cached = useRef<typeof children>(null)
  const showing = !!children
  const present = useDeparture(showing ? true : undefined, 'pane')
  useLayoutEffect(() => {
    if (showing || !present) cached.current = children
  }, [children, present, showing])
  return showing ? children : present ? cached.current : null
}

// The row height changes with the reading layout. Track the first visible
// message and fraction of a row instead of a pixel offset.
export type ListPosition = { id: string; fraction: number; top: number }

export function saveListPosition(cache: Map<string, ListPosition>, key: string, el: HTMLElement) {
  const first = el.querySelector<HTMLElement>('[data-record]')
  if (!first) return
  const pitch = first.getBoundingClientRect().height + parseFloat(getComputedStyle(el).rowGap)
  const row = el.querySelector<HTMLElement>('#result-' + Math.floor(el.scrollTop / pitch))?.parentElement
  if (!row?.dataset.record) return
  cache.delete(key)
  cache.set(key, {
    id: row.dataset.record,
    fraction: (el.scrollTop - row.offsetTop) / pitch,
    top: el.scrollTop,
  })
  if (cache.size > 64) cache.delete(cache.keys().next().value!)
}
export function restoreListPosition(el: HTMLElement, anchor?: ListPosition) {
  if (!el.clientHeight) return
  if (!anchor) {
    el.scrollTop = 0
    return
  }
  const row = [...el.querySelectorAll<HTMLElement>('[data-record]')].find(
    (r) => r.dataset.record === anchor.id,
  )
  el.scrollTop = row
    ? row.offsetTop +
      (row.getBoundingClientRect().height + parseFloat(getComputedStyle(el).rowGap)) * anchor.fraction
    : anchor.top
}
