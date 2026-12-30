import { language, t as tr } from './i18n.ts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Copy,
  Music2,
  LoaderCircle,
  Minus,
  Plus,
  X,
} from 'lucide-react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { attachmentShift, motion as rhythm } from './motion'
import { dismissDialog, useDialog } from './dialog'
import { attachmentKind, mediaBlob, readTextAttachment } from './attachmentPreview'
import { readDocument } from './documentPreview'
import { contentLabel, DocumentPage, FileBadge, fileSize, kindLabel, type DocumentContent } from './attachmentPreviewContent'
import './composer.css'
import './attachmentPreview.css'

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

type PreviewKey = (event: KeyboardEvent<HTMLDialogElement>) => void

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

function FilePanel({ file, close, keys }: { file: File; close: () => void; keys: RefObject<PreviewKey | null> }) {
  const kind = attachmentKind(file)
  const [content, setContent] = useState<DocumentContent>()
  const [copied, setCopied] = useState<'success' | 'failed'>()
  const copyTimer = useRef<number>(undefined)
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
  const controls = useRef<HTMLDivElement>(null)
  const previousZoom = useRef(zoom)
  const picture = useRef<HTMLImageElement>(null)
  const pages = pdf?.numPages ?? (content?.kind === 'pptx' ? content.slides.length
    : content?.kind === 'xlsx' ? content.sheets.length : 1)
  const sheetName = content?.kind === 'xlsx' ? content.sheets[page - 1]?.name : undefined
  const scalable = kind === 'image' || kind === 'pdf'
  const ready = !!pdf || imageReady || !!content
  const fallback = !!error || kind === 'file'
  const copyText = content && 'text' in content && !content.truncated ? content.text : ''
  // A copy/download confirmation must not rebuild a large sheet or disturb
  // a text selection. Only the document and its active page affect the body.
  const locale = language()
  const info = useMemo(() => contentLabel(content), [content, locale])
  const documentPage = useMemo(() => content && <DocumentPage key={page} content={content} page={page}/>,
    [content, page, locale])
  const mediaError = tr('浏览器无法播放此文件，请下载后打开。')
  const unknown = tr('无法读取附件，请下载原文件查看。')

  useEffect(() => {
    let objectUrl = ''
    const controller = new AbortController()
    const { signal } = controller
    async function read() {
      if (kind === 'pdf' || kind === 'file') return
      if (kind === 'image' || kind === 'audio' || kind === 'video') {
        const blob = await mediaBlob(file)
        if (signal.aborted) return
        if (!blob) return setError(kind === 'image' ? tr('无法验证图片格式，仅支持下载原文件。') : mediaError)
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
        return
      }
      const data = kind === 'text' || kind === 'source' || kind === 'markdown' || kind === 'table'
        ? await readTextAttachment(file, kind) : await readDocument(file, signal)
      if (signal.aborted) return
      setContent(data)
      setLoading(false)
    }
    read().catch(reason => {
      if (signal.aborted) return
      setError(reason?.message === 'encrypted' ? tr('此文件已加密，请下载后打开。')
        : reason?.message === 'limit' ? tr('文件过大或内容过于复杂，请下载后打开。') : unknown)
    })
    return () => {
      controller.abort()
      clearTimeout(copyTimer.current)
      clearTimeout(downloadTimer.current)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [file, kind, mediaError, unknown])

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
    if (!scalable || !ready || !view) return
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
        const fit = Math.min(1, width / img.naturalWidth, height / img.naturalHeight) * zoom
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
  }, [pdf, ready, file, page, zoom, scalable])

  function adjust(step: number) {
    setZoom((current) => Math.min(3, Math.max(1, current + step)))
  }

  useLayoutEffect(() => {
    if (content) host.current?.scrollTo(0, 0)
  }, [content, page])

  useLayoutEffect(() => {
    // A boundary button disables itself on the last page or zoom step.
    // Some browsers then move focus to <body>, outside the shortcut handler.
    const zoomed = previousZoom.current !== zoom
    previousZoom.current = zoom
    const bar = controls.current
    if (!bar?.closest('dialog[open]')) return
    const active = document.activeElement
    if (active !== document.body && !active?.matches(':disabled')) return
    const target = bar.querySelector<HTMLButtonElement>(zoomed ? 'button[data-zoom]:enabled' : 'button:enabled')
    target?.focus({ preventScroll: true })
  }, [page, zoom])

  useLayoutEffect(() => {
    keys.current = e => {
      if (!ready) return
      // Let a focused sheet consume native horizontal scrolling. Shift
      // with either arrow always navigates the attachment set instead.
      const sheet = host.current
      if (sheet && e.target === sheet && sheet.scrollWidth > sheet.clientWidth &&
          (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        sheet.scrollBy({ left: e.key === 'ArrowLeft' ? -48 : 48 })
      } else if (scalable && (e.key === '+' || e.key === '=')) adjust(.5)
      else if (scalable && e.key === '-') adjust(-.5)
      else if (scalable && e.key === '0') setZoom(1)
      else if (pages > 1 && e.key === 'ArrowLeft') setPage(Math.max(1, page - 1))
      else if (pages > 1 && e.key === 'ArrowRight') setPage(Math.min(pages, page + 1))
      else return
      e.preventDefault()
    }
    return () => { keys.current = null }
  }, [keys, page, pages, ready, scalable])

  async function copy() {
    clearTimeout(copyTimer.current)
    try {
      await navigator.clipboard.writeText(copyText)
      setCopied('success')
    } catch { setCopied('failed') }
    copyTimer.current = window.setTimeout(() => setCopied(undefined), 2200)
  }

  return (
    <>
      <div className="am-preview-top">
        <FileBadge kind={kind}/>
        <div>
          <strong title={file.name} dir="auto">{file.name}</strong>
          <small>
            <span>{kindLabel(kind)} · {fileSize(file.size)}{info && !requested && !copied &&
              <span className="av-meta"> · {info}</span>}</span>
            <span role="status">{requested ? tr('已发起下载') : copied === 'success' ? tr('已复制') : ''}</span>
          </small>
        </div>
        {copyText && (
          <button type="button" aria-label={tr('复制全文')} title={tr('复制全文')} onClick={copy}>
            {copied === 'success' ? <Check/> : <Copy/>}
          </button>
        )}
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
          {fallback && <span className="av-download-label">{tr('下载')}</span>}
        </button>
        <button
          type="button"
          onClick={(e) => dismissDialog(e.currentTarget.closest('dialog'), close)}
          aria-label={tr("关闭预览")}
        >
          <X />
        </button>
      </div>
      <div className="am-view" data-kind={kind} data-fallback={fallback}>
        {scalable && (
          <div className="am-sheet" ref={host} aria-busy={loading && !error}
            aria-hidden={Boolean(error)} tabIndex={zoom > 1 ? 0 : undefined}>
            {kind === 'image' && url && (
              <img ref={picture} src={url} alt={file.name}
                onLoad={() => setImageReady(true)}
                onError={() => setError(tr('图片无法显示，请下载原文件查看。'))}/>
            )}
          </div>
        )}
        {content && <div className="av-document" ref={host} tabIndex={0} aria-label={file.name} role="region">
          {documentPage}
        </div>}
        {url && kind === 'video' && !error && (
          <video className="av-player" controls playsInline preload="metadata" src={url} aria-label={file.name}
            onLoadedMetadata={() => setLoading(false)} onError={() => setError(mediaError)}/>
        )}
        {url && kind === 'audio' && !error && (
          <div className="av-audio">
            <Music2 aria-hidden/>
            <audio controls preload="metadata" src={url} aria-label={file.name}
              onLoadedMetadata={() => setLoading(false)} onError={() => setError(mediaError)}/>
          </div>
        )}
        {fallback ? (
          <div className="am-file-message" role="status">
            <FileBadge kind={kind}/>
            {error || tr('此文件暂不支持预览，可下载后打开。')}
          </div>
        ) : (
          loading && (
            <PreviewProgress>
              {kind === 'image' ? tr('正在打开图片…') : pdf ? tr('正在渲染第 {page} 页…', { page })
                : kind === 'pdf' ? tr('正在打开 PDF…') : tr('正在打开附件…')}
            </PreviewProgress>
          )
        )}
      </div>
      {content?.truncated && <small className="av-status">{tr('预览内容已截取，下载可查看完整文件。')}</small>}
      {copied === 'failed' && <small role="status" className="av-status">{tr('复制失败，请手动选择文本。')}</small>}
      {(scalable || pages > 1 || sheetName) && (!error || ready) && (
        <div className="am-page-controls" ref={controls} aria-hidden={!ready} inert={!ready}>
          {sheetName && <span className="av-sheet-name" title={sheetName} dir="auto">{sheetName}</span>}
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
              {scalable && <i aria-hidden="true"/>}
            </>
          )}
          {scalable && (
            <>
              <button
                type="button"
                data-zoom="out"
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
                data-zoom="in"
                disabled={!ready || zoom >= 3}
                aria-label={tr("放大")}
                title={tr("放大（+）")}
                onClick={() => adjust(0.5)}
              >
                <Plus />
              </button>
            </>
          )}
        </div>
      )}
    </>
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
