import { useLayoutEffect, useRef } from 'react'
import { playInertia, sampleInertia, type Inertia } from '../../motion/inertia'
import { sampleSuffixWidth, suffixFlight, suffixWidth } from '../../motion/suffixMotion'

const canAnimate = (node: HTMLElement) =>
  typeof node.animate === 'function' && typeof CSS.registerProperty === 'function' &&
  !matchMedia('(prefers-reduced-motion: reduce)').matches

export function useSuffixMotion(manual: boolean, domain?: string) {
  const ref = useRef<HTMLSpanElement>(null)
  const previous = useRef(manual)
  const running = useRef<{ animation: Animation; flight: Inertia }>(undefined)
  const resize = useRef<{ animation: Animation; path: ReturnType<typeof suffixWidth> }>(undefined)
  const pending = useRef<{ width: number; ink: string; velocity: number }>(undefined)

  function capture(next: string) {
    const node = ref.current
    const ink = node?.querySelector('.suffix-ink')
    if (!node || !ink || !domain || domain === next || !canAnimate(node)) return
    const active = resize.current
    const speed = active && sampleSuffixWidth(active.path, Number(active.animation.currentTime)).velocity
    pending.current = { width: parseFloat(getComputedStyle(node).width), ink: getComputedStyle(ink).width, velocity: speed ?? 0 }
  }

  useLayoutEffect(() => {
    const before = pending.current
    pending.current = undefined
    const node = ref.current
    const ink = node?.querySelector<HTMLElement>('.suffix-ink')
    if (!before || !node || !ink || !canAnimate(node)) return
    const path = suffixWidth(before.width, parseFloat(getComputedStyle(node).width), before.velocity)
    ink.style.setProperty('--new-width', getComputedStyle(ink).width)
    ink.style.setProperty('--old-width', before.ink)
    node.dataset.resizeBy = String(path.to - before.width)
    const animation = playInertia(node, path.flight, p => ({
      width: path.to + path.span * p + 'px',
      '--suffix-swap': String(Math.max(0, 1 - p / path.start)),
    }))
    resize.current = { animation, path }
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
    const current = active && sampleInertia(active.flight, Number(active.animation.currentTime))
    active?.animation.cancel()
    // Match the full CSS width allowance, even while the suffix is clipped.
    const flight = suffixFlight(manual, node.parentElement!.clientWidth * .55, current)
    const animation = playInertia(node, flight, value => ({
      '--suffix-phase': String(value), visibility: 'visible',
    }))
    animation.effect?.updateTiming({ fill: 'backwards' })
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
