import { SaxesParser } from 'saxes'
import type { DocumentKind, DocumentPreview } from './documentPreview.ts'

const MiB = 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })
const fail = (reason: 'unsupported' | 'invalid' | 'limit' | 'encrypted'): never => { throw Error(reason) }

type Entry = { name: string; size: number; compressed: number; start: number; method: number; checksum: number }

// Verify ZIP's standard CRC on the XML parts we actually display. Deflate
// alone does not catch altered content, especially in uncompressed entries.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

function crc32(bytes: Uint8Array) {
  let value = 0xffffffff
  for (let i = 0; i < bytes.length; i++) value = (value >>> 8) ^ crcTable[(bytes[i] ^ value) & 255]
  return ~value >>> 0
}

// Read just the central directory for ZIP previews. Never extract to the
// filesystem, follow links, or decompress images and embedded attachments.
function directory(view: DataView, kind: DocumentKind) {
  const u16 = (i: number) => view.getUint16(i, true)
  const u32 = (i: number) => view.getUint32(i, true)
  if (view.byteLength >= 8 && u32(0) === 0xe011cfd0 && u32(4) === 0xe11ab1a1)
    fail(kind === 'zip' ? 'unsupported' : 'encrypted') // Password-protected Office container.
  const last = view.byteLength - 22
  let end = last
  while (end >= Math.max(0, last - 65535) && (u32(end) !== 0x06054b50 || end + u16(end + 20) !== last)) end--
  if (end < Math.max(0, last - 65535)) fail('invalid')
  const count = u16(end + 10)
  if (u32(end + 4) || count !== u16(end + 8) || count === 0xffff) fail('unsupported')
  if (count > 4096 || u32(end + 12) > 2 * MiB) fail('limit')
  const startOfDirectory = u32(end + 16)
  if (startOfDirectory + u32(end + 12) !== end) fail('invalid')
  let pos = startOfDirectory
  const entries = new Map<string, Entry>()
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) fail('invalid')
    const flags = u16(pos + 8), method = u16(pos + 10)
    const compressed = u32(pos + 20), size = u32(pos + 24), length = u16(pos + 28)
    const local = u32(pos + 42)
    if (flags & 1) fail('encrypted')
    if (size === 0xffffffff || compressed === 0xffffffff || u16(pos + 34)) fail('unsupported')
    if (length > 2048) fail('limit')
    const next = pos + 46 + length + u16(pos + 30) + u16(pos + 32)
    if (!length || next > end || local + 30 > startOfDirectory || u32(local) !== 0x04034b50) fail('invalid')
    const start = local + 30 + length + u16(local + 28)
    if (u16(local + 26) !== length || u16(local + 8) !== method || (u16(local + 6) & 1) ||
      start + compressed > startOfDirectory) fail('invalid')
    const raw = new Uint8Array(view.buffer, pos + 46, length)
    for (let j = 0; j < length; j++) if (raw[j] !== view.getUint8(local + 30 + j)) fail('invalid')
    let name: string
    try { name = utf8.decode(raw) } catch {
      if (flags & 0x800) fail('invalid')
      name = new TextDecoder('gb18030').decode(raw)
    }
    if (entries.has(name) || name.includes('\0')) fail('invalid')
    entries.set(name, { name, size, compressed, start, method, checksum: u32(pos + 16) })
    pos = next
  }
  if (pos !== end) fail('invalid')
  return entries
}

