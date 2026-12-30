// All positions are viewport CSS pixels. The shader and the CSS fallback share
// the same inertia and geometry, even while the navigation changes width.
type Point = { x: number; y: number }
type Box = Point & { width: number; height: number; radius?: number }
type Target = Point & { radius: number; rx?: number; ry?: number; horizontal: boolean; strength: number }
type Shape = Point & { rx: number; ry: number; radius: number }
type Lens = Shape & {
  vx: number
  vy: number
  alpha: number
  horizontal: boolean
  base: Pick<Shape, 'rx' | 'ry' | 'radius'>
}
type Choice = Shape & { button: Element; offset: number; velocity: number }
type Neck = { gap: number; pull: number; reach: number }
type Bridge = Neck & { contact: number; direction: number; velocity: number; tip: number; from?: Neck }
type Light = Point & {
  tailX: number
  tailY: number
  slipX: number
  slipY: number
  presence: number
  tracking: boolean
}

// The reflection follows the pointer sooner than the image inside the
// glass. Their separation gives a bounded, frame-rate independent motion
// vector, even when the browser coalesces pointer events.
export function advanceLight(last: Light | undefined, target: Point | null, dt: number): Light | undefined {
  if (!target && !last) return
  const tracking = !!target
  const fade = Math.exp(-dt * (tracking ? 21 : 11))
  const presence = Number(tracking) + ((last?.presence ?? 0) - Number(tracking)) * fade
  if (!tracking && presence < .002) return
  // A new entry starts at the edge the pointer actually crossed. On exit,
  // fade in place instead of animating a highlight off the top left.
  const start = target && (!last?.tracking || Math.hypot(last.x - target.x, last.y - target.y) > 240)
  const at = target ?? last!
  const fast = start ? 0 : Math.exp(-dt * 34)
  const slow = start ? 0 : Math.exp(-dt * 10)
  const x = at.x + ((last?.x ?? at.x) - at.x) * fast
  const y = at.y + ((last?.y ?? at.y) - at.y) * fast
  const tailX = at.x + ((last?.tailX ?? at.x) - at.x) * slow
  const tailY = at.y + ((last?.tailY ?? at.y) - at.y) * slow
  const dx = x - tailX
  const dy = y - tailY
  const gain = presence / Math.hypot(34, dx, dy)
  return { x, y, tailX, tailY, slipX: dx * gain, slipY: dy * gain, presence, tracking }
}

const clamp = (x: number) => Math.max(0, Math.min(1, x))
function smooth(x: number) {
  const t = clamp(x)
  return t * t * (3 - 2 * t)
}

// Closed form of a critically damped spring. Carry velocity into a retarget
// instead of restarting an easing curve on each pointer event.
export function spring(offset: number, velocity: number, dt: number, frequency: number) {
  const decay = Math.exp(-frequency * dt)
  const impulse = (velocity + frequency * offset) * dt
  return [(offset + impulse) * decay, (velocity - frequency * impulse) * decay]
}

// Sample a receding surface a little farther along its original path.
// Its old velocity decays while the cursor takes over with zero initial
// and final acceleration. This clock affects only the visible material.
export function returnMotion(elapsed: number) {
  const t = clamp(elapsed / .18)
  return { coast: -Math.expm1(-elapsed * 48) / 48, blend: t * t * t * (10 + t * (6 * t - 15)) }
}

function buttonBox(button: Element): Box {
  const { x, y, width, height } = button.getBoundingClientRect()
  const corner = button.ownerDocument?.defaultView?.getComputedStyle(button).borderTopLeftRadius
  return { x, y, width, height, radius: corner?.endsWith('px') ? parseFloat(corner) : undefined }
}

function shape(rect: Box): Shape {
  const rx = rect.width / 2,
    ry = rect.height / 2
  const r = Math.min(rx, ry)
  return {
    x: rect.x + rx,
    y: rect.y + ry,
    rx,
    ry,
    radius: Math.min(r, rect.radius ?? r + (Math.min(r, 16) - r) * smooth((rx - ry) / 22)),
  }
}

