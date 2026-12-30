import { defaultPreferences } from '../../domain/model.ts'

// A short press travels fast at first, then spreads and dissolves. Use a
// wall-clock phase so throttling a frame never extends the animation.
export const waveDuration = 940

export function glassWave(elapsed: number, enabled: boolean, strength = defaultPreferences.waveStrength) {
  if (!enabled || strength <= 0 || elapsed < 0 || elapsed >= waveDuration) return { impact: 0, travel: 0 }
  const t = elapsed / waveDuration
  const attack = Math.min(1, elapsed / 56)
  return {
    impact: (strength / 100) * attack * (2 - attack) * (1 - t) ** 2,
    travel: 328 * t * (1.66 - .66 * t),
  }
}

type Tilt = { x: number; y: number; vx: number; vy: number }
export const entryTilt: Tilt = { x: -.52, y: -.72, vx: 0, vy: 0 }

// The image below the glass follows the pointer. Its reflection rocks a
// little longer, like a shallow surface returning to level. Integrate the
// underdamped spring analytically so the same gesture settles at any Hz.
export function advanceTilt(last: Tilt | undefined, sx: number, sy: number, dt: number): Tilt | undefined {
  if (!last && !sx && !sy) return
  const decay = Math.exp(-4.8 * dt)
  const c = decay * Math.cos(6.4 * dt)
  const s = decay * Math.sin(6.4 * dt) / 6.4
  const dx = (last?.x ?? 0) - sx, dy = (last?.y ?? 0) - sy
  const vx = last?.vx ?? 0, vy = last?.vy ?? 0
  const next = {
    x: sx + dx * c + (vx + 4.8 * dx) * s,
    y: sy + dy * c + (vy + 4.8 * dy) * s,
    vx: vx * c - (64 * dx + 4.8 * vx) * s,
    vy: vy * c - (64 * dy + 4.8 * vy) * s,
  }
  if (Math.hypot(next.x, next.y, next.vx / 8, next.vy / 8) < .0015 && Math.hypot(sx, sy) < .0015) return
  return next
}
