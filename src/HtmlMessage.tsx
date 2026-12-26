import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Image, ImageOff } from 'lucide-react'
import { useDialog, dismissDialog } from './dialog'
import { mountBody, type MailAction } from './messageFrame'
import { useReversal } from './transitions'
import type { Message } from './model'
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
          {action.type === 'images' ? '显示外部图片？' : action.type === 'write' ? '写一封新邮件？' : '打开外部链接？'}
        </h2>
        <p id={detail}>
          {action.type === 'images' ? '图片服务器可能会记录你的 IP 地址和打开时间。仅在本次阅读这封邮件时显示。'
            : action.type === 'write' ? <bdi>{action.address}</bdi> : <>
              即将在新标签页访问 <strong dir="ltr">{action.url.host}</strong>
              <span dir="ltr" className="html-url" tabIndex={0}>{action.url.href}</span>
            </>}
        </p>
        <div className="aeris-panel-actions">
          <button type="button" onClick={cancel}>取消</button>
          <button type="button" className="panel-primary" onClick={accept}>
            {action.type === 'images' ? '显示图片' : action.type === 'write' ? '写邮件' : '打开链接'}
          </button>
        </div>
      </div>
    </dialog>
  )
}

export function HtmlMessage({ message, onMailto }: { message: Message; onMailto: (email: string) => void }) {
  const { html, files, body, hasRemoteImages } = message
  // Don't lay out the (possibly large) plain alternative until requested.
  const [format, setFormat] = useState<'initial' | 'plain' | 'html'>('initial')
  const plain = format === 'plain'
  const [external, setExternal] = useState(false)
  const [failed, setFailed] = useState(false)
  const [action, setAction] = useState<MailAction>()
  const frame = useRef<HTMLIFrameElement>(null)
  const formatted = useRef<HTMLDivElement>(null)
  const alternative = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const src = external ? '/mail-body.html?images=1' : '/mail-body.html'
  useReversal(formatted, !plain, 'grid-template-rows')
  useReversal(alternative, plain, 'grid-template-rows')

  useLayoutEffect(() => {
    const el = frame.current
    if (!el || !html || !root || root.ownerDocument.URL !== el.src) return
    return mountBody(el, root, html, files, external, setAction)
  }, [root, external, html, files])

  function approve() {
    setAction(undefined)
    if (action?.type === 'images') setExternal(true)
    if (action?.type === 'write') onMailto(action.address)
  }

  const app = action && frame.current?.closest('.mail')
  const text = body ? <p className="remote-body" dir="auto">{body}</p>
    : <small className="remote-empty">这封邮件没有纯文本正文。</small>
  if (failed || !html) return text

  return (
    <div className="html-message">
      <div className="html-controls">
        <div role="group" aria-label="正文格式" className="html-formats">
          <button type="button" aria-pressed={!plain} onClick={() => plain && setFormat('html')}>HTML</button>
          <button type="button" aria-pressed={plain} onClick={() => setFormat('plain')}>纯文本</button>
        </div>
        {hasRemoteImages && (
          <button type="button" className="html-images" inert={plain} aria-hidden={plain}
            onClick={() => external ? setExternal(false) : setAction({ type: 'images' })}>
            {external ? <Image size={15} /> : <ImageOff size={15} />}
            {external ? '隐藏外部图片' : '显示外部图片'}
          </button>
        )}
      </div>
      <div ref={formatted} className="html-alternative" inert={plain} aria-hidden={plain}>
        <div>
          {/* Replace the shell instead of pushing an iframe navigation into browser history. */}
          <iframe key={src} className="html-frame" ref={frame} title="HTML 邮件正文" loading="lazy"
            referrerPolicy="no-referrer" sandbox="allow-same-origin" src={src}
            onLoad={event => {
              const el = event.currentTarget
              const doc = el.contentDocument
              if (doc?.URL === 'about:blank') return
              const body = doc?.getElementById('body')
              if (!body) setFailed(true)
              else if (doc?.URL === el.src) setRoot(body)
            }}
            onError={() => setFailed(true)}
          />
        </div>
      </div>
      <div ref={alternative} className="html-alternative" inert={!plain} aria-hidden={!plain}>
        <div>{format !== 'initial' && text}</div>
      </div>
      {app && createPortal(<Permission action={action} close={() => setAction(undefined)} confirm={approve} />, app)}
    </div>
  )
}
