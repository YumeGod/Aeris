import { motion } from './motion.ts'

// A trackpad tap can begin and end before the next paint. Keep the CSS
// press for one short stroke. A longer press continues through :active.
export function bindButtonPress(host: HTMLElement, quiet: MediaQueryList, signal: AbortSignal) {
  const options = { signal, capture: true }
  const taps = new Map<HTMLElement, number>()
  const running = new WeakMap<HTMLElement, Animation>()
  let down: HTMLElement | null = null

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
    if (!e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return
    down = e.target.closest<HTMLElement>('button[aria-expanded]:enabled')
    if (down && !quiet.matches && !down.closest('[inert], [aria-disabled=true]')) press(down)
  }, options)
  host.addEventListener('pointercancel', reset, options)
  window.addEventListener('blur', reset, { signal })
  quiet.addEventListener('change', reset, { signal })
  signal.addEventListener('abort', reset, { once: true })

  host.addEventListener('click', e => {
    const pointer = down
    down = null
    if (quiet.matches || !(e.target instanceof Element)) return
    const item = e.target.closest<HTMLElement>('button:enabled,a[download],[role=option]')
    if (!item || item.closest('[aria-disabled=true], [inert]')) return
    if (item.matches('button[aria-expanded]')) {
      // Keyboard or click-only activation. Never replay a held press on release.
      if (item !== pointer) press(item)
      return
    }

    if (!item.animate) return
    const size = item.offsetWidth
    if (!size) return
    running.get(item)?.cancel()
    const from = item.matches('.batch-button, .am-compose button, .address-book button, .adm button') ? .982 : 1 - Math.min(0.085, 4 / size)
    const animation = item.animate([{ scale: String(from) }, { scale: '1' }], {
      duration: motion.smooth,
      easing: motion.spring,
    })
    running.set(item, animation)
  }, options)
}
