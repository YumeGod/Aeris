import { inertia, sampleInertia, type Momentum } from './inertia.ts'
import { motion } from './motion.ts'

// One reversible coordinate drives the text, the space it occupies and the
// moving pair on the field's existing glass layer. 1 = a hand-typed address.
export function suffixFlight(manual: boolean, travel: number, current?: Momentum) {
  return inertia(manual, { duration: motion.glide, travel, curve: [.3, 0, .59, 1] }, current)
}

function smooth(start: number, end: number, p: number) {
  const t = Math.max(0, Math.min(1, (p - start) / (end - start)))
  return t * t * (3 - 2 * t)
}

// Width is in CSS pixels. On a second choice, carry the velocity of the
// exposed left edge, while the chevron stays anchored to the right.
export function suffixWidth(from: number, to: number, velocity = 0) {
  const delta = from - to
  const moving = Math.abs(delta) > 1 && velocity !== 0
  // Leave a few pixels beyond the current edge for a reversal. Equal
  // widths still cross-fade their names without dividing by the distance.
  const travel = Math.abs(delta) + (moving && delta * velocity > 0 ? 8 : 0)
  const span = Math.sign(delta) * travel
  const start = moving ? delta / span : 1
  const current = moving ? { position: start, velocity: velocity / span } : undefined
  const flight = inertia(false, { duration: motion.glide, travel, curve: [.29, 0, .28, 1] }, current)
  return { flight, start, span, to }
}

export function sampleSuffixWidth(path: ReturnType<typeof suffixWidth>, elapsed: number) {
  const { position, velocity } = sampleInertia(path.flight, elapsed)
  return { position: path.to + path.span * position, velocity: path.span * velocity || 0 }
}

// A small leading bead draws out the shoulder of the changing address.
// Both tips remain inside the field, even on a narrow mobile screen.
export function resizingDrops(progress: number, delta: number, width: number, right: number, y: number, gain: number) {
  const p = Math.min(1, Math.max(0, progress))
  const wet = smooth(0, .35, p) * (1 - smooth(.55, 1, p))
  const stretch = wet * Math.tanh(delta / 36)
  const rx = Math.max(12, width / 2 + 1 + 2.4 * stretch)
  const ry = 15.5 - 1.6 * stretch
  const x = right - 8 - rx
  const tip = 5 + 3 * wet
  const alpha = gain * .56 * wet
  return {
    permanent: null, moving: true, across: true,
    x, y, rx, ry, radius: ry, alpha,
    fixed: { x: x - rx + tip - 8 * wet, y, rx: tip, ry: tip, radius: tip, alpha: alpha * .72 },
    reach: 16 * wet, pull: 2.6 * wet, top: y - 20, bottom: y + 20,
  }
}

// The cap contracts around the suffix before the text gives up its layout
// width. The small bead at the right lip draws out the last part of the neck.
export function suffixDrops(p: number, width: number, right: number, y: number, gain: number) {
  if (!(p > 0 && p < 1)) return
  const narrow = smooth(.35, .64, p)
  const meet = smooth(.19, .79, p)
  const settle = smooth(.65, 1, p)
  const wet = smooth(.12, .46, p) * (1 - smooth(.54, .85, p))
  const alpha = gain * .5 * smooth(0, .39, p) * (1 - smooth(.62, 1, p))
  const rx = 12 + Math.max(0, width / 2 - 11) * (1 - narrow) - 6 * settle
  const ry = 14 - 5 * narrow + 1.6 * wet - 3 * settle
  const tip = 6 + 2 * wet - 1.5 * settle
  const edge = right - 10 + 3 * settle
  return {
    permanent: null, moving: true, across: true,
    x: edge - (rx + tip + 11 - 7 * wet) * (1 - meet), y, rx, ry, radius: ry, alpha,
    fixed: { x: edge, y, rx: tip, ry: tip, radius: tip, alpha: alpha * .78 },
    reach: 16 * wet, pull: 3 * wet, top: y - 20, bottom: y + 20,
  }
}
