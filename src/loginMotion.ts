import { useLayoutEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { cssCurve, fieldDrift, motion, tangentCurve } from './motion'

type Direction = 'expand' | 'return'
export type ChangeStep = (direction: Direction, update: () => void) => void
const middle = (r: DOMRect) => r.y + r.height / 2
type Sample = { time: number; panel: DOMRect; mark?: DOMRect }

// Project the last frame's velocity onto the new path. A negative initial
// Bézier slope lets the glass coast past a turn. Shorten the handle on a
// fast flick so a small remaining distance never produces a large overshoot.
function continuedEase(previous: DOMRect | undefined, from: DOMRect, to: DOMRect,
  elapsed: number, duration: number, normal: string) {
  if (!previous || !(elapsed > 0 && elapsed < 75)) return normal
  const w = to.width - from.width, h = to.height - from.height, y = middle(to) - middle(from)
  const distance = w * w + h * h + y * y
  if (distance < 1) return normal
  const travel = w * (from.width - previous.width) + h * (from.height - previous.height) +
    y * (middle(from) - middle(previous))
  const slope = travel * duration / (distance * elapsed)
  return cssCurve(tangentCurve(slope))
}

function tracks(content: HTMLElement) {
  const current = new Map<string, { node: HTMLElement; box: DOMRect }>()
  for (const field of content.querySelectorAll<HTMLElement>('[data-track]')) {
    const node = field.closest<HTMLElement>('.connect-password') ?? field
    const box = node.getBoundingClientRect()
    if (box.width && box.height) current.set(field.dataset.track!, { node, box })
  }
  return current
}

// Move text by translation alone. The WebGL lenses follow the same moving
// DOM nodes but can change width and curvature without stretching the type.
export function useLoginMotion(root: RefObject<HTMLElement | null>) {
  const animations = useRef<Animation[]>([])
  const timer = useRef<number | undefined>(undefined)
  const trigger = useRef<HTMLElement | null>(null)
  function stop() {
    for (const a of animations.current) a.cancel()
    animations.current = []
  }
  useLayoutEffect(() => () => {
    stop()
    clearTimeout(timer.current)
  }, [])

  const change: ChangeStep = async (direction, update) => {
    const center = root.current!
    const content = center.querySelector<HTMLElement>('.login-content')!
    if (content.inert) return
    const shell = center.parentElement!.querySelector<HTMLElement>('.login-shell')
    const surface = shell ?? center.closest<HTMLDialogElement>('.login-add')!
    const emblem = center.querySelector<HTMLElement>('.login-emblem')
    const scroll = center.closest<HTMLElement>('.login-scroll, .login-add')!
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || !surface.animate
    const sign = direction === 'expand' ? 1 : -1
    const previousFocus = document.activeElement as HTMLElement | null
    if (center.dataset.page === 'login') trigger.current = previousFocus
    content.inert = true
    const play = (node: HTMLElement, frames: Keyframe[], duration: number, delay = 0, easing: string = motion.ease) => {
      const animation = node.animate(frames, { duration, delay, easing, fill: 'backwards' })
      animations.current.push(animation)
      return animation
    }

    let sample: Sample | undefined, prior: Sample | undefined
    if (!reduce) {
      // Sample only during an interrupted fade. Ordinary transitions need
      // no additional per-frame work and remain native Web Animations.
      let frame = 0
      const observe = (time: number) => {
        prior = sample
        sample = { time, panel: surface.getBoundingClientRect(), mark: emblem?.getBoundingClientRect() }
        frame = requestAnimationFrame(observe)
      }
      const turning = animations.current.some(a => a.playState === 'running')
      if (turning) observe(Number(document.timeline.currentTime))
      clearTimeout(timer.current)
      surface.dataset.flow = direction
      timer.current = window.setTimeout(() => { delete surface.dataset.flow }, 760)
      const alpha = Number(getComputedStyle(content).opacity)
      // A half-entered form needs only a short release. Waiting out the
      // full fade would let a quick Back finish most of the outward trip.
      const fadeMs = turning ? 22 + 48 * alpha : 115
      const exit = play(content, [
        { opacity: alpha },
        { opacity: 0 },
      ], fadeMs, 0, motion.exit)
      exit.effect?.updateTiming({ fill: 'both' })
      // Before the next form mounts, Escape would otherwise be ignored
      // or dismiss the entire native account dialog underneath it.
      let reversed = false
      function undo(event: KeyboardEvent) {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || reversed) return
        event.preventDefault()
        reversed = true
        const opacity = getComputedStyle(content).opacity
        exit.cancel()
        play(content, [{ opacity }, { opacity: 1 }], motion.quick, 0, 'cubic-bezier(.18,-.18,.25,1)')
      }
      if (direction === 'expand') document.addEventListener('keydown', undo, true)
      await exit.finished.catch(() => {})
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', undo, true)
      if (!center.isConnected) return
      if (reversed) {
        content.inert = false
        previousFocus?.focus({ preventScroll: true })
        return
      }
    }
    // A quick reversal can still be moving as the text fades out.
    const previous = !reduce ? tracks(content) : null
    const from = surface.getBoundingClientRect()
    const badge = emblem?.getBoundingClientRect()
    const radius = shell && !reduce ? getComputedStyle(shell).borderTopLeftRadius : '38px'
    const now = sample ? Number(document.timeline.currentTime) : 0
    // Some engines settle the finished promise after that frame's RAF.
    if (sample?.time === now) sample = prior
    const elapsed = sample ? now - sample.time : 0
    stop()
    flushSync(update)
    if (!center.isConnected) return
    scroll.scrollTop = 0
    content.inert = false
    const to = surface.getBoundingClientRect()
    if (!reduce) {
      const dy = middle(from) - middle(to)
      const ease = 'cubic-bezier(.22,.76,.2,1)'
      const duration = shell ? 540 : 480
      const glide = continuedEase(sample?.panel, from, to, elapsed, duration, ease)
      if (shell) {
        play(shell, [
          { width: from.width + 'px', height: from.height + 'px', transform: 'translateY(' + dy + 'px)' },
          { width: to.width + 'px', height: to.height + 'px', transform: 'translateY(0)' },
        ], duration, 0, glide)
        play(shell, [
          { borderRadius: radius, scale: '1 1' },
          { borderRadius: '48px', scale: sign > 0 ? '1.012 .994' : '.994 1.009', offset: .32 },
          { borderRadius: '37px', scale: sign > 0 ? '.999 1.003' : '1.003 .999', offset: .73 },
          { borderRadius: '38px', scale: '1 1' },
        ], 610, 0, 'ease-in-out')
      } else {
        // The in-app account switcher keeps its single native dialog.
        play(surface, [
          { transform: 'translateY(' + dy + 'px) scale(' + from.width / to.width + ',' + from.height / to.height + ')' },
          { transform: 'none' },
        ], duration, 0, glide)
      }
      // Measure after positioning the dialog. Its fields move in local pixels
      // while their old and new centres are measured in viewport pixels.
      const sx = shell ? 1 : from.width / to.width
      const sy = shell ? 1 : from.height / to.height
      for (const [key, { node, box }] of tracks(content)) {
        const old = previous?.get(key)?.box
        if (!old) continue
        const x = fieldDrift((old.x - box.x + (old.width - box.width) / 2) / sx, 'x')
        const y = fieldDrift((middle(old) - middle(box)) / sy, 'y')
        play(node, [{ translate: x + 'px ' + y + 'px' }, { translate: '0px 0px' }], 410, 0, ease)
      }
      if (badge && emblem) {
        const dest = emblem.getBoundingClientRect()
        play(emblem, [
          { top: middle(badge) - middle(dest) + 'px', transform: 'scale(' + badge.width / dest.width + ')' },
          { top: '0px', transform: 'none' },
        ], 555, 0, continuedEase(sample?.mark, badge, dest, elapsed, 555, 'cubic-bezier(.23,.79,.21,1.035)'))
      }
      play(content, [{ opacity: 0 }, { opacity: 1 }], 310, 0, 'cubic-bezier(.32,.04,.23,1)')
    }
    const home = center.dataset.page === 'login'
    const focus = home ? trigger.current : center.querySelector<HTMLElement>('.flow-heading h2')
    focus?.focus({ preventScroll: true })
  }
  return change
}
