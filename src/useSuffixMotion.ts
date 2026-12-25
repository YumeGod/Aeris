import { useLayoutEffect, useRef } from 'react'
import { cssCurve, sampleFlight, type Flight } from './motion'
import { suffixFlight, suffixWidth } from './suffixMotion'

type Run = { animation: Animation; flight: Flight }
const canAnimate = (node: HTMLElement) =>
  typeof node.animate === 'function' && typeof CSS.registerProperty === 'function' &&
  !matchMedia('(prefers-reduced-motion: reduce)').matches

export function useSuffixMotion(manual: boolean, domain?: string) {
  const ref = useRef<HTMLSpanElement>(null)
  const previous = useRef(manual)
  const running = useRef<Run>(undefined)
  const resize = useRef<Run>(undefined)
  const pending = useRef<{ width: number; ink: string; velocity: number }>(undefined)

  function capture(next: string) {
    const node = ref.current
    const ink = node?.querySelector('.suffix-ink')
    if (!node || !ink || !domain || domain === next || !canAnimate(node)) return
    const active = resize.current
    const speed = active && sampleFlight(active.flight, Number(active.animation.currentTime)).velocity
    pending.current = { width: parseFloat(getComputedStyle(node).width), ink: getComputedStyle(ink).width, velocity: speed ?? 0 }
  }

  useLayoutEffect(() => {
    const before = pending.current
    pending.current = undefined
    const node = ref.current
    const ink = node?.querySelector<HTMLElement>('.suffix-ink')
    if (!before || !node || !ink || !canAnimate(node)) return
    const flight = suffixWidth(before.width, parseFloat(getComputedStyle(node).width), before.velocity)
    ink.style.setProperty('--new-width', getComputedStyle(ink).width)
    ink.style.setProperty('--old-width', before.ink)
    node.dataset.resizeBy = String(flight.to - flight.from)
    const animation = node.animate([
      { width: flight.from + 'px', '--suffix-swap': '0' },
      { width: flight.to + 'px', '--suffix-swap': '1' },
    ], { duration: flight.duration, easing: cssCurve(flight.curve), fill: 'both' })
    resize.current = { animation, flight }
    const clear = () => {
      if (resize.current?.animation !== animation) return
      resize.current = undefined
      delete node.dataset.resizeBy
      ink.style.removeProperty('--new-width')
      ink.style.removeProperty('--old-width')
      animation.cancel()
    }
    animation.onfinish = animation.oncancel = clear
    return clear
  }, [domain])

  useLayoutEffect(() => {
    const node = ref.current
    if (previous.current === manual) return
    previous.current = manual
    if (!node || !canAnimate(node)) return
    const active = running.current
    const current = active && sampleFlight(active.flight, Number(active.animation.currentTime))
    active?.animation.cancel()
    const flight = suffixFlight(manual, current)
    const animation = node.animate([flight.from, flight.to].map(value => ({
      '--suffix-phase': String(value), visibility: 'visible',
    })), { duration: flight.duration, easing: cssCurve(flight.curve), fill: 'backwards' })
    running.current = { animation, flight }
    animation.onfinish = () => {
      if (running.current?.animation === animation) running.current = undefined
    }
  }, [manual])

  useLayoutEffect(() => {
    const quiet = matchMedia('(prefers-reduced-motion: reduce)')
    function stop() {
      running.current?.animation.cancel()
      running.current = undefined
      resize.current?.animation.cancel()
    }
    quiet.addEventListener('change', stop)
    return () => { quiet.removeEventListener('change', stop); stop() }
  }, [])
  return { ref, capture }
}
