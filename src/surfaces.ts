import { useLayoutEffect, type RefObject } from 'react'
import { motion } from './motion'
import { formControls } from './controlOptics'

// Only HTML controls. A shader already provides the moving light on GPU lenses.
const smallGlass = [
  '.liquid-control',
  '.login-page:not(.login-optical) :is(.credential, .login-emblem)',
  '.ico:not(.optical .dock *, .optical .tools *)',
  '.password-eye, .suffix-trigger, .login-cancel, .notice button',
  '.am-back, .am-choose, .am-attach, .am-discard',
  '.mail:not(.optical) :is(.find, .scope, .primary, .quick, .am-chip)',
  '.am-chip',
  '.popover button',
  '.am-contacts li',
  '.pref-choices label',
  '.pref-swatches label',
  '.pref-toggle',
  '.pref-range',
  'dialog button:not(.pref-weather)',
  'dialog a[download]',
].join(',')

// Keep reflections local to the glass under the pointer. Native dialogs
// also receive events here, even though they render in the browser top layer.
export function useReflections(root: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const host = root.current!
    const quiet = matchMedia('(prefers-reduced-motion: reduce)')
    const events = new AbortController()
    const options = { signal: events.signal, capture: true }
    let frame = 0,
      clientX = 0,
      clientY = 0
    let target: Element | null = null
    let lit: HTMLElement[] = []
    let lastX = 0,
      lastY = 0,
      lastTime = -Infinity
    const fading = new Map<HTMLElement, number>()
    function clearLight(el: HTMLElement) {
      clearTimeout(fading.get(el))
      fading.delete(el)
      el.removeAttribute('data-glimmer')
      el.style.removeProperty('--glimmer-head')
      el.style.removeProperty('--glimmer-tail')
      el.style.removeProperty('--glimmer-gain')
    }
    function settle(el: HTMLElement) {
      el.style.removeProperty('--glimmer-gain')
      const timer = window.setTimeout(() => clearLight(el), motion.smooth)
      fading.set(el, timer)
    }
    function sweep(el: HTMLElement, x: number, y: number, now: number) {
      const dt = Math.max(8, now - lastTime)
      const vx = (clientX - lastX) / dt
      const vy = (clientY - lastY) / dt
      const speed = Math.hypot(vx, vy)
      if (!speed) return
      // Split the reflection along the direction of travel, saturating at a brisk swipe.
      const lead = 12 / (0.35 + speed)
      const point = (k: number) => `${Math.round(x + vx * k)}px ${Math.round(y + vy * k)}px`
      el.toggleAttribute('data-glimmer', true)
      el.style.setProperty('--glimmer-head', point(lead))
      el.style.setProperty('--glimmer-tail', point(-lead))
      el.style.setProperty('--glimmer-gain', Math.min(0.85, 0.36 + speed).toFixed(2))
      clearTimeout(fading.get(el))
      const timer = window.setTimeout(() => settle(el), 65)
      fading.set(el, timer)
    }
    function reflect(now: number) {
      frame = 0
      // A button and its enclosing dialog refract the same light, each in
      // its own coordinate system. Ease the highlight home on pointer exit.
      const next: HTMLElement[] = []
      let glass: HTMLElement | null = null
      let control: HTMLElement | null = null
      if (target?.isConnected && !quiet.matches) {
        // The fallback pane is a sibling behind the actual hit targets.
        const panel = target.closest<HTMLElement>('.liquid-surface') ??
          (host.matches('.optical, .login-optical') ? null : host.querySelector<HTMLElement>('.login-shell, .case'))
        control = target.closest<HTMLElement>(
          '.find,.search-icon,.primary,.compose,.scope,.liquid-control,.am-editor,.label-field',
        )
        if (panel) next.push(panel)
        if (control && control !== panel) next.push(control)
        glass = target.closest<HTMLElement>(smallGlass)
        if (glass?.matches(formControls) && glass.closest('.login-optical,[data-control-optics]')) glass = null
        if (glass?.matches('.optical :is(.am-scroll .am-token,.am-scroll .am-chip,.reading .am-chip,.remote-fetch-failed button,.bottom .move,.bottom .move .ico,.am-actions .am-attach,.am-actions .am-discard,.am-head .am-back,.front .header .back,.mail-load button,.heading .ico,.search-icon)')) glass = null
        if (glass?.matches('.login-optical :is(.password-eye,.suffix-trigger,.login-cancel), .optical :is(.row-actions .ico,.am-choose)')) glass = null
        if (glass?.closest('[data-control-optics]:is(dialog,.popover,.am-contacts,.notice)')) glass = null
        if (glass?.matches('.pref-swatches label')) glass = glass.querySelector('.pref-swatch')
        if (glass && !next.includes(glass)) next.push(glass)
      }
      const bounds = next.map((el) => el.getBoundingClientRect())
      for (const el of lit)
        if (!next.includes(el)) {
          el.style.removeProperty('--shine-x')
          el.style.removeProperty('--shine-y')
        }
      next.forEach((el, i) => {
        const { left, top, width, height } = bounds[i]
        if (!width || !height) return
        if (el === glass) {
          if (!el.matches(':disabled')) sweep(el, clientX - left, clientY - top, now)
          if (el !== control) return
        }
        el.style.setProperty('--shine-x', Math.round((100 * (clientX - left)) / width) + '%')
        if (el.matches('.liquid-surface, .case'))
          el.style.setProperty('--shine-y', Math.round((100 * (clientY - top)) / height) + '%')
      })
      lastX = clientX
      lastY = clientY
      lastTime = target ? now : -Infinity
      lit = next
    }
    function fade() {
      target = null
      if (quiet.matches) fading.forEach((_, el) => clearLight(el))
      lastTime = -Infinity
      if (!frame && lit.length) frame = requestAnimationFrame(reflect)
    }
    host.addEventListener(
      'pointermove',
      (e) => {
        if (quiet.matches || e.pointerType === 'touch' || !(e.target instanceof Element)) return
        target = e.target
        clientX = e.clientX
        clientY = e.clientY
        if (!frame) frame = requestAnimationFrame(reflect)
      },
      options,
    )
    host.addEventListener('pointerleave', fade, { signal: events.signal })
    host.addEventListener('pointercancel', fade, { signal: events.signal })
    window.addEventListener('blur', fade, { signal: events.signal })
    quiet.addEventListener('change', fade, { signal: events.signal })

    // Offset coordinates keep a menu reflection attached to the item when
    // the native scroll view moves or the whole popover is scaling into place.
    function pick(e: Event) {
      if (!(e.target instanceof Element)) return
      const button = e.target.closest<HTMLElement>('.popover button')
      const menu = button?.closest<HTMLElement>('.popover')
      if (!button || !menu) return
      moveMarker(menu, button)
    }
    host.addEventListener('pointerover', pick, options)
    host.addEventListener('focusin', pick, options)

    // A very fast click (or Enter on a focused button) can finish between
    // two painted frames. Give it the same release as a long pointer press.
    const running = new WeakMap<HTMLElement, Animation>()
    host.addEventListener(
      'click',
      (e) => {
        if (quiet.matches || !(e.target instanceof Element)) return
        const item = e.target.closest<HTMLElement>('button:enabled,a[download],[role=option]')
        if (!item || !item.animate || item.matches('[aria-disabled=true], [inert] *')) return
        const size = item.offsetWidth
        if (!size) return
        running.get(item)?.cancel()
        const from = 1 - Math.min(0.085, 4 / size)
        const animation = item.animate([{ scale: String(from) }, { scale: '1' }], {
          duration: motion.smooth,
          easing: motion.spring,
        })
        running.set(item, animation)
      },
      options,
    )
    return () => {
      events.abort()
      cancelAnimationFrame(frame)
      fading.forEach((_, el) => clearLight(el))
    }
  }, [root])
}

