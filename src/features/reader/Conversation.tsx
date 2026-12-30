import { t as tr, serverText } from '../../locales/i18n.ts'
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ChevronDown, MessagesSquare, RefreshCw } from 'lucide-react'
import { Attachments } from '../attachments/Attachments'
import { HtmlMessage, PlainBody } from './HtmlMessage'
import { MessageHeader } from './MessageHeader'
import type { Mailbox, Message } from '../../domain/model'
import { motion } from '../../motion/motion'
import { decodeMessage, request, type Envelope } from '../../services/remote'
import { useDeparture, useDisclosure } from '../../motion/transitions'
import './conversation.css'

type ContentProps = { msg: Message; box: Mailbox; onMailto: (address: string) => void }
type History = ReturnType<typeof useThreadState>
type Queue = RefObject<Promise<void>>

// Compare titles for presentation only. Reply headers determine membership.
const baseSubject = (subject: string) => subject.trim().replace(/^(?:(?:回复|回覆|回復|re)[:：]\s*)+/i, '')

export function MessageBody({ msg, box, onMailto }: ContentProps) {
  return (
    <>
      <div className="copytext">
        {msg.partial && <small role="status" className="remote-empty remote-preview">{serverText(msg.partial)}</small>}
        {msg.html ? <HtmlMessage key={msg.id} message={msg} prefs={box.prefs} onMailto={onMailto} /> : msg.body.trim() ? (
          <PlainBody text={msg.body}/>
        ) : (
          !msg.files.length && <small className="remote-empty">{tr("这封邮件没有正文。")}</small>
        )}
      </div>
      <Attachments key={msg.id} files={msg.files} />
    </>
  )
}

// The selected letter is always visible. Reading the surrounding exchange
// must not change which letter the toolbar, reply actions or shortcuts target.
export function useThreadState(messages: Message[], current: Message, sent?: Message) {
  const id = useId()
  const [state, set] = useState<{ key: string; open?: Set<string>; groups?: Set<string> }>({ key: current.id })
  if (state.key !== current.id) set({ key: current.id })
  const open = state.open ?? new Set(sent ? [sent.id] : [])
  const others = messages.filter(message => message.id !== current.id)
  const all = others.length > 0 && others.every(item => open.has(item.id))
  function toggle(key?: string) {
    const next = new Set(open)
    if (key) {
      if (next.has(key)) next.delete(key)
      else next.add(key)
    } else {
      next.clear()
      if (!all) for (const item of others) next.add(item.id)
    }
    set({ key: current.id, open: next, groups: key ? state.groups : undefined })
  }
  function toggleGroup(id: string, visible: boolean, items: Message[]) {
    const groups = new Set(state.groups)
    const next = new Set(open)
    if (visible) {
      groups.delete(id)
      for (const item of items) next.delete(item.id)
    } else groups.add(id)
    set({ key: current.id, open: next, groups })
  }
  return { id, open, all, anyOpen: others.some(item => open.has(item.id)), toggle, groups: state.groups, toggleGroup }
}

export function ConversationToggle({ history, count, body }: {
  history: History; count: number; body: RefObject<HTMLElement | null>
}) {
  const action = history.all ? tr('收起全部') : tr('展开全部')
  return (
    <button type="button" className="thread-toggle" aria-controls={history.id}
      aria-expanded={history.all} aria-label={tr('会话中有 {count} 封邮件', { count }) + ' · ' + action}
      data-tip={action}
      onClick={() => {
        history.toggle()
        body.current?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
      }}>
      <MessagesSquare size={16} aria-hidden />
      <span className="thread-total">{tr('{count} 封邮件', { count })}</span>
      <span className="thread-number">{count}</span>
      <ChevronDown size={13} aria-hidden />
    </button>
  )
}

