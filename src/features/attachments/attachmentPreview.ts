import { documentKind, type DocumentKind } from './documentPreview.ts'

export type TextKind = 'text' | 'markdown' | 'source' | 'table'
export type AttachmentKind = DocumentKind | TextKind | 'image' | 'audio' | 'video' | 'pdf' | 'file'

const mediaFormats = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp',
  webp: 'image/webp', avif: 'image/avif', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac',
  m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', weba: 'audio/webm',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg',
}))
const mimeTypes = new Set(mediaFormats.values())
const aliases = new Map(Object.entries({
  'audio/x-wav': 'audio/wav', 'audio/x-m4a': 'audio/mp4', 'audio/mp3': 'audio/mpeg',
  'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'audio/x-flac': 'audio/flac',
}))

function extension(name: string) {
  return name.trim().match(/\.([a-z0-9]{1,12})$/i)?.[1].toLowerCase() ?? ''
}

function mime(file: Pick<File, 'type'>) {
  const type = file.type.split(';', 1)[0].trim().toLowerCase()
  return aliases.get(type) ?? type
}

export function attachmentKind(file: Pick<File, 'name' | 'type'>): AttachmentKind {
  const ext = extension(file.name)
  const type = mime(file)
  // Active documents are never embedded, even if one metadata field is forged.
  if (/^(?:svgz?|html?|xhtml|xml|m3u8?|mhtml|xsl|pls)$/.test(ext) ||
      /(?:html|xml|mpegurl|scpls)/.test(type) && !type.startsWith('application/vnd.openxmlformats-')) return 'file'
  const document = documentKind(file)
  if (document) return document
  if (type === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (/^(?:csv|tsv)$/.test(ext) || /^(?:text\/(?:csv|tab-separated-values)|application\/csv)$/.test(type)) return 'table'
  if (/^(?:md|markdown|mdown)$/.test(ext) || type === 'text/markdown') return 'markdown'
  if (/^(?:jsonl?|ndjson|js|mjs|cjs|jsx|ts|tsx|py|css|scss|less|rs|rb|c|h|cpp|hpp|go|sh|java|kt|sql|swift|ya?ml|toml|ini|php|conf|log|diff|patch)$/.test(ext) ||
      /(?:json|javascript|yaml)$/.test(type)) return 'source'
  if (/^(txt|text|srt|vtt|ics|vcf|eml)$/.test(ext)) return 'text'
  const media = mediaFormats.get(ext) ?? type
  if (mimeTypes.has(media)) return media.startsWith('image/') ? 'image' : media.startsWith('audio/') ? 'audio' : 'video'
  return type.startsWith('text/') || type === 'message/rfc822' ? 'text' : 'file'
}

// Do not let an untrusted name/MIME type select a navigable blob type. Only
// emit a raster image or a native media container after validating the bytes.
export async function mediaBlob(file: File) {
  const kind = attachmentKind(file)
  if (kind !== 'audio' && kind !== 'video' && kind !== 'image') return
  const type = mediaFormats.get(extension(file.name)) ?? mime(file)
  const bytes = new Uint8Array(await file.slice(0, 32).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  const brand = header.slice(4, 12)
  if (
    (type === 'image/png' && header.startsWith('\x89PNG\r\n\x1a\n')) ||
    (type === 'image/jpeg' && header.startsWith('\xff\xd8\xff')) ||
    (type === 'image/gif' && /^GIF8[79]a/.test(header)) ||
    (type === 'image/webp' && header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') ||
    (type === 'image/avif' && /^ftypavi[fs]/.test(brand)) ||
    (type === 'image/bmp' && header.startsWith('BM')) ||
    (type === 'audio/wav' && header.startsWith('RIFF') && header.slice(8, 12) === 'WAVE') ||
    (type === 'audio/flac' && header.startsWith('fLaC')) ||
    (type === 'audio/mpeg' && (header.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) ||
    (type.endsWith('/ogg') && header.startsWith('OggS')) ||
    (type.endsWith('/webm') && header.startsWith('\x1a\x45\xdf\xa3')) ||
    ((type.endsWith('/mp4') || type === 'video/quicktime') && /^ftyp(?:iso.|mp4.|avc1|M4[A-V] |qt  |dash|MSNV)/.test(brand))
  ) return file.slice(0, file.size, type)
}

const textLimit = 512 * 1024
const rowLimit = 300
const columnLimit = 32
const cellLimit = 2048

// Keep escaped separators, doubled quotes and embedded newlines together.
// Cells are displayed as strings. Never interpret formulas or hyperlinks.
export function readTable(source: string, separator: string) {
  const rows: string[][] = []
  let quoted = false, cell = '', row: string[] = [], truncated = false
  function endCell() {
    if (row.length < columnLimit) row.push(cell)
    else truncated = true
    cell = ''
  }
  function append(c: string) {
    if (cell.length < cellLimit) cell += c
    else truncated = true
  }
  for (let i = 0; i < source.length; i++) {
    if (rows.length >= rowLimit) { truncated = true; break }
    const char = source[i]
    if (char === '"' && (quoted || !cell)) {
      if (quoted && source[i + 1] === '"') { append('"'); i++ }
      else quoted = !quoted
    } else if (!quoted && char === separator) endCell()
    else if (!quoted && (char === '\r' || char === '\n')) {
      endCell()
      rows.push(row)
      row = []
      if (char === '\r' && source[i + 1] === '\n') i++
    } else append(char)
  }
  if (cell || row.length || (source.endsWith('"') && rows.length < rowLimit)) {
    endCell()
    rows.push(row)
  }
  return { kind: 'table' as const, rows, truncated }
}

function decode(bytes: Uint8Array, type: string, partial: boolean) {
  const charset = type.match(/charset\s*=\s*["']?([a-z\d_-]+)/i)?.[1]
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be'
    : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 'utf-8' : charset
  const options = { stream: partial }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes, options)
  } catch {
    if (encoding) return new TextDecoder().decode(bytes, options)
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes, options)
  }
}

type TextPreview = { kind: Exclude<TextKind, 'table'>; text: string; truncated: boolean } | ReturnType<typeof readTable>

export async function readTextAttachment(file: File, kind: TextKind): Promise<TextPreview> {
  const bytes = new Uint8Array(await file.slice(0, textLimit).arrayBuffer())
  const truncated = file.size > bytes.length
  const text = decode(bytes, file.type, truncated).replace(/\r\n?/g, '\n')
  if (/[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/.test(text)) throw Error('invalid')
  if (kind === 'table') {
    const tab = extension(file.name) === 'tsv' || mime(file) === 'text/tab-separated-values'
    const heading = text.split('\n', 1)[0]
    const result = readTable(text, tab ? '\t' : heading.includes(';') && !heading.includes(',') ? ';' : ',')
    return { ...result, truncated: result.truncated || truncated }
  }
  return { kind, text, truncated }
}
