import { spring } from './hover.ts'

type Point = { x: number; y: number }
type Surface = Point & { rx: number; ry: number; alpha: number }
type Drop = Surface & { pull: number; reach: number }
type Pair = Drop & { fixed?: Surface; receding?: Drop }
type Rim = { depth: number; velocity: number; bias: number }
type Flow = { x: number; shear: number; lift: number; speed: number; lead: number; left: Rim; right: Rim }

// Follow the actual depth of contact, including the changing gap, rather
// than starting a timer. Falling depth then reverses the lag on its own.
function rimPhase(last: Rim | undefined, depth: number, gap: number, drag: number, carry: number, dt: number): Rim {
  const target = depth + carry
  const initial = last?.depth ?? -Math.min(5, Math.max(0, gap * .5))
  const [offset, velocity] = spring(initial - target, last?.velocity ?? 0, dt, 2 / (.008 + .12 * drag))
  const shift = carry + offset * Math.min(1, drag * 5)
  return { depth: target + offset, velocity, bias: Math.tanh(shift / 5) }
}

function rims(last: Flow | undefined, drop: Drop, fixed: Surface, lead: number, shear: number, dt: number) {
  const gap = Math.abs(drop.y - fixed.y) - drop.ry - fixed.ry
  // At the centre wetPair adds .115 of the reach to each rim and
  // subtracts another quarter from the opening between them.
  const depth = drop.pull + .365 * drop.reach - .5 * gap
  // A horizontal stroke can move an already joined pair without changing
  // its gap. The same two springs carry that small swell across the seam.
  const carry = 1.9 * Math.abs(shear) * Math.min(1, Math.max(0, depth / 4))
  return {
    left: rimPhase(last?.left, depth, gap, Math.max(0, lead), carry, dt),
    right: rimPhase(last?.right, depth, gap, Math.max(0, -lead), carry, dt),
  }
}

