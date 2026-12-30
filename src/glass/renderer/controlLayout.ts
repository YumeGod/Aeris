import { fieldDrift } from '../../motion/motion.ts'
import { resizingDrops, suffixDrops } from '../../motion/suffixMotion.ts'
import { controlRole, focusAmount, formControls, roleOf } from '../optics/controlOptics.ts'
import type { menuLens } from '../optics/menuLens.ts'
import { capacity, type ControlScene } from './controlScene.ts'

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

// A host owns the geometry of its controls, including in-flight reversals.
// These arrays live for the duration of the host, independently of cached GPU resources.
export function controlLayout(
  host: HTMLElement, overlay: boolean, gl: WebGLRenderingContext, reduced: MediaQueryList,
  owns: (target: EventTarget | null) => boolean,
  cursor: ReturnType<typeof menuLens> | undefined, workspace?: GlassWorkspace,
) {
  const profiles = new Float32Array(4 * capacity), boxes = new Float32Array(4 * capacity)
  const limits = new Float32Array(2 * capacity)
  const targets = workspace && { boxes, profiles, limits, sides: new Float32Array(2 * capacity) }
  const focus = new WeakMap<HTMLElement, number>()
  const pulses: { start: number; direction: number }[] = []
  // Carry only glass geometry through a form swap, never field values.
  const live = new Map<string, Lens>()
  let transit: { source: Map<string, Lens>; start?: number } | undefined
  let shell: HTMLElement | null
  let tools: HTMLElement | null
  let viewport: Element | null
  let controls: HTMLElement[]

  function observe(observer: ResizeObserver) {
    workspace?.layout(observer)
    shell = workspace ? null : host.querySelector<HTMLElement>('.login-shell')
    tools = shell && host.querySelector<HTMLElement>('.login-tools')
    viewport = overlay ? host.querySelector('.aeris-connect .connect-body, .pref-scroll') : null
    controls = workspace ? [] : [...host.querySelectorAll<HTMLElement>(formControls)].filter(owns)
    if (shell) controls.unshift(shell)
    for (const node of controls) observer.observe(node)
  }

  function transition(mode: 'expand' | 'return') {
    transit = { source: new Map(live) }
    pulses.push({ start: performance.now(), direction: mode === 'expand' ? 1 : -1 })
  }

  function measure(u: ControlScene, stage: DOMRect, now: number, dt: number, step: number, animated: boolean) {
    const { width, height } = stage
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
    return { count, radius, opacity, left, top, right, bottom, moving: glide?.moving || sceneFrame?.moving || focusing }
  }

  function upload(u: ControlScene, stage: DOMRect, sample: ReturnType<typeof measure>) {
    const { count, radius, opacity, left, top, right, bottom } = sample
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
  }

  function hasAnimations() {
    return (tools?.parentElement ?? shell?.parentElement ?? host).getAnimations({ subtree: true }).some(a =>
      (a.pending || a.playState === 'running') && Number(a.effect?.getComputedTiming().endTime) < 60_000 &&
      owns((a.effect as KeyframeEffect | null)?.target ?? null))
  }

  return { observe, transition, measure, upload, hasAnimations, get pulsing() { return pulses.length > 0 } }
}