// The textarea fills the writing surface. Its mirror measures just the lines in use.
export function useWritingFocus(area: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const scroller = area.current
    const editor = scroller?.querySelector<HTMLElement>('.am-editor')
    const light = editor?.querySelector<HTMLElement>('.am-reflection')
    const lines = editor?.querySelector<HTMLElement>('.am-measure > div')
    if (!scroller || !editor || !light || !lines) return
    // Keep a soft edge just outside the viewport, even for very long drafts.
    const edge = 32
    let top = 0
    let travel = 0
    const follow = () => {
      const shift = Math.max(0, Math.min(travel, scroller.scrollTop - top - edge))
      light.style.setProperty('--focus-shift', shift + 'px')
    }
    const align = () => {
      const field = editor.querySelector<HTMLElement>(
        ':is(.am-recipient,.am-subject,.am-letter):focus-within',
      )
      if (!field) return
      const height = field.contains(lines)
        ? Math.min(field.offsetHeight, lines.offsetHeight)
        : field.offsetHeight
      const visible = Math.min(height, scroller.clientHeight + edge * 2)
      top = editor.offsetTop + field.offsetTop
      travel = height - visible
      light.style.setProperty('--focus-top', field.offsetTop + 'px')
      light.style.setProperty('--focus-height', visible + 'px')
      follow()
    }
    const resize = new ResizeObserver(align)
    for (const element of [scroller, ...editor.children, lines])
      resize.observe(element, { box: 'border-box' })
    editor.addEventListener('focusin', align)
    scroller.addEventListener('scroll', follow, { passive: true })
    align()
    return () => {
      resize.disconnect()
      editor.removeEventListener('focusin', align)
      scroller.removeEventListener('scroll', follow)
    }
  }, [area])
}

export function moveMarker(menu: HTMLElement, item: Element) {
  if (!(item instanceof HTMLElement)) return
  menu.style.setProperty('--mark-y', item.offsetTop + 'px')
  menu.style.setProperty('--mark-height', item.offsetHeight + 'px')
}