// Track the crossing independently of the moving light. This also works
// when the user turns highlights off or leaves the pointer over a field.
export function surfaceContact() {
  let previous: Point | undefined
  let flow: Flow | undefined, trail: Flow | undefined
  let vx = 0, vy = 0, travel = 0, seam = 0
  let shearRate = 0, liftRate = 0, leadRate = 0
  let releaseRate = 1

  function clearMotion() {
    flow = trail = undefined
    travel = shearRate = liftRate = leadRate = 0
    releaseRate = 1
  }

  function reset() {
    previous = undefined
    vx = vy = 0
    clearMotion()
  }

  function step(pair: Pair | undefined, point: Point | null, dt: number) {
    const start = previous
    previous = point ?? undefined
    const dx = start && point ? point.x - start.x : 0
    const dy = start && point ? point.y - start.y : 0
    const decay = Math.exp(-dt * 15)
    // Integrate displacement in CSS pixels rather than counting events.
    // A jump across the workspace isn't a high-speed flick through a seam.
    if (Math.hypot(dx, dy) > 320 || !start) vx = vy = 0
    else {
      vx = decay * vx + (1 - decay) * dx / dt
      vy = decay * vy + (1 - decay) * dy / dt
    }
    if (!pair?.fixed || !pair.alpha || !pair.fixed.alpha || !(pair.pull + pair.reach)) {
      clearMotion()
      return
    }

    // Order by geometry, never by focus: clicking the other field should
    // not swap the direction of a pull. Use the facing rims for long text.
    const [a, b] = pair.y < pair.fixed.y ? [pair, pair.fixed] : [pair.fixed, pair]
    const mid = (a.y + a.ry + b.y - b.ry) * .5
    const left = Math.max(a.x - a.rx, b.x - b.rx)
    const right = Math.min(a.x + a.rx, b.x + b.rx)
    const inset = Math.min(58, (right - left) * .16)
    const clamp = (x: number) => Math.max(left + inset, Math.min(right - inset, x))
    const close = point && point.x >= left - 6 && point.x <= right + 6 &&
      point.y >= a.y - a.ry - 6 && point.y <= b.y + b.ry + 6 && Math.abs(point.y - mid) < 158
    const changed = !flow || Math.abs(seam - mid) > 32
    if (!pair.receding) trail = undefined
    else if (changed) trail = flow
    seam = mid
    const last = changed ? undefined : flow
    let anchor = last?.x
    if (anchor === undefined) {
      // Recover the actual crossing even when one frame spans two rows.
      const t = start && dy ? (mid - start.y) / dy : -1
      const crossed = start && t >= 0 && t <= 1 && Math.hypot(dx, dy) <= 320
      const x = close ? (crossed ? start.x + t * dx : point.x) : (left + right) / 2
      anchor = clamp(x)
      travel = shearRate = liftRate = leadRate = 0
    }
    const near = close ? Math.exp(-(((point.y - mid) / 99) ** 2)) : 0
    const target = close ? anchor + (clamp(point.x) - anchor) * Math.min(1, 2 * near) : anchor
    const norm = near / Math.hypot(460, vx, vy)
    const speed = Math.hypot(vx, vy) * norm
    // Slow just the retreat when the pointer dwells at the seam. The
    // incoming lens and the pointer spring still run at full speed.
    const linger = close ? Math.exp(-(((point.y - mid) / 23) ** 2)) * (1 - speed) : 0
    releaseRate = 1 - .31 * linger
    // Temporarily soften the pull against an oncoming cursor. Momentum
    // carries the contact past the turn, then full tension takes over as
    // it slows. A stationary seam or a continuing stroke has no extra lag.
    const offset = anchor - target
    const opposed = Math.max(0, travel * offset / (Math.hypot(travel, 185) * Math.hypot(offset, 8)))
    const [distance, velocity] = spring(offset, travel, dt, (14 + 12 * near) / (1 + 1.18 * opposed))
    const x = clamp(target + distance)
    travel = x === target + distance ? velocity : 0
    // The slope of the water must turn with the contact. A first-order
    // blend can flip the whole highlight in one frame on a fast reversal.
    const sx = vx * norm, sy = vy * norm
    const opposition = Math.max(0, -((last?.shear ?? 0) * sx + (last?.lift ?? 0) * sy))
    const response = 42 / (1 + .93 * opposition)
    const [shearOffset, ds] = spring((last?.shear ?? 0) - sx, shearRate, dt, response)
    const [liftOffset, dl] = spring((last?.lift ?? 0) - sy, liftRate, dt, response)
    shearRate = ds
    liftRate = dl
    const shear = sx + shearOffset, lift = sy + liftOffset
    const energy = speed + ((last?.speed ?? 0) - speed) * Math.exp(-dt * (speed > (last?.speed ?? 0) ? 32 : 8))
    // Positive is screen right, regardless of which field owns focus or
    // which way we crossed vertically. A pause preserves the last stroke
    // through release. A reversal rolls the lead across the same seam.
    const stroke = Math.tanh(near * (vx / (270 + .22 * Math.abs(vy)) + (target - x) / 33))
    const aim = last ? last.lead + (stroke - last.lead) * stroke * stroke : stroke
    const [lean, rate] = spring((last?.lead ?? aim) - aim, leadRate, dt, 30)
    leadRate = rate
    const lead = Math.max(-1, Math.min(1, aim + lean))
    flow = { x, shear, lift, speed: energy, lead, ...rims(last, pair, pair.fixed, lead, shear, dt) }
    // A fast sweep can leave a second, outgoing seam. It keeps its own
    // direction and curvature instead of following the new cursor position.
    if (trail && pair.receding) {
      const shear = trail.shear * decay
      trail = { ...trail, shear, lift: trail.lift * decay, speed: trail.speed * decay,
        ...rims(trail, pair.receding, pair.fixed, trail.lead, shear, dt) }
    }
    const moving = Math.abs(travel) > .1 || Math.abs(distance) > .02 || flow.speed > .001 ||
      Math.abs(flow.left.bias) + Math.abs(flow.right.bias) > .001
    return { flow, trail, moving }
  }
  return { step, reset, get releaseRate() { return releaseRate } }
}
