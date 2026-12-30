import { cssCurve, motion, releaseCurve, sampleFlight, tangentCurve, type Flight } from './motion'
import { foldFlight, inertia, inertiaEase, sampleInertia, type Inertia, type Momentum } from './inertia'
import { foldWindow, revealRow, seam, subjectPath, visibleRows } from './listLayout'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const ease = motion.ease

// A departing menu is inert immediately. It can finish fading, but never
// follow a user into a different account.
export function useDeparture<T>(value: T | undefined, account: string, exitMs: number = motion.quick) {
  const [last, remember] = useState({ value, account })
  useLayoutEffect(() => {
    if (value || account !== last.account || reduce()) {
      remember({ value, account })
      return
    }
    if (!last.value) return
    const id = setTimeout(() => remember({ value: undefined, account }), exitMs)
    return () => clearTimeout(id)
  }, [value, account, exitMs])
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
    box: list.parentElement!.getBoundingClientRect(),
  }
}

// Only the visible rows have reveal animations. Interrupt those from their
// actual alpha without querying the entire mailbox or moving the text.
const captions = new WeakMap<HTMLElement, Element[]>()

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
    // Early turns can change layout immediately. Later in the fold the
    // timestamps and filter controls have started to appear again.
    const controls = captions.get(list)
    if (controls) {
      const visible = controls.map(el => ({ el, opacity: Number(getComputedStyle(el).opacity) }))
        .filter(({ opacity }) => opacity > .04)
      if (!visible.length) return change()
      const duration = 76 * Math.sqrt(Math.max(...visible.map(item => item.opacity)))
      const fades = visible.map(({ el, opacity }) =>
        el.animate([{ opacity }, { opacity: 0 }], { duration, easing: 'ease-in-out', fill: 'both' }))
      fades[0].onfinish = change
      return () => {
        fades[0].onfinish = null
        const resume = !pending.current && list.isConnected && !switched && !reduce()
        const progress = fades[0].effect?.getComputedTiming().progress ?? 1
        for (const [i, fade] of fades.entries()) {
          fade.cancel()
          if (resume) {
            const { el, opacity } = visible[i]
            el.animate([{ opacity: opacity * (1 - progress) }, {}], { duration: motion.foldLead, easing: ease })
          }
        }
      }
    }
    const timer = window.setTimeout(change, motion.foldLead)
    return () => window.clearTimeout(timer)
  }, [reading, split, narrow, id, ref])
  // In single-column mode the list and reader crossfade in the same render.
  return { split: narrow ? reading : split, pending }
}

type FoldRange = { travel: number; minWidth: string; maxWidth: string }
type FoldSnapshot = ReturnType<typeof mailLayout> & { momentum?: Momentum; range?: FoldRange }
type Timing = { duration: number; easing: string }

function timing(flight: Inertia): Timing {
  const easing = inertiaEase(flight)
  return { duration: flight.duration, easing: CSS.supports('animation-timing-function', easing)
    ? easing : cssCurve(flight.move.curve) }
}

function synchronize(animation: Animation) {
  if (document.timeline.currentTime !== null) animation.startTime = document.timeline.currentTime
}

function redirect(animation: Animation, curve: Timing, delay = 0) {
  if (!(animation.effect instanceof KeyframeEffect)) return
  const effect = animation.effect
  // Some browsers keep the CSS ease on the first keyframe.
  const frames = effect.getKeyframes()
  if (frames.some(frame => frame.easing !== 'linear')) {
    for (const frame of frames) frame.easing = 'linear'
    effect.setKeyframes(frames)
  }
  effect.updateTiming({ delay, ...curve })
  synchronize(animation)
}

type Route = { start: number; flight: Inertia; node: Element }

