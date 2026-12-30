import { useLayoutEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { fieldDrift, motion, reducedMotionQuery } from './motion.ts'
import { inertia, playInertia, sampleInertia, type Inertia } from './inertia.ts'

type Direction = 'expand' | 'return'
export type ChangeStep = (direction: Direction, update: () => void) => void
const middle = (r: DOMRect) => r.y + r.height / 2
type Shape = { flight: Inertia; w: number; h: number; y: number; travel: number }

// Each new form has a different natural size. Express the remaining width,
// height and centre offset along one path to the new layout. Project the
// previous velocity onto it once, including turns during the coasting phase.
export function formFlight(from: DOMRect, to: DOMRect, duration: number, last?: Shape, elapsed = 0) {
  const w = (from.width - to.width) / 2, h = (from.height - to.height) / 2, y = middle(from) - middle(to)
  const distance = Math.hypot(w, h, y)
  const active = last && elapsed < last.flight.duration && distance > 1 ? last : undefined
  const travel = Math.max(1, distance, active?.travel ?? 0)
  const start = active ? distance / travel : 1
  const current = active && {
    position: start,
    velocity: sampleInertia(active.flight, elapsed).velocity *
      (w * active.w + h * active.h + y * active.y) / (distance * travel),
  }
  const flight = inertia(false, { duration, travel, curve: [.22, .76, .2, 1] }, current)
  return { flight, start, w: w / start, h: h / start, y: y / start, travel }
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
  const morph = useRef<{ shape: Shape; animation: Animation }>(undefined)
  const timer = useRef<number | undefined>(undefined)
  const trigger = useRef<HTMLElement | null>(null)
  function stop() {
    for (const a of animations.current) a.cancel()
    animations.current = []
    morph.current = undefined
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
    const reduce = matchMedia(reducedMotionQuery).matches || !surface.animate
    const sign = direction === 'expand' ? 1 : -1
    const previousFocus = document.activeElement as HTMLElement | null
    if (center.dataset.page === 'login') trigger.current = previousFocus
    content.inert = true
    const play = (node: HTMLElement, frames: Keyframe[], duration: number, delay = 0, easing: string = motion.ease) => {
      const animation = node.animate(frames, { duration, delay, easing, fill: 'backwards' })
      animations.current.push(animation)
      return animation
    }

    const follow = (node: HTMLElement, flight: Inertia, frame: (progress: number) => Keyframe) => {
      const animation = playInertia(node, flight, frame)
      // Return control of intrinsic sizing to the form after the last frame.
      animation.effect?.updateTiming({ fill: 'backwards' })
      animations.current.push(animation)
      return animation
    }
    if (!reduce) {
      const turning = animations.current.some(a => a.playState === 'running')
      clearTimeout(timer.current)
      surface.dataset.flow = direction
      timer.current = window.setTimeout(() => { delete surface.dataset.flow }, 760)
      const alpha = Number(getComputedStyle(content).opacity)
      // A half-entered form needs only a short release. Waiting out the
      // full fade would let a quick Back finish most of the outward trip.
      const fadeMs = turning ? 22 + 48 * alpha : 115
      const fade = inertia(false, { duration: fadeMs, travel: 140, curve: [.4, 0, .6, 1] })
      const exit = playInertia(content, fade, p => ({ opacity: alpha * p }))
      animations.current.push(exit)
      // Before the next form mounts, Escape would otherwise be ignored
      // or dismiss the entire native account dialog underneath it.
      let reversed = false
      function undo(event: KeyboardEvent) {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || reversed) return
        event.preventDefault()
        reversed = true
        const at = sampleInertia(fade, Number(exit.currentTime))
        const back = inertia(true, { duration: motion.quick, travel: 140 },
          { position: alpha * at.position, velocity: alpha * at.velocity })
        exit.cancel()
        follow(content, back, opacity => ({ opacity }))
      }
      if (direction === 'expand') document.addEventListener('keydown', undo, true)
      await exit.finished.catch(() => {})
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
    const last = morph.current
    const elapsed = Number(last?.animation.currentTime ?? 0)
    stop()
    flushSync(update)
    if (!center.isConnected) return
    scroll.scrollTop = 0
    content.inert = false
    const to = surface.getBoundingClientRect()
    if (!reduce) {
      const ease = 'cubic-bezier(.22,.76,.2,1)'
      const shape = formFlight(from, to, shell ? 540 : 480, last?.shape, elapsed)
      const animation = follow(surface, shape.flight, p => {
        const width = to.width + shape.w * 2 * p, height = to.height + shape.h * 2 * p
        const transform = 'translateY(' + shape.y * p + 'px)'
        return shell ? { width: width + 'px', height: height + 'px', transform } :
          { transform: transform + ' scale(' + width / to.width + ',' + height / to.height + ')' }
      })
      morph.current = { shape, animation }
      if (shell) {
        play(shell, [
          { borderRadius: radius, scale: '1 1' },
          { borderRadius: '48px', scale: sign > 0 ? '1.012 .994' : '.994 1.009', offset: .32 },
          { borderRadius: '37px', scale: sign > 0 ? '.999 1.003' : '1.003 .999', offset: .73 },
          { borderRadius: '38px', scale: '1 1' },
        ], 610, 0, 'ease-in-out')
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
        follow(emblem, shape.flight, p => ({
          top: (middle(badge) - middle(dest)) * p / shape.start + 'px',
          transform: 'scale(' + (1 + (badge.width / dest.width - 1) * p / shape.start) + ')',
        }))
      }
      play(content, [{ opacity: 0 }, { opacity: 1 }], 310, 0, 'cubic-bezier(.32,.04,.23,1)')
    }
    const home = center.dataset.page === 'login'
    const otp = matchMedia('(pointer: fine)').matches ? center.querySelector<HTMLInputElement>('.factor-challenge input') : null
    const focus = home ? trigger.current : otp ?? center.querySelector<HTMLElement>('.flow-heading h2')
    focus?.focus({ preventScroll: true })
  }
  return change
}
