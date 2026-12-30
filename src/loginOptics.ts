import { advanceLight } from './hover.ts'
import { fieldDrift } from './motion.ts'
import { defaultBackground, defaultPreferences } from './model.ts'
import { skyCrop, skyPhotos } from './appearance.ts'
import { advanceTilt, entryTilt, glassWave, waveDuration } from './glassWave.ts'
import { checkGlass, glassShaders, linkGlass } from './glassShaders.ts'
import { frameBudget } from './frameBudget.ts'
import { controlRole, focusAmount, formControls, lightStep, popupSurfaces, refractionPower, roleOf } from './controlOptics.ts'
import { bindDrops, menuLens } from './menuLens.ts'
import { resizingDrops, suffixDrops } from './suffixMotion.ts'
import fragment from './login.frag?raw'

// Includes the two corner tools even on the largest server form.
const capacity = 12
const flowDuration = 750
type Lens = { w: number; h: number; curve: number; focus: number }
type Sheet = [number, number, number, number, number, number]
// A two-pane surface can share the environment, pointer simulation and
// adaptive renderer while supplying its own scroll-clipped geometry.
export interface GlassWorkspace {
  canvas: HTMLCanvasElement
  layout: (observer: ResizeObserver) => void
  input: (keyboard: boolean, event?: PointerEvent) => void
  step: (stage: DOMRect, dt: number, reduced: boolean, fade: (el: HTMLElement) => number,
    targets: { boxes: Float32Array; profiles: Float32Array; limits: Float32Array; sides: Float32Array }) => {
      count: number; moving: boolean; panels: Sheet[]
      drop: ReturnType<ReturnType<typeof menuLens>['step']>
      dropSides: [number, number]
    }
}
const formShader = [
  '#define LENS_COUNT ' + capacity,
  '#define FIELD_ROLE ' + controlRole.field + '.0',
  '#define ACTION_ROLE ' + controlRole.action + '.0',
  '#define EMBLEM_ROLE ' + controlRole.emblem + '.0',
  glassShaders, fragment,
].join('\n')

function surfaceContext(canvas: HTMLCanvasElement, overlay: boolean) {
  return canvas.getContext('webgl', {
    alpha: overlay, premultipliedAlpha: false, antialias: false, depth: false, powerPreference: 'low-power',
  })
}

const preparing = new WeakMap<HTMLCanvasElement, {
  gl: WebGLRenderingContext
  parallel: KHR_parallel_shader_compile | null
  program: WebGLProgram
}>()

function prepare(canvas: HTMLCanvasElement, gl: WebGLRenderingContext, workspace = false) {
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const program = linkGlass(gl, workspace ? '#define WORKSPACE\n' + formShader : formShader)
  const pending = { gl, parallel, program }
  preparing.set(canvas, pending)
  return pending
}

function photoSource(background: string) {
  const photo = background === 'mist' || background === 'glow' || background === 'dusk' ? background : defaultBackground
  return import.meta.env.BASE_URL + skyPhotos[photo]
}

// Compile and upload only public textures on one spare canvas. A popup
// opened during warmup can claim the pending program without waiting.
export function warmLayer(canvas: HTMLCanvasElement, background: string = defaultBackground) {
  const gl = surfaceContext(canvas, true)
  if (!gl || gl.isContextLost()) return
  const pending = prepare(canvas, gl)
  const sky = new Image(), water = new Image()
  const ready = () => {
    if (document.hidden || canvas.isConnected || preparing.get(canvas) !== pending || gl.isContextLost()) return
    if (!sky.naturalWidth || !water.complete) return
    const { parallel, program } = pending
    if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      requestAnimationFrame(ready)
      return
    }
    preparing.delete(canvas)
    try {
      const scene = build(gl, program, sky, water.naturalWidth ? water : sky, background, true)
      cached.set(canvas, { background, scene })
    } catch {
      // The actual dialog still has the regular initialization and CSS fallback.
    }
  }
  sky.onload = water.onload = water.onerror = ready
  sky.src = photoSource(background)
  water.src = import.meta.env.BASE_URL + 'aurora.svg'
}

