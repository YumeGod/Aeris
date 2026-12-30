import { motion } from './motion.ts'

const controls = 'button:enabled,a[download],[role=option]:not(:disabled),input[type=radio]:enabled'

// A trackpad tap can begin and end before the next paint. Keep the CSS
// press for one short stroke. A longer press continues through :active.
export function bindButtonPress(host: HTMLElement, quiet: MediaQueryList, signal: AbortSignal) {
  const options = { signal, capture: true }
  const taps = new Map<HTMLElement, number>()
  let down: HTMLElement | null = null

  function target(event: Event) {
    if (quiet.matches || !(event.target instanceof Element)) return null
    const item = event.target.closest<HTMLElement>(controls)
    return item?.closest('[inert], [aria-disabled=true]') ? null : item
  }
  function release(item: HTMLElement) {
    window.clearTimeout(taps.get(item))
    taps.delete(item)
    item.removeAttribute('data-tap')
  }
  function press(item: HTMLElement) {
    window.clearTimeout(taps.get(item))
    item.setAttribute('data-tap', '')
    taps.set(item, window.setTimeout(() => release(item), motion.press))
  }
  function reset() {
    down = null
    for (const item of taps.keys()) release(item)
  }

  host.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return
    down = target(e)
    if (down) press(down)
  }, options)
  host.addEventListener('pointercancel', reset, options)
  window.addEventListener('blur', reset, { signal })
  quiet.addEventListener('change', reset, { signal })
  signal.addEventListener('abort', reset, { once: true })

  host.addEventListener('click', e => {
    // Keyboard and click-only activation need their own stroke. Releasing
    // a pointer should simply reverse the existing CSS transition.
    const item = target(e)
    if (item && (item !== down || e.detail === 0)) press(item)
    down = null
  }, options)
}
