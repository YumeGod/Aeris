// The timings shared by the refraction shader and its SVG fallback, in ms.
export const timing = { hold: 380, returnMs: 250, fadeMs: 720, lingerMs: 240 } as const

// The leading 90 ms match the previous crest exactly. The later the phase,
// the more time it gets. Invert elapsed = 90 + 270*s + (end-360)*s*s.
function wavePhase(ms: number, end: number) {
  if (ms <= 0) return 0
  if (ms >= end) return 1
  if (ms <= 90 || end === 360) return ms / 360
  const elapsed = ms - 90
  const s = (2 * elapsed) / (270 + Math.sqrt(270 * 270 + 4 * (end - 360) * elapsed))
  return 0.25 + 0.75 * s
}
// Keep the wave's trajectory and first half unchanged. The old falloff
// meets this smooth taper at zero with no brightness or slope discontinuity.
function tailGain(elapsed: number, duration: number, amount: number) {
  const remaining = Math.min(1, Math.max(0, 2 * (1 - elapsed / duration)))
  return 1 - amount + amount * remaining * remaining * (3 - 2 * remaining)
}
// Stretch just the faint shoulder of the existing fade. Integrating a
// smooth speed change keeps the light in motion, with no freeze or reflash.
function glowMoment(ms: number, duration: number, extra: number) {
  const x = ms - 0.59 * duration
  if (extra <= 0 || x <= 0) return ms
  const span = 0.14 * duration,
    windowMs = span + extra
  if (x >= windowMs) return ms - extra
  const ramp = span * 0.48
  const z = Math.min(1, Math.min(x, windowMs - x) / ramp)
  const eased = ramp * z * z * z * (1 - 0.5 * z)
  const delay = x < ramp ? eased : x > windowMs - ramp ? windowMs - ramp - eased : x - 0.5 * ramp
  return ms - (extra * delay) / (windowMs - ramp)
}

export function afterglow(ms: number, amplitude = 1) {
  const { returnMs, fadeMs, lingerMs } = timing
  const panelMs = glowMoment(ms - returnMs, fadeMs, lingerMs)
  const rowMs = glowMoment((ms - returnMs / 1.16) / 0.84, fadeMs, lingerMs)
  const panel = wavePhase(panelMs, fadeMs),
    row = wavePhase(rowMs, fadeMs)
  const strength = row > 0 && panel < 1 ? amplitude : 0
  return {
    panel,
    row,
    strength,
    panelGain: tailGain(panelMs, fadeMs, 1),
    rowGain: tailGain(rowMs, fadeMs, 1),
  }
}

// One rhythm for CSS, the list layout animations and Web Animations API.
export const foldCurve = [.34, .04, .18, 1] as const
export const releaseCurve = [.22, 1, .36, 1] as const
export const cssCurve = (points: readonly number[]) => 'cubic-bezier(' + points.join(',') + ')'
export const motion = {
  press: 85,
  quick: 160,
  smooth: 320,
  glide: 500,
  foldLead: 105,
  fold: 490,
  foldEase: cssCurve(foldCurve),
  ease: cssCurve(releaseCurve),
  spring: 'cubic-bezier(.2,.78,.2,1)',
  exit: 'cubic-bezier(.4,0,.6,1)',
} as const
// A reversing surface stays mounted through the short coast before its exit.
export const popupExitMs = motion.quick + 80

// Read the preference at gesture time. Long-lived animations subscribe to
// their own query so switching to reduced motion can settle them immediately.
export const reducedMotionQuery = '(prefers-reduced-motion: reduce)'
export const prefersReducedMotion = () => window.matchMedia(reducedMotionQuery).matches

export const motionStyle = {
  '--press': motion.press + 'ms',
  '--quick': motion.quick + 'ms',
  '--smooth': motion.smooth + 'ms',
  '--glide': motion.glide + 'ms',
  '--fold-lead': motion.foldLead + 'ms',
  '--fold': motion.fold + 'ms ' + motion.foldEase,
  '--spring': motion.spring,
  '--ease-out': motion.ease,
  '--ease-in': motion.exit,
}

// Progress is in screen space (0 = inbox, 1 = split), velocity in units/ms.
// Only sample when the destination changes. Let the browser run every frame.
export type Flight = {
  from: number; to: number; duration: number
  curve: readonly [number, number, number, number]
}

// Shorten the horizontal handle for a faster approach. This bounds the
// excursion, while y / x remains exactly the incoming slope.
export function tangentCurve(slope: number, limit = slope < 0 ? .34 : .76): Flight['curve'] {
  const x = Math.min(.24, limit / Math.max(.001, Math.abs(slope)))
  return [x, x * slope, .25, 1]
}

export function sampleFlight(flight: Flight, elapsed: number) {
  const { from, to, curve: [x1, y1, x2, y2], duration } = flight
  if (elapsed >= duration) return { position: to, velocity: 0 }
  const time = Math.max(0, elapsed) / duration
  const at = (t: number, a: number, b: number) =>
    3 * t * (1 - t) * ((1 - t) * a + t * b) + t ** 3
  // Invert the time axis of the native cubic, including a previous reversal.
  let lo = 0, hi = 1
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2
    if (at(mid, x1, x2) < time) lo = mid
    else hi = mid
  }
  const t = lo, u = 1 - t
  const tangent = (a: number, b: number) => u * u * a + 2 * u * t * (b - a) + t * t * (1 - b)
  return {
    position: from + (to - from) * at(t, y1, y2),
    velocity: (to - from) / duration * tangent(y1, y2) / tangent(x1, x2),
  }
}

export function turnFlight(to: number, current: ReturnType<typeof sampleFlight>, fullDuration: number): Flight {
  const { position: from, velocity } = current
  const distance = Math.abs(to - from)
  const duration = Math.round(motion.quick + (fullDuration - motion.quick) * Math.sqrt(distance))
  if (distance < .0001) return { from, to, duration: motion.quick, curve: foldCurve }
  const slope = velocity * duration / (to - from)
  // Preserve the tangent even on a second turn before braking finishes.
  // A shorter handle near an endpoint keeps both control points in bounds.
  const limit = slope < 0 ? Math.min(.62, (1 - distance) / distance) : .85
  return { from, to, duration, curve: tangentCurve(slope, limit) }
}

// A form can change from a single column to two columns mid-flight.
// Keep the direction of the old field, but share the available gap
// between the moving text and the refracting edge of its lens.
const fieldLimits = { x: 3, y: 3.5, halfWidth: 4, halfHeight: 1 }
export function fieldDrift(delta: number, axis: keyof typeof fieldLimits) {
  const limit = fieldLimits[axis]
  return limit * Math.tanh(delta / limit)
}

// Attachment names must not travel diagonally through the next row.
// The removed item vacates its slot first. A wrapping item changes rows
// only while invisible, then settles as the other items make room.
export function attachmentShift(dx: number, dy: number, opacity: number, width: number) {
  const start = { translate: dx + 'px ' + dy + 'px', opacity }
  const end = { translate: '0 0', opacity: 1 }
  const release = motion.quick / 2 / motion.smooth
  if (dx < -width / 3 || (Math.abs(dx) > width / 3 && Math.abs(dy) > 8)) {
    return [
      { ...start, offset: 0, easing: motion.exit },
      { ...start, opacity: 0, offset: release },
      { translate: '0 4px', opacity: 0, offset: .55, easing: motion.ease },
      { ...end, offset: 1 },
    ]
  }
  return [{ ...start, offset: 0 }, { ...start, offset: release, easing: motion.ease }, { ...end, offset: 1 }]
}
