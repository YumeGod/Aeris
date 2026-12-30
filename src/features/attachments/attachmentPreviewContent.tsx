import { Archive, Braces, File, FileImage, FileSpreadsheet, FileText, Film, Folder, Music2, Presentation } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import type { AttachmentKind, readTextAttachment } from './attachmentPreview.ts'
import type { DocumentPreview } from './documentPreview.ts'

export type DocumentContent = DocumentPreview | Awaited<ReturnType<typeof readTextAttachment>>

export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB'
  return Number((bytes / 1024 ** 2).toFixed(1)) + ' MB'
}

export function kindLabel(kind: AttachmentKind) {
  switch (kind) {
    case 'image': return tr('图片')
    case 'audio': return tr('音频')
    case 'video': return tr('视频')
    case 'table': case 'xlsx': return tr('表格')
    case 'docx': return tr('文档')
    case 'pptx': return tr('演示文稿')
    case 'zip': return tr('压缩包')
    case 'text': return tr('文本文件')
    case 'source': return tr('代码')
    case 'markdown': return 'Markdown'
    case 'pdf': return 'PDF'
    case 'file': return tr('仅下载')
  }
}

export function FileBadge({ kind }: { kind: AttachmentKind }) {
  const Glyph = kind === 'image' ? FileImage : kind === 'audio' ? Music2 : kind === 'video' ? Film
    : kind === 'table' || kind === 'xlsx' ? FileSpreadsheet : kind === 'pptx' ? Presentation
    : kind === 'zip' ? Archive : kind === 'source' ? Braces : kind === 'file' ? File : FileText
  return <span className="am-badge av-badge" data-kind={kind} aria-hidden="true">
    {kind === 'pdf' ? 'PDF' : <Glyph/>}
  </span>
}

export function contentLabel(content?: DocumentContent) {
  if (!content) return ''
  if (content.kind === 'docx') return tr('仅显示文档文字')
  if (content.kind === 'xlsx') return tr('仅显示已保存的值')
  if (content.kind === 'pptx') return tr('仅显示幻灯片文字')
  if (content.kind === 'zip') return tr('{count} 个项目', { count: content.entries.length })
  if (content.kind === 'table') return tr('{count} 行', { count: content.rows.length })
  if ('text' in content && !content.truncated) return tr('{count} 个字符', { count: Array.from(content.text).length })
  return ''
}

function Empty() {
  return <div className="am-file-message" role="status">{tr('此文件为空。')}</div>
}

function Sheet({ rows }: { rows: string[][] }) {
  if (!rows.length) return <Empty/>
  const columns = rows.reduce((width, row) => Math.max(width, row.length), 0)
  return <table className="av-grid">
    <thead>
      <tr>
        <th aria-hidden="true">#</th>
        {Array.from({ length: columns }, (_, col) => <th key={col} scope="col" dir="auto">{rows[0][col]}</th>)}
      </tr>
    </thead>
    <tbody>
      {rows.slice(1).map((row, i) => <tr key={i}>
        <th scope="row">{i + 1}</th>
        {Array.from({ length: columns }, (_, col) => <td dir="auto" key={col}>{row[col]}</td>)}
      </tr>)}
    </tbody>
  </table>
}

// A short, separate first line is a natural title. Preserve the sender's
// remaining line breaks, including indentation. No Markdown HTML is parsed.
function TextPage({ text, markdown }: { text: string; markdown: boolean }) {
  const heading = /^([^\n]{1,84})\n[ \t]*\n/.exec(text)
  const title = heading && (markdown ? heading[1].replace(/^#\s+/, '') : heading[1])
  const body = heading ? text.slice(heading[0].length) : text
  return <article className="av-prose" dir="auto">
    {title && <h2>{title}</h2>}
    {body}
  </article>
}

export function DocumentPage({ content, page }: { content: DocumentContent; page: number }) {
  const index = page - 1
  if (content.kind === 'table') return <Sheet rows={content.rows}/>
  if (content.kind === 'xlsx') return <Sheet rows={content.sheets[index]?.rows ?? []}/>
  if (content.kind === 'zip') return content.entries.length ? (
    <ul className="av-entries">
      {content.entries.map((entry, i) => <li key={i}>
        {entry.directory ? <Folder aria-hidden/> : <File aria-hidden/>}
        <bdi>{entry.name}</bdi>
        {!entry.directory && <small>{fileSize(entry.size)}</small>}
      </li>)}
    </ul>
  ) : <Empty/>
  if (content.kind === 'docx' || content.kind === 'pptx') {
    const lines = content.kind === 'docx' ? content.paragraphs : content.slides[index]
    return lines?.length ? (
      <article className="av-prose">
        {lines.map((value, i) => i === 0 && (content.kind === 'pptx' || (lines.length > 1 && value.length <= 48))
          ? <h2 dir="auto" key={i}>{value}</h2> : <p dir="auto" key={i}>{value}</p>)}
      </article>
    ) : <Empty/>
  }
  if (!content.text.trim()) return <Empty/>
  if (content.kind === 'source') return <pre className="av-code"><code>{content.text}</code></pre>
  return <TextPage text={content.text} markdown={content.kind === 'markdown'}/>
}
