import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Download, LoaderCircle, Printer, RefreshCw, X } from 'lucide-react'
import { Icon } from './Controls'
import { dismissDialog, useDialog } from './dialog'
import type { Mailbox, Message } from './model'
import { request } from './remote'
import { sourceDocument, sourceName } from './sourceView'
import './letterTools.css'

export type LetterTool = 'source' | 'print'
type Props = { message: Message; box: Mailbox; close: () => void }

export function LetterSheet({ title, subtitle, close, children, actions }: {
  title: string
  subtitle: string
  close: () => void
  children: ReactNode
  actions: (dismiss: () => void) => ReactNode
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useDialog(panel)
  const dismiss = () => dismissDialog(panel.current, close)
  return (
    <dialog ref={panel} aria-labelledby={heading} className="aeris-panel liquid-surface letter-sheet"
      onCancel={e => { e.preventDefault(); e.stopPropagation(); dismiss() }}
      onClick={event => { if (event.target === event.currentTarget) dismiss() }}
      onKeyDown={event => event.stopPropagation()}
      onTouchStart={e => e.stopPropagation()} onTouchEnd={e => e.stopPropagation()}>
      <div className="letter-sheet-frame">
        <header className="aeris-panel-head">
          <div>
            <h2 id={heading}>{title}</h2>
            <p title={subtitle} dir="auto">{subtitle}</p>
          </div>
          <Icon label="关闭" icon={X} onClick={dismiss} />
        </header>
        {children}
        <footer className="aeris-panel-actions">{actions(dismiss)}</footer>
      </div>
    </dialog>
  )
}

function SourceSheet({ box, message, close }: Props) {
  const [documentData, setDocument] = useState<ReturnType<typeof sourceDocument>>()
  const [problem, setProblem] = useState('')
  const [attempt, retry] = useState(0)
  const [page, turn] = useState(0)
  const { id, email } = box
  const preview = useMemo(() => documentData?.page(page), [documentData, page])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setProblem('')
    request<{base64: string}>({ id, email }, 'source', { id: message.id }, signal)
      .then(result => { if (!signal.aborted) setDocument(sourceDocument(result.base64)) })
      .catch(err => { if (!signal.aborted) setProblem(err.message || '无法加载原始邮件。') })
    return () => controller.abort()
  }, [id, email, message.id, attempt])

  function download() {
    if (!documentData) return
    // Untrusted source must never become an HTML, SVG or script document.
    const url = URL.createObjectURL(new Blob([documentData.bytes], { type: 'application/octet-stream' }))
    const link = document.createElement('a')
    link.href = url
    link.download = sourceName(message.subject)
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  return (
    <LetterSheet title="原始邮件" subtitle={message.subject || '（无主题）'} close={close}
      actions={() => <>
        {documentData && documentData.pages > 1 && <div className="letter-pager">
          <Icon icon={ChevronLeft} label="上一页" disabled={!page} onClick={() => turn(page - 1)} />
          <span aria-live="polite">{page + 1} / {documentData.pages}</span>
          <Icon icon={ChevronRight} label="下一页" disabled={page + 1 === documentData.pages} onClick={() => turn(page + 1)} />
        </div>}
        {problem
          ? <button type="button" className="panel-primary" onClick={() => retry(n => n + 1)}>
              <RefreshCw/>重新加载
            </button>
          : <button type="button" className="panel-primary" onClick={download} disabled={!documentData}>
              <Download/>下载 .eml
            </button>}
      </>}>
      {documentData
        ? <pre className="letter-sheet-scroll letter-source" dir="ltr" key={page} tabIndex={0}
            aria-label="原始邮件源码">{preview}</pre>
        : <div className="letter-pending" role={problem ? 'alert' : 'status'}>
            {problem || <><LoaderCircle className="login-busy" size={17} aria-hidden/>正在读取原始邮件…</>}
          </div>}
    </LetterSheet>
  )
}

function PrintCopy({ message, box }: Omit<Props, 'close'>) {
  const { from, email, subject, to, cc, bcc, date, body, partial, files } = message
  const own = email.toLowerCase() === box.email.toLowerCase() && message.folder === 'sent'
  const contact = from && from !== email && email ? from + ' <' + email + '>' : email || from
  return (
    <article className="letter-print-copy">
      <h2 dir="auto">{subject || '（无主题）'}</h2>
      <dl>
        <dt>发件人</dt><dd><bdi>{contact || '未知发件人'}</bdi></dd>
        {to && <><dt>收件人</dt><dd><bdi>{to}</bdi></dd></>}
        {cc && <><dt>抄送</dt><dd><bdi>{cc}</bdi></dd></>}
        {own && bcc && <><dt>密送</dt><dd><bdi>{bcc}</bdi></dd></>}
        <dt>时间</dt><dd>{new Date(date).toLocaleString('zh-CN', { hour12: false })}</dd>
      </dl>
      {partial && <small>{partial}</small>}
      <p dir="auto">{body.trim() ? body : '这封邮件没有纯文本正文。'}</p>
      {files.length > 0 && <footer>附件 · {files.map(file => file.name).join('、')}</footer>}
    </article>
  )
}

function PrintSheet({ message, box, close }: Props) {
  // Print an isolated text projection, not the screen, account switcher,
  // hidden conversations or remote images. This also paginates long letters.
  const copy = <PrintCopy message={message} box={box} />
  return (
    <LetterSheet title="打印预览" subtitle="按纯文本排版，附件仅列出文件名" close={close}
      actions={dismiss => <>
        <button type="button" onClick={dismiss}>取消</button>
        <button type="button" className="panel-primary" onClick={() => window.print()}><Printer/>打印</button>
      </>}>
      <div className="letter-sheet-scroll" tabIndex={0}>{copy}</div>
      {createPortal(<div className="aeris-print-page" aria-hidden>{copy}</div>, document.body)}
    </LetterSheet>
  )
}

export function LetterTools({ kind, ...props }: Props & { kind: LetterTool }) {
  return kind === 'source' ? <SourceSheet {...props} /> : <PrintSheet {...props} />
}