// Bound both the compressed chunks and the actual decompressed output.
// ZIP metadata is untrusted and must not determine an unlimited allocation.
async function extract(buffer: ArrayBuffer, entry: Entry, signal?: AbortSignal) {
  const { start, method, size, compressed } = entry
  if (method === 0) {
    if (compressed !== size) fail('invalid')
    return new Uint8Array(buffer, start, size)
  }
  if (method !== 8 || typeof DecompressionStream === 'undefined') fail('unsupported')
  let inflater
  try { inflater = new DecompressionStream('deflate-raw') } catch { return fail('unsupported') }
  let offset = 0
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset >= compressed) return controller.close()
      const n = Math.min(8192, compressed - offset)
      controller.enqueue(new Uint8Array(buffer, start + offset, n))
      offset += n
    },
  })
  const reader = stream.pipeThrough(inflater, { signal }).getReader()
  const data = new Uint8Array(size)
  let read = 0
  try {
    while (true) {
      signal?.throwIfAborted()
      const chunk = await reader.read()
      if (chunk.done) break
      if (chunk.value.length + read > size) fail('limit')
      data.set(chunk.value, read)
      read += chunk.value.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  if (read !== size) fail('invalid')
  return data
}

type Visitor = {
  open?: (tag: string, attrs: Record<string, string>) => void
  text?: (text: string, tag: string) => void
  close?: (tag: string) => void
}

// A streaming parser reads text nodes only. Never mount Office XML as a
// document, resolve external entities, render a macro, or evaluate a formula.
function xmlReader(buffer: ArrayBuffer, entries: Map<string, Entry>, signal?: AbortSignal) {
  let budget = 10 * MiB, events = 350_000
  return async (path: string, root: string, visitor: Visitor) => {
    signal?.throwIfAborted()
    const entry = entries.get(path)
    if (!entry) return fail('invalid')
    budget -= entry.size + entry.compressed
    if (budget < 0 || entry.size > 5 * MiB) fail('limit')
    const data = await extract(buffer, entry, signal)
    if (crc32(data) !== entry.checksum) fail('invalid')
    const xml = utf8.decode(data)
    if (/<!DOCTYPE/i.test(xml)) fail('invalid')
    const parser = new SaxesParser({ xmlns: false, position: false })
    const stack: string[] = []
    parser.on('opentag', ({ name, attributes }) => {
      const tag = name.slice(name.indexOf(':') + 1)
      if (!stack.length && tag !== root) fail('invalid')
      if (--events < 0 || stack.length >= 80) fail('limit')
      stack.push(tag)
      visitor.open?.(tag, attributes)
    })
    parser.on('closetag', () => {
      const tag = stack.pop()!
      visitor.close?.(tag)
    })
    parser.on('text', text => visitor.text?.(text, stack.at(-1)!))
    parser.on('cdata', text => visitor.text?.(text, stack.at(-1)!))
    for (let start = 0; start < xml.length; start += 128 * 1024) {
      if (start) await new Promise(resolve => setTimeout(resolve, 0))
      signal?.throwIfAborted()
      parser.write(xml.slice(start, start + 128 * 1024))
    }
    parser.close()
  }
}

type ReadXml = ReturnType<typeof xmlReader>
type Output = { remaining: number; truncated: boolean }

function take(value: string, limit: number, output: Output) {
  const result = value.slice(0, Math.min(output.remaining, limit))
  if (result.length < value.length) output.truncated = true
  output.remaining -= result.length
  return result
}

function paragraphText(output: Output, paragraphs: string[]): Visitor {
  let current = '', skipped = 0
  return {
    open(tag) {
      if (tag === 'del' || tag === 'moveFrom') skipped++
      if (skipped) return
      if (tag === 'br' || tag === 'cr') current += '\n'
      if (tag === 'tab') current += '\t'
    },
    text(value, tag) {
      if (tag === 't' && !skipped) current += value
    },
    close(tag) {
      if (tag === 'del' || tag === 'moveFrom') skipped--
      if (tag !== 'p' || skipped) return
      const line = current.trim()
      current = ''
      if (!line) return
      if (paragraphs.length < 1000 && output.remaining) paragraphs.push(take(line, 16_384, output))
      else output.truncated = true
    },
  }
}

// Follow the document's declared order, not the ZIP member order. Only
// same-package sheet and slide paths are allowed. Never use URLs from XML.
async function orderedParts(xml: ReadXml, workbook: boolean) {
  const base = workbook ? 'xl' : 'ppt'
  const main = workbook ? 'workbook' : 'presentation'
  const folder = workbook ? 'worksheets' : 'slides'
  const paths = new Map<string, string>()
  const parts: { name: string; path: string }[] = []
  let date1904 = false
  await xml(base + '/_rels/' + main + '.xml.rels', 'Relationships', {
    open(tag, attrs) {
      if (tag !== 'Relationship' || !attrs.Id || !attrs.Target || attrs.TargetMode === 'External') return
      const path = attrs.Target.startsWith('/') ? attrs.Target.slice(1) : base + '/' + attrs.Target
      if (path.startsWith(base + '/' + folder + '/') && /^[\w.-]+\.xml$/.test(path.split('/').slice(2).join('/')))
        paths.set(attrs.Id, path)
    },
  })
  await xml(base + '/' + main + '.xml', main, {
    open(tag, attrs) {
      if (tag === 'workbookPr') date1904 = attrs.date1904 === '1' || attrs.date1904 === 'true'
      if (tag !== (workbook ? 'sheet' : 'sldId') || (attrs.state && attrs.state !== 'visible')) return
      const path = paths.get(attrs['r:id'])
      if (path) parts.push({ name: attrs.name || '', path })
    },
  })
  if (!parts.length) fail('unsupported')
  return { parts, date1904 }
}

// Numeric dates are common in exported spreadsheets. Interpret only known
// calendar/time formats. Leave arbitrary Excel formatting instructions inert.
type DateStyle = 'date' | 'time' | 'datetime'
async function dateStyles(xml: ReadXml) {
  const formats = new Map<number, DateStyle>()
  for (const id of [14, 15, 16, 17, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58]) formats.set(id, 'date')
  for (const id of [18, 19, 20, 21, 32, 33, 34, 35, 45, 47, 55, 56]) formats.set(id, 'time')
  formats.set(22, 'datetime')
  const styles: (DateStyle | undefined)[] = []
  let active = false
  await xml('xl/styles.xml', 'styleSheet', {
    open(tag, attrs) {
      if (tag === 'numFmt' && attrs.formatCode && attrs.formatCode.length <= 512) {
        const format = attrs.formatCode.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
        const date = /[yd]/i.test(format), time = /[hs]/i.test(format)
        if (date || time) formats.set(Number(attrs.numFmtId), date ? time ? 'datetime' : 'date' : 'time')
      }
      if (tag === 'cellXfs') active = true
      if (tag === 'xf' && active) styles.push(formats.get(Number(attrs.numFmtId)))
    },
    close(tag) { if (tag === 'cellXfs') active = false },
  })
  return styles
}

function numericDate(value: string, style: DateStyle, date1904: boolean) {
  const serial = Number(value)
  if (!(serial >= 0 && serial < 2957000) || !value.trim()) return value
  // Excel also counts a fictitious 29 February 1900. Preserve that edge
  // case without letting it shift all dates in January/February by a day.
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30)
  const iso = new Date(base + Math.round(serial * 86400) * 1000).toISOString()
  const date = !date1904 && Math.floor(serial) === 60 ? '1900-02-29' : iso.slice(0, 10)
  const time = iso.slice(11, 19)
  return style === 'time' ? time : style === 'date' ? date : date + ' ' + time
}

