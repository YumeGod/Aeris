import { advanceLight } from '../optics/hover.ts'
import { reducedMotionQuery } from '../../motion/motion.ts'
import { defaultBackground, defaultPreferences } from '../../domain/model.ts'
import { skyCrop } from '../appearance.ts'
import { advanceTilt, entryTilt, glassWave, waveDuration } from '../optics/glassWave.ts'
import { frameBudget } from './frameBudget.ts'
import { lightStep, popupSurfaces } from '../optics/controlOptics.ts'
import { menuLens } from '../optics/menuLens.ts'
import { controlLayout, type GlassWorkspace } from './controlLayout.ts'
import { controlLayer, disposeLayer, photoSource, type ControlScene } from './controlScene.ts'

export type { GlassWorkspace } from './controlLayout.ts'
export { disposeLayer, warmLayer } from './controlScene.ts'

export function createLoginOptics(host: HTMLElement, layer?: HTMLCanvasElement, workspace?: GlassWorkspace) {
  const overlay = !!layer
  const mail = host.closest<HTMLElement>('.mail') ?? host
  let background = mail.dataset.background ?? defaultBackground
  const glint = () => Number(mail.style.getPropertyValue('--interaction-light') || defaultPreferences.highlightStrength / 100)
  const waveStrength = () => Number(mail.style.getPropertyValue('--wave-strength') || defaultPreferences.waveStrength)
  const element = layer ?? workspace?.canvas ?? host.querySelector<HTMLCanvasElement>('canvas.login-canvas')
  const resources = element && controlLayer(element, overlay, !!workspace)
  if (!element || !resources) return { refresh() {}, destroy() {} }
  const canvas = element, layerScene = resources, gl = resources.gl
  const cursor = host.matches('.login-page,dialog,.popover,.am-contacts,.notice') ? menuLens(host) : undefined
  const folders = overlay && host.matches('.pop-folders')
  let folding = false
  let foldSize: { width: number; height: number } | undefined
  const events = new AbortController()
  const { signal } = events
  const reduced = matchMedia(reducedMotionQuery)
  const budget = frameBudget()
  const sky = new Image(), water = new Image()
  const geometry = controlLayout(host, overlay, gl, reduced, owns, cursor, workspace)
  const input = workspace?.input ?? cursor?.input
  const opticalClass = workspace ? 'adm-optical' : 'login-optical'
  let scene: ControlScene | undefined
  let frame = 0, last = 0, animated = false
  let overPopup = false
  let point: { x: number; y: number } | null = null
  let press: { x: number; y: number; time: number } | undefined
  let light: ReturnType<typeof advanceLight>
  let tilt: ReturnType<typeof advanceTilt> = overlay ? undefined : entryTilt
  let gazeX = 0, gazeY = 0
  const theme = () => Number(mail.dataset.night === 'true')
  let night = theme()

  // Nested popups have their own canvas. Their moving rims, scroll and
  // hover transitions must not keep the larger scene underneath awake.
  function owns(target: EventTarget | null) {
    return target === host || target === mail || !(target instanceof Element) ||
      target.closest(popupSurfaces) === (overlay ? host : null)
  }
  function refresh() {
    if (frame || !scene || signal.aborted || document.hidden) return
    frame = requestAnimationFrame(draw)
  }
  function layout() {
    observer.disconnect()
    observer.observe(host)
    geometry.observe(observer)
    animated = true
    refresh()
  }
  function draw(now: number) {
    frame = 0
    const u = scene
    if (!u || document.hidden || gl.isContextLost()) return
    if (overlay) {
      let top = host.scrollTop
      // An absolutely positioned canvas mustn't hold the old scroll range
      // open after the last real item moves up underneath it.
      if (folders && top > 0) {
        const end = canvas.previousElementSibling
        if (end instanceof HTMLElement && end.classList.contains('rail-group')) {
          const bottom = end.offsetTop + end.offsetHeight + parseFloat(getComputedStyle(host).paddingBottom)
          top = Math.min(top, Math.max(0, bottom - host.clientHeight))
        }
      }
      const y = top + 'px'
      if (canvas.style.top !== y) canvas.style.top = y
    }
    const stage = canvas.getBoundingClientRect()
    const { width, height } = stage
    if (!width || !height) return
    const dt = Math.min(.05, last ? (now - last) / 1000 : 1 / 60)
    last = now
    const target = theme()
    const step = lightStep(dt, !reduced.matches)
    night += (target - night) * step
    if (Math.abs(target - night) < .002) night = target
    const local = point && { x: point.x - stage.left, y: point.y - stage.top }
    light = reduced.matches ? undefined : advanceLight(light, local, dt)
    const drift = reduced.matches ? 1 : 1 - Math.exp(-dt * 9)
    const targetX = light?.tracking ? light.x / width - .5 : 0
    const targetY = light?.tracking ? light.y / height - .5 : 0
    gazeX += (targetX - gazeX) * drift
    gazeY += (targetY - gazeY) * drift
    gl.uniform2f(u.gaze, gazeX, gazeY)
    tilt = reduced.matches ? undefined : advanceTilt(tilt, light?.slipX ?? 0, light?.slipY ?? 0, dt)
    gl.uniform2f(u.tilt, tilt?.x ?? 0, tilt?.y ?? 0)

    const sample = geometry.measure(u, stage, now, dt, step, animated)
    // Allocate both GPU targets once per disclosure or dialog transform.
    // The shader still samples the moving surface in viewport pixels.
    if (folding && !foldSize) {
      let full = canvas.clientHeight
      for (const panel of host.querySelectorAll<HTMLElement>('.rail-panel')) {
        const items = panel.querySelector<HTMLElement>('.rail-items')
        if (items) full += Math.max(0, items.offsetHeight - panel.offsetHeight)
      }
      foldSize = { width: canvas.clientWidth, height: Math.min(window.innerHeight, full) }
    }
    const areaW = foldSize?.width ?? (overlay ? canvas.clientWidth : width)
    const areaH = foldSize?.height ?? (overlay ? canvas.clientHeight : height)
    const pixels = areaW < 700 ? 1_250_000 : 2_800_000
    const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(pixels / (areaW * areaH)), 4096 / Math.max(areaW, areaH))
    const w = Math.max(1, Math.round(areaW * ratio)), h = Math.max(1, Math.round(areaH * ratio))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    gl.uniform2f(u.size, width, height)
    gl.uniform2f(u.crop, ...skyCrop(width, height))
    gl.uniform1f(u.dpr, Math.min(w / width, h / height))
    gl.uniform1f(u.glint, glint())
    gl.uniform1f(u.night, night)
    gl.uniform2f(u.pointer, light?.x ?? 0, light?.y ?? 0)
    gl.uniform2f(u.slip, light?.slipX ?? 0, light?.slipY ?? 0)
    gl.uniform1f(u.presence, light?.presence ?? 0)
    const elapsed = press ? now - press.time : Infinity
    if (reduced.matches || elapsed >= waveDuration) press = undefined
    const wave = glassWave(elapsed, !!press, waveStrength())
    gl.uniform2f(u.waveCenter, (press?.x ?? 0) - stage.left, (press?.y ?? 0) - stage.top)
    gl.uniform1f(u.travel, wave.travel)
    gl.uniform1f(u.impact, wave.impact)
    geometry.upload(u, stage, sample)
    const moving = light && (!light.tracking || light.presence < .998 || Math.hypot(light.slipX, light.slipY) > .003)
    const opening = host.hasAttribute('data-opening') && host.dataset.opening !== 'false'
    if (animated && !folding && !geometry.pulsing && !opening) animated = geometry.hasAnimations()
    const drifting = Math.abs(gazeX-targetX) + Math.abs(gazeY-targetY) > .001
    const active = animated || folding || geometry.pulsing || press || tilt || moving || sample.moving ||
      drifting || target !== night || (opening && !reduced.matches)
    const scale = active && !reduced.matches ? budget.scale(now, w * h) : 1
    if (!u.render(w, h, scale)) return fallback()
    if (overlay ? !host.hasAttribute('data-control-optics') : !host.classList.contains(opticalClass)) {
      // render() already checks framebuffer completeness on allocation.
      // A synchronous getError here waits for the first two full draws.
      if (gl.isContextLost()) return fallback()
      if (overlay) host.setAttribute('data-control-optics', '')
      else host.classList.add(opticalClass)
    }
    if (active) refresh()
    else {
      budget.rest()
      last = 0
    }
  }

  function fallback() {
    cancelAnimationFrame(frame)
    frame = 0
    scene?.dispose()
    scene = undefined
    if (overlay) host.removeAttribute('data-control-optics')
    else host.classList.remove(opticalClass)
  }
  let compiling = 0
  function initialize() {
    if (scene || signal.aborted || document.hidden || gl.isContextLost() || !sky.naturalWidth || !water.complete) return
    try {
      scene = layerScene.initialize(sky, water, background)
      if (!scene) {
        if (!compiling) compiling = requestAnimationFrame(() => { compiling = 0; initialize() })
        return
      }
      layout()
    } catch (err) {
      console.warn('Aeris control optics', err)
      fallback()
    }
  }
  function release() {
    point = null
    refresh()
  }
  function follow(event: PointerEvent) {
    if (!owns(event.target)) {
      if (!overPopup) release()
      overPopup = true
      return
    }
    overPopup = false
    input?.(false, event)
    refresh()
    if (reduced.matches) return
    point = { x: event.clientX, y: event.clientY }
    if (event.type === 'pointerdown' && event.isPrimary && event.button === 0 && waveStrength()) {
      press = { ...point, time: performance.now() }
    }
  }
  const observer = new ResizeObserver(refresh)
  const mutations = new MutationObserver(records => {
    records = records.filter(r => r.attributeName === 'open' || owns(r.target))
    if (!records.length) return
    if (background !== (mail.dataset.background ?? defaultBackground)) loadSky()
    // A Web Animations reversal has no CSS transitionstart event.
    if (overlay && records.some(r => r.attributeName === 'data-closing' || r.attributeName === 'data-leaving')) animated = true
    if (folders && records.some(r => r.attributeName === 'data-flowing' || r.type === 'childList')) {
      folding = !!host.querySelector('.rail-group[data-flowing]')
      if (!folding) foldSize = undefined
    }
    if (records.some(r => (r.attributeName === 'inert' || r.attributeName === 'data-resize-by') && r.target instanceof HTMLElement &&
      r.target.classList.contains('login-suffix'))) animated = true
    const changed = records.find(record => record.attributeName === 'data-flow')?.target
    if (changed instanceof HTMLElement && changed.matches('.login-shell, .login-add')) {
      const mode = changed.dataset.flow
      if (!reduced.matches && (mode === 'expand' || mode === 'return')) geometry.transition(mode)
      animated = true
    }
    if (records.some(record => record.type === 'childList' || record.attributeName === 'class' || record.attributeName === 'open')) layout()
    else refresh()
  })
  mutations.observe(host, { subtree: true, childList: true, attributes: true,
    attributeFilter: ['data-night', 'data-opening', 'data-flow', 'class', 'style', 'hidden', 'inert', 'open', 'aria-hidden', 'data-resize-by',
      'aria-selected', 'aria-pressed', 'data-active', 'data-navigating', ...(folders ? ['data-flowing'] : []),
      ...(overlay ? ['data-closing', 'data-leaving'] : [])] })
  if (overlay) mutations.observe(mail, { attributeFilter: ['data-night', 'style', 'data-background'] })
  function refreshOwn(event: Event) {
    if (owns(event.target)) refresh()
  }
  for (const name of ['animationstart', 'transitionrun', 'transitionstart']) {
    host.addEventListener(name, event => {
      if (!owns(event.target)) return
      animated = true
      refresh()
    }, { signal })
  }
  for (const name of ['animationend', 'animationcancel', 'transitionend', 'transitioncancel', 'change', 'focusout'])
    host.addEventListener(name, refreshOwn, { signal })
  host.addEventListener('pointermove', follow, { signal, passive: true })
  host.addEventListener('click', event => {
    if (!owns(event.target)) return
    cursor?.commit(event.target)
    refresh()
  }, { signal, capture: true })
  host.addEventListener('keydown', event => {
    if (!owns(event.target)) return
    input?.(true)
    refresh()
  }, { signal, capture: true })
  host.addEventListener('focusin', e => {
    if (!owns(e.target)) return
    if (e.target instanceof Element && e.target.matches(':focus-visible')) input?.(true)
    refresh()
  }, { signal })
  host.addEventListener('pointerdown', follow, { signal, passive: true })
  host.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') release() }, { signal })
  host.addEventListener('pointerleave', release, { signal })
  host.addEventListener('pointercancel', release, { signal })
  host.addEventListener('scroll', refreshOwn, { signal, capture: true, passive: true })
  window.addEventListener('blur', release, { signal })
  window.addEventListener('resize', refresh, { signal })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(compiling)
      frame = compiling = last = 0
      budget.rest()
    } else initialize()
    release()
  }, { signal })
  reduced.addEventListener('change', release, { signal })
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); layerScene.contextLost(); fallback() }, { signal })
  canvas.addEventListener('webglcontextrestored', initialize, { signal })
  function loadSky() {
    background = mail.dataset.background ?? defaultBackground
    sky.src = photoSource(background)
  }
  scene = layerScene.take(background)
  if (scene) layout()
  let loaded = scene ? background : ''
  sky.onload = () => {
    if (loaded === background) return
    loaded = background
    if (!scene) return initialize()
    scene.setSky(background, sky)
    refresh()
  }
  water.onload = water.onerror = initialize
  loadSky()
  water.src = import.meta.env.BASE_URL + 'aurora.svg'
  return {
    refresh,
    destroy() {
      events.abort()
      cancelAnimationFrame(compiling)
      if (!overlay) disposeLayer(canvas)
      sky.onload = water.onload = water.onerror = null
      observer.disconnect()
      mutations.disconnect()
      if (overlay && scene && loaded === background && !gl.isContextLost()) {
        layerScene.retain(background, scene)
        scene = undefined
      }
      fallback()
    },
  }
}