// If the pointer rests in a small seam, interpolate between the two actual
// buttons. Padding, headings and the space between groups never become lenses.
export function lensTarget(
  point: Point,
  buttons: (Box & { strength: number })[],
  horizontal: boolean,
): Target | null {
  const axis = horizontal ? 'x' : 'y'
  const cross = horizontal ? 'y' : 'x'
  const length = horizontal ? 'width' : 'height'
  const width = horizontal ? 'height' : 'width'
  let before, after
  function aim(rect: Box & { strength: number }) {
    const target = shape(rect)
    target.x += (1.9 * (point.x - target.x)) / target.rx
    target.y += (1.9 * (point.y - target.y)) / target.ry
    return { ...target, strength: rect.strength, horizontal }
  }
  for (const b of buttons) {
    if (b.width < 1 || b.height < 1 || point[cross] < b[cross] || point[cross] > b[cross] + b[width]) continue
    if (point[axis] > b[axis] + b[length]) {
      if (!before || before[axis] < b[axis]) before = b
    } else if (point[axis] < b[axis]) {
      if (!after || after[axis] > b[axis]) after = b
    } else return aim(b)
  }
  if (!before || !after) return null
  const start = before[axis] + before[length]
  const gap = after[axis] - start
  if (gap <= 0 || gap > 12) return null
  const t = smooth((point[axis] - start) / gap)
  const a = aim(before),
    b = aim(after)
  for (const key of ['x', 'y', 'rx', 'ry', 'radius', 'strength'] as const) a[key] += (b[key] - a[key]) * t
  return a
}

// Across a scroll jump neither tip should travel through unrelated rows.
export const lensJumpLimit = 168

// During a disclosure the selected droplet belongs to the visible portion
// of the group. Its two endpoints are the header and the actual selected row.
// Use the rendered fraction so an interrupted reversal retraces the same path.
export function railChoiceBox(head: Box, row: Box, progress: number): Box {
  const t = clamp(progress)
  const mix = (a: number, b: number) => a + (b - a) * t
  return {
    x: mix(head.x, row.x), y: mix(head.y, row.y),
    width: mix(head.width, row.width), height: mix(head.height, row.height),
    radius: mix(head.radius ?? 14, row.radius ?? 13),
  }
}

// The selected row receives its highlight as soon as it is fully visible.
// Let the light recede between distant rows instead of sweeping a bright
// rim over the text of every intervening folder.
export function railChoiceAtHeight(head: Box, row: Box, height: number) {
  const depth = Math.max(1, row.y + row.height - head.y - head.height)
  const t = clamp(height / depth)
  const distance = Math.min(t, 1 - t) * depth
  const light = 1 - smooth(distance / Math.max(1, row.height * .88))
  return { box: railChoiceBox(head, row, t), light }
}

// A group heading shares the left edge of its rows, but gives up some
// width to the manage button. Align those edges for the neck calculation
// only. A standalone icon on the right must not attract a full-width row.
export function railBridge(last: Bridge | undefined, fixed: Shape | undefined, moving: Lens | undefined, dt: number) {
  if (moving && fixed && !moving.horizontal && Math.min(fixed.rx, moving.rx) > 48 &&
      Math.abs(fixed.rx - moving.rx) > 6 && Math.abs(fixed.x - fixed.rx - moving.x + moving.rx) < 7) {
    return advanceBridge(last, fixed, { ...moving, x: fixed.x }, dt)
  }
  return advanceBridge(last, fixed, moving, dt)
}