// Preserve CSS endpoints, native transitionend events and swipe offsets.
// A reversal starts at the current value, without replaying the entry delay.
export function useReversal(ref: RefObject<HTMLElement | null>, open: boolean, property: 'transform' | 'grid-template-rows') {
  const routes = useRef(new Map<string | Element, Route>())
  useLayoutEffect(() => {
    const node = ref.current
    const previous = routes.current
    routes.current = new Map()
    if (!node || reduce()) return
    const transitions = node.getAnimations()
    const now = Number(document.timeline.currentTime)
    const grid = property === 'grid-template-rows'
    const retime = (property: string, duration: number, travel: number, layer: Element = node, target = open) => {
      const key = layer === node ? property : layer
      const tracks = layer === node ? transitions : layer.getAnimations()
      const track = tracks.find(a => 'transitionProperty' in a && a.transitionProperty === property)
      if (!track?.effect) return
      const last = previous.get(key)
      const elapsed = last ? now - last.start : 0
      const interrupted = last && last.node === layer && last.flight.move.to !== +target &&
        elapsed >= 0 && elapsed < last.flight.duration
      const current = interrupted ? sampleInertia(last.flight, elapsed) : undefined
      const delay = current ? 0 : track.effect.getTiming().delay ?? 0
      const flight = inertia(target, { duration, travel }, current)
      const curve = timing(flight)
      redirect(track, curve, delay)
      routes.current.set(key, { start: now + delay, flight, node: layer })
      if (!target && property !== 'transform') {
        const hide = tracks.find(a => 'transitionProperty' in a && a.transitionProperty === 'visibility')
        if (hide) redirect(hide, { duration: 0, easing: 'linear' }, curve.duration + delay)
      }
      return curve
    }

    if (!grid) {
      const phone = matchMedia('(max-width:685px)').matches
      retime('transform', open && !phone ? motion.glide : motion.smooth, phone ? 84 : 18)
      retime('opacity', open ? motion.smooth : motion.quick, phone ? 84 : 18)
      if (phone) {
        for (const layer of node.parentElement!.querySelectorAll(':scope > .pile, :scope > .dock'))
          retime('opacity', open ? motion.quick : motion.smooth, 84, layer, !open)
      }
      return
    }
    const curve = retime(property, motion.smooth, node.firstElementChild?.scrollHeight || 100)
    if (!curve) return
    // Give the chevron, inset and content the same braking interval.
    const trigger = node.id ? node.parentElement?.querySelector('[aria-controls="' + CSS.escape(node.id) + '"]') : null
    const arrow = trigger?.querySelector('.lucide-chevron-down, .lucide-chevron-up')
    const inner = node.querySelector(':scope > .routing-inner > .routing')
    for (const effect of [...transitions, ...(arrow?.getAnimations() ?? []), ...(inner?.getAnimations() ?? [])]) {
      if ('transitionProperty' in effect && ['opacity', 'transform', 'rotate'].includes(String(effect.transitionProperty)))
        redirect(effect, curve)
    }
  }, [ref, open, property])
}

export function useDisclosure(open: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  useReversal(ref, open, 'grid-template-rows')
  return ref
}

function alignRail(rail: Element, curve: Timing) {
  for (const animation of rail.getAnimations({ subtree: true })) {
    if (!('transitionProperty' in animation) || !(animation.effect instanceof KeyframeEffect)) continue
    if (!/^(width|height|left|bottom|padding-|margin-|row-gap|column-gap|border-)/.test(String(animation.transitionProperty))) continue
    redirect(animation, curve)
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
    const controls: Element[] = []
    captions.set(list, controls)
    const range = before.range ?? {
      travel: Math.max(1, Math.abs(before.box.left - after.box.left), Math.abs(before.box.width - after.box.width) / 2),
      minWidth: Math.min(before.box.width, after.box.width) + 'px',
      maxWidth: Math.max(before.box.width, after.box.width) + 'px',
    }
    const flight = foldFlight(spread, range.travel, before.momentum)
    const curve = timing(flight)
    alignRail(rail, curve)
    const shift = (x: number, y: number) => x + 'px ' + y + 'px'
    const move = (el: Element, x: number, y: number) => {
      const animation = el.animate([{ translate: shift(x, y) }, { translate: '0px 0px' }], curve)
      playing.push(animation)
      return animation
    }
    const reveal = (el: Element, delay: number) => {
      controls.push(el)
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
    // The two layouts have different insets. Capture the outer glass and
    // the inner list independently so neither edge jumps during a reversal.
    const inset = (box: DOMRect, viewport: DOMRect) => {
      const x = box.left - after.box.left
      const y = viewport.top - after.viewport.top
      return {
        marginLeft: x + 'px', marginRight: -x + 'px', marginTop: y + 'px', marginBottom: -y + 'px',
        paddingLeft: viewport.left - box.left + 'px',
      }
    }
    const track = pile.animate([inset(before.box, before.viewport), inset(after.box, after.viewport)], curve)
    playing.push(track)
    const fromWidth = before.box.width + 'px', toWidth = after.box.width + 'px'
    // The right edge reaches the seam before the rail stops. On a late
    // reversal the rail can coast a little further, but the edge is at rest.
    const { minWidth, maxWidth } = range
    const widths: Keyframe[] = [{ width: fromWidth, minWidth, maxWidth }, { width: toWidth, minWidth, maxWidth }]
    if (spread) widths.splice(1, 0, { width: toWidth, offset: seam })
    playing.push(pile.animate(widths, curve))
    if (!spread) {
      // Keep percentage-based sender columns at their final width while
      // the glass opens, or every subject gets a second horizontal motion.
      const width = after.viewport.width + 'px'
      for (const child of [head, list]) playing.push(child.animate([{ width }, { width }], curve))
    }
    move(head.querySelector('h2')!, before.title.x - after.title.x - dx, before.title.y - after.title.y - dy)
    const delay = curve.duration * (spread ? 280 : 95) / motion.fold
    for (const el of head.querySelectorAll('.actions,.search-lane,.batch-toggle')) reveal(el, delay)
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
        controls.push(preview)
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
        pending.current.momentum = sampleInertia(flight, Number(track.currentTime ?? 0))
        pending.current.range = range
      }
      track.onfinish = null
      captions.delete(list)
      delete pile.dataset.folding
      if (!pending.current) rail.removeAttribute('data-rail-fold')
      for (const animation of playing) animation.cancel()
      playing.length = 0
      window.removeEventListener('resize', finish)
    }
    for (const animation of playing) synchronize(animation)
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
  const present = useDeparture(showing ? true : undefined, 'pane', motion.quick + 80)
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
