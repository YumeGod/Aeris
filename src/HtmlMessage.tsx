import { t as tr } from './i18n.ts'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { preview } from './preview'
import { useDialog, dismissDialog } from './dialog'
import { mountBody, readerSource, readerWithImages, type MailAction } from './messageFrame'
import type { Message, Preferences } from './model'
import './htmlMessage.css'

function Permission({
  action, confirm, close,
}: {
  action: MailAction
  confirm: () => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const detail = useId()
  useDialog(dialog)
  const cancel = () => dismissDialog(dialog.current, close)
  function accept() {
    if (dialog.current?.dataset.closing) return
    // Open only from a real click in the app, while user activation is live.
    if (action.type === 'link') window.open(action.url.href, '_blank', 'noopener,noreferrer')
    dismissDialog(dialog.current, confirm)
  }
  return (
    <dialog ref={dialog} className="aeris-panel liquid-surface panel-confirm html-confirm"
      aria-labelledby={title} aria-describedby={detail}
      onClick={event => { if (event.target === event.currentTarget) cancel() }}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel() }}>
      <div className="panel-warning">
        <h2 id={title}>
          {action.type === 'write' ? tr("写一封新邮件？") : tr("打开外部链接？")}
        </h2>
        <p id={detail}>
          {action.type === 'write' ? <bdi>{action.address}</bdi> : <>
              {tr("即将在新标签页访问")} <strong dir="ltr">{action.url.host}</strong>
              <span dir="ltr" className="html-url" tabIndex={0}>{action.url.href}</span>
            </>}
        </p>
        <div className="aeris-panel-actions">
          <button type="button" onClick={cancel}>{tr("取消")}</button>
          <button type="button" className="panel-primary" onClick={accept}>
            {action.type === 'write' ? tr("写邮件") : tr("打开链接")}
          </button>
        </div>
      </div>
    </dialog>
  )
}

// Use the same paragraph spacing for plain mail and the text alternative
// of HTML mail. Keep authored single line breaks and preformatted blocks.
export function PlainBody({ text }: { text: string }) {
  const paragraphs = text.split(/\r?\n\r?\n/, 201)
  if (paragraphs.length > 200 || paragraphs.some(p => !p.trim()))
    return <p className="remote-body" dir="auto">{text}</p>
  return paragraphs.map((paragraph, i) => <p className="remote-body" dir="auto" key={i}>{paragraph}</p>)
}

export function HtmlMessage({ message, prefs, onMailto }: {
  message: Message
  prefs: Preferences
  onMailto: (email: string) => void
}) {
  const src = readerSource(message, prefs)
  const text = message.body.trim() ? <PlainBody text={message.body}/>
    : <small className="remote-empty">{tr("这封邮件没有纯文本正文。")}</small>
  if (!src) return text
  return <FormattedBody key={src} src={src} message={message} onMailto={onMailto} fallback={text} />
}

function FormattedBody({ src, message, onMailto, fallback }: {
  src: string
  message: Message
  onMailto: (email: string) => void
  fallback: React.ReactNode
}) {
  const { html, files } = message
  const [failed, setFailed] = useState(false)
  const [action, setAction] = useState<MailAction>()
  const frame = useRef<HTMLIFrameElement>(null)
  const [root, setRoot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const el = frame.current
    if (!el || !html || !root || root.ownerDocument.URL !== el.src) return
    return mountBody(el, root, html, files, src === readerWithImages, setAction, preview?.images)
  }, [root, src, html, files])

  function approve() {
    setAction(undefined)
    if (action?.type === 'write') onMailto(action.address)
  }

  const app = action && frame.current?.closest('.mail')
  if (failed) return fallback
  return (
    <div className="html-message">
      <iframe className="html-frame" ref={frame} title={tr("HTML 邮件正文")} loading="lazy"
        referrerPolicy="no-referrer" sandbox="allow-same-origin" src={src}
        onLoad={event => {
          const el = event.currentTarget
          const doc = el.contentDocument
          if (doc?.URL === 'about:blank') return
          const body = doc?.getElementById('body')
          if (!body || doc?.URL !== el.src) setFailed(true)
          else setRoot(body)
        }}
        onError={() => setFailed(true)}
      />
      {app && createPortal(<Permission action={action} close={() => setAction(undefined)} confirm={approve} />, app)}
    </div>
  )
}
