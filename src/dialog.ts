import { useLayoutEffect, type RefObject } from 'react'

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Keep focus in the native modal until its short exit finishes. */
export function dismissDialog(dialog: HTMLDialogElement | null, action: () => void) {
  if (dialog?.dataset.closing) return
  if (!dialog?.open || reduced() || !dialog.getAnimations) return action()
  dialog.dataset.closing = 'true'
  // The native transition may be shorter than --quick on an early reversal.
  // Wait only for opacity, never for a spinner or the remaining entrance.
  const fade = dialog.getAnimations().find(a => 'transitionProperty' in a && a.transitionProperty === 'opacity')
  const finish = () => {
    if (dialog.isConnected && dialog.open) action()
  }
  if (!fade) return finish()
  void fade.finished.then(finish, finish)
}

export function useDialog(ref: RefObject<HTMLDialogElement | null>, enabled = true) {
  useLayoutEffect(() => {
    if (!enabled) return
    const dialog = ref.current!
    delete dialog.dataset.closing
    dialog.showModal()
    return () => dialog.close()
  }, [ref, enabled])
}