function RelatedLetter({ msg, box, onMailto, queue, subject, history }: ContentProps & {
  queue: Queue; subject: string; history: History
}) {
  const open = history.open.has(msg.id)
  const contentId = useId()
  const panel = useDisclosure(open)
  const present = useDeparture(open || undefined, msg.id, motion.smooth)
  const [loaded, show] = useState<Message>()
  const [problem, setProblem] = useState('')
  const [attempt, retry] = useState(0)
  const { id, email } = box
  useEffect(() => {
    if (!open || msg.loaded !== false || loaded) return
    const controller = new AbortController()
    const { signal } = controller
    const node = panel.current!
    setProblem('')
    // Expand-all can span hundreds of messages. Only fetch near the viewport,
    // one at a time, and keep previewing a reply independent of its Seen flag.
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      queue.current = queue.current.then(async () => {
        if (signal.aborted) return
        try {
          const data = await request<Envelope>({ id, email }, 'read', { id: msg.id }, signal)
          if (!signal.aborted) show(decodeMessage(data))
        } catch (err) {
          if (!signal.aborted) setProblem(err instanceof Error ? err.message : tr('无法加载邮件正文。'))
        }
      })
    }, { root: node.closest('.reading'), rootMargin: '200px 0px' })
    observer.observe(node)
    return () => { controller.abort(); observer.disconnect() }
  }, [open, panel, queue, id, email, msg.id, msg.loaded, loaded, attempt])

  const item = msg.loaded === false ? loaded : msg
  const title = baseSubject(msg.subject) !== baseSubject(subject) ? msg.subject : ''
  const snippet = (item ?? msg).body.slice(0, 180).trim().replace(/\s+/g, ' ')
  const summary = title || snippet || (msg.hasFiles || msg.files.length ? tr('有附件') : msg.email || tr('（无主题）'))
  return (
    <section className="letter related-letter" data-open={open}>
      <MessageHeader msg={item ?? msg} box={box} collapsed={!open} contentId={contentId}
        summary={summary} toggleMessage={() => history.toggle(msg.id)} />
      <div className="thread-fold" id={contentId} ref={panel} inert={!open} aria-hidden={!open}>
        <div>
          {present && <div className="related-content">
            {title && <h2 dir="auto">{title}</h2>}
            {item ? <MessageBody msg={item} box={box} onMailto={onMailto}/> : problem ? (
              <div role="alert" className="remote-fetch remote-fetch-failed">
                <p>{problem}</p>
                <button type="button" onClick={() => retry(n => n + 1)}>
                  <RefreshCw size={15} aria-hidden/>{tr('重新加载')}
                </button>
              </div>
            ) : <small role="status">{tr('正在加载邮件正文…')}</small>}
          </div>}
        </div>
      </div>
    </section>
  )
}

// Long histories start with their closest neighbour on either side of the
// selected letter. The rest stay unmounted until actually requested.
function HistoryGroup({ items, history, render }: {
  items: Message[]; history: History; render: (item: Message) => ReactNode
}) {
  const id = useId()
  const visible = history.groups?.has(id) || items.some(item => history.open.has(item.id))
  const panel = useDisclosure(visible)
  const present = useDeparture(visible || undefined, history.id, motion.smooth)
  return <>
    <button type="button" className="thread-range" aria-expanded={visible} aria-controls={id}
      onClick={() => history.toggleGroup(id, visible, items)}>
      {visible ? tr('收起邮件列表') : tr('查看其余 {count} 封邮件', { count: items.length })}
      <ChevronDown size={13} aria-hidden />
    </button>
    <div className="thread-fold" ref={panel} id={id} inert={!visible} aria-hidden={!visible}>
      <div>{present && items.map(render)}</div>
    </div>
  </>
}

export function Conversation({ msg, messages, box, history, onMailto, children }: ContentProps & {
  messages: Message[]; history: History; children: ReactNode
}) {
  const queue = useRef(Promise.resolve())
  const index = messages.findIndex(item => item.id === msg.id)
  if (messages.length < 2 || index < 0) return children
  const before = messages.slice(0, index), after = messages.slice(index + 1)
  const row = (item: Message) => <RelatedLetter key={item.id} msg={item} box={box} onMailto={onMailto}
    subject={msg.subject} queue={queue} history={history} />
  return (
    <div className="conversation-list" id={history.id} role="group" aria-label={tr('会话中有 {count} 封邮件', { count: messages.length })}>
      {before.length > 2 && <HistoryGroup items={before.slice(0, -1)} history={history} render={row}/>}
      {(before.length > 2 ? before.slice(-1) : before).map(row)}
      {children}
      {(after.length > 2 ? after.slice(0, 1) : after).map(row)}
      {after.length > 2 && <HistoryGroup items={after.slice(1)} history={history} render={row}/>}
    </div>
  )
}