export function advanceLens(
  last: Lens | undefined,
  target: Target | null,
  dt: number,
  contact = 0,
  continuous = false,
): Lens | undefined {
  if (!target && !last) return
  const alpha =
    (target?.strength ?? 0) +
    ((last?.alpha ?? 0) - (target?.strength ?? 0)) * Math.exp(-dt * (target ? 21 : 13))
  if (!target) {
    if (!last || alpha < 0.008) return
    const decay = Math.exp(-dt * 0.78)
    // Crossing a seam can generate a pointer-out for a single frame. Keep
    // the direction of travel, with a short viscous coast instead of a stop.
    const coast = Math.exp(-dt * 42)
    return {
      ...last,
      alpha,
      x: last.x + last.vx * (1 - coast) / 42,
      y: last.y + last.vy * (1 - coast) / 42,
      vx: last.vx * coast,
      vy: last.vy * coast,
      rx: last.rx - Math.min(46, last.rx) * (1 - decay),
      ry: last.ry - Math.min(46, last.ry) * (1 - decay),
      radius: last.radius * decay,
    }
  }
  // Don't drag a fading lens through a large empty stretch of the rail.
  if (last && !continuous && Math.hypot(last.x - target.x, last.y - target.y) > lensJumpLimit) {
    return advanceLens(undefined, target, dt)
  }
  // A wet lens takes a little more effort to pull away. As the neck thins
  // and releases it catches up without ever locking the pointer to a row.
  const frequency = 26 - 16 * Math.sqrt(clamp(contact))
  const [dx, vx] = spring((last?.x ?? target.x) - target.x, last?.vx ?? 0, dt, frequency)
  const [dy, vy] = spring((last?.y ?? target.y) - target.y, last?.vy ?? 0, dt, frequency)
  const stretch = 0.21 * Math.tanh(Math.abs(target.horizontal ? vx : vy) / 490)
  const grow = 0.86 + 0.14 * smooth(alpha / Math.min(target.strength, 0.64))
  // Interpolate the unstretched geometry separately from velocity. Otherwise
  // crossing between an icon, a full row and a tag makes the lens snap in width.
  const fit = (key: 'rx' | 'ry' | 'radius') => {
    const next = target[key] ?? target.radius
    return next + ((last?.base[key] ?? next) - next) * Math.exp(-dt * 25)
  }
  const base = { rx: fit('rx'), ry: fit('ry'), radius: fit('radius') }
  // For a long row, proportional lateral contraction would move each end
  // by 30px and make a stair step where the two outer contours overlap.
  const along = grow * (1 + stretch)
  const across = (radius: number) => radius - Math.min(3, radius * (1 - grow + .34 * stretch))
  const rx = target.horizontal ? base.rx * along : across(base.rx)
  const ry = target.horizontal ? across(base.ry) : base.ry * along
  return {
    x: target.x + dx,
    y: target.y + dy,
    vx,
    vy,
    rx,
    ry,
    base,
    radius: base.radius * grow,
    alpha,
    horizontal: target.horizontal,
  }
}

// Native layout transitions already animate the button itself. Only spring the
// displacement caused by changing the active button, never its changing width.
export function advanceChoice(
  last: Choice | undefined,
  button: Element | null,
  horizontal: boolean,
  dt: number,
  live: boolean,
  measured?: Box,
): Choice | undefined {
  if (!button) return
  const rect = measured ?? buttonBox(button)
  if (rect.width < 1 || rect.height < 1) return
  const box = shape(rect)
  const axis = horizontal ? 'x' : 'y'
  const distance = last && live ? (button === last.button ? last.offset : last[axis] - box[axis]) : 0
  const [offset, velocity] = spring(distance, live ? (last?.velocity ?? 0) : 0, dt, 27)
  box[axis] += offset
  const stretch = 0.11 * Math.tanh(Math.abs(velocity) / 630)
  box.rx *= 1 + (horizontal ? stretch : -0.31 * stretch)
  box.ry *= 1 + (horizontal ? -0.31 * stretch : stretch)
  return { ...box, offset, velocity, button }
}

