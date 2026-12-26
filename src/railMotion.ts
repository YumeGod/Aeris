import { cssCurve, sampleFlight, turnFlight, type Flight } from './motion.ts'

export interface GroupLayout {
  full: number
  before: number
  after: number
  viewport: number
  scroll: number
  row: number
}

// The last clipped rows are outside the scrollport. Animating all of them
// would push the next heading off screen in a single frame for long lists.
export function groupTravel({ full, before, after, viewport, scroll, row }: GroupLayout, opening: boolean) {
  const slack = Math.max(0, viewport - before - after)
  const limit = Math.max(0, before + after + (opening ? full : 0) - viewport)
  const room = viewport - before + scroll
  const preview = Math.min(full, 2 * row, viewport * .5)
  const extra = opening ? Math.max(0, preview + 10 - room) : 0
  const end = Math.min(limit, scroll + extra)
  const travel = Math.min(full, Math.max(row, room + Math.max(0, end - scroll) + 18))
  const duration = Math.round(380 + Math.min(200, travel * .5))
  // Both directions must describe the same path, even when turning before
  // reaching either end. Recomputing from the current scroll would flatten it.
  return { travel, duration, slack, closed: opening ? scroll : end, opened: opening ? end : scroll }
}

// If the folded content is shorter than the viewport, native scrolling
// reaches zero *before* the fold ends. Ease into that boundary early so the
// next heading doesn't stick to the bottom and then slide a second time.
export function groupOffset(height: number, { slack, travel, closed, opened }: Track) {
  const span = travel - slack
  if (span < .01) return closed
  const t = Math.min(1, Math.max(0, (height - slack) / span))
  // Bound the slope so the offset can never overtake the moving edge.
  const ease = slack > 0 ? Math.max(0, Math.min(.42, 1 - (opened - closed) / span)) : 0
  const fraction = (t < ease ? t * t / (2 * ease) : t - ease / 2) / (1 - ease / 2)
  return closed + (opened - closed) * fraction
}

type Track = ReturnType<typeof groupTravel>
type GroupFlight = { coast?: Flight; move: Flight; duration: number }

export function sampleGroup({ coast, move }: GroupFlight, elapsed: number) {
  if (coast && elapsed < coast.duration) return sampleFlight(coast, elapsed)
  return sampleFlight(move, elapsed - (coast?.duration ?? 0))
}

export function groupFlight(opening: boolean, { duration, travel }: Track, previous?: GroupFlight, elapsed = 0): GroupFlight {
  const to = +opening
  const curve = [.33, 0, .24, 1] as const
  if (!previous) return { move: { from: 1 - to, to, duration, curve }, duration }
  const current = sampleGroup(previous, elapsed)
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
  const distance = Math.min(speed * ms * .36, 16 / travel)
  const peak = from + Math.sign(velocity) * distance
  const coast: Flight = {
    from, to: peak, duration: ms,
    curve: [.78 * distance / (speed * ms), .78, .58, 1],
  }
  const move = turnFlight(to, { position: peak, velocity: 0 }, duration)
  move.curve = curve
  return { coast, move, duration: ms + move.duration }
}

type Run = { flight: GroupFlight; track: Track; animation: Animation; release: () => void }

function measureTrack(panel: HTMLElement, list: HTMLElement, opening: boolean) {
  const group = panel.parentElement!
  const contents = panel.querySelector<HTMLElement>('.rail-items')!
  const rect = panel.getBoundingClientRect()
  const host = list.getBoundingClientRect()
  const style = list.classList.contains('pop-folders') ? getComputedStyle(list) : undefined
  const last = group.nextElementSibling?.matches('.rail-group') ? group.nextElementSibling : group
  const scroll = list.scrollTop
  return groupTravel({
    full: contents.getBoundingClientRect().height, scroll,
    viewport: style ? parseFloat(style.maxHeight) : list.clientHeight,
    before: rect.top - host.top + scroll,
    after: last.getBoundingClientRect().bottom - rect.bottom + (style ? parseFloat(style.paddingBottom) : 0),
    row: contents.firstElementChild?.getBoundingClientRect().height || 32,
  }, opening)
}

export function moveGroup(panel: HTMLElement, opening: boolean, done: () => void, previous?: Run): Run | undefined {
  const group = panel.parentElement!
  const list = group.closest<HTMLElement>('.nav-tags,.pop-folders')!
  const quiet = matchMedia('(prefers-reduced-motion: reduce)')
  const settle = () => {
    panel.style.height = opening ? '' : '0px'
    delete group.dataset.flowing
  }
  if (!panel.offsetWidth || !panel.animate || quiet.matches) {
    previous?.release()
    settle()
    return
  }
  const track = previous?.track ?? measureTrack(panel, list, opening)
  const { travel, closed, opened } = track
  const flight = groupFlight(opening, track, previous?.flight, Number(previous?.animation.currentTime ?? 0))
  const { coast, move, duration } = flight
  previous?.release()
  if (travel <= 0 || Math.abs(move.to - move.from) < .0001) {
    settle()
    return
  }

  // Height, the trailing heading, and scroll compensation all follow one
  // reversible clock. Retain normal document flow, even during the fold.
  group.dataset.flowing = ''
  const start = document.timeline.currentTime
  function play(element: Element, frame: (progress: number) => Keyframe) {
    const frames = [
      { ...frame(move.from), offset: coast ? coast.duration / duration : 0, easing: cssCurve(move.curve) },
      { ...frame(move.to), offset: 1 },
    ]
    if (coast) frames.unshift({ ...frame(coast.from), offset: 0, easing: cssCurve(coast.curve) })
    const effect = element.animate(frames, { duration, fill: 'both' })
    if (start !== null) effect.startTime = start
    return effect
  }
  const animation = play(panel, t => ({ height: travel * t + 'px', opacity: t }))
  const arrow = play(group.querySelector('.rail-toggle svg')!, t => ({ rotate: t * 90 + 'deg' }))
  const count = play(group.querySelector('.rail-toggle small')!, t => ({
    opacity: .8 * (1 - t), translate: -4 * t + 'px ' + 3 * t + 'px',
  }))
  let observer = Math.abs(opened - closed) > .5 ? new ResizeObserver(([entry]) => {
    list.scrollTop = groupOffset(entry.contentRect.height, track)
  }) : undefined
  observer?.observe(panel)
  function releaseScroll() {
    observer?.disconnect()
    observer = undefined
    list.removeEventListener('wheel', releaseScroll)
    list.removeEventListener('touchmove', releaseScroll)
  }
  const release = () => {
    releaseScroll()
    quiet.removeEventListener('change', finish)
    window.removeEventListener('resize', finish)
    animation.onfinish = null
    animation.cancel()
    arrow.cancel()
    count.cancel()
  }
  function finish() {
    settle()
    if (observer) list.scrollTop = opening ? opened : closed
    release()
    done()
  }
  animation.onfinish = finish
  if (observer) {
    list.addEventListener('wheel', releaseScroll, { passive: true })
    list.addEventListener('touchmove', releaseScroll, { passive: true })
  }
  quiet.addEventListener('change', finish)
  window.addEventListener('resize', finish)
  return { flight, track, animation, release }
}
