import type { ComponentProps } from 'react'

type GlassDialogProps = Omit<ComponentProps<'dialog'>, 'onCancel' | 'onClick'> & {
  className: string
  onRequestClose: () => void
  locked?: boolean
  containCancel?: boolean
}

// Keep useDialog in the owner so its showModal, focus and measurement effects
// run in the same order. The native surface is also the target for refraction.
export function GlassDialog({ className, onRequestClose, locked, containCancel, ...props }: GlassDialogProps) {
  return (
    <dialog
      {...props}
      className={'aeris-panel liquid-surface ' + className}
      onCancel={event => {
        // Let the owner complete its exit animation before the native close.
        event.preventDefault()
        if (containCancel) event.stopPropagation()
        if (!locked) onRequestClose()
      }}
      onClick={event => {
        if (event.target === event.currentTarget && !locked) onRequestClose()
      }}
    />
  )
}
