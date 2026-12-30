import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Check, ChevronLeft, ChevronRight, Download, Copy, Music2, LoaderCircle, Minus, Plus, X } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { language, t as tr } from '../../locales/i18n.ts'
import { motion as rhythm } from '../../motion/motion'
import { dismissDialog } from '../../components/dialog'
import { attachmentKind, mediaBlob, readTextAttachment } from './attachmentPreview'
import { readDocument } from './documentPreview'
import { contentLabel, DocumentPage, FileBadge, fileSize, kindLabel, type DocumentContent } from './attachmentPreviewContent'
import { loadPdf, observeSheet } from './previewSheet'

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

export type PreviewKey = (event: KeyboardEvent<HTMLDialogElement>) => void

export function FilePanel({ file, close, keys }: { file: File; close: () => void; keys: RefObject<PreviewKey | null> }) {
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

  useEffect(() => {
    if (kind !== 'pdf') return
    return loadPdf(file, setPdf, setError)
  }, [file, kind])

  useLayoutEffect(() => {
    const view = host.current
    if (!scalable || !ready || !view) return
    return observeSheet(view, { file, picture, pdf, page, zoom, setLoading, setError })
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
