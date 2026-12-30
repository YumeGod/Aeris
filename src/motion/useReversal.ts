import { useLayoutEffect, useRef, type RefObject } from 'react'
import { inertia, sampleInertia, type Inertia } from './inertia.ts'
import { motion, prefersReducedMotion } from './motion.ts'
import { inertiaTiming, redirect } from './transitionTiming.ts'

type Route = { start: number; flight: Inertia; node: Element }

// Preserve CSS endpoints, native transitionend events and swipe offsets.
// A reversal starts at the current value, without replaying the entry delay.
export function useReversal(ref: RefObject<HTMLElement | null>, open: boolean, property: 'transform' | 'grid-template-rows') {
  const routes = useRef(new Map<string | Element, Route>())
  useLayoutEffect(() => {
    const node = ref.current
    const previous = routes.current
    routes.current = new Map()
    if (!node || prefersReducedMotion()) return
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
      const curve = inertiaTiming(flight)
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
