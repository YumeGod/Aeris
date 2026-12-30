import sanitizeHtml from 'sanitize-html'

// A message can have a much larger plain-text alternative or many attachments.
// Avoid building a browser document for oversized or unusually complex markup.
const maxHtml = 2 * 1024 * 1024
const raster = /^image\/(?:png|gif|jpeg|webp|avif)$/i
const color = [/^#[a-f\d]{3,8}$/i, /^[a-z]{3,22}$/i, /^rgba?\([\d.% ,/]{3,40}\)$/i]
const space = [/^(?:0|\d{1,2}px|[0-3](?:\.\d{1,2})?(?:em|rem))$/]
const size = [/^(?:\d{1,3}px|[1-9]\d?%|100%)$/]
const styles = {
  color, 'background-color': color, background: color, width: size, 'max-width': size,
  'text-align': [/^(?:left|right|center|justify|start|end)$/],
  'vertical-align': [/^(?:top|middle|bottom|baseline|sub|super)$/],
  'font-size': [/^(?:1\d|2\d|3[0-6])px$/, /^(?:[89]\d|1\d\d|200)%$/],
  'font-weight': [/^(?:[1-9]00|bold|bolder|normal)$/], 'font-style': [/^(?:normal|italic)$/],
  'text-decoration': [/^(?:underline|line-through)$/], 'line-height': [/^(?:1|2)(?:\.\d{1,2})?$/],
  'border-collapse': [/^(?:collapse|separate)$/], 'border-radius': space,
  border: [/^[1-6]px (?:solid|dashed|dotted) #[a-f\d]{3,8}$/i],
  padding: [/^(?:\d{1,2}px|0)(?: (?:\d{1,2}px|0)){0,3}$/],
  'padding-left': space, 'padding-right': space, 'padding-top': space, 'padding-bottom': space,
  'margin-top': space, 'margin-bottom': space,
}

function webUrl(input, image = false) {
  if (!input || input.length > 4096) return
  let parsed
  try { parsed = new URL(input) } catch { return }
  if (!image && parsed.protocol === 'mailto:') {
    // Accept only one recipient. In particular, never pre-populate Bcc or a body.
    let email
    try { email = decodeURIComponent(parsed.pathname) } catch { return }
    if (/^[a-z0-9_.+'%-]+@[a-z0-9.-]+\.[a-z]{2,63}$/i.test(email)) return 'mailto:' + email
    return
  }
  if ((parsed.protocol === 'https:' || (!image && parsed.protocol === 'http:')) &&
      !parsed.username && !parsed.password) return parsed.href
}

// The editor only sends an optional, constrained alternative to the text body.
// Never let a supplied URL cause a network or filesystem read during delivery.
export function outgoingHtml(input, files = [], importedCids) {
  if (typeof input !== 'string' || !input || input.length > 1_000_000) return {}
  const inline = new Set()
  const html = sanitizeHtml(input, {
    allowedTags: ['div','p','br','strong','b','em','i','u','s','ul','ol','li','blockquote','a','img'],
    allowedAttributes: { a: ['href'], img: ['src', 'alt'] },
    allowedSchemesByTag: { a: ['http','https'], img: ['cid'] },
    allowProtocolRelative: false, nestingLimit: 50,
    nonTextTags: ['head','script','style','iframe','object','template','svg','math','noscript','textarea'],
    transformTags: {
      a(tagName, attrs) {
        const href = webUrl(attrs.href)
        return { tagName, attribs: href && /^https?:\/\//.test(href) ? { href } : {} }
      },
      img(tagName, attrs) {
        let src = attrs.src || ''
        if (importedCids && /^cid:/i.test(src)) {
          let id = src.slice(4)
          try { id = decodeURIComponent(id) } catch { /* literal Content-ID */ }
          src = 'cid:aeris-' + importedCids.get(id) + '@inline'
        }
        const match = /^cid:aeris-(0|[1-9]\d?)@inline$/.exec(src)
        const index = match ? Number(match[1]) : -1
        if (!/^image\/(?:png|jpeg|gif|webp)$/i.test(files[index]?.type)) return { tagName, attribs: {} }
        inline.add(index)
        return { tagName, attribs: { src, alt: (attrs.alt || '').slice(0, 500) } }
      },
    },
    exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src,
  }).trim()
  return { html: html || undefined, parts: files.map((f, i) => ({
    contentType: f.type, ...(inline.has(i) && { cid: 'aeris-' + i + '@inline' }),
  })) }
}

// Output contains no active URLs. Keep just the information needed to restore
// links as user actions, and to associate a CID with this message's own File.
export function prepareHtml(source, attachments = []) {
  if (typeof source !== 'string' || !source || Buffer.byteLength(source) > maxHtml) return {}
  const ids = new Map()
  attachments.forEach((file, index) => {
    if (file.cid && raster.test(file.contentType)) ids.set(file.cid, index)
  })
  let count = 0, pictures = 0, hasRemoteImages = false
  const common = ['dir', 'align', 'style']
  const cell = ['colspan', 'rowspan', 'valign', 'width']
  try {
    const html = sanitizeHtml(source, {
      allowedTags: [
        'article', 'section', 'header', 'footer', 'main', 'aside', 'div', 'center',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote', 'pre', 'code', 'hr', 'br', 'wbr',
        'b', 'strong', 'i', 'em', 'u', 'mark', 'small', 'span', 'sub', 'sup', 's', 'del', 'bdi', 'q',
        'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption',
        'figure', 'figcaption', 'img', 'a',
      ],
      nonTextTags: [
        'head', 'script', 'style', 'textarea', 'title', 'option', 'svg', 'math', 'template', 'noscript',
        'iframe', 'frameset', 'object', 'embed', 'audio', 'video', 'canvas', 'button', 'select',
      ],
      nestingLimit: 50,
      allowedAttributes: {
        '*': common, a: ['data-link'], table: ['width', 'cellpadding', 'cellspacing'],
        td: cell, th: cell, img: ['alt', 'width', 'data-file', 'data-remote', 'data-inline'],
      },
      allowedStyles: { '*': styles },
      transformTags: {
        '*': (tagName, attrs) => {
          if (++count > 18000) throw new Error('Mail markup limit')
          // Build a fresh attribute list. Sender-provided data-* markers are
          // never trusted, even if they look exactly like our own metadata.
          const attribs = {}
          if (/^(ltr|rtl|auto)$/.test(attrs.dir)) attribs.dir = attrs.dir
          if (/^(left|right|center|justify)$/.test(attrs.align)) attribs.align = attrs.align
          if (/^(top|middle|bottom)$/.test(attrs.valign)) attribs.valign = attrs.valign
          if (/^\d{1,3}%?$/.test(attrs.width)) attribs.width = attrs.width
          for (const key of ['colspan', 'rowspan', 'cellpadding', 'cellspacing'])
            if (/^\d{1,2}$/.test(attrs[key])) attribs[key] = attrs[key]
          if (attrs.style && attrs.style.length <= 2048) attribs.style = attrs.style
          if (tagName === 'a') {
            const target = webUrl(attrs.href)
            if (target) attribs['data-link'] = target
          }
          if (tagName === 'img') {
            if (++pictures > 100) throw new Error('Mail image limit')
            if (attrs.alt) attribs.alt = attrs.alt.slice(0, 500)
            const src = attrs.src?.trim() ?? ''
            if (/^cid:/i.test(src)) {
              let id = src.slice(4)
              try { id = decodeURIComponent(id) } catch { /* literal Content-ID */ }
              if (ids.has(id)) attribs['data-file'] = String(ids.get(id))
            } else if (/^data:image\/(?:png|gif|jpeg|webp|avif);base64,[a-z0-9+/]+=*$/i.test(src)) {
              attribs['data-inline'] = src
            } else {
              const remote = webUrl(src, true)
              if (remote) {
                hasRemoteImages = true
                attribs['data-remote'] = remote
              }
            }
          }
          return { tagName, attribs }
        },
      },
    }).trim()
    if (html && Buffer.byteLength(html) <= maxHtml) return { html, ...(hasRemoteImages && { hasRemoteImages }) }
  } catch { /* An unusable HTML alternative must not break reading or downloads. */ }
  return {}
}
