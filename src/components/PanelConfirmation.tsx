import { useId, useRef, type ReactNode } from 'react'
import { t as tr } from '../locales/i18n.ts'
import { dismissDialog, useDialog } from './dialog'
import { GlassDialog } from './GlassDialog'

/** Keep the editor mounted underneath and the destructive action out of initial focus. */
export function PanelConfirmation({
  className,
  title,
  children,
  action,
  onConfirm,
  onDismiss,
}: {
  className: string
  title: ReactNode
  children: ReactNode
  action: string
  onConfirm: () => void
  onDismiss: () => void
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const description = useId()
  useDialog(panel)

  function dismiss(confirmed = false) {
    dismissDialog(panel.current, () => {
      panel.current?.close()
      if (confirmed) onConfirm()
      onDismiss()
    })
  }

  return (
    <GlassDialog
      ref={panel}
      className={'panel-confirm ' + className}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={heading}
      aria-describedby={description}
      containCancel
      onRequestClose={dismiss}
    >
      <div className="panel-warning">
        <h2 id={heading}>{title}</h2>
        <p id={description}>{children}</p>
        <div className="aeris-panel-actions">
          <button type="button" onClick={() => dismiss()}>
            {tr("取消")}
          </button>
          <button type="button" className="panel-danger" onClick={() => dismiss(true)}>
            {action}
          </button>
        </div>
      </div>
    </GlassDialog>
  )
}