function build(gl: WebGLRenderingContext, program: WebGLProgram, sky: HTMLImageElement, water: HTMLImageElement,
  background: string, overlay: boolean) {
  const buffer = gl.createBuffer()
  const paneFrame = gl.createFramebuffer()
  const paneTexture = gl.createTexture()
  const textures: WebGLTexture[] = []
  const dispose = () => {
    textures.forEach(t => gl.deleteTexture(t))
    gl.deleteFramebuffer(paneFrame)
    gl.deleteTexture(paneTexture)
    gl.deleteBuffer(buffer)
    gl.useProgram(null)
    gl.deleteProgram(program)
  }
  try {
    if (!buffer || !paneFrame || !paneTexture) throw Error('WebGL initialization failed')
    checkGlass(gl, program)
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    const uniform = (name: string) => gl.getUniformLocation(program, name)
    gl.uniform1f(uniform('power'), refractionPower)
    const region = uniform('readRegion')
    gl.uniform1i(uniform('overlay'), +overlay)
    const edge = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 2048)
    // WebGL 1 requires power-of-two textures for the sky mipmaps.
    function uploadImage(unit: number, image: HTMLImageElement) {
      const upload = document.createElement('canvas')
      upload.width = Math.min(edge, overlay ? 512 : unit === 0 ? 2048 : 1024)
      upload.height = upload.width / 2
      const context = upload.getContext('2d')
      if (!context) throw Error('Texture upload unavailable')
      context.drawImage(image, 0, 0, upload.width, upload.height)
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, textures[unit])
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, upload)
      upload.width = upload.height = 1
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    }
    function setSky(name: string, image: HTMLImageElement) {
      gl.uniform1f(uniform('aurora'), +(name === 'aurora'))
      gl.uniform1f(uniform('plain'), +(name === 'plain' || name === 'wallpaper'))
      gl.uniform2f(uniform('palette'), +(name === 'mist'), +(name === 'dusk'))
      uploadImage(0, image)
      gl.activeTexture(gl.TEXTURE2)
    }
    for (const name of ['scenery', 'water']) {
      const texture = gl.createTexture()
      if (!texture) throw Error('Texture unavailable')
      gl.uniform1i(uniform(name), textures.length)
      textures.push(texture)
    }
    uploadImage(1, water)
    setSky(background, sky)
    gl.bindTexture(gl.TEXTURE_2D, paneTexture)
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    const below = uniform('below'), controlsPass = uniform('controlsPass')
    let width = 0, height = 0
    function render(w: number, h: number, scale: number) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, paneFrame)
      if (width !== w || height !== h) {
        width = w
        height = h
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, paneTexture, 0)
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          return false
        }
      }
      // Let the moving pane adapt independently. The second pass keeps
      // the small field rims and the button highlights at display density.
      const pw = Math.max(1, Math.round(w * scale)), ph = Math.max(1, Math.round(h * scale))
      gl.viewport(0, 0, pw, ph)
      gl.uniform4f(region, pw / w, ph / h, (pw - .5) / w, (ph - .5) / h)
      // Never bind the active render target as a sampler in the first pass.
      gl.uniform1i(below, 0)
      gl.uniform1i(controlsPass, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.uniform1i(below, 2)
      gl.uniform1i(controlsPass, 1)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      return true
    }
    return {
      setSky, glint: uniform('glintGain'), limits: uniform('limits[0]'),
      drops: bindDrops(gl, program), innerDrop: uniform('innerDrop'),
      dispose, render, size: uniform('size'), crop: uniform('skyCrop'), gaze: uniform('gaze'), night: uniform('night'), dpr: uniform('dpr'),
      pointer: uniform('pointer'), slip: uniform('slip'), presence: uniform('presence'),
      tilt: uniform('tilt'), waveCenter: uniform('waveCenter'), travel: uniform('travel'), impact: uniform('impact'),
      shell: uniform('shell'), pane: uniform('pane'), flow: uniform('flow'), bounds: uniform('bounds'),
      toolBounds: uniform('toolBounds'),
      wing: uniform('wing'), wingPane: uniform('wingPane'), sides: uniform('sides[0]'), dropSides: uniform('dropSides'),
      lenses: uniform('lenses[0]'), profiles: uniform('profiles[0]'), count: uniform('count'),
    }
  } catch (err) {
    dispose()
    throw err
  }
}

// A released surface keeps only the renderer and two public environment maps.
// Pointer history, form geometry and event listeners belong to the old host.
const cached = new WeakMap<HTMLCanvasElement, { background: string; scene: ReturnType<typeof build> }>()

export function disposeLayer(layer: HTMLCanvasElement) {
  const pending = preparing.get(layer)
  pending?.gl.deleteProgram(pending.program)
  preparing.delete(layer)
  cached.get(layer)?.scene.dispose()
  cached.delete(layer)
}