// The trailing edges stay wet for longer than they take to join. After the
// neck pinches off the two tips retreat independently of the pointer speed.
export function advanceBridge(
  last: Bridge | undefined,
  fixed: Shape | undefined,
  moving: (Shape & Pick<Lens, 'alpha' | 'horizontal'>) | undefined,
  dt: number,
  returnAge = 0,
): Bridge | undefined {
  if (!fixed || !moving) return
  const axis = moving.horizontal ? 'x' : 'y'
  const cross = moving.horizontal ? 'y' : 'x'
  const r = moving.horizontal ? 'rx' : 'ry'
  const delta = moving[axis] - fixed[axis]
  const gap = Math.abs(delta) - fixed[r] - moving[r]
  const aligned = 1 - smooth(Math.abs(moving[cross] - fixed[cross]) / 25)
  const visible = aligned * smooth(moving.alpha / 0.5)
  const close = (1 - smooth((gap + 2) / 17)) * visible
  const prior = last?.contact ?? 0
  const contact = close + (prior - close) * Math.exp(-dt * (close > prior ? 34 : 6.8))
  const side = smooth(1 + gap / 29)
  // A wet bridge can travel farther than two dry tips can attract. It
  // narrows as it lengthens and releases before it reaches the next row.
  const stretch = smooth((gap - 10) / 26)
  let reach = side * visible * (4 + 20 * contact) * (1 - stretch)
  const direction = Math.sign(delta)
  const tension = 12 * Math.sqrt(contact) * smooth((gap + 2) / 16) * (1 - smooth((gap - 19) / 18))
  const same = last?.direction === direction
  const tip = same ? last.tip : 0
  // Keep the two menisci alive after the neck has gone. Retain velocity
  // on a reversal but never push an already detached cap farther out.
  const speed = same ? last.velocity : 0
  const [distance, velocity] = spring(tip - tension, gap >= 36 ? Math.min(0, speed) : speed,
    dt, tension > tip ? 66 : 22)
  const next = Math.max(0, tension + distance) * visible * side
  let pull = next
  let from: Neck | undefined
  // On a U-turn the rims coast apart for a moment. Stretch the existing
  // neck with them until they catch up. Don't feed the extra displacement
  // back into the spring or connect fields separated by a validation error.
  if (same && returnAge > 0 && returnAge < .125 && gap < 25 && last.gap < 25 && aligned > .9) {
    from = last.from ?? { gap: last.gap, reach: last.reach, pull: last.pull }
    const blend = smooth((returnAge - .024) / .101)
    const stretch = .5 * Math.max(0, gap - from.gap) * smooth(from.pull / 2)
    pull += (from.pull + stretch - pull) * (1 - blend)
    reach += (from.reach - reach) * (1 - blend)
  }
  return { contact, gap, reach, direction, pull, tip: next, velocity: next ? velocity : 0, from }
}

// Wide mail rows need two centres. Sliding the original lens far enough
// to reach the new one covers both rows with a single sheet of glass.
type RowTip = Shape & { alpha: number }
type Retreat = { source: RowTip; direction: number; age: number }
type RowReturn = Retreat & { to: Lens; elapsed: number }
type RowWake = Retreat & { tip: RowTip; returning?: RowReturn }
const peelStart = .155

export function handoffRow(wake: RowWake | undefined, lens: Lens | undefined,
  target: Target | null, switched: boolean, dt: number) {
  let reversed = false
  if (switched && lens && target) {
    const height = target.ry ?? target.radius
    const distance = Math.abs(target.y - lens.y)
    // A scroll jump or a change of folder is not a collision.
    const neighbour = Math.abs(distance - height - lens.base.ry) < 22 &&
      Math.abs(lens.x - target.x) < 12 && distance <= lensJumpLimit
    if (!neighbour) return { lens: undefined, wake: undefined, reversed }
    const direction = Math.sign(target.y - lens.y)
    const old = wake?.tip
    reversed = !!old && Math.abs(old.y - target.y) < height && old.alpha > .06
    const source = { x: lens.x, y: lens.y, rx: lens.rx, ry: lens.ry, radius: lens.radius, alpha: lens.alpha }
    // The recovering drop can become the trailing one again before it
    // has filled. Keep that same motion attached to its physical row.
    let returning = reversed ? wake?.returning : undefined
    if (reversed && wake && !returning && wake.age > peelStart) {
      const base = { rx: target.rx ?? target.radius, ry: height, radius: target.radius }
      const to = fitRow({ direction, tip: source }, { ...target, ...base, base, vx: 0, vy: 0, alpha: target.strength })
      returning = { source: wake.source, direction: wake.direction, age: wake.age, elapsed: 0, to }
    }
    wake = source.alpha > .07 ? { source, tip: source, direction, age: 0, returning } : undefined
    // Grow from the facing rim of the destination. A reversal picks up
    // the actual retreating drop, including its opacity and curvature.
    const inset = Math.min(9, height * .24)
    const seed = reversed && old ? old : {
      x: target.x, y: target.y - direction * inset, rx: target.rx ?? target.radius,
      ry: height - inset, radius: target.radius, alpha: 0,
    }
    const { rx, ry, radius } = seed
    lens = { ...seed, base: { rx, ry, radius }, vx: 0, vy: 0, horizontal: false }
  }
  if (!wake || wake.age + dt >= .82) return { lens, wake: undefined, reversed }
  const { direction } = wake
  let source = target ? wake.source : { ...wake.source, alpha: wake.source.alpha * Math.exp(-dt * 15) }
  let age = wake.age + dt
  let returning = target ? wake.returning : undefined
  let resumed = false
  if (returning) {
    returning.elapsed += dt
    const { coast, blend } = returnMotion(returning.elapsed)
    const restored = returningRow(returning, coast, blend)
    if (returning.direction === direction) {
      source = restored
      age = 0
    } else {
      lens = restored
      resumed = true
    }
    if (blend >= 1) returning = undefined
  }
  return { lens, wake: { source, direction, age, tip: rowTip(source, direction, age), returning }, reversed, resumed }
}

