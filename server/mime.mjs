import { draftRecipients, groupedRecipients } from './delivery.mjs'
import { randomUUID } from 'node:crypto'
import { simpleParser } from 'mailparser'
import MailComposer from 'nodemailer/lib/mail-composer'
import { outgoingHtml, prepareHtml } from './html.mjs'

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

// The IMAP query requests just References. Keep the root and the most recent
// ancestors even if the immediately preceding message is outside the sync window.
function threadReferences(headers, parent) {
  const field = headers?.toString('utf8').match(/^references:[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*/im)?.[0] ?? ''
  const ids = field.match(/<[^<>\s\x00-\x1f\x7f]{1,990}>/g) ?? []
  const reply = messageId(parent)
  if (reply) ids.push(reply)
  if (!ids.length) return []
  // A list request covers many messages. Bound the extra metadata per row.
  const tail = []
  let left = 4096 - ids[0].length
  for (let i = ids.length - 1; i > 0 && tail.length < 31; --i) {
    if (ids[i] === ids[0] || tail.includes(ids[i])) continue
    if ((left -= ids[i].length) < 0) break
    tail.push(ids[i])
  }
  return [ids[0], ...tail.reverse()]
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
      if (part.size !== 0) text ??= part
    } else if (part.type === 'text/html') {
      if (part.size !== 0) html ??= part
    } else {
      hasFiles = true
    }
  }
  visit(root)
  return { part: text ?? html, hasFiles }
}

// Reconstruct just the selected text part so the same MIME decoder handles
// legacy charsets, quoted-printable, base64 and HTML-only mail in both views.
async function textPart(part, bytes) {
  if (!bytes?.length) return ''
  const charset = /^[\w.-]{1,60}$/.test(part.parameters?.charset ?? '') ? part.parameters.charset : 'utf-8'
  const encoding = ['base64', 'quoted-printable'].includes(part.encoding) ? part.encoding : '8bit'
  const header = Buffer.from(`Content-Type: ${part.type}; charset=${charset}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n`)
  const mail = await simpleParser(Buffer.concat([header, bytes]), parserOptions)
  return (mail.text ?? '').replace(/\r\n?/g, '\n').replace(/\ufffd+$/, '')
}

export async function preview(part, bytes) {
  try {
    return (await textPart(part, bytes)).replace(/\s+/g, ' ').trim().slice(0, 220)
  } catch {
    // A truncated or malformed preview should not hide other messages.
    return ''
  }
}

export async function readLargePreview(message, part, bytes) {
  const body = await textPart(part, bytes).catch(() => '')
  if (!body.trim()) throw new MailError('TOO_LARGE', '邮件超过 30 MiB，无法预览正文，请在原邮箱查看。')
  const limited = bytes.length < part.size ? '仅预览部分正文' : '仅预览正文'
  const partial = '邮件超过 30 MiB，' + limited + (message.hasFiles ? '，未下载附件' : '') + '。请在原邮箱查看完整邮件或转发。'
  return { ...message, body, loaded: true, partial }
}

export function summary(meta, folder, id, owner) {
  const env = meta.envelope ?? {}
  const sender = env.from?.[0] ?? env.sender?.[0]
  const email = clean(sender?.address)
  // A Bcc header on incoming mail is untrusted. Only show our own sent copy.
  const own = !!email && email.toLowerCase() === owner?.toLowerCase()
  const bcc = folder === 'sent' && own
    ? (env.bcc ?? []).map(entry => clean(entry.address)).filter(Boolean).join(', ')
    : undefined
  const internetId = messageId(env.messageId)
  const references = threadReferences(meta.headers, env.inReplyTo)
  const replyTo = clean(env.replyTo?.[0]?.address)
  const stamp = new Date(env.date ?? meta.internalDate).getTime()
  const flags = new Set(Array.from(meta.flags ?? [], flag => flag.toLowerCase()))
  return {
    id,
    threadId: String(meta.threadId || references[0] || internetId || id),
    internetId,
    ...(references.length && { references }),
    replyTo: replyTo || undefined,
    from: clean(sender?.name) || email || '未知发件人',
    email,
    to: (env.to ?? []).map(entry => clean(entry.address)).filter(Boolean).join(', '),
    cc: (env.cc ?? []).map(entry => clean(entry.address)).filter(Boolean).join(', ') || undefined,
    ...(bcc && { bcc }),
    subject: clean(env.subject),
    body: '',
    date: Number.isFinite(stamp) ? stamp : new Date(meta.internalDate).getTime() || 0,
    avatar: own ? -1 : 5,
    folder,
    unread: !flags.has('\\seen'),
    starred: flags.has('\\flagged'),
    tags: [],
    files: [],
    loaded: false,
    ...(meta.size > maxBytes && { partial: '邮件超过 30 MiB，请在原邮箱查看完整邮件。' }),
    hasFiles: describeParts(meta.bodyStructure).hasFiles,
  }
}

