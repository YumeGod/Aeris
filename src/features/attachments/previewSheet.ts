import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { t as tr } from '../../locales/i18n.ts'
import { motion as rhythm } from '../../motion/motion'

// The renderer, worker and font resources are loaded locally only when a PDF is opened.
export function loadPdf(file: File, setPdf: (doc: PDFDocumentProxy) => void, setError: (message: string) => void) {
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
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches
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

interface SheetOptions {
  file: File
  picture: { readonly current: HTMLImageElement | null }
  pdf?: PDFDocumentProxy
  page: number
  zoom: number
  setLoading: (loading: boolean) => void
  setError: (message: string) => void
}

// A new page or zoom replaces the observer and cancels any in-flight canvas render.
export function observeSheet(view: HTMLDivElement, {
  file, picture, pdf, page, zoom, setLoading, setError,
}: SheetOptions) {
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
}