function rowTip(source: RowTip, direction: number, age: number) {
  // Hold the departing shape while its neighbour fills. Retreat mostly
  // at the facing edge, then let the light decay after the neck breaks.
  const peel = smooth((age - peelStart) / .46)
  const fade = smooth((age - .255) / .565)
  const shorten = Math.min(10.5, source.ry * .35) * peel
  return {
    ...source,
    y: source.y - direction * shorten * .71,
    ry: source.ry - shorten, rx: source.rx - 2 * fade,
    radius: Math.min(source.radius + 4 * peel, source.ry - shorten),
    alpha: source.alpha * (1 - .22 * smooth(age / .23)) * (1 - fade),
  }
}

export function fitRow(wake: Pick<RowWake, 'direction' | 'tip'>, moving: Lens) {
  const { direction, tip } = wake
  // Constrain only the two facing edges. Preserve a narrow channel of
  // air on either side of the neck, even in the compact density.
  const gap = direction * (moving.y - tip.y) - moving.ry - tip.ry
  const inset = Math.max(0, 5.5 - gap) * .5
  return { ...moving, ry: moving.ry - inset, y: moving.y + direction * inset }
}

// On A → B → A, resume A's old peel instead of feeding its contracted
// dimensions back into the entry animation as a brand new lens.
function returningRow(old: RowReturn, coast: number, blend: number): Lens {
  const from = rowTip(old.source, old.direction, old.age + coast)
  const to = old.to
  const sample = (key: keyof RowTip) => from[key] + (to[key] - from[key]) * blend
  return { ...to, x: sample('x'), y: sample('y'), rx: sample('rx'), ry: sample('ry'),
    alpha: sample('alpha'), radius: sample('radius') }
}

// Apply the pinch to the rendered shape, not the spring's stored velocity.
// Repeated multiplication in the integrator would release earlier at 120Hz.
export function rowBond(age: number) {
  return 1 - smooth((age - .405) / .28)
}

// When the pointer reaches C before A has detached from B, let A finish
// receding against the far side of B. Keep only this one short-lived end.
type Release = { tip: RowTip; direction: number; age: number; reach: number; pull: number }
export function releaseRow(last: Release | undefined, old: RowWake | undefined, next: RowWake | undefined,
  bridge: Bridge | undefined, switched: boolean, dt: number) {
  if (!next) return
  if (switched) {
    if (!old || !bridge || old.direction !== next.direction || old.tip.alpha < .04) return
    const bond = rowBond(old.age)
    last = { tip: old.tip, direction: old.direction, age: 0,
      reach: bridge.reach * bond, pull: bridge.pull * bond }
  }
  if (!last || last.age + dt >= .185) return
  const age = last.age + dt
  const fade = smooth(age / .185)
  const pinch = 1 - smooth(age / .14)
  return { ...last, age, ...last.tip,
    y: last.tip.y - 3 * fade * last.direction, ry: last.tip.ry - 5 * fade,
    alpha: last.tip.alpha * (1 - fade), strength: pinch }
}

