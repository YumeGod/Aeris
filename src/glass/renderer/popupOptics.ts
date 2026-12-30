import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'
import { reducedMotionQuery } from '../../motion/motion'
import { edgeField } from '../optics/edgeField'
import { advanceLight } from '../optics/hover'
import { createLoginOptics, disposeLayer, warmLayer } from './loginOptics'
import { popupSurfaces as popups } from '../optics/controlOptics'

let nextId = 0

function svg<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}

// Leave headroom on both sides of the displacement channels for the moving
// view. Blue is the local curvature mask, so the centre never moves.
function tilt(x = 0, y = 0) {
  return `.75 0 ${x.toFixed(3)} .125 0  0 .75 ${y.toFixed(3)} .125 0  0 0 1 0 0  0 0 0 1 0`
}

function followRim(element: HTMLElement, view?: SVGFEColorMatrixElement) {
  const quiet = matchMedia(reducedMotionQuery)
  const events = new AbortController()
  const options = { signal: events.signal, passive: true }
  let frame = 0, last = 0
  let point: { x: number; y: number } | null = null
  let light: ReturnType<typeof advanceLight>
  function clear() {
    cancelAnimationFrame(frame)
    frame = last = 0
    light = undefined
    point = null
    for (const name of ['--rim-x', '--rim-y', '--rim-gain']) element.style.removeProperty(name)
    view?.setAttribute('values', tilt())
  }
  function draw(now: number) {
    frame = 0
    const box = element.getBoundingClientRect()
    if (!box.width || !box.height) return clear()
    const local = point && { x: point.x - box.x, y: point.y - box.y }
    const dt = last ? Math.min(.05, (now - last) / 1000) : 1 / 60
    light = advanceLight(light, local, dt)
    if (!light) return clear()
    const { x, y, tailX, tailY, slipX, slipY, presence, tracking } = light
    // The caustic leads the image below the bevel. Shift the actual backdrop
    // samples in the opposite direction, without rebuilding a texture.
    const clamp = (v: number) => Math.max(0, Math.min(1, v))
    if (view) {
      const ray = (v: number, slip: number) => (.5 - clamp(v)) * .14 * presence - .054 * slip
      const matrix = tilt(ray(tailX / box.width, slipX), ray(tailY / box.height, slipY))
      if (view.getAttribute('values') !== matrix) view.setAttribute('values', matrix)
    }
    element.style.setProperty('--rim-x', (100 * clamp(x / box.width)).toFixed(2) + '%')
    element.style.setProperty('--rim-y', (100 * clamp(y / box.height)).toFixed(2) + '%')
    const speed = Math.hypot(slipX, slipY)
    element.style.setProperty('--rim-gain', (presence * .54 + speed * .46).toFixed(3))
    last = now
    if (!tracking || presence < .998 || speed > .003) frame = requestAnimationFrame(draw)
    else last = 0
  }
  function release() {
    point = null
    if (light && !frame) frame = requestAnimationFrame(draw)
  }
  function follow(e: PointerEvent) {
    if (document.hidden || quiet.matches || !e.isPrimary) return
    if (!(e.target instanceof Element) || e.target.closest(popups) !== element) return release()
    // A native dialog also receives events targeting its fullscreen backdrop.
    if (e.target === element) {
      const box = element.getBoundingClientRect()
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
        return release()
    }
    point = { x: e.clientX, y: e.clientY }
    if (!frame) frame = requestAnimationFrame(draw)
  }
  element.addEventListener('pointermove', follow, options)
  element.addEventListener('pointerdown', follow, options)
  element.addEventListener('pointerleave', release, options)
  element.addEventListener('pointercancel', release, options)
  element.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') release() }, options)
  window.addEventListener('blur', release, options)
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear() }, options)
  quiet.addEventListener('change', clear, options)
  return () => { events.abort(); clear() }
}