export function createLoginOptics(host: HTMLElement, layer?: HTMLCanvasElement, workspace?: GlassWorkspace) {
  const overlay = !!layer
  const mail = host.closest<HTMLElement>('.mail') ?? host
  let background = mail.dataset.background ?? defaultBackground
  const glint = () => Number(mail.style.getPropertyValue('--interaction-light') || defaultPreferences.highlightStrength / 100)
  const waveStrength = () => Number(mail.style.getPropertyValue('--wave-strength') || defaultPreferences.waveStrength)
  const element = layer ?? workspace?.canvas ?? host.querySelector<HTMLCanvasElement>('canvas.login-canvas')
  const context = element && surfaceContext(element, overlay)
  if (!element || !context) return { refresh() {}, destroy() {} }
  const canvas = element, gl = context
  const cursor = host.matches('.login-page,dialog,.popover,.am-contacts,.notice') ? menuLens(host) : undefined
  const folders = overlay && host.matches('.pop-folders')
  let folding = false
  let foldSize: { width: number; height: number } | undefined
  const events = new AbortController()
  const { signal } = events
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const budget = frameBudget()
  const sky = new Image(), water = new Image()
  const profiles = new Float32Array(4 * capacity), boxes = new Float32Array(4 * capacity)
  const limits = new Float32Array(2 * capacity)
  const targets = workspace && { boxes, profiles, limits, sides: new Float32Array(2 * capacity) }
  const input = workspace?.input ?? cursor?.input
  const opticalClass = workspace ? 'adm-optical' : 'login-optical'
  const focus = new WeakMap<HTMLElement, number>()
  const pulses: { start: number; direction: number }[] = []
  // Carry only glass geometry through a form swap, never field values.
  const live = new Map<string, Lens>()
  let transit: { source: Map<string, Lens>; start?: number } | undefined
  let scene: ReturnType<typeof build> | undefined
  let shell: HTMLElement | null
  let tools: HTMLElement | null
  let viewport: Element | null
  let controls: HTMLElement[]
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
    workspace?.layout(observer)
    shell = workspace ? null : host.querySelector<HTMLElement>('.login-shell')
    tools = shell && host.querySelector<HTMLElement>('.login-tools')
    viewport = overlay ? host.querySelector('.aeris-connect .connect-body, .pref-scroll') : null
    controls = workspace ? [] : [...host.querySelectorAll<HTMLElement>(formControls)].filter(owns)
    if (shell) controls.unshift(shell)
    for (const node of controls) observer.observe(node)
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

    // Superpose the two travelling phases on a quick reversal. Neither
    // changing direction nor releasing the pointer should reset the contour.
    if (reduced.matches) pulses.length = 0
    let fx = 0, fy = 0
    for (let i = pulses.length - 1; i >= 0; --i) {
      const { start, direction } = pulses[i]
      const t = Math.max(0, (now - start) / flowDuration)
      if (t >= 1) { pulses.splice(i, 1); continue }
      const strength = Math.sin(Math.PI * t) ** 2
      const phase = direction * (t - .5) * 5.6
      fx += strength * Math.cos(phase)
      fy += strength * Math.sin(phase)
    }
    const amplitude = Math.max(1, Math.hypot(fx, fy))
    gl.uniform2f(u.flow, fx / amplitude, fy / amplitude)

    // Carry geometry across the form swap. Opacity always comes from the
    // current label so no bare glass buttons remain between the two forms.
    if (transit && transit.start === undefined && !host.querySelector('.login-content[inert]')) transit.start = now
    const progress = transit?.start === undefined ? 0 : Math.min(1, (now - transit.start) / 420)
    if (progress === 1 || reduced.matches) transit = undefined
    const carry = (1 - progress) ** 4
    live.clear()
    const fades = new Map<HTMLElement, number>()
    function fade(node: HTMLElement | null): number {
      if (!node || node === host) return 1
      const known = fades.get(node)
      if (known !== undefined) return known
      const css = getComputedStyle(node)
      const amount = node.hidden || css.display === 'none' || css.visibility === 'hidden'
        ? 0 : Number(css.opacity) * fade(node.parentElement)
      fades.set(node, amount)
      return amount
    }
    let count = 0, left = width, right = 0, top = height, bottom = 0
    let opacity = overlay ? 1 : 0, radius = 38, focusing = false
    if (overlay) {
      radius = parseFloat(getComputedStyle(host).borderTopLeftRadius) || 18
      gl.uniform4f(u.shell, width / 2, height / 2, width / 2, height / 2)
    }
    const sceneFrame = targets && workspace?.step(stage, dt, reduced.matches, fade, targets)
    if (sceneFrame) {
      const [primary, secondary] = sceneFrame.panels
      if (primary) {
        gl.uniform4f(u.shell, primary[0], primary[1], primary[2], primary[3])
        radius = primary[4]
        opacity = primary[5]
      }
      if (secondary) {
        gl.uniform4f(u.wing, secondary[0], secondary[1], secondary[2], secondary[3])
        gl.uniform2f(u.wingPane, secondary[4], secondary[5])
      } else gl.uniform2f(u.wingPane, 0, 0)
      gl.uniform2f(u.dropSides, ...sceneFrame.dropSides)
      gl.uniform2fv(u.sides, targets.sides)
      count = sceneFrame.count
      for (let i = 0; i < count * 4; i += 4) {
        left = Math.min(left, boxes[i] - boxes[i + 2])
        right = Math.max(right, boxes[i] + boxes[i + 2])
        top = Math.min(top, boxes[i + 1] - boxes[i + 3])
        bottom = Math.max(bottom, boxes[i + 1] + boxes[i + 3])
      }
    }
    const glide = sceneFrame?.drop ?? cursor?.step(stage, dt, reduced.matches)
    let suffix: ReturnType<typeof suffixDrops>
    const clip = viewport && viewport.getBoundingClientRect()
    // Keep the glass inside the unfolding row, including mid-transition reversals.
    const disclosures = new Map<Element, DOMRect>()
    for (const control of controls) {
      if (count === capacity) break
      // Hand the same selected surface to the moving pair while this strip
      // is active. The other strips keep their single quiet, refracting cap.
      if (control === glide?.permanent) continue
      const strip = control.classList.contains('pref-choices')
      const node = strip ? control.querySelector<HTMLElement>('label:has(input:checked)') : control
      if (!node) continue
      const r = node.getBoundingClientRect()
      if (overlay && (r.bottom < stage.top || r.top > stage.bottom)) continue
      const clipped = clip && viewport && viewport.contains(node)
      const disclosure = clipped && node.closest('.pref-password')
      if (disclosure && !disclosures.has(disclosure)) disclosures.set(disclosure, disclosure.getBoundingClientRect())
      const bounds = disclosure && disclosures.get(disclosure)
      const nested = !!bounds
      const clipTop = clipped ? (nested ? Math.max(clip.top, bounds.top) : clip.top) : stage.top - 16
      const clipBottom = clipped ? (nested ? Math.min(clip.bottom, bounds.bottom) : clip.bottom) : stage.bottom + 16
      if (clipped && (clipBottom <= clipTop || r.bottom < clipTop || r.top > clipBottom)) continue
      const track = node.dataset.track
      const from = track && transit?.source.get(track)
      if (!r.width || !r.height || (!from && fade(node) < .001)) continue
      const corner = getComputedStyle(node).borderTopLeftRadius
      const scale = corner.endsWith('%') ? Math.min(r.width, r.height) / 100 :
        Math.min(r.width / Math.max(1, node.offsetWidth), r.height / Math.max(1, node.offsetHeight))
      const curve = Math.min(r.width / 2, r.height / 2, (parseFloat(corner) || 0) * scale)
      const x = r.left - stage.left + r.width / 2, y = r.top - stage.top + r.height / 2
      if (node === shell) {
        gl.uniform4f(u.shell, x, y, r.width / 2, r.height / 2)
        opacity = fade(node)
        radius = curve
      } else {
        // The two tools travel with the scroll viewport, independently of
        // the card's entrance and expansion into the inbox.
        const cornerTool = tools?.contains(node)
        const amount = cornerTool ? fade(node) : Math.min(1, fade(node) / (fade(shell?.parentElement ?? null) || 1))
        if (animated && !reduced.matches && node.classList.contains('account-address')) {
          const label = node.querySelector<HTMLElement>('.login-suffix')
          if (label) {
            const style = getComputedStyle(label)
            const phase = Number(style.getPropertyValue('--suffix-phase'))
            const delta = label.dataset.resizeBy
            const right = x + r.width / 2
            if (phase > 0 && phase < 1) suffix = suffixDrops(phase, label.offsetWidth, right, y, amount)
            if (delta !== undefined && phase < .28) {
              const swap = Number(style.getPropertyValue('--suffix-swap'))
              const drop = resizingDrops(swap, Number(delta), parseFloat(style.width), right, y, amount)
              if (!suffix) suffix = drop
              else {
                // Handing off to a typed @ must not extinguish the moving rim.
                suffix.alpha = Math.max(suffix.alpha, drop.alpha * (1 - phase / .28))
              }
            }
          }
        }
        const role = roleOf(node)
        const focused = role === controlRole.field && node.matches(':focus-within')
        const strength = focusAmount(focus.get(node) ?? 0, focused, step)
        focus.set(node, strength)
        if (strength !== +focused) focusing = true
        const lens = { w: r.width / 2, h: r.height / 2, curve, focus: strength }
        if (from) {
          lens.w += fieldDrift(from.w - lens.w, 'halfWidth') * carry
          lens.h += fieldDrift(from.h - lens.h, 'halfHeight') * carry
          lens.curve = Math.min(lens.h, lens.w, curve + (from.curve - curve) * carry)
          lens.focus += (from.focus - strength) * carry
        }
        if (track) live.set(track, lens)
        if (overlay) {
          limits[count * 2] = clipTop - stage.top
          limits[count * 2 + 1] = clipBottom - stage.top
        }
        boxes.set([x, y, lens.w, lens.h], 4 * count)
        const entering = transit && !cornerTool && !from && amount < 1 && role !== controlRole.emblem
        // Attenuate only the final sample of controls embedded in a dialog.
        const fieldGain = .16 + .42 * lens.focus * (1 - (glide?.alpha ?? 0))
        const gain = cornerTool ? .72 : strip ? .66 : overlay ? (role === controlRole.field ? fieldGain : .52) : 1
        profiles.set([lens.curve, amount * gain, entering ? -role : role, lens.focus], 4 * count)
        count++
        if (cornerTool) continue
        left = Math.min(left, x - lens.w)
        right = Math.max(right, x + lens.w)
        top = Math.min(top, y - lens.h)
        bottom = Math.max(bottom, y + lens.h)
      }
    }
    gl.uniform1i(u.innerDrop, +(!!suffix || !!glide?.insideField))
    u.drops(suffix ?? glide)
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
    gl.uniform2f(u.pane, radius, opacity)
    gl.uniform4f(u.bounds, left - 16, top - 16, right + 16, bottom + 16)
    // Keep the empty sky between the toolbar and card out of the lens loop.
    if (tools) {
      const r = tools.getBoundingClientRect()
      gl.uniform4f(u.toolBounds, r.left - stage.left - 16, r.top - stage.top - 16,
        r.right - stage.left + 16, r.bottom - stage.top + 16)
    }
    gl.uniform1i(u.count, count)
    gl.uniform4fv(u.lenses, boxes)
    gl.uniform4fv(u.profiles, profiles)
    if (overlay || workspace) gl.uniform2fv(u.limits, limits)
    const moving = light && (!light.tracking || light.presence < .998 || Math.hypot(light.slipX, light.slipY) > .003)
    const opening = host.hasAttribute('data-opening') && host.dataset.opening !== 'false'
    if (animated && !folding && !pulses.length && !opening) animated = (tools?.parentElement ?? shell?.parentElement ?? host).getAnimations({ subtree: true }).some(a =>
      (a.pending || a.playState === 'running') && Number(a.effect?.getComputedTiming().endTime) < 60_000 &&
      owns((a.effect as KeyframeEffect | null)?.target ?? null))
    const drifting = Math.abs(gazeX-targetX) + Math.abs(gazeY-targetY) > .001
    const active = animated || folding || pulses.length || press || tilt || moving || glide?.moving || sceneFrame?.moving || focusing ||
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
      if (!preparing.has(canvas)) prepare(canvas, gl, !!workspace)
      const { program, parallel } = preparing.get(canvas)!
      if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
        if (!compiling) compiling = requestAnimationFrame(() => { compiling = 0; initialize() })
        return
      }
      preparing.delete(canvas)
      scene = build(gl, program, sky, water.naturalWidth ? water : sky, background, overlay)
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
      if (!reduced.matches && (mode === 'expand' || mode === 'return')) {
        transit = { source: new Map(live) }
        pulses.push({ start: performance.now(), direction: mode === 'expand' ? 1 : -1 })
      }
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
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); preparing.delete(canvas); fallback() }, { signal })
  canvas.addEventListener('webglcontextrestored', initialize, { signal })
  function loadSky() {
    background = mail.dataset.background ?? defaultBackground
    sky.src = photoSource(background)
  }
  const saved = cached.get(canvas)
  if (saved && saved.background === background && !gl.isContextLost() && gl.getParameter(gl.CURRENT_PROGRAM)) {
    cached.delete(canvas)
    scene = saved.scene
    layout()
  } else if (saved) disposeLayer(canvas)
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
        cached.set(canvas, { background, scene })
        scene = undefined
      }
      fallback()
    },
  }
}