type SheetContext = { strings: string[]; styles: (DateStyle | undefined)[]; date1904: boolean }
function spreadsheet(rows: string[][], { strings, styles, date1904 }: SheetContext, output: Output): Visitor {
  let row: string[] | undefined, column = 0, type = '', value = '', phonetic = false, style: DateStyle | undefined
  return {
    open(tag, attrs) {
      if (tag === 'row') {
        if (rows.length >= 200 || !output.remaining) { output.truncated = true; return }
        if (attrs.hidden === '1' || attrs.hidden === 'true') return
        row = []
        column = 0
      }
      if (!row) return
      if (tag === 'rPh') phonetic = true
      if (tag !== 'c') return
      if (attrs.r) {
        const letters = /^([A-Z]{1,3})\d+$/.exec(attrs.r)?.[1]
        if (!letters) return fail('invalid')
        column = [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
      }
      type = attrs.t || ''
      style = styles[Number(attrs.s)]
      value = ''
    },
    text(text, tag) {
      if (row && (tag === 'v' || (tag === 't' && type === 'inlineStr' && !phonetic))) value += text
    },
    close(tag) {
      if (!row) return
      if (tag === 'rPh') phonetic = false
      if (tag === 'row') {
        if (row.length) rows.push(row)
        row = undefined
      } else if (tag === 'c') {
        if (column >= 40 || !output.remaining) { output.truncated = true; return }
        let result = value
        if (value && type === 's') result = strings[Number(value)] ?? fail('invalid')
        else if (value && type === 'b') result = value === '1' ? 'TRUE' : 'FALSE'
        else if (style && (type === '' || type === 'n')) result = numericDate(value, style, date1904)
        while (row.length < column) row.push('')
        row[column++] = take(result, 2048, output)
      }
    },
  }
}

async function officePreview(xml: ReadXml, kind: Exclude<DocumentKind, 'zip'>, entries: Map<string, Entry>): Promise<DocumentPreview> {
  const output = { remaining: 180_000, truncated: false }
  if (kind === 'docx') {
    const paragraphs: string[] = []
    await xml('word/document.xml', 'document', paragraphText(output, paragraphs))
    if (!paragraphs.length) fail('unsupported')
    return { kind, paragraphs, truncated: output.truncated }
  }
  const { parts, date1904 } = await orderedParts(xml, kind === 'xlsx')
  if (kind === 'pptx') {
    const slides: string[][] = []
    for (const part of parts.slice(0, 60)) {
      const paragraphs: string[] = []
      await xml(part.path, 'sld', paragraphText(output, paragraphs))
      slides.push(paragraphs)
      if (!output.remaining) break
    }
    if (!slides.some(p => p.length)) fail('unsupported')
    return { kind, slides, truncated: output.truncated || slides.length < parts.length }
  }

  const strings: string[] = []
  if (entries.has('xl/sharedStrings.xml')) {
    let value = '', phonetic = false
    await xml('xl/sharedStrings.xml', 'sst', {
      open(tag) {
        if (tag === 'rPh') phonetic = true
        if (tag === 'si') value = ''
      },
      text(text, tag) { if (tag === 't' && !phonetic) value += text },
      close(tag) {
        if (tag === 'rPh') phonetic = false
        if (tag === 'si') strings.push(value)
      },
    })
  }
  const sheets: { name: string; rows: string[][] }[] = []
  const styles = entries.has('xl/styles.xml') ? await dateStyles(xml) : []
  for (const part of parts.slice(0, 8)) {
    const rows: string[][] = []
    await xml(part.path, 'worksheet', spreadsheet(rows, { strings, styles, date1904 }, output))
    sheets.push({ name: part.name.slice(0, 80), rows })
    if (!output.remaining) break
  }
  return { kind, sheets, truncated: output.truncated || sheets.length < parts.length }
}

export async function readArchive(file: File, kind: DocumentKind, signal?: AbortSignal): Promise<DocumentPreview> {
  const buffer = await file.arrayBuffer()
  signal?.throwIfAborted()
  try {
    const entries = directory(new DataView(buffer), kind)
    if (kind === 'zip') {
      const items = [...entries.values()].slice(0, 300).map(({ name, size }) => ({
        name, size, directory: name.endsWith('/'),
      }))
      return { kind, entries: items, truncated: items.length < entries.size }
    }
    return await officePreview(xmlReader(buffer, entries, signal), kind, entries)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && ['limit', 'unsupported', 'encrypted'].includes(error.message)) throw error
    throw Error('invalid')
  }
}