// Cache only the shape of a rim. Reopening a menu or preview with the same
// dimensions should not rasterize and PNG-encode the displacement field again.
const rims = new Map<string, { href: string; scale: number }>()
function rimImage(width: number, height: number, radius: number) {
  const key = width + '/' + height + '/' + radius
  const cached = rims.get(key)
  if (cached) return cached
  const field = edgeField(width, height, radius)
  if (!field) return
  const canvas = document.createElement('canvas')
  canvas.width = field.width
  canvas.height = field.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.putImageData(new ImageData(field.pixels, field.width, field.height), 0, 0)
  const image = { href: canvas.toDataURL(), scale: field.scale / .75 }
  if (rims.size >= 12) rims.delete(rims.keys().next().value!)
  rims.set(key, image)
  return image
}

function lens(element: HTMLElement, defs: SVGDefsElement, blur: number) {
  const compact = !element.matches('dialog')
  const id = 'aeris-popup-' + ++nextId
  const filter = svg('filter', {
    id,
    x: 0,
    y: 0,
    width: '100%',
    height: '100%',
    'color-interpolation-filters': 'sRGB',
  })
  // A menu often sits directly over small, high-contrast type. Soften the
  // source before bending it so an individual stroke cannot repeat along
  // the rim. Keep the moving reflections themselves sharp.
  filter.append(svg('feGaussianBlur', {
    in: 'SourceGraphic', stdDeviation: 2.4, edgeMode: 'duplicate', result: 'soft',
  }))
  const body = svg('feGaussianBlur', {
    in: 'SourceGraphic',
    edgeMode: 'duplicate',
    result: 'body',
  })
  const setBlur = (value: number) => body.setAttribute('stdDeviation', String(value + (compact ? 4 : 2)))
  setBlur(blur)
  const map = svg('feImage', { x: 0, y: 0, preserveAspectRatio: 'none', result: 'map' })
  const view = svg('feColorMatrix', { in: 'map', values: tilt(), result: 'view' })
  const bend = svg('feDisplacementMap', {
    in: 'soft',
    in2: 'view',
    xChannelSelector: 'R',
    yChannelSelector: 'G',
    result: 'bent',
  })
  filter.append(
    body,
    map,
    view,
    bend,
    svg('feColorMatrix', {
      in: 'map',
      values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0',
      result: 'mask',
    }),
    svg('feComposite', { in: 'bent', in2: 'mask', operator: 'in', result: 'rim' }),
    svg('feComposite', { in: 'rim', in2: 'body', operator: 'over' }),
  )
  defs.append(filter)
  let timer = 0
  function disable() {
    element.removeAttribute('data-popup-optics')
    element.style.removeProperty('--popup-refraction')
  }
  map.onerror = disable
  const resize = new ResizeObserver(([entry]) => {
    clearTimeout(timer)
    const { inlineSize: width, blockSize: height } = entry.borderBoxSize[0]
    if (!width || !height) return
    // Stretch the last field while a panel expands. Rebuild only at rest.
    map.setAttribute('width', String(width))
    map.setAttribute('height', String(height))
    const draw = () => {
      if (element.dataset.closing) return
      const radius = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0
      const image = rimImage(width, height, radius)
      if (!image) return disable()
      bend.setAttribute('scale', String(image.scale))
      map.setAttribute('href', image.href)
      element.style.setProperty('--popup-refraction', 'url("#' + id + '")')
      element.setAttribute('data-popup-optics', '')
    }
    if (map.hasAttribute('href')) timer = window.setTimeout(draw, 100)
    else draw()
  })
  resize.observe(element, { box: 'border-box' })
  return {
    setBlur,
    view,
    remove() {
      clearTimeout(timer)
      resize.disconnect()
      map.onerror = null
      disable()
      filter.remove()
    },
  }
}

// A single preference drives the full-page canvas and all of its popups.
const transparency = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')
function watchTransparency(update: () => void) {
  transparency.addEventListener('change', update)
  return () => transparency.removeEventListener('change', update)
}
const isOpaque = () => transparency.matches

