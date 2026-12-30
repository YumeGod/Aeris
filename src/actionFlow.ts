import { menuLens } from './menuLens.ts'

type Drop = Exclude<ReturnType<ReturnType<typeof menuLens>['step']>, void>
const strips = '.inbox-tools, .front .tools, .front .bottom .quick, .front .bottom .move'

// The fallback uses the same spring and fading remnant as the optical pass.
// Only the leading edge gets a rim, even while both silhouettes overlap.
function paint(host: HTMLElement, drop: Drop) {
  const position = ({ x, y, rx, ry }: Drop | NonNullable<Drop['fixed']>) =>
    `translate3d(${x - rx}px,${y - ry}px,0) scale(${rx / 20},${ry / 20})`
  const style = host.style
  host.dataset.glide = 'actions'
  style.setProperty('--lens-position', position(drop))
  style.setProperty('--lens-radius', `${50 * drop.radius / drop.rx}% / ${50 * drop.radius / drop.ry}%`)
  style.setProperty('--lens-strength', String(drop.alpha))
  if (drop.fixed) style.setProperty('--wake-position', position(drop.fixed))
  style.setProperty('--wake-strength', String(drop.fixed?.alpha ?? 0))
}

function clear(host: HTMLElement) {
  if (host.dataset.glide !== 'actions') return
  delete host.dataset.glide
  for (const key of ['lens-position', 'lens-radius', 'lens-strength', 'wake-position', 'wake-strength'])
    host.style.removeProperty('--' + key)
}

// A command strip owns a temporary pair, never a persistent selection.
// Switching strips must not draw a streak across the letter or composer.
export function actionFlow() {
  let host: HTMLElement | null = null
  let pair: ReturnType<typeof menuLens> | undefined
  let inside = false
  function reset() {
    if (host) clear(host)
    host = null
    pair = undefined
    inside = false
  }
  function input(target: Element, event?: PointerEvent) {
    const next = target.closest<HTMLElement>(strips)
    inside = !!next
    if (!next) return
    if (next !== host) {
      if (host) clear(host)
      host = next
      pair = menuLens(next, 'actions')
    }
    pair?.input(!event, event)
  }
  function step(stage: DOMRect, dt: number, reduced: boolean, blocked: boolean, gpu: boolean) {
    if (!host || !pair) return
    if (!host.isConnected || host.closest('[inert]')) return reset()
    const drop = pair.step(gpu ? stage : host.getBoundingClientRect(), dt, reduced, blocked || !inside)
    if (!drop && !inside) return reset()
    if (!drop || gpu) clear(host)
    else paint(host, drop)
    return drop
  }
  return {
    input, step, reset,
    get inbox() { return !!host?.classList.contains('inbox-tools') },
    get active() { return inside },
    leave() { inside = false },
  }
}