// Lists of actions have no persistent selection. Preserve a little of the
// outgoing drop until the incoming one takes its place. Only one remnant
// exists per group, including during a quick reversal.
export function dropWake(last: (Shape & { age: number; opacity: number }) | undefined,
  lens: Lens | undefined, target: Target | null, switched: boolean, dt: number) {
  let tail = last
  if (switched && lens && target && lens.alpha > .11) {
    const size = target.horizontal ? lens.base.rx : lens.base.ry
    const distance = Math.hypot(lens.x - target.x, lens.y - target.y)
    const returning = tail && Math.hypot(tail.x - target.x, tail.y - target.y) < size
    if (distance > lensJumpLimit) return
    if (!returning && distance > size * .65) {
      tail = { x: lens.x, y: lens.y, ...lens.base, age: 0, opacity: lens.alpha * .76 }
    }
  }
  if (!tail || tail.age + dt >= .42) return
  const age = tail.age + dt
  const fade = smooth((age - .075) / .345)
  const pinch = smooth((age - .075) / .245)
  const along = 1 - .58 * pinch
  const cross = 1 - Math.min(.045, 2.5 / Math.max(1, lens?.horizontal ? tail.ry : tail.rx)) * fade
  return { ...tail, age, alpha: tail.opacity * (1 - fade),
    width: tail.rx * (lens?.horizontal ? along : cross),
    height: tail.ry * (lens?.horizontal ? cross : along) }
}

export function hoverLens(mail: HTMLElement) {
  let group: HTMLElement | null = null
  let state: Lens | undefined
  let pointer: Point | undefined
  let tags = false
  function reset() {
    if (group) {
      group.removeAttribute('data-glide')
      group.style.removeProperty('--lens-position')
      group.style.removeProperty('--lens-strength')
      group.style.removeProperty('--lens-radius')
    }
    state = pointer = undefined
    group = null
    tags = false
  }
  function track(e: PointerEvent) {
    const hit = e.target as Element
    const next = hit.closest<HTMLElement>('.dock, .tools')
    if (!next || e.pointerType === 'touch') {
      pointer = undefined
      return
    }
    if (next !== group) reset()
    group = next
    pointer = { x: e.clientX, y: e.clientY }
  }
  function step(dt: number, optical: boolean, contact = 0, blocked = false) {
    if (!group) return
    if (!group.isConnected || blocked) return reset()
    const rect = group.getBoundingClientRect()
    const aim = pointer
    const toolbar = group.classList.contains('tools')
    let horizontal = toolbar || rect.width > rect.height
    let target: Target | null = null
    if (aim && aim.x >= rect.left && aim.x <= rect.right && aim.y >= rect.top && aim.y <= rect.bottom) {
      // Scrolling or collapsing the dock can move a different button under a
      // stationary pointer. Only measure siblings when crossing a narrow gap.
      const hit = mail.ownerDocument.elementFromPoint(aim.x, aim.y)
      // The WebGL utility strip has its own paired drops, just like admin.
      if (hit && group.contains(hit) && !(optical && hit.closest('.utilities'))) {
        const tagList = hit.closest('.nav-tags')
        const utilities = hit.closest('.utilities')
        const pair = utilities?.getBoundingClientRect()
        if (pair?.width) horizontal = pair.width > pair.height
        const direct = hit.closest('.ico:not(:disabled)')
        const clip = !direct && hit.closest('.rail-clip')
        const nodes = direct
          ? [direct]
          : (tagList ?? utilities ?? group).querySelectorAll('.ico:not(:disabled)')
        const buttons = []
        for (const button of nodes) {
          if (button.closest('[inert]') || (!direct && button.closest('.rail-clip') !== clip)) continue
          if (!direct && !tagList && button.closest('.nav-tags')) continue
          if (!direct && optical && button.closest('.utilities')) continue
          const strength = button.matches('.active,.compose,.account') ? 0.34 : toolbar ? 0.72 : 0.79
          buttons.push({ ...buttonBox(button), strength })
        }
        target = lensTarget(aim, buttons, horizontal)
        if (target) tags = !!tagList
      }
    }
    state = advanceLens(state, target, dt, contact)
    if (!state) return reset()
    if (!optical) {
      group.dataset.glide = 'true'
      const { x, y, rx, ry, radius, alpha } = state
      group.style.setProperty(
        '--lens-position',
        `translate3d(${x - rect.left - rx}px,${y - rect.top - ry}px,0) scale(${rx / 20},${ry / 20})`,
      )
      group.style.setProperty('--lens-radius', `${(50 * radius) / rx}% / ${(50 * radius) / ry}%`)
      group.style.setProperty('--lens-strength', String(alpha))
    }
    return { ...state, toolbar, tags: tags && (!target || Math.abs(target.y - state.y) < state.ry) }
  }
  return {
    track,
    step,
    reset,
    leave() {
      pointer = undefined
      return !!state
    },
  }
}
