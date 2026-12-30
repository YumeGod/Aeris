// Budget in pixels of the three-pass inbox, independent of devicePixelRatio.
// Only change the working viewport after sustained missed refreshes. One
// expensive click, a sleeping tab or the first compile isn't a GPU benchmark.
const frame = 1000 / 60
const minimum = 640_000

export function frameBudget() {
  let limit = Infinity, last = -1, previousWork = 0
  let count = 0, late = 0, elapsed = 0, work = 0, clear = 0

  function reset() {
    last = -1
    count = late = elapsed = work = 0
  }

  function scale(now: number, pixels: number, cost = 1) {
    const dt = now - last
    if (last < 0 || dt <= 0 || dt > 250) reset()
    else {
      count++
      // A reader can open or close midway through the sampling window.
      // Charge each interval to the frame that was actually rendered.
      work += previousWork
      if (dt > frame * 1.27) late++
      // Do not spend spare time on a 120 Hz display offsetting missed frames.
      elapsed += Math.max(frame, Math.min(dt, 3 * frame))
      if (count >= 12) {
        if (late >= 3) {
          // Reserve headroom for layout and compositing. Don't accumulate
          // further penalties once even the lightest view hits the floor.
          limit = Math.max(minimum, Math.min(limit, work * .82 * frame / elapsed))
          clear = 0
        } else if (!late) {
          clear += count
        } else clear = 0
        reset()
      }
    }
    last = now
    const target = Math.min(pixels, Math.max(minimum, limit / cost))
    previousWork = target * cost
    return Math.sqrt(target / pixels)
  }

  function rest() {
    reset()
    // Recheck headroom only between gestures, never during a long drag.
    if (clear >= 360) {
      limit *= 1.12
      clear = 0
    }
  }

  return { scale, rest }
}
