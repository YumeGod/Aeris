import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'
import { inertia, playInertia, sampleInertia, type Inertia } from '../motion/inertia.ts'
import { motion } from '../motion/motion.ts'

// A confirmation can open inside a settings or attachment dialog. Only
// sample and cancel this surface's own motion, never its parent or children.
const active = new WeakMap<HTMLDialogElement, { animation: Animation; flight: Inertia; release: () => void }>()

function moveDialog(dialog: HTMLDialogElement, opening: boolean, action?: () => void) {
  const previous = active.get(dialog)
  const current = previous && sampleInertia(previous.flight, Number(previous.animation.currentTime ?? 0))
  previous?.release()
  const quiet = window.matchMedia('(prefers-reduced-motion: reduce)')
  // Escape can arrive before showModal has produced its first visible frame.
  if (!dialog.animate || quiet.matches || (!opening && current && current.position < .01)) return action?.()

  const flight = inertia(opening, { duration: opening ? motion.smooth : motion.quick + 40, travel: 28 }, current)
  // Leave transform to the account form as it changes steps inside the dialog.
  const animation = playInertia(dialog, flight, t => ({
    translate: '0 ' + 14 * (1 - t) + 'px',
    scale: String(.965 + .035 * t),
    opacity: t,
  }))
  function release() {
    active.delete(dialog)
    quiet.removeEventListener('change', finish)
    dialog.removeEventListener('close', nativeClose)
    animation.onfinish = animation.oncancel = null
    animation.cancel()
  }
  // A second Escape after dismissing a nested confirmation can issue a
  // non-cancelable close. Complete the pending exit even if the browser
  // hid the dialog first. Ignore a delayed event from a previous opening.
  function nativeClose() {
    if (!dialog.open) finish()
  }
  function finish() {
    if (active.get(dialog)?.animation !== animation) return
    release()
    if (dialog.isConnected) action?.()
  }
  active.set(dialog, { animation, flight, release })
  animation.onfinish = animation.oncancel = finish
  if (!opening) dialog.addEventListener('close', nativeClose)
  quiet.addEventListener('change', finish)
}

/** Keep focus in the native modal until its short exit finishes. */
export function dismissDialog(dialog: HTMLDialogElement | null, action: () => void) {
  if (dialog?.dataset.closing) return
  if (!dialog?.open) return action()
  dialog.dataset.closing = 'true'
  moveDialog(dialog, false, action)
}

// Keep transient alerts queued while any dialog, including one owned by
// a nested reader or an attachment preview, covers the inbox.
const dialogs = new Set<HTMLDialogElement>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function useModalOpen() {
  return useSyncExternalStore(subscribe, () => dialogs.size > 0)
}

export function presentDialog(dialog: HTMLDialogElement) {
  delete dialog.dataset.closing
  dialog.showModal()
  dialogs.add(dialog)
  listeners.forEach(listener => listener())
  moveDialog(dialog, true)
  return () => {
    active.get(dialog)?.release()
    dialog.close()
    dialogs.delete(dialog)
    listeners.forEach(listener => listener())
  }
}

export function useDialog(ref: RefObject<HTMLDialogElement | null>, enabled = true) {
  useLayoutEffect(() => {
    if (enabled) return presentDialog(ref.current!)
  }, [ref, enabled])
}