export function usePopupOptics(root: RefObject<HTMLElement | null>) {
  const opaque = useSyncExternalStore(watchTransparency, isOpaque)
  useLayoutEffect(() => {
    if (opaque) return
    const host = root.current
    // WebKit and Gecko can parse a URL here without applying the SVG to the backdrop.
    if (!host) return
    const refract = /\b(?:Chrome|Chromium)\//.test(navigator.userAgent) &&
      window.ResizeObserver && window.SVGFEDisplacementMapElement &&
      CSS.supports('backdrop-filter', 'url("#lens")')
    const sheet = svg('svg', { class: 'aeris-popup-filters', 'aria-hidden': 'true', focusable: 'false' })
    const defs = svg('defs')
    sheet.append(defs)
    const active = new Map<HTMLElement, { setBlur?(value: number): void; remove(): void }>()
    // A notice can stay open under a menu, or a confirmation over its
    // parent dialog. Reuse one canvas per concurrent surface, never per row.
    const idle: HTMLCanvasElement[] = []
    let warmup = 0
    function scheduleWarmup() {
      if (!host?.hasAttribute('data-arriving') && typeof window.requestIdleCallback === 'function')
        warmup = window.requestIdleCallback(warm)
    }
    function warm() {
      if (idle.length || active.size || !host?.isConnected || document.hidden) return
      const layer = document.createElement('canvas')
      try {
        warmLayer(layer, host.dataset.background)
        idle.push(layer)
      } catch {
        disposeLayer(layer)
      }
    }
    function acquire() {
      const layer = idle.pop() ?? document.createElement('canvas')
      layer.className = 'form-optics'
      layer.setAttribute('aria-hidden', 'true')
      layer.style.top = '0px'
      return layer
    }
    // Even the clearest popup sits over another layer of text.
    const frost = () => {
      const offset = parseFloat(host.style.getPropertyValue('--frost')) || 0
      return 8 + (offset < 0 ? offset * .5 : offset)
    }
    let blur = frost()
    const style = new MutationObserver(() => {
      const next = frost()
      if (blur === next) return
      blur = next
      for (const effect of active.values()) effect.setBlur?.(blur)
    })
    const attach = (element: HTMLElement) => {
      if (active.has(element)) return
      const effect = refract ? lens(element, defs, blur) : undefined
      const release = followRim(element, effect?.view)
      const layer = acquire()
      element.append(layer)
      const form = createLoginOptics(element, layer)
      active.set(element, {
        setBlur: effect?.setBlur,
        remove() {
          form.destroy()
          layer.remove()
          if (idle.length < 3) idle.push(layer)
          else disposeLayer(layer)
          release()
          effect?.remove()
        },
      })
    }
    const inspect = (node: Node) => {
      if (!(node instanceof HTMLElement) || !host.contains(node)) return
      if (node.matches(popups)) attach(node)
      node.querySelectorAll<HTMLElement>(popups).forEach(attach)
    }
    const tree = new MutationObserver((changes) => {
      for (const [element, effect] of active) {
        if (host.contains(element) && element.matches(popups)) continue
        effect.remove()
        active.delete(element)
      }
      for (const change of changes) {
        if (change.attributeName === 'data-arriving') scheduleWarmup()
        else if (change.type === 'attributes') inspect(change.target)
        else change.addedNodes.forEach(inspect)
      }
    })
    function stop() {
      if (warmup) window.cancelIdleCallback(warmup)
      style.disconnect()
      tree.disconnect()
      for (const effect of active.values()) effect.remove()
      active.clear()
      idle.splice(0).forEach(disposeLayer)
      sheet.remove()
    }
    if (refract) {
      document.body.append(sheet)
      blur = frost()
      style.observe(host, { attributeFilter: ['style'] })
    }
    tree.observe(host, { childList: true, subtree: true, attributeFilter: ['open', 'data-arriving'] })
    inspect(host)
    scheduleWarmup()
    return stop
  }, [root, opaque])
  return { opaque }
}
