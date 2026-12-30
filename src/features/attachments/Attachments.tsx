import { useLayoutEffect, useRef, useState } from 'react'
import { Download, Eye, X } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import { attachmentShift, motion as rhythm } from '../../motion/motion'
import { attachmentKind } from './attachmentPreview'
import { FileBadge, fileSize, kindLabel } from './attachmentPreviewContent'
import { Preview } from './PreviewDialog'
import '../composer/composer.css'
import './attachmentPreview.css'

export { MailDialog, Preview } from './PreviewDialog'

const motion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches

interface AttachmentProps {
  files: File[]
  onRemove?: (index: number) => void
  disabled?: boolean
}

export function Attachments({ files, onRemove, disabled }: AttachmentProps) {
  const [active, setActive] = useState<File | null>(null)
  const group = useRef<HTMLDivElement>(null)
  const focusAfterRemoval = useRef<{ index: number; fallback: HTMLButtonElement | null } | null>(null)
  const positions = useRef(new Map<HTMLElement, { box: DOMRect; opacity: number }>())
  const moves = useRef(new WeakMap<HTMLElement, Animation>())
  useLayoutEffect(() => {
    // Repeated filenames can reuse a chip. Wait for React to reconcile before
    // focusing the next remove button, which may be a different DOM node.
    const pending = focusAfterRemoval.current
    if (pending) {
      focusAfterRemoval.current = null
      const buttons = group.current?.querySelectorAll<HTMLButtonElement>('.am-remove')
      const next = buttons?.[Math.min(pending.index, buttons.length - 1)] ?? pending.fallback
      next?.focus()
    }
    // Don't delay the data change: sending immediately after removal must exclude the file.
    // Read the rendered position before removal, including any unfinished
    // slide. Cancel only our slides, leaving the chip's entrance untouched.
    for (const chip of positions.current.keys()) moves.current.get(chip)?.cancel()
    for (const [chip, { box: before, opacity }] of positions.current) {
      if (!chip.isConnected) continue
      const after = chip.getBoundingClientRect()
      const dx = before.left - after.left, dy = before.top - after.top
      if (dx || dy || opacity < 1) {
        const slide = chip.animate(attachmentShift(dx, dy, opacity, after.width), { duration: rhythm.smooth })
        moves.current.set(chip, slide)
      }
    }
    positions.current.clear()
  }, [files])

  function remove(button: HTMLButtonElement, index: number) {
    const chip = button.closest<HTMLElement>('.am-chip')
    const area = button.closest<HTMLElement>('.am-scroll')
    if (chip && area && group.current) {
      if (button.matches(':focus-visible')) {
        focusAfterRemoval.current = {
          index,
          fallback: area.closest('form')?.querySelector<HTMLButtonElement>('.am-attach') ?? null,
        }
      }
      if (motion() && area.parentElement) {
        for (const item of group.current.querySelectorAll<HTMLElement>('.am-chip')) {
          positions.current.set(item, { box: item.getBoundingClientRect(), opacity: +getComputedStyle(item).opacity })
        }
        // Outside the scroller, the fading copy cannot keep the old last
        // row's scroll height alive and then cause a second jump on removal.
        const { box: rect, opacity } = positions.current.get(chip)!
        const viewport = area.getBoundingClientRect()
        const left = rect.left - viewport.left + (rect.width - chip.offsetWidth) / 2
        const top = rect.top - viewport.top + (rect.height - chip.offsetHeight) / 2
        const copy = chip.cloneNode(true) as HTMLElement
        copy.inert = true
        copy.setAttribute('aria-hidden', 'true')
        copy.classList.add('am-leaving')
        copy.style.left = area.offsetLeft + left + 'px'
        copy.style.top = area.offsetTop + top + 'px'
        copy.style.width = chip.offsetWidth + 'px'
        if (top < 0 || top + chip.offsetHeight > area.clientHeight) {
          copy.style.clipPath = `inset(${Math.max(0, -top)}px 0 ${Math.max(0, top + chip.offsetHeight - area.clientHeight)}px)`
        }
        area.parentElement.append(copy)
        const animation = copy.animate(
          [
            { opacity, scale: String(rect.width / chip.offsetWidth) },
            { opacity: 0, scale: '.94' },
          ],
          { duration: rhythm.quick / 2, easing: rhythm.exit },
        )
        animation.onfinish = animation.oncancel = () => copy.remove()
      }
    }
    onRemove?.(index)
  }

  if (!files.length) return null
  // Keep surviving attachments mounted on removal, even when names repeat.
  const occurrences = new Map<string, number>()
  return (
    <div ref={group} className="am-files" role="group" aria-label={tr("附件")}>
      {files.map((file, i) => {
        const kind = attachmentKind(file)
        const id = JSON.stringify([file.name, file.size, file.lastModified])
        const occurrence = occurrences.get(id) ?? 0
        occurrences.set(id, occurrence + 1)
        return (
          <div
            key={id + '-' + occurrence}
            className={onRemove ? 'am-chip liquid-control' : 'am-chip'}
          >
            <button
              type="button"
              className="am-peek"
              aria-label={(kind === 'file' ? tr('仅下载') : tr('预览附件')) + " " + file.name}
              title={file.name}
              disabled={disabled}
              onClick={() => setActive(file)}
              aria-haspopup="dialog"
            >
              <FileBadge kind={kind}/>
              <span className="am-file-name">
                <b dir="auto">{file.name}</b>
                <small>{kindLabel(kind)} · {fileSize(file.size)}</small>
              </span>
              {!onRemove && (kind === 'file' ? <Download aria-hidden/> : <Eye aria-hidden/>)}
            </button>
            {onRemove && (
              <button
                type="button"
                className="am-remove"
                title={tr("移除附件")}
                disabled={disabled}
                aria-label={tr("移除附件") + " " + file.name}
                onClick={(event) => remove(event.currentTarget, i)}
              >
                <X />
              </button>
            )}
          </div>
        )
      })}
      {active && files.includes(active) && <Preview file={active} files={files} close={() => setActive(null)} />}
    </div>
  )
}
