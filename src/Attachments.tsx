import { t as tr } from './i18n.ts'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileImage,
  FileText,
  LoaderCircle,
  Minus,
  Plus,
  X,
} from 'lucide-react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { attachmentShift, motion as rhythm } from './motion'
import { dismissDialog, useDialog } from './dialog'
import './composer.css'

function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB'
  return Number((bytes / 1024 ** 2).toFixed(1)) + ' MB'
}

// MIME declarations and names both come from the sender. Only hand an image
// element a raster type, never a sender-supplied HTML, SVG or XML object URL.
function previewType(file: File) {
  if (/\.(?:svgz?|html?|xhtml|xml)\s*$/i.test(file.name)) return ''
  const type = file.type.split(';', 1)[0].trim().toLowerCase()
  if (type === 'application/pdf' || /^image\/(?:png|jpeg|gif|webp|bmp|avif)$/.test(type)) return type
  if (type && type !== 'application/octet-stream') return ''
  const ext = file.name.match(/\.(png|jpe?g|gif|webp|bmp|avif|pdf)$/i)?.[1].toLowerCase()
  if (!ext) return ''
  if (ext === 'pdf') return 'application/pdf'
  return 'image/' + (ext === 'jpg' ? 'jpeg' : ext)
}

// Check the actual bytes before creating any navigable image URL. Reading the
// prefix is enough to reject a renamed markup file without decoding it first.
async function imageBlob(file: File) {
  const header = String.fromCharCode(...new Uint8Array(await file.slice(0, 16).arrayBuffer()))
  const type = previewType(file)
  if (
    (type === 'image/png' && header.startsWith('\x89PNG\r\n\x1a\n')) ||
    (type === 'image/jpeg' && header.startsWith('\xff\xd8\xff')) ||
    (type === 'image/gif' && /^GIF8[79]a/.test(header)) ||
    (type === 'image/webp' && header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') ||
    (type === 'image/avif' && /^ftypavi[fs]/.test(header.slice(4))) ||
    (type === 'image/bmp' && header.startsWith('BM'))
  )
    return file.slice(0, file.size, type)
}

function kindOf(file: File) {
  const type = previewType(file)
  return type === 'application/pdf' ? 'pdf' : type ? 'image' : 'file'
}

function downloadFile(file: File) {
  // Keep the preview URL out of the download link, even for raster images.
  const url = URL.createObjectURL(file.slice(0, file.size, 'application/octet-stream'))
  const link = document.createElement('a')
  link.href = url
  link.download = file.name.replace(/[/\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_') || tr("附件")
  link.click()
  // The browser may still be reading the download when the preview closes.
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

const motion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches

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

// Zoom around the part of the image the user was reading, even on touch devices.
// New pages start at the top. The old canvas stays visible until the new one is ready.
function present(
  view: HTMLDivElement,
  media: HTMLCanvasElement | HTMLImageElement,
  width: number,
  height: number,
  page: number,
  zoom: number,
) {
  const old = view.firstElementChild as HTMLElement | null
  const prevPage = Number(old?.dataset.page || 0)
  const prevZoom = Number(old?.dataset.zoom || 1)
  const same = prevPage === page
  // Start from what is actually on screen, including interrupted zooms. The
  // scroll position can clamp at an edge when the new image is smaller.
  const animate = motion()
  const before = animate && same && prevZoom !== zoom ? old?.getBoundingClientRect() : null
  if (old === media && before) media.getAnimations().forEach((animation) => animation.cancel())
  const x = same && old ? (view.scrollLeft + view.clientWidth / 2 - old.offsetLeft) / old.offsetWidth : 0.5
  const y = same && old ? (view.scrollTop + view.clientHeight / 2 - old.offsetTop) / old.offsetHeight : 0
  media.style.width = Math.max(1, Math.floor(width)) + 'px'
  media.style.height = Math.max(1, Math.floor(height)) + 'px'
  media.dataset.page = String(page)
  media.dataset.zoom = String(zoom)
  if (old !== media) view.replaceChildren(media)
  view.scrollLeft = x * media.offsetWidth - view.clientWidth / 2
  view.scrollTop = y * media.offsetHeight - view.clientHeight / 2

  if (!animate || (same && !before)) return
  let from: Keyframe
  if (before) {
    const after = media.getBoundingClientRect()
    if (!after.width || !after.height) return
    const dx = ((before.left - after.left) * media.offsetWidth) / after.width
    const dy = ((before.top - after.top) * media.offsetHeight) / after.height
    media.style.transformOrigin = 'top left'
    from = {
      transform: `translate(${dx}px,${dy}px) scale(${before.width / after.width},${before.height / after.height})`,
    }
  } else {
    // Don't flash the dark backdrop through each newly rendered PDF page.
    const gap = Math.max(0, (view.clientWidth - width) / 2)
    const shift = Math.sign(page - prevPage) * Math.min(gap, 10)
    media.style.transformOrigin = 'center'
    from = prevPage ? { transform: `translateX(${shift}px)` } : { opacity: 0.45, transform: 'scale(.99)' }
  }
  media.animate([from, { opacity: 1, transform: 'none' }], {
    duration: rhythm.smooth,
    easing: rhythm.ease,
  })
}

function PreviewProgress({ children }: { children: string }) {
  // Delay both the visual indicator and its announcement, including when
  // reduced motion disables the CSS entrance animation.
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const delay = window.setTimeout(() => setVisible(true), rhythm.quick)
    return () => window.clearTimeout(delay)
  }, [])
  return visible ? (
    <div role="status" className="am-progress">
      <LoaderCircle aria-hidden />
      {children}
    </div>
  ) : null
}

export function Preview({ file, close }: { file: File; close: () => void }) {
  const kind = kindOf(file)
  const [url, setUrl] = useState('')
  const [requested, setRequested] = useState(false)
  const downloadTimer = useRef<number>(undefined)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [imageReady, setImageReady] = useState(false)
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(kind !== 'file')
  const host = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const pages = pdf?.numPages ?? 1
  const ready = !!pdf || imageReady

  useEffect(() => {
    let objectUrl = ''
    let closed = false
    if (kind === 'image') {
      void imageBlob(file)
        .catch(() => undefined)
        .then((image) => {
          if (closed) return
          if (!image) return setError(tr("无法验证图片格式，仅支持下载原文件。"))
          objectUrl = URL.createObjectURL(image)
          setUrl(objectUrl)
        })
    }
    return () => {
      closed = true
      clearTimeout(downloadTimer.current)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [file, kind])

  // The renderer, worker and font resources are loaded locally only when a PDF is opened.
  useEffect(() => {
    if (kind !== 'pdf') return
    let closed = false
    let task: PDFDocumentLoadingTask | undefined
    const load = async () => {
      const [lib, data] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), file.arrayBuffer()])
      if (closed) return
      const assets = new URL(import.meta.env.BASE_URL + 'pdfjs/', document.baseURI).href
      lib.GlobalWorkerOptions.workerSrc = assets + 'legacy/build/pdf.worker.min.mjs'
      task = lib.getDocument({
        data,
        cMapUrl: assets + 'cmaps/',
        standardFontDataUrl: assets + 'standard_fonts/',
        iccUrl: assets + 'iccs/',
        wasmUrl: assets + 'wasm/',
      })
      const doc = await task.promise
      if (!closed) setPdf(doc)
    }
    load().catch((reason) => {
      if (!closed)
        setError(
          reason?.name === 'PasswordException'
            ? tr("此 PDF 需要密码，请下载后打开。")
            : tr("无法预览此 PDF，请下载原文件查看。"),
        )
    })
    return () => {
      closed = true
      void task?.destroy()
    }
  }, [file, kind])

  useLayoutEffect(() => {
    const view = host.current
    if (!ready || !view) return
    let generation = 0
    let renderTask: RenderTask | undefined
    async function draw(target: HTMLDivElement) {
      const current = ++generation
      renderTask?.cancel()
      const width = target.offsetWidth,
        height = target.offsetHeight
      if (!width || !height) return
      const img = picture.current
      if (img) {
        if (!img.naturalWidth || !img.naturalHeight) {
          setError(tr("图片无法显示，请下载原文件查看。"))
          return
        }
        const fit = Math.min(width / img.naturalWidth, height / img.naturalHeight) * zoom
        present(target, img, img.naturalWidth * fit, img.naturalHeight * fit, page, zoom)
        setLoading(false)
        return
      }
      if (!pdf) return
      try {
        const sheet = await pdf.getPage(page)
        if (current !== generation) return
        const base = sheet.getViewport({ scale: 1 })
        const fit = Math.min(width / base.width, height / base.height) * zoom
        // Keep very large pages and high-DPI displays within a modest canvas budget.
        const ratio = Math.min(
          window.devicePixelRatio || 1,
          4096 / (Math.max(base.width, base.height) * fit),
          Math.sqrt(8_000_000 / (base.width * base.height)) / fit,
        )
        const viewport = sheet.getViewport({ scale: fit * ratio })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        canvas.setAttribute('role', 'img')
        canvas.setAttribute('aria-label', tr('{name}，第 {page} 页', { name: file.name, page }))
        renderTask = sheet.render({ canvas, viewport })
        await renderTask.promise
        if (current !== generation) return
        present(target, canvas, base.width * fit, base.height * fit, page, zoom)
        setLoading(false)
      } catch {
        if (current === generation) setError(tr("此页无法预览，请下载原文件查看。"))
      }
    }
    if (pdf) setLoading(true)
    setError('')
    const observer = new ResizeObserver(() => {
      void draw(view)
    })
    // Zooming can add scrollbars. Their appearance must not trigger a second render.
    observer.observe(view, { box: 'border-box' })
    return () => {
      generation++
      observer.disconnect()
      renderTask?.cancel()
    }
  }, [pdf, ready, file, page, zoom])

  function adjust(step: number) {
    setZoom((current) => Math.min(3, Math.max(1, current + step)))
  }

  function shortcut(e: KeyboardEvent<HTMLDialogElement>) {
    if (!ready || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return
    // A focused, zoomed page owns its horizontal scroll keys.
    const sheet = host.current
    if (
      sheet &&
      e.target === sheet &&
      sheet.scrollWidth > sheet.clientWidth &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    )
      return
    if (e.key === '+' || e.key === '=') adjust(0.5)
    else if (e.key === '-') adjust(-0.5)
    else if (e.key === '0') setZoom(1)
    else if (e.key === 'ArrowLeft' && page > 1) setPage(page - 1)
    else if (e.key === 'ArrowRight' && page < pages) setPage(page + 1)
    else return
    e.preventDefault()
  }

  return (
    <MailDialog title={tr("附件预览 ·") + " " + file.name} close={close} onKeyDown={shortcut}>
      <div className="am-preview-top">
        <div>
          <strong title={file.name}>{file.name}</strong>
          <small>
            {sizeLabel(file.size)}
            <span role="status">{requested ? tr("已发起下载") : ''}</span>
          </small>
        </div>
        <button
          type="button"
          className="am-download"
          aria-label={tr("下载") + " " + file.name}
          title={tr("下载附件")}
          data-requested={requested}
          onClick={() => {
            downloadFile(file)
            setRequested(true)
            clearTimeout(downloadTimer.current)
            downloadTimer.current = window.setTimeout(() => setRequested(false), 1800)
          }}
        >
          {requested ? <Check /> : <Download />}
        </button>
        <button
          type="button"
          onClick={(e) => dismissDialog(e.currentTarget.closest('dialog'), close)}
          aria-label={tr("关闭预览")}
        >
          <X />
        </button>
      </div>
      <div className="am-view">
        <div
          className="am-sheet"
          ref={host}
          aria-busy={loading && !error}
          aria-hidden={Boolean(error)}
          tabIndex={zoom > 1 ? 0 : undefined}
        >
          {kind === 'image' && url && (
            <img
              ref={picture}
              src={url}
              alt={file.name}
              onLoad={() => setImageReady(true)}
              onError={() => setError(tr("图片无法显示，请下载原文件查看。"))}
            />
          )}
        </div>
        {error || kind === 'file' ? (
          <div className="am-file-message" role="status">
            <FileText aria-hidden="true" />
            {error || tr("此文件暂不支持预览，可下载后打开。")}
          </div>
        ) : (
          loading && (
            <PreviewProgress>
              {kind === 'image' ? tr("正在打开图片…") : pdf ? tr('正在渲染第 {page} 页…', { page }) : tr("正在打开 PDF…")}
            </PreviewProgress>
          )
        )}
      </div>
      {kind !== 'file' && (!error || ready) && (
        <div className="am-page-controls" aria-hidden={!ready} inert={!ready}>
          {pages > 1 && (
            <>
              <button
                type="button"
                disabled={page <= 1}
                aria-label={tr("上一页")}
                title={tr("上一页（←）")}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft />
              </button>
              <span aria-live="polite">
                <b key={page} style={{ minWidth: String(pages).length + 'ch' }}>
                  {page}
                </b>{' '}
                / {pages}
              </span>
              <button
                type="button"
                disabled={page >= pages}
                aria-label={tr("下一页")}
                title={tr("下一页（→）")}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight />
              </button>
              <i aria-hidden="true" />
            </>
          )}
          <button
            type="button"
            disabled={!ready || zoom <= 1}
            title={tr("缩小（−）")}
            aria-label={tr("缩小")}
            onClick={() => adjust(-0.5)}
          >
            <Minus />
          </button>
          <button
            type="button"
            className="am-scale"
            disabled={zoom === 1}
            aria-label={tr("适应窗口")}
            title={tr("适应窗口（0）")}
            onClick={() => setZoom(1)}
          >
            <span key={zoom}>{zoom * 100}%</span>
          </button>
          <button
            type="button"
            disabled={!ready || zoom >= 3}
            aria-label={tr("放大")}
            title={tr("放大（+）")}
            onClick={() => adjust(0.5)}
          >
            <Plus />
          </button>
        </div>
      )}
    </MailDialog>
  )
}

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
        const kind = kindOf(file)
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
              aria-label={tr("预览附件") + " " + file.name}
              title={file.name}
              disabled={disabled}
              onClick={() => setActive(file)}
              aria-haspopup="dialog"
            >
              {kind === 'pdf' ? (
                <span aria-hidden="true" className="am-badge am-pdf">
                  PDF
                </span>
              ) : (
                <span className={'am-badge am-' + kind} aria-hidden="true">
                  {kind === 'image' ? <FileImage /> : <FileText />}
                </span>
              )}
              <span className="am-file-name">
                <b>{file.name}</b>
                <small>{sizeLabel(file.size)}</small>
              </span>
              {!onRemove && <Eye aria-hidden="true" />}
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
      {active && files.includes(active) && <Preview file={active} close={() => setActive(null)} />}
    </div>
  )
}