async function parseSource(source) {
  checkSize(source.length)
  const mail = await simpleParser(source, parserOptions)
  const body = (mail.text ?? '').replace(/\r\n?/g, '\n')
  checkSize(mail.attachments.reduce((n, file) => n + file.content.length, Buffer.byteLength(body)))
  const files = mail.attachments.map((file, index) => ({
    name: fileName(file.filename, `附件 ${index + 1}`),
    type: fileType(file.contentType),
    base64: file.content.toString('base64'),
  }))
  return { mail, body, files }
}

export async function readMime(message, source) {
  const { mail, body, files } = await parseSource(source)
  const formatted = prepareHtml(mail.html, mail.attachments)
  if (!mail.text && mail.textConversionError && !formatted.html)
    throw new MailError('MIME', '无法读取这封邮件的正文。')
  return { ...message, body, ...formatted, files, hasFiles: files.length > 0, loaded: true }
}

// Draft markup goes back into the editor, never into the incoming-message
// iframe. Rebuild inline image references against this exact attachment list.
export async function readDraftMime(source) {
  const { mail, body: plain, files } = await parseSource(source)
  const cids = new Map()
  mail.attachments.forEach((file, i) => { if (file.cid) cids.set(file.cid, i) })
  const { html } = outgoingHtml(mail.html, files, cids)
  // HTML-only parts nested in multipart/related can lack a text alternative.
  // Use the existing decoder on the sanitized markup so switching to plain
  // text or searching the draft doesn't lose the message.
  const body = !plain && html ? await textPart({ type: 'text/html' }, Buffer.from(html)) : plain
  if (Buffer.byteLength(body) > 2 * 1024 ** 2 || mail.html?.length > 1_000_000 || html?.length > 1_000_000 ||
      files.length > 100 || files.some(f => f.name.length > 255 || f.type.length > 200) ||
      files.reduce((n, f) => n + Buffer.byteLength(f.base64, 'base64'), 0) > 20 * 1024 ** 2)
    throw Object.assign(new MailError('TOO_LARGE', '这封草稿的正文或附件过大，请在原邮箱中继续编辑。'), { status: 413 })
  if (!html && ((mail.html && !body.trim()) || (mail.textConversionError && !body)))
    throw new MailError('MIME', '无法读取这封草稿的正文，请在原邮箱中继续编辑。')
  // Some servers omit Bcc in the envelope even on an owner's private draft.
  // This path is limited to the draft editor and never used for incoming mail.
  const bcc = mail.bcc?.value?.flatMap(item => item.group ?? [item])
    .map(entry => clean(entry.address)).filter(Boolean).join(', ')
  return { body, ...(html && { html }), ...(bcc && { bcc }), inReplyTo: messageId(mail.inReplyTo), files }
}

export function composeMime(config, draft) {
  return buildMime(config, draft, groupedRecipients(draft))
}

export function composeDraftMime(config, draft, marker) {
  return buildMime(config, draft, draftRecipients(draft), {
    date: new Date(draft.date), headers: { 'X-Aeris-Draft': marker },
  })
}

async function buildMime({ name, email }, draft, groups, metadata) {
  const { subject, body, files = [], inReplyTo } = draft
  if (!groups ||
      typeof subject !== 'string' || typeof body !== 'string' || !Array.isArray(files)) {
    throw new MailError('INVALID_DRAFT', '请检查收件人和邮件内容。')
  }
  const { to, cc = [], bcc = [] } = groups
  let size = Buffer.byteLength(body)
  checkSize(size)
  const { html, parts } = outgoingHtml(draft.html, files)
  const attachments = files.map(({ name, type, base64 }, index) => {
    if (typeof base64 !== 'string') throw new MailError('INVALID_DRAFT', '附件数据无效。')
    size += base64.length
    checkSize(size)
    const content = Buffer.from(base64, 'base64')
    if (content.toString('base64') !== base64) throw new MailError('INVALID_DRAFT', '附件数据无效。')
    return { filename: fileName(name, `附件 ${index + 1}`), contentType: fileType(type), content,
      ...(parts?.[index].cid && { cid: parts[index].cid, contentDisposition: 'inline' }) }
  })
  const reply = messageId(inReplyTo)
  const internetId = `<${randomUUID()}@${email.split('@').at(-1)}>`
  const raw = await new MailComposer({
    ...metadata,
    disableFileAccess: true,
    disableUrlAccess: true,
    messageId: internetId,
    from: { name: clean(name), address: email },
    to: to.map(address => ({ address })),
    cc: cc.map(address => ({ address })),
    subject: clean(subject),
    // A single 7-bit text part acquires a trailing CRLF during MIME assembly.
    // A draft needs to retain the user's exact final line for the next edit.
    text: metadata && body ? { content: body, contentTransferEncoding: 'base64' } : body,
    html,
    attachments,
    inReplyTo: reply,
    references: reply,
  }).compile().build()
  checkSize(raw.length)
  // The SMTP message never contains a Bcc header. Preserve it only for
  // private IMAP copies, using validated ASCII addresses.
  const sentRaw = bcc.length ? Buffer.concat([Buffer.from('Bcc: ' + bcc.join(',\r\n ') + '\r\n', 'ascii'), raw]) : undefined
  if (sentRaw) checkSize(sentRaw.length)
  return { raw, internetId, envelope: { from: email, to: [...to, ...cc, ...bcc] }, ...(sentRaw && { sentRaw }) }
}
