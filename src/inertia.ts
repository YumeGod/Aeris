import { cssCurve, foldCurve, motion, sampleFlight, turnFlight, type Flight } from './motion.ts'

export type Inertia = { coast?: Flight; move: Flight; duration: number }

export function sampleInertia({ coast, move, duration }: Inertia, elapsed: number) {
  if (elapsed >= duration) return { position: move.to, velocity: 0 }
  if (elapsed <= 0) {
    const first = coast ?? move
    return { position: first.from, velocity: (first.to - first.from) * first.curve[1] / (first.duration * first.curve[0]) }
  }
  if (coast && elapsed < coast.duration) return sampleFlight(coast, elapsed)
  return sampleFlight(move, elapsed - (coast?.duration ?? 0))
}

export type Momentum = ReturnType<typeof sampleFlight>
type Path = { duration: number; travel: number; curve?: Flight['curve'] }

// Normalized position runs from 0 (closed) to 1 (open). Use the visible
// travel in CSS pixels so the same gesture also works on a small control.
export function inertia(opening: boolean, { duration, travel, curve = [.33, 0, .24, 1] }: Path, current?: Momentum): Inertia {
  const to = +opening
  if (!current) return { move: { from: 1 - to, to, duration, curve }, duration }
  const { position: from, velocity } = current
  // A second tap during braking can already point along the momentum.
  if (velocity * (to - from) >= 0 || from <= 0 || from >= 1) {
    const move = turnFlight(to, current, duration)
    return { move, duration: move.duration }
  }

  // Let the moving edge run out for a few frames before returning. The
  // first handle preserves the incoming speed, even close to a boundary.
  const speed = Math.abs(velocity)
  const room = velocity > 0 ? 1 - from : from
  const ms = Math.min(76, 38 + speed * travel * 45, 1.4 * room / speed)
  const distance = Math.min(speed * ms * .36, 16 / Math.max(1, travel))
  const peak = from + Math.sign(velocity) * distance
  const coast: Flight = {
    from, to: peak, duration: ms,
    curve: [.78 * distance / (speed * ms), .78, .58, 1],
  }
  // Count braking toward the full trip. A short-lived popup still needs
  // enough time to fade after turning.
  const move = turnFlight(to, { position: peak, velocity: 0 }, Math.max(motion.quick, duration - ms))
  move.curve = [.33, 0, .24, 1]
  return { coast, move, duration: ms + move.duration }
}

export function foldFlight(open: boolean, travel: number, current?: Momentum) {
  return inertia(open, { duration: motion.fold, travel, curve: foldCurve }, current)
}

// CSS transitions and multi-stop paths interpolate between *current* and
// target geometry. Express the same trajectory relative to those endpoints.
// A negative initial value carries the old velocity past the turn. This is
// computed once on interruption, never on the rendering loop.
export function inertiaEase(flight: Inertia) {
  const { coast, move, duration } = flight
  if (!coast) return cssCurve(move.curve)
  const delta = move.to - coast.from
  const points = ['0']
  for (const segment of [coast, move]) {
    const steps = Math.max(2, Math.ceil(segment.duration / 7))
    const start = segment === coast ? 0 : coast.duration
    for (let i = 1; i <= steps; i++) {
      const time = start + segment.duration * i / steps
      const p = (sampleInertia(flight, time).position - coast.from) / delta
      points.push(+p.toFixed(6) + ' ' + +(100 * time / duration).toFixed(4) + '%')
    }
  }
  return 'linear(' + points.join(',') + ')'
}

// Each element follows the same timeline. Keyframes carry the easing
// for their segment, including when the direction changes during braking.
export function playInertia(element: Element, flight: Inertia, frame: (progress: number) => Keyframe) {
  const { coast, move, duration } = flight
  const start = document.timeline.currentTime
  const frames: Keyframe[] = [
    { ...frame(move.from), offset: coast ? coast.duration / duration : 0, easing: cssCurve(move.curve) },
    { ...frame(move.to), offset: 1 },
  ]
  if (coast) frames.unshift({ ...frame(coast.from), offset: 0, easing: cssCurve(coast.curve) })
  const effect = element.animate(frames, { duration, fill: 'both' })
  if (start !== null) effect.startTime = start
  return effect
}
