import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import { dismissDialog, useDialog } from '../../components/dialog'
import { FilePanel, type PreviewKey } from './FilePanel'

export function MailDialog({
  title,
  descriptionId,
  close,
  children,
  onKeyDown,
  small = false,
}: {
  title: string
  descriptionId?: string
  close: () => void
  children: ReactNode
  onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void
  small?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useDialog(ref)
  const dismiss = () => dismissDialog(ref.current, close)

  return (
    <dialog
      ref={ref}
      aria-label={title}
      aria-describedby={descriptionId}
      className={'am-dialog liquid-surface ' + (small ? 'am-confirm' : 'am-preview')}
      onCancel={(e) => {
        e.preventDefault()
        // A preview can sit inside a file picker. React also dispatches
        // cancel to the parent's handler unless the top dialog claims it.
        e.stopPropagation()
        dismiss()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        onKeyDown?.(e)
      }}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onDragEnter={(e) => e.stopPropagation()}
      onDragOver={(e) => {
        e.stopPropagation()
        e.preventDefault()
        e.dataTransfer.dropEffect = 'none'
      }}
      onDrop={(e) => {
        e.stopPropagation()
        e.preventDefault()
      }}
      onPaste={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        if (e.target !== e.currentTarget) return
        const rect = e.currentTarget.getBoundingClientRect()
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        )
          dismiss()
      }}
    >
      {children}
    </dialog>
  )
}

// Keep the same modal, focus trap and optical surface when paging between
// attachments. Only the file-specific resources and viewport are replaced.
export function Preview({ file, files = [file], close }: { file: File; files?: File[]; close: () => void }) {
  const [choice, choose] = useState(file)
  const index = Math.max(0, files.indexOf(choice))
  const active = files[index] ?? file
  const keys = useRef<PreviewKey>(null)
  const navigation = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Changing a file can remove the focused toolbar button or disable the
    // last Next button. Keep repeated shortcuts inside the native dialog.
    const modal = navigation.current?.closest('dialog')
    const focus = document.activeElement
    if (modal?.open && (!modal.contains(focus) || focus?.matches(':disabled'))) {
      const controls = navigation.current?.querySelectorAll<HTMLButtonElement>('button:enabled')
      controls?.[controls.length - 1]?.focus({ preventScroll: true })
    }
  }, [index])
  function shortcut(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return
    if (e.target instanceof HTMLMediaElement) return
    // On most keyboards "+" itself requires Shift. Reserve the shifted
    // arrows for switching files, while keeping the advertised zoom key.
    if (!e.shiftKey || e.key === '+') keys.current?.(e)
    if (e.defaultPrevented || files.length <= 1) return
    if (e.key === 'ArrowLeft' && index > 0) choose(files[index - 1])
    else if (e.key === 'ArrowRight' && index < files.length - 1) choose(files[index + 1])
    else return
    e.preventDefault()
  }
  return (
    <MailDialog title={tr('附件预览 ·') + ' ' + active.name} close={close} onKeyDown={shortcut}>
      <FilePanel key={index} file={active} close={close} keys={keys}/>
      {files.length > 1 && (
        <div className="am-page-controls av-switch" ref={navigation}>
          <button type="button" disabled={!index} aria-label={tr('上一份附件')} title={tr('上一份附件')}
            aria-keyshortcuts="Shift+ArrowLeft" onClick={() => choose(files[index - 1])}><ChevronLeft/></button>
          <span aria-live="polite">{tr('附件')} <b key={index}>{index + 1}</b> / {files.length}</span>
          <button type="button" disabled={index === files.length - 1} aria-label={tr('下一份附件')} title={tr('下一份附件')}
            aria-keyshortcuts="Shift+ArrowRight" onClick={() => choose(files[index + 1])}><ChevronRight/></button>
        </div>
      )}
    </MailDialog>
  )
}
