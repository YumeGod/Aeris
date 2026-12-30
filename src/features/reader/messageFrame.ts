import { t as tr } from '../../locales/i18n.ts'
import type { Message, Preferences } from '../../domain/model'

export const readerWithImages = '/mail-body.html?images=1'

// No document at all in plain mode. Restrict the shell's CSP to embedded
// media unless this particular message can actually display remote images.
export function readerSource(message: Pick<Message, 'html' | 'folder' | 'hasRemoteImages'>,
  prefs: Pick<Preferences, 'readingFormat' | 'externalImages'>) {
  if (!message.html || prefs.readingFormat === 'plain') return
  const external = message.hasRemoteImages && message.folder !== 'junk' && prefs.externalImages !== false
  return external ? readerWithImages : '/mail-body.html'
}

export type MailAction =
  | { type: 'link'; url: URL }
  | { type: 'write'; address: string }

export function linkAction(value: string): MailAction | undefined {
  if (value.startsWith('mailto:')) {
    const address = value.slice(7)
    if (/^[a-z0-9_.+'%-]+@[a-z0-9.-]+\.[a-z]{2,63}$/i.test(address)) return { type: 'write', address }
    return
  }
  let url
  try { url = new URL(value) } catch { return }
  if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password)
    return { type: 'link', url }
}

// The server replaces all URLs with inert metadata before sending HTML.
// Resolve only image types that can be displayed without an active document.
export function imageSource(
  data: DOMStringMap, files: File[], external: boolean, objects: Map<File, string>,
) {
  if (data.file && /^\d+$/.test(data.file)) {
    const file = files[Number(data.file)]
    if (file && /^image\/(?:png|gif|jpeg|webp|avif)$/i.test(file.type)) {
      if (!objects.has(file)) objects.set(file, URL.createObjectURL(file))
      return objects.get(file)
    }
  }
  if (data.inline && /^data:image\/(?:png|gif|jpeg|webp|avif);base64,[a-z0-9+/]+=*$/i.test(data.inline))
    return data.inline
  if (external && data.remote) {
    const link = linkAction(data.remote)
    if (link?.type === 'link' && link.url.protocol === 'https:') return link.url.href
  }
}

// A static same-origin frame lets the parent measure layout and handle
// keyboard activation without granting script execution to the message.
export function mountBody(
  frame: HTMLIFrameElement, body: HTMLElement, html: string, files: Message['files'],
  external: boolean, request: (intent: MailAction) => void,
  previewImages?: Readonly<Record<string, string>>,
) {
  const doc = body.ownerDocument
  const template = doc.createElement('template')
  template.innerHTML = html
  const objects = new Map<File, string>()
  for (const img of template.content.querySelectorAll('img')) {
    const resolved = imageSource(img.dataset, files, external, objects)
    // The disposable demo never contacts a third-party image host.
    const source = previewImages && resolved?.startsWith('https:') ? previewImages[resolved] : resolved
    const placeholder = (failed = false) => {
      if (!img.alt) img.remove()
      else {
        const fallback = doc.createElement('span')
        fallback.dataset.alt = ''
        fallback.textContent = failed ? img.alt + tr("（图片未载入）") : img.alt
        img.replaceWith(fallback)
      }
    }
    if (!source) {
      placeholder()
      continue
    }
    img.addEventListener('error', () => placeholder(true), { once: true })
    img.referrerPolicy = 'no-referrer'
    img.decoding = 'async'
    img.src = source
  }
  for (const anchor of template.content.querySelectorAll<HTMLAnchorElement>('a[data-link]')) {
    const intent = linkAction(anchor.dataset.link!)
    if (!intent) continue
    anchor.title = intent.type === 'link' ? intent.url.href : anchor.dataset.link!
    anchor.tabIndex = 0
    anchor.setAttribute('role', 'link')
    anchor.addEventListener('click', () => request(intent))
    anchor.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.repeat) {
        event.preventDefault()
        request(intent)
      }
    })
  }
  body.replaceChildren(template.content)

  const app = frame.closest<HTMLElement>('.mail')!
  function theme() {
    const css = getComputedStyle(frame)
    const root = doc.documentElement
    root.dataset.night = app.dataset.night
    root.style.fontFamily = css.fontFamily
    root.style.fontSize = css.fontSize
    root.style.color = css.getPropertyValue('--text')
    root.style.setProperty('--accent', css.getPropertyValue('--focus'))
    root.style.setProperty('--muted', css.getPropertyValue('--muted'))
  }
  function resize() {
    // Leave pathological tall messages scrollable within the sandbox.
    const height = Math.min(30000, Math.ceil(body.getBoundingClientRect().height) + 1)
    if (height > 1) frame.parentElement?.style.setProperty('--message-height', height + 'px')
  }
  theme()
  resize()
  const colors = new MutationObserver(theme)
  colors.observe(app, { attributes: true, attributeFilter: ['data-night', 'style'] })
  const size = new ResizeObserver(resize)
  size.observe(body)
  return () => {
    size.disconnect()
    colors.disconnect()
    body.replaceChildren()
    for (const url of objects.values()) URL.revokeObjectURL(url)
  }
}
