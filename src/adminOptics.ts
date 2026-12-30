import { useLayoutEffect, type RefObject } from 'react'
import { controlRole, focusAmount, lightStep, popupSurfaces } from './controlOptics.ts'
import { createLoginOptics, type GlassWorkspace } from './loginOptics.ts'
import { menuLens } from './menuLens.ts'
import './adminOptics.css'

type Frame = ReturnType<GlassWorkspace['step']>
type Clip = { left: number; right: number; top: number; bottom: number }
type Strip = { mode: string; lens: ReturnType<typeof menuLens> }
const flow = ':is([data-adm-flow], [data-adm-lens="field"])'

function radiusOf(node: HTMLElement, rect: DOMRect) {
  const radius = getComputedStyle(node).borderTopLeftRadius
  const limit = Math.min(rect.width, rect.height) / 2
  return Math.min(limit, radius.endsWith('%') ? limit * parseFloat(radius) / 50 : parseFloat(radius) || 0)
}

// The sidebar and the current view share one illuminated scene. A popup
// owns a separate surface and must never be baked into the panes below.
function workspace(host: HTMLElement, canvas: HTMLCanvasElement): GlassWorkspace {
  const focus = new WeakMap<HTMLElement, number>()
  let panels: HTMLElement[], controls: HTMLElement[]
  let byKey = false
  let strips = new Map<HTMLElement, Strip>()
  function layout(observer: ResizeObserver) {
    const find = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)]
      .filter(node => !node.closest(popupSurfaces))
    panels = find('[data-adm-panel]')
    controls = find('[data-adm-lens], .adm-tools button.glass-select')
    const next = new Map<HTMLElement, Strip>()
    for (const node of find(flow)) {
      const value = node.dataset.admFlow
      const mode = node.dataset.admLens === 'field' ? 'field'
        : value === 'horizontal' || value === 'rows' ? value : 'vertical'
      if (mode === 'field' && !node.querySelector('button')) continue
      const previous = strips.get(node)
      next.set(node, previous?.mode === mode ? previous : {
        mode, lens: menuLens(node, mode === 'field' ? 'horizontal' : mode),
      })
    }
    strips = next
    for (const node of [...panels, ...controls, ...strips.keys()]) observer.observe(node)
  }

  function input(keyboard: boolean, event?: PointerEvent) {
    byKey = keyboard
    for (const { lens } of strips.values()) lens.input(keyboard, event)
  }

  const step: GlassWorkspace['step'] = (stage, dt, reduced, fade, { boxes, profiles, limits, sides }) => {
    const viewport = { left: -16, top: -16, right: stage.width + 16, bottom: stage.height + 16 }
    const frame: Frame = { count: 0, moving: false, panels: [], drop: undefined, dropSides: [viewport.left, viewport.right] }
    const clips = new Map<Element, Clip>()
    function clipFor(node: HTMLElement) {
      const scroll = node.closest('[data-adm-scroll]')
      if (!scroll) return viewport
      let clip = clips.get(scroll)
      if (!clip) {
        const r = scroll.getBoundingClientRect()
        clip = { left: r.left - stage.left, right: r.right - stage.left,
          top: r.top - stage.top, bottom: r.bottom - stage.top }
        clips.set(scroll, clip)
      }
      return clip
    }
    function put(x: number, y: number, rx: number, ry: number, radius: number,
      alpha: number, role: number, strength: number, clip: Clip) {
      const i = frame.count
      if (i * 4 >= boxes.length || alpha < .001 || rx <= 0 || ry <= 0 ||
        x + rx < clip.left || x - rx > clip.right || y + ry < clip.top || y - ry > clip.bottom) return
      boxes.set([x, y, rx, ry], i * 4)
      profiles.set([radius, alpha, role, strength], i * 4)
      limits.set([clip.top, clip.bottom], i * 2)
      sides.set([clip.left, clip.right], i * 2)
      frame.count++
    }
    for (const node of panels) {
      const r = node.getBoundingClientRect()
      const alpha = fade(node)
      if (alpha < .001 || !r.width || !r.height) continue
      frame.panels.push([r.x - stage.x + r.width / 2, r.y - stage.y + r.height / 2,
        r.width / 2, r.height / 2, radiusOf(node, r), alpha])
    }

    // Reserve the moving pair for the strip under the pointer. Idle
    // selections refract through the same shader without extra canvases.
    const blocked = !!host.querySelector('dialog[open]')
    const active = byKey ? host.ownerDocument.activeElement?.closest(flow) : host.querySelector(flow + ':hover')
    let priority = -1
    const pairs: { pair: Exclude<Frame['drop'], void>; clip: Clip }[] = []
    for (const [node, { lens, mode }] of strips) {
      const amount = fade(node)
      if (amount < .001) continue
      const pair = lens.step(stage, dt, reduced, blocked || (!!active && active !== node))
      if (!pair) continue
      // Melt the password eye and clear-search button into the field rim.
      if (mode === 'field') pair.insideField = true
      frame.moving ||= pair.moving
      const clip = { ...clipFor(node) }
      if (node.scrollWidth > node.clientWidth) {
        const area = node.getBoundingClientRect()
        clip.left = Math.max(clip.left, area.left - stage.left)
        clip.right = Math.min(clip.right, area.right - stage.left)
      }
      clip.top = pair.top = Math.max(pair.top, clip.top)
      clip.bottom = pair.bottom = Math.min(pair.bottom, clip.bottom)
      if (clip.bottom <= clip.top) continue
      if (pair.fixed) pair.fixed.alpha *= amount
      pair.alpha *= amount
      pairs.push({ pair, clip })
      const score = pair.alpha + (node === active ? 2 : 0)
      if (score > priority) {
        priority = score
        frame.drop = pair
        frame.dropSides = [clip.left, clip.right]
      }
    }
    for (const { pair, clip } of pairs) {
      if (pair === frame.drop || pair.insideField) continue
      const f = pair.fixed
      if (f) put(f.x, f.y, f.rx, f.ry, f.radius, f.alpha, 5, 0, clip)
      put(pair.x, pair.y, pair.rx, pair.ry, pair.radius, pair.alpha, controlRole.tool, 0, clip)
    }
    const dtLight = lightStep(dt, !reduced)
    for (const node of controls) {
      const r = node.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const kind = node.dataset.admLens
      const role = kind === 'field' || kind === 'action' || kind === 'emblem' ? controlRole[kind] : controlRole.tool
      const focused = role === controlRole.field && node.matches(':focus-within')
      const strength = focusAmount(focus.get(node) ?? 0, focused, dtLight)
      focus.set(node, strength)
      frame.moving ||= strength !== +focused
      const gain = role === controlRole.tool ? .72 : role === controlRole.field ? .86 : .98
      put(r.x - stage.x + r.width / 2, r.y - stage.y + r.height / 2, r.width / 2, r.height / 2,
        radiusOf(node, r), fade(node) * gain, role, strength, clipFor(node))
    }
    return frame
  }
  return { canvas, layout, step, input }
}

export function useAdminOptics(root: RefObject<HTMLElement | null>, night: boolean) {
  useLayoutEffect(() => {
    const host = root.current
    const canvas = host?.querySelector<HTMLCanvasElement>(':scope > .adm-canvas')
    if (!host || !canvas) return
    const opaque = matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)')
    let optics: ReturnType<typeof createLoginOptics> | undefined
    const sync = () => {
      optics?.destroy()
      optics = opaque.matches ? undefined : createLoginOptics(host, undefined, workspace(host, canvas))
    }
    sync()
    opaque.addEventListener('change', sync)
    return () => {
      opaque.removeEventListener('change', sync)
      optics?.destroy()
    }
  }, [root])
  // The renderer interpolates theme changes on its existing context.
  useLayoutEffect(() => {
    if (root.current && root.current.dataset.night !== String(night)) root.current.dataset.night = String(night)
  }, [root, night])
}
