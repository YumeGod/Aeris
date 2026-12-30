import { t as tr, language, serverText } from './i18n.ts'
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ChevronDown, ChevronRight, MessagesSquare, RefreshCw } from 'lucide-react'
import { Attachments } from './Attachments'
import { SenderFace } from './Controls'
import { HtmlMessage } from './HtmlMessage'
import { LetterSheet } from './LetterTools'
import { timeLabel } from './mail'
import type { Mailbox, Message } from './model'
import { motion } from './motion'
import { decodeMessage, request, type Envelope } from './remote'
import { useDeparture, useDisclosure } from './transitions'

type ContentProps = { msg: Message; box: Mailbox; onMailto: (address: string) => void }
type ConversationProps = ContentProps & { messages: Message[] }
type Queue = RefObject<Promise<void>>

export function MessageBody({ msg, box, onMailto }: ContentProps) {
  return (
    <>
      <div className="copytext">
        {msg.partial && <small role="status" className="remote-empty remote-preview">{serverText(msg.partial)}</small>}
        {msg.html ? <HtmlMessage key={msg.id} message={msg} prefs={box.prefs} onMailto={onMailto} /> : msg.body.trim() ? (
          <p dir="auto" className="remote-body">{msg.body}</p>
        ) : (
          !msg.files.length && <small className="remote-empty">{tr("这封邮件没有正文。")}</small>
        )}
      </div>
      <Attachments key={msg.id} files={msg.files} />
    </>
  )
}

function ConversationBody({ box, msg, onMailto, queue }: ContentProps & { queue: Queue }) {
  const anchor = useRef<HTMLDivElement>(null)
  const [loaded, show] = useState<Message>()
  const [problem, setProblem] = useState('')
  const [attempt, retry] = useState(0)
  const { id, email } = box
  useEffect(() => {
    if (msg.loaded !== false || loaded) return
    const controller = new AbortController()
    const { signal } = controller
    const node = anchor.current!
    setProblem('')
    // Expand-all can span hundreds of messages. Only fetch near the viewport,
    // one at a time, and keep previewing a reply independent of its Seen flag.
    function enqueue() {
      queue.current = queue.current.then(async () => {
        if (signal.aborted) return
        try {
          const data = await request<Envelope>({ id, email }, 'read', { id: msg.id }, signal)
          if (!signal.aborted) show(decodeMessage(data))
        } catch (err) {
          if (!signal.aborted) setProblem(err instanceof Error ? err.message : tr("无法加载邮件正文。"))
        }
      })
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      enqueue()
    }, { root: node.closest('.conversation-list'), rootMargin: '200px 0px' })
    observer.observe(node)
    return () => { controller.abort(); observer.disconnect() }
  }, [queue, id, email, msg.id, msg.loaded, loaded, attempt])

  const item = msg.loaded === false ? loaded : msg
  return (
    <div className="conversation-content" ref={anchor}>
      {item ? <>
        <div className="conversation-address">
          <bdi>{item.email}</bdi>
          {item.to && <span>{tr("发给")} <bdi>{item.to}</bdi></span>}
          {item.cc && <span>{tr("抄送")} <bdi>{item.cc}</bdi></span>}
          {item.folder === 'sent' && item.email.toLowerCase() === email.toLowerCase() && item.bcc &&
            <span>{tr("密送")} <bdi>{item.bcc}</bdi></span>}
        </div>
        <MessageBody msg={item} box={box} onMailto={onMailto} />
      </> : problem ? (
        <div role="alert">{problem}
          <button type="button" className="pref-expand" onClick={() => retry(n => n + 1)}>
            {tr("重新加载")}<RefreshCw/>
          </button>
        </div>
      ) : <small role="status">{tr("正在加载邮件正文…")}</small>}
    </div>
  )
}

function ConversationRow({ open, current, toggle, ...props }: ContentProps & {
  queue: Queue; open: boolean; current: boolean; toggle: () => void
}) {
  const { msg, box } = props
  const id = useId()
  const panel = useDisclosure(open)
  const present = useDeparture(open || undefined, msg.id, motion.smooth)
  const name = msg.email.toLowerCase() === box.email.toLowerCase() ? tr("我") : msg.from || msg.email || tr("未知发件人")
  return (
    <section className="conversation-row" data-current={current}>
      <button type="button" className="pref-expand" aria-controls={id} aria-expanded={open} onClick={toggle}>
        <SenderFace name={name} email={msg.email} />
        <span className="conversation-byline">
          <span><bdi>{name}</bdi>{current && <small>{tr("当前邮件")}</small>}</span>
          <small dir="auto">{msg.subject || tr("（无主题）")}</small>
        </span>
        <time dateTime={new Date(msg.date).toISOString()} title={new Date(msg.date).toLocaleString(language())}>
          {timeLabel(msg.date, true)}
        </time>
        <ChevronDown aria-hidden/>
      </button>
      <div className="pref-advanced" ref={panel} id={id} inert={!open} aria-hidden={!open}>
        <div className="pref-advanced-inner">
          {present && <ConversationBody {...props} />}
        </div>
      </div>
    </section>
  )
}

function ConversationSheet({ msg, box, messages, onMailto, close }: ConversationProps & { close: () => void }) {
  const [open, change] = useState(() => new Set([msg.id]))
  const list = useRef<HTMLDivElement>(null)
  const queue = useRef(Promise.resolve())
  const all = messages.every(item => open.has(item.id))
  useLayoutEffect(() => {
    const scroller = list.current!
    const row = scroller.querySelector<HTMLElement>('[data-current=true]')
    if (row) scroller.scrollTop = row.offsetTop - Math.min(130, scroller.clientHeight * .3)
  }, [msg.id])
  function toggle(id: string) {
    change(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  return (
    <LetterSheet title={tr("会话 ·") + " " + messages.length + " " + tr("封")} subtitle={msg.subject || tr("（无主题）")} close={close}
      actions={dismiss => <>
        <button type="button" onClick={() => change(all ? new Set() : new Set(messages.map(item => item.id)))}>
          {all ? tr("收起全部") : tr("展开全部")}
        </button>
        <button type="button" className="panel-primary" onClick={dismiss}><ArrowLeft/>{tr("返回当前邮件")}</button>
      </>}>
      <div ref={list} className="letter-sheet-scroll pref-scroll conversation-list">
        {messages.map(item => <ConversationRow key={item.id} msg={item} box={box} current={msg.id === item.id}
          open={open.has(item.id)} toggle={() => toggle(item.id)} queue={queue}
          onMailto={email => { close(); onMailto(email) }} />)}
      </div>
    </LetterSheet>
  )
}

export function Conversation(props: ConversationProps) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  return (
    <>
      <button type="button" className="am-chip thread-chip" aria-haspopup="dialog"
        aria-label={tr("查看会话，共") + " " + props.messages.length + " " + tr("封邮件")}
        onClick={e => setHost(e.currentTarget.closest<HTMLElement>('.mail'))}>
        <MessagesSquare aria-hidden/>{tr("会话 ·")} {props.messages.length} {tr("封")}<ChevronRight aria-hidden/>
      </button>
      {host && createPortal(<ConversationSheet {...props} close={() => setHost(null)} />, host)}
    </>
  )
}
