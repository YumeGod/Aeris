// Drafts carry plain text even when an HTML alternative is present. Only
// this small vocabulary is shared between the editing DOM and outgoing mail.
export const richTextLimit = 1_000_000

export function linkAddress(input: string) {
  const value = input.trim()
  if (value.length > 2048 || !/^https?:\/\/[^\\/]/i.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return
  try {
    const url = new URL(value)
    if (url.username || url.password || url.href.length > 2048) return
    return url.href
  } catch {
    return
  }
}

export function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

export function plainMarkup(value: string) {
  return escapeText(value).replace(/\r\n?|\n/g, '<br>') + (value.endsWith('\n') ? '<br>' : '')
}

export function hasSignature(body: string, signature: string) {
  const normalize = (s: string) => s.replace(/\r\n?/g, '\n').replaceAll('\u00a0', ' ').trim()
  const sign = normalize(signature)
  return !!sign && ('\n' + normalize(body) + '\n').includes('\n' + sign + '\n')
}

export const inlineImage = (file: File) => /^image\/(png|jpeg|gif|webp)$/i.test(file.type)
type Image = { src: string; name: string }

export function imageMarkup({ src, name }: Image) {
  return '<img src="' + escapeText(src) + '" alt="' + escapeText(name) + '">'
}

// Never trust an image copied from another page or draft. Rebuild the
// mapping on attachment edits so removing file 0 also shifts later CIDs.
export function pictureMap(files: File[], urls: Map<File, string>, restoring = false) {
  const pictures = new Map<string, Image>()
  files.forEach((file, i) => {
    const url = urls.get(file)
    if (!url || !inlineImage(file)) return
    const cid = 'cid:aeris-' + i + '@inline'
    pictures.set(restoring ? cid : url, { src: restoring ? url : cid, name: file.name })
  })
  return pictures
}

const blocks = new Set(['div', 'p', 'ol', 'ul', 'li', 'blockquote'])
const marks = new Map([
  ['b', 'strong'], ['strong', 'strong'], ['i', 'em'], ['em', 'em'], ['u', 'u'],
  ['s', 's'], ['strike', 's'], ['del', 's'],
])
const hidden = new Set(['script', 'style', 'iframe', 'object', 'template', 'svg', 'math', 'noscript', 'head'])

export function encodeLetter(root: Node, pictures: Map<string, Image>) {
  let rich = false
  function children(parent: Node): { body: string; html: string } {
    let body = '', html = '', lastBlock = false, previous = ''
    for (const node of parent.childNodes) {
      const tag = node.nodeName.toLowerCase()
      if ((node.nodeType !== 1 && node.nodeType !== 3) || hidden.has(tag)) continue
      const block = blocks.has(tag)
      if (previous && (block || lastBlock)) body += '\n'
      if (node.nodeType === 3) {
        const text = node.nodeValue || ''
        body += text.replaceAll('\u00a0', ' ')
        html += escapeText(text).replace(/\r\n?|\n/g, '<br>')
      } else if (tag === 'br') {
        // A lone <br> or an extra final one after a soft break is the
        // browser's caret seat, not another line in the plain text.
        if (node.nextSibling || (previous && previous !== 'br')) body += '\n'
        html += '<br>'
      } else if (tag === 'img') {
        const image = pictures.get((node as Element).getAttribute('src') || '')
        if (!image) continue
        body += '[' + image.name + ']'
        html += imageMarkup(image)
        rich = true
      } else {
        const element = node as HTMLElement
        const inner = children(node)
        body += inner.body
        let content = inner.html
        const mark = marks.get(tag)
        const href = tag === 'a' && linkAddress(element.getAttribute('href') || '')
        if (block || mark) {
          const name = mark || (tag === 'p' ? 'div' : tag)
          content = '<' + name + '>' + content + '</' + name + '>'
          if (name !== 'div') rich = true
        } else if (href) {
          content = '<a href="' + escapeText(href) + '">' + content + '</a>'
          rich = true
        } else if (tag === 'span') {
          // WebKit can express a native formatting command with a span.
          // Translate only those marks. No CSS or attributes cross over.
          const { fontWeight, fontStyle, textDecorationLine, textDecoration } = element.style
          const decoration = textDecorationLine || textDecoration || ''
          if (fontWeight === 'bold' || Number(fontWeight) >= 600) content = '<strong>' + content + '</strong>'
          if (fontStyle === 'italic') content = '<em>' + content + '</em>'
          if (decoration.includes('underline')) content = '<u>' + content + '</u>'
          if (decoration.includes('line-through')) content = '<s>' + content + '</s>'
          if (content !== inner.html) rich = true
        }
        html += content
      }
      previous = tag
      lastBlock = block
    }
    return { body, html }
  }
  const { body, html } = children(root)
  return { body, html: rich && body ? html : undefined }
}
