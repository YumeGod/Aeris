import { inertiaEase, type Inertia } from './inertia.ts'
import { cssCurve } from './motion.ts'

// Both a native CSS transition and a generated layout track follow the same
// easing. Keep their shared timeline and browser fallback in one place.
export type Timing = { duration: number; easing: string }

export function inertiaTiming(flight: Inertia): Timing {
  const easing = inertiaEase(flight)
  return { duration: flight.duration, easing: CSS.supports('animation-timing-function', easing)
    ? easing : cssCurve(flight.move.curve) }
}

export function synchronize(animation: Animation) {
  if (document.timeline.currentTime !== null) animation.startTime = document.timeline.currentTime
}

export function redirect(animation: Animation, curve: Timing, delay = 0) {
  if (!(animation.effect instanceof KeyframeEffect)) return
  const effect = animation.effect
  // Some browsers keep the CSS ease on the first keyframe.
  const frames = effect.getKeyframes()
  if (frames.some(frame => frame.easing !== 'linear')) {
    for (const frame of frames) frame.easing = 'linear'
    effect.setKeyframes(frames)
  }
  effect.updateTiming({ delay, ...curve })
  synchronize(animation)
}
