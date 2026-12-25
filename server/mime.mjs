import { randomUUID } from 'node:crypto'
import { simpleParser } from 'mailparser'
import MailComposer from 'nodemailer/lib/mail-composer'

export const maxBytes = 30 * 1024 * 1024

// Never forward a protocol exception, its command or the server's reply to HTTP.
export class MailError extends Error {
  constructor(code, publicMessage) {
    super(publicMessage)
    this.code = code
    this.publicMessage = publicMessage
  }
}

export function checkSize(bytes) {
  if (bytes > maxBytes) throw new MailError('TOO_LARGE', '单封邮件编码后不能超过 30 MiB。')
}

const parserOptions = {
  skipTextToHtml: true,
  skipImageLinks: true,
  keepCidLinks: true,
  maxHtmlLengthToParse: maxBytes,
}

function clean(value = '') {
  return String(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
}

function fileName(value, fallback) {
  const name = clean(value).split(/[\\/]/).at(-1).trim()
  return !name || name === '.' || name === '..' ? fallback : name
}

function fileType(value) {
  return typeof value === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(value) && !/^multipart\//i.test(value)
    ? value.toLowerCase()
    : 'application/octet-stream'
}

function messageId(value) {
  return typeof value === 'string' ? value.match(/<[^<>\s\x00-\x1f\x7f]{1,990}>/)?.[0] : undefined
}

// BODYSTRUCTURE describes parts without fetching any of their contents. Do
// not treat an attached message's inner text as the containing mail's body.
export function describeParts(root) {
  let text, html, hasFiles = false
  function visit(part) {
    if (!part) return
    if (part.disposition === 'attachment' || part.dispositionParameters?.filename || part.parameters?.name) {
      hasFiles = true
    } else if (part.type?.startsWith('multipart/')) {
      part.childNodes?.forEach(visit)
    } else if (part.type === 'text/plain') {
      text ??= part
    } else if (part.type === 'text/html') {
      html ??= part
    } else {
      hasFiles = true
    }
  }
  visit(root)
  return { part: text ?? html, hasFiles }
}

// Reconstruct just the selected text part so the same MIME decoder handles
// legacy charsets, quoted-printable, base64 and HTML-only mail in both views.
export async function preview(part, bytes) {
  if (!bytes?.length) return ''
  const charset = /^[\w.-]{1,60}$/.test(part.parameters?.charset ?? '') ? part.parameters.charset : 'utf-8'
  const encoding = ['base64', 'quoted-printable'].includes(part.encoding) ? part.encoding : '8bit'
  const header = Buffer.from(`Content-Type: ${part.type}; charset=${charset}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n`)
  try {
    const mail = await simpleParser(Buffer.concat([header, bytes]), parserOptions)
    return (mail.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 220).replace(/\ufffd+$/, '')
  } catch {
    // A truncated or malformed preview should not hide other messages.
    return ''
  }
}

export function summary(meta, folder, id, owner) {
  const env = meta.envelope ?? {}
  const sender = env.from?.[0] ?? env.sender?.[0]
  const email = clean(sender?.address)
  const internetId = messageId(env.messageId)
  const references = messageId(meta.headers?.toString('utf8'))
  const replyTo = clean(env.replyTo?.[0]?.address)
  const stamp = new Date(env.date ?? meta.internalDate).getTime()
  const flags = new Set(Array.from(meta.flags ?? [], flag => flag.toLowerCase()))
  return {
    id,
    threadId: String(meta.threadId || references || messageId(env.inReplyTo) || internetId || id),
    internetId,
    replyTo: replyTo || undefined,
    from: clean(sender?.name) || email || '未知发件人',
    email,
    to: (env.to ?? []).map(entry => clean(entry.address)).filter(Boolean).join(', '),
    subject: clean(env.subject),
    body: '',
    date: Number.isFinite(stamp) ? stamp : new Date(meta.internalDate).getTime() || 0,
    avatar: email.toLowerCase() === owner.toLowerCase() ? -1 : 5,
    folder,
    unread: !flags.has('\\seen'),
    starred: flags.has('\\flagged'),
    tags: [],
    files: [],
    loaded: false,
    hasFiles: describeParts(meta.bodyStructure).hasFiles,
  }
}

export async function readMime(message, source) {
  checkSize(source.length)
  const mail = await simpleParser(source, parserOptions)
  if (!mail.text && mail.textConversionError) throw new MailError('MIME', '无法将这封邮件的正文转换为纯文本。')
  const body = (mail.text ?? '').replace(/\r\n?/g, '\n')
  checkSize(mail.attachments.reduce((n, file) => n + file.content.length, Buffer.byteLength(body)))
  const files = mail.attachments.map((file, index) => ({
    name: fileName(file.filename, `附件 ${index + 1}`),
    type: fileType(file.contentType),
    base64: file.content.toString('base64'),
  }))
  return { ...message, body, files, hasFiles: files.length > 0, loaded: true }
}

export async function composeMime({ name, email }, draft) {
  const { subject, body, to, files = [], inReplyTo } = draft
  if (!Array.isArray(to) || !to.length ||
      !to.every(a => typeof a === 'string' && /^[^\s<>@,;\x00-\x1f]+@[^\s<>@,;\x00-\x1f]+$/.test(a)) ||
      typeof subject !== 'string' || typeof body !== 'string' || !Array.isArray(files)) {
    throw new MailError('INVALID_DRAFT', '请检查收件人和邮件内容。')
  }
  let size = Buffer.byteLength(body)
  checkSize(size)
  const attachments = files.map(({ name, type, base64 }, index) => {
    if (typeof base64 !== 'string') throw new MailError('INVALID_DRAFT', '附件数据无效。')
    size += base64.length
    checkSize(size)
    const content = Buffer.from(base64, 'base64')
    if (content.toString('base64') !== base64) throw new MailError('INVALID_DRAFT', '附件数据无效。')
    return { filename: fileName(name, `附件 ${index + 1}`), contentType: fileType(type), content }
  })
  const reply = messageId(inReplyTo)
  const internetId = `<${randomUUID()}@${email.split('@').at(-1)}>`
  const raw = await new MailComposer({
    disableFileAccess: true,
    disableUrlAccess: true,
    messageId: internetId,
    from: { name: clean(name), address: email },
    to: to.map(address => ({ address })),
    subject: clean(subject),
    text: body,
    attachments,
    inReplyTo: reply,
    references: reply,
  }).compile().build()
  checkSize(raw.length)
  return { raw, internetId, envelope: { from: email, to } }
}
