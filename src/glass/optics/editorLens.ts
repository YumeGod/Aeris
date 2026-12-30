import { advanceBridge, returnMotion } from './hover.ts'
import type { menuLens } from './menuLens.ts'

type EditorDrop = ReturnType<ReturnType<typeof menuLens>['step']>
type Field = {
  node: Element; fill: number; hold: number; opacity: number
  retreat?: number; returning?: { fill: number; rate: number; age: number }
}

const ease = (value: number) => value * value * (3 - 2 * value)

// Anchor each reflection to its own field. The entire writing area shares
// a quiet reflection, even when the draft occupies a single line.
export function editorLens(editor: HTMLElement) {
  const recipients = Array.from(editor.querySelectorAll('.am-recipient'))
  const copies = editor.querySelector('.am-copy-fields')
  const subject = editor.querySelector('.am-subject')!
  const letter = editor.querySelector('.am-letter')!
  const fields = [...recipients, subject, letter]
  let pointer = false
  let current: Field | undefined
  let other: Field | undefined
  let bridge: ReturnType<typeof advanceBridge>

  function step(stage: DOMRect, dt: number, reduced: boolean, blocked = false, releaseRate = 1): EditorDrop {
    if (blocked || editor.parentElement?.querySelector('.am-drop[aria-hidden=false]')) {
      current = other = bridge = undefined
      return
    }
    const contacts = editor.querySelector('.am-contacts:not([inert])') ?? editor.querySelector('.am-contacts')
    const nested = pointer && editor.querySelector('.am-token:hover,.am-choose:hover')
    const focus = fields.find(field => field.matches(':focus-within'))
    const hover = pointer && !contacts && !nested ? fields.find(field => field.matches(':hover')) : undefined
    const first = focus ?? hover
    const second = hover !== first ? hover : undefined
    const fresh = (node: Element) => ({ node, fill: 0, hold: 0, opacity: 0 })
    if (reduced) current = other = bridge = undefined
    if (first && first !== current?.node) {
      // Clicking a hovered field (or quickly returning to the old focus)
      // exchanges the roles of two existing drops without restarting either.
      if (first === other?.node) [current, other] = [other, current]
      else {
        if (other?.node !== second || !second) other = current
        current = fresh(first)
        bridge = undefined
      }
    }
    if (second && !other) other = fresh(second)
    if (!current && !other) return

    const view = editor.getBoundingClientRect()
    const top = view.top - stage.top
    const bottom = Math.min(view.bottom, contacts?.getBoundingClientRect().top ?? Infinity) - stage.top
    let moving = false
    function intensity(node: Element) {
      if (node === letter) return node === focus ? .075 : .04
      if (node === subject) return node === focus ? .2 : .12
      if (recipients.includes(node) && (contacts || nested)) return .12
      return node === focus ? .27 : .16
    }
    function update(field: Field | undefined) {
      if (!field) return
      const node = field.node
      const wanted = node === first || node === second
      // A second reversal can put a recovering field back on the trailing
      // side. Finish its motion during the hold, unless a third field enters.
      if (wanted || (field.returning && bridge && first && !second)) {
        const strength = wanted ? intensity(node) : field.opacity
        field.opacity = !field.fill || reduced ? strength :
          strength + (field.opacity - strength) * Math.exp(-dt * 19)
        if (field.retreat && field.fill > .04) {
          field.returning = { fill: field.fill, rate: field.retreat, age: 0 }
        }
        field.retreat = undefined
        const returning = field.returning
        if (returning) {
          returning.age += dt
          const { coast, blend } = returnMotion(returning.age)
          const from = Math.max(0, returning.fill - returning.rate * coast)
          field.fill = from + (1 - from) * blend
          if (blend >= 1) field.returning = undefined
        } else field.fill = reduced ? 1 : Math.min(1, field.fill + dt / .135)
        field.hold = .22
        if (field.fill < 1 || Math.abs(field.opacity - strength) > .002) moving = true
      } else {
        // Hold the old field until the new one is full. Make room faster if
        // the pointer has already crossed into a third field.
        const elapsed = first && !second ? dt * releaseRate : dt
        const hold = first && !second ? Math.min(elapsed, field.hold) : 0
        field.hold -= hold
        const release = (elapsed - hold) / (second ? .13 : .54)
        field.retreat = release ? release / dt : 0
        field.returning = undefined
        field.fill = Math.max(0, field.fill - release)
        moving = true
        if (!field.fill) return
      }

      const rect = node.getBoundingClientRect()
      // Keep the rim beyond the scroll viewport for long drafts. The letter
      // already fills the available space and ends before the attachments.
      const start = Math.max(top - 32, rect.top - stage.top)
      // The copy rows stay mounted during a reversal. Clip their reflections
      // to the animated disclosure so they never cross the moving subject.
      const edge = copies?.contains(node) ? copies.getBoundingClientRect().bottom - stage.top : Infinity
      const end = Math.min(bottom + 32, rect.bottom - stage.top, edge)
      if (end <= top || start >= bottom || !rect.width) return
      if (end <= start) return
      const gain = ease(field.fill) * ease(Math.min(1, (end - start) / 32))
      const rx = rect.width / 2 - 2 * (1 - gain)
      const ry = (end - start) / 2 - 7 * (1 - gain)
      if (ry <= 0) return
      return { x: rect.left - stage.left + rect.width / 2, y: (start + end) / 2, rx, ry,
        radius: Math.min(rx, ry, 21), alpha: field.opacity * gain }
    }
    const front = update(current), back = update(other)
    if (!current?.fill) current = undefined
    if (!other?.fill) other = undefined
    if (!front && !back) {
      bridge = undefined
      return
    }
    // Keep the physical direction of the neck independent of keyboard focus.
    const previous = bridge
    if (front && back && current && other) {
      const [upper, lower] = front.y < back.y ? [front, back] : [back, front]
      const alpha = .5 * ease(Math.min(current.fill, other.fill))
      const returning = current.returning ?? other.returning
      bridge = advanceBridge(previous, upper, { ...lower, horizontal: false, alpha }, reduced ? 1 : dt, returning?.age)
      if (bridge && (Math.abs(bridge.reach - (previous?.reach ?? 0)) > .01 ||
        Math.abs(bridge.pull - (previous?.pull ?? 0)) > .005)) moving = true
    } else bridge = undefined
    const fixed = focus ? front : back
    const cursor = focus ? back : front
    return {
      permanent: editor, fixed, top, bottom, across: false, moving: !reduced && moving,
      ...(cursor ?? { x: 0, y: 0, rx: 0, ry: 0, radius: 0, alpha: 0 }),
      reach: bridge?.reach ?? 0, pull: bridge?.pull ?? 0,
    }
  }
  return { step, input(value: boolean) { pointer = value } }
}
