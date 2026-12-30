import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { filterStrip, toolbarSelector } from '../glass/surfaces/mailbox.ts'
import { foldFlight, sampleInertia, type Momentum } from './inertia.ts'
import { foldWindow, rowPitch, seam, subjectPath } from './listLayout.ts'
import { motion, prefersReducedMotion } from './motion.ts'
import { inertiaTiming, redirect, synchronize, type Timing } from './transitionTiming.ts'

const foldControls = [toolbarSelector('inbox'), filterStrip, '.search-lane'].join(',')

type FoldRange = { travel: number; minWidth: string; maxWidth: string }
type FoldSnapshot = ReturnType<typeof mailLayout> & { momentum?: Momentum; range?: FoldRange }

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
  const pitch = records.length ? rowPitch(list, records[0]) : 0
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
    if (narrow || prefersReducedMotion() || switched) {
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
        const resume = !pending.current && list.isConnected && !switched && !prefersReducedMotion()
        const progress = fades[0].effect?.getComputedTiming().progress ?? 1
        for (const [i, fade] of fades.entries()) {
          fade.cancel()
          if (resume) {
            const { el, opacity } = visible[i]
            el.animate([{ opacity: opacity * (1 - progress) }, {}], { duration: motion.foldLead, easing: motion.ease })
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
    if (!before || prefersReducedMotion() || matchMedia('(max-width:685px)').matches) {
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
    const curve = inertiaTiming(flight)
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
          easing: motion.ease,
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
    for (const el of head.querySelectorAll(foldControls)) reveal(el, delay)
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
