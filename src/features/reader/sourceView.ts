import { t as tr } from '../../locales/i18n.ts'
const chunk = 64 * 1024

// Keep long MIME attachments out of the DOM. Adjust page boundaries by at
// most three continuation bytes to keep valid UTF-8 characters intact.
export function sourceDocument(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; ++i) bytes[i] = binary.charCodeAt(i)
  const pages = Math.max(1, Math.ceil(bytes.length / chunk))
  const boundary = (page: number) => {
    let offset = Math.min(page * chunk, bytes.length)
    const min = Math.max(0, offset - 3)
    while (offset > min && (bytes[offset] & 0xc0) === 0x80) offset--
    return offset
  }
  return {
    pages,
    bytes,
    page(index: number) {
      const from = boundary(index), to = boundary(index + 1)
      const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(from, to))
      // Render control bytes and directional overrides visibly, never as markup.
      return text.replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, c =>
        '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
    },
  }
}

export function sourceName(subject: string) {
  const safe = subject.replace(/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_')
    .trim().replace(/^\.+|\.+$/g, '')
  return Array.from(safe || tr("原始邮件")).slice(0, 60).join('') + '.eml'
}
