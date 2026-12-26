import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronUp,
  Check,
  Copy,
  ChevronDown,
  Ellipsis,
  Reply,
  ReplyAll,
  Inbox,
  Forward,
  RefreshCw,
  Star,
  Trash2,
  Undo2,
} from 'lucide-react'
import { Attachments } from './Attachments'
import { Icon, SenderFace } from './Controls'
import { restoreFolder, timeLabel } from './mail'
import { replyAllRecipients } from './delivery'
import { HtmlMessage } from './HtmlMessage'
import { useReversal } from './transitions'
import type { Mailbox, Message, Folder } from './model'
import './addresses.css'
import './remoteMail.css'

const fullDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

type Feedback = { index: number; value: string; state: 'copied' | 'manual' }
type Detail = {
  label: string
  value: string
  kind: 'address' | 'subject' | 'time'
  repeated?: boolean
}

function MessageDetails({
  sender,
  recipients,
  copies,
  blind,
  replyTo,
  subject,
  date,
  expanded,
}: {
  sender: string
  recipients: string[]
  copies: string[]
  blind: string[]
  replyTo?: string
  subject: string
  date: number
  expanded: boolean
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const request = useRef(0)
  const manual = useRef<HTMLInputElement>(null)
  const hint = useId()
  const fields: Detail[] = [{ label: '发件人', value: sender, kind: 'address' }]
  recipients.forEach((value, index) =>
    fields.push({ label: '收件人', value, kind: 'address', repeated: index > 0 }),
  )
  copies.forEach((value, index) =>
    fields.push({ label: '抄送', value, kind: 'address', repeated: index > 0 }),
  )
  blind.forEach((value, index) =>
    fields.push({ label: '密送', value, kind: 'address', repeated: index > 0 }),
  )
  if (replyTo && replyTo !== sender) fields.push({ label: '回复至', value: replyTo, kind: 'address' })
  fields.push(
    { label: '主题', value: subject, kind: 'subject' },
    { label: '时间', value: fullDate.format(date), kind: 'time' },
  )
  // The full body can supply more recipients while a clipboard request is pending.
  const active = feedback && fields[feedback.index]?.value === feedback.value ? feedback : null

  function illuminate(el: HTMLButtonElement) {
    if (el.closest('.mail.optical')) return
    const group = el.closest('dl')!
    group.style.setProperty('--address-left', el.offsetLeft + 'px')
    group.style.setProperty('--address-top', el.offsetTop + 'px')
    group.style.setProperty('--address-width', el.offsetWidth + 'px')
    group.style.setProperty('--address-height', el.offsetHeight + 'px')
  }

  // Ignore a late permission response after collapse or a newer copy action.
  useLayoutEffect(() => {
    if (!expanded) {
      request.current++
      setFeedback(null)
    } else if (feedback?.state === 'manual') {
      manual.current?.focus({ preventScroll: true })
      manual.current?.select()
    }
  }, [expanded, feedback])

  useEffect(() => {
    if (feedback?.state !== 'copied') return
    const timer = window.setTimeout(() => setFeedback(null), 1700)
    return () => window.clearTimeout(timer)
  }, [feedback])

  async function copy(index: number, button: HTMLButtonElement) {
    const attempt = ++request.current
    const { value } = fields[index]
    button.focus({ preventScroll: true })
    let state: Feedback['state'] = 'copied'
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      // A delayed denial must not take focus back from another active control.
      if (document.activeElement !== button && document.activeElement !== document.body) return
      state = 'manual'
    }
    if (attempt === request.current && button.isConnected && !button.closest('[inert]')) {
      setFeedback({ index, value, state })
    }
  }

  return (
    <div className="routing-inner">
      <dl className="routing">
        {fields.map(({ label, value, kind, repeated }, index) => {
          const name = kind === 'address' ? label + '地址' : label
          const direction = kind === 'subject' ? 'auto' : 'ltr'
          const state = active?.index === index ? active.state : undefined
          const copied = state === 'copied'
          return (
            <div key={label + index} className="routing-line" data-state={state}>
              <dt>
                <span className="routing-label" data-repeat={repeated}>
                  {label}
                </span>
                {copied && (
                  <span className="routing-ack" aria-hidden>
                    已复制
                  </span>
                )}
              </dt>
              <dd>
                {!value ? (
                  <span className="remote-no-address">{kind === 'subject' ? '（无主题）' : '未提供地址'}</span>
                ) : state === 'manual' ? (
                  <>
                    <input
                      ref={manual}
                      readOnly
                      dir={direction}
                      aria-label={name}
                      aria-describedby={hint}
                      value={value}
                      onFocus={(e) => e.currentTarget.select()}
                      onBlur={(e) => {
                        // Keep the next row under the pointer until its click fires.
                        if (!e.currentTarget.closest('dl')?.contains(e.relatedTarget)) setFeedback(null)
                      }}
                    />
                    <small id={hint}>已选中{name}，请手动复制。</small>
                  </>
                ) : (
                  <button
                    type="button"
                    className="routing-value"
                    aria-label={'复制' + name + ' ' + value}
                    onPointerEnter={(e) => illuminate(e.currentTarget)}
                    onFocus={(e) => illuminate(e.currentTarget)}
                    onClick={(e) => {
                      // Dragging over a fragment must not copy the whole subject.
                      const selection = window.getSelection()
                      if (
                        e.detail && selection && !selection.isCollapsed &&
                        selection.containsNode(e.currentTarget, true)
                      ) return
                      illuminate(e.currentTarget)
                      void copy(index, e.currentTarget)
                    }}
                  >
                    {kind === 'time' ? (
                      <time dateTime={new Date(date).toISOString()}>{value}</time>
                    ) : (
                      <bdi dir={direction}>{value}</bdi>
                    )}
                    {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                  </button>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
      <span className="routing-status" role="status">
        {active?.state === 'copied' && '已复制' + fields[active.index].label}
      </span>
    </div>
  )
}

interface BodyState {
  loading?: boolean
  loadError?: string
  onRetry?: () => void
  retryLabel?: string
}

function PendingBody({ loading, loadError, onRetry, retryLabel = '重新加载' }: BodyState) {
  if (loadError && !loading) {
    return (
      <div className="remote-fetch remote-fetch-failed">
        <div role="alert">
          <strong>正文加载失败</strong>
          <p>{loadError}</p>
        </div>
        {onRetry && (
          <button type="button" className="liquid-control" onClick={onRetry}>
            <RefreshCw size={15} aria-hidden />
            {retryLabel}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="remote-fetch remote-fetching" role="status">
      <span className="sr-mail">正在加载邮件正文…</span>
      <i aria-hidden />
      <i aria-hidden />
      <i aria-hidden />
    </div>
  )
}

function Letter({ msg, box, onMailto, ...state }: { msg: Message; box: Mailbox; onMailto: (address: string) => void } & BodyState) {
  const own = msg.email.toLowerCase() === box.email.toLowerCase()
  const name = msg.from || msg.email || '未知发件人'
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const details = useRef<HTMLDivElement>(null)
  useReversal(details, expanded, 'grid-template-rows')
  const addresses = (value = '') => value
    .split(/[,，;；]/)
    .map((address) => address.trim())
    .filter(Boolean)
  const recipients = addresses(msg.to)
  const copies = addresses(msg.cc)
  const blind = own && msg.folder === 'sent' ? addresses(msg.bcc) : []
  const mine = (address: string) => address.toLowerCase() === box.email.toLowerCase()
  const copied = !own && !recipients.some(mine) && copies.some(mine)
  const recipient = copied ? '抄送给我'
    : !own && (recipients.some(mine) || (!recipients.length && !copies.length)) ? '发给我'
    : recipients.length ? '发给 ' + recipients[0] : blind.length ? '密送 ' + blind.length + ' 人' : '查看邮件详情'
  function detailsKey(e: KeyboardEvent<HTMLElement>) {
    if (!expanded || e.defaultPrevented || e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setExpanded(false)
      toggle.current?.focus({ preventScroll: true })
    } else if (
      ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) &&
      !(e.target instanceof HTMLInputElement) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
    ) {
      const targets = [toggle.current!, ...details.current!.querySelectorAll<HTMLElement>('button,input')]
      const current = targets.indexOf(e.target as HTMLElement)
      if (current < 0) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Home') targets[1]?.focus()
      else if (e.key === 'End') targets.at(-1)?.focus()
      else targets[current + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
    }
  }
  const tags = box.tags.filter((t) => msg.tags.includes(t.id))
  return (
    <section className="letter">
      <div className="who">
        <SenderFace name={name} email={msg.email} />
        <button
          type="button"
          ref={toggle}
          className="address"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onKeyDown={detailsKey}
          onClick={(e) => {
            e.currentTarget.focus({ preventScroll: true })
            setExpanded(!expanded)
          }}
          data-tip={expanded ? '收起邮件详情' : '查看邮件详情'}
        >
          <b title={name}>{own ? '我' : name}</b>
          <small>
            <span>{recipient}</span>
            {!copied && recipients.length > 1 && <span>等 {recipients.length} 人</span>}
            {!copied && copies.length > 0 && <span>· 抄送 {copies.length} 人</span>}
            <ChevronDown size={12} aria-hidden />
          </small>
        </button>
        {tags.length > 0 && (
          <div
            className="stamps"
            data-inline={tags.length === 1 && tags[0].name.length <= 4 && !own && msg.from.length <= 5}
          >
            {tags.map((t) => (
              <span key={t.id}>
                <i className="dot" style={{ background: t.color }} />
                {t.name}
              </span>
            ))}
          </div>
        )}
        <time dateTime={new Date(msg.date).toISOString()} title={new Date(msg.date).toLocaleString('zh-CN')}>
          {timeLabel(msg.date, true)}
        </time>
      </div>
      <div
        ref={details}
        id={detailsId}
        className="envelope-wrap"
        role="group"
        aria-label="邮件详情"
        aria-hidden={!expanded}
        inert={!expanded}
        onKeyDown={detailsKey}
      >
        <MessageDetails
          sender={msg.email}
          recipients={recipients}
          copies={copies}
          blind={blind}
          replyTo={msg.replyTo}
          subject={msg.subject}
          date={msg.date}
          expanded={expanded}
        />
      </div>
      {msg.loaded === false ? (
        <PendingBody {...state} />
      ) : (
        <>
          <div className="copytext">
            {msg.partial && <small role="status" className="remote-empty remote-preview">{msg.partial}</small>}
            {msg.html ? <HtmlMessage key={msg.id} message={msg} prefs={box.prefs} onMailto={onMailto} /> : msg.body.trim() ? (
              <p dir="auto" className="remote-body">
                {msg.body}
              </p>
            ) : (
              !msg.files.length && <small className="remote-empty">这封邮件没有正文。</small>
            )}
          </div>
          <Attachments key={msg.id} files={msg.files} />
        </>
      )}
    </section>
  )
}
interface ReaderProps extends BodyState {
  box: Mailbox
  message: Message
  more: (button: HTMLElement) => void
  back: () => void
  star: () => void
  move: (to: Folder) => void
  onDeleteForever: () => void
  reply: () => void
  replyAll: () => void
  onMailto: (address: string) => void
  forwarding: () => void
  moreOpen: boolean
  step: (n: number) => void
  hasPrev: boolean
  hasNext: boolean
  scrollToReply: boolean
  resume: boolean
}
export function Reader({
  box,
  message: m,
  more,
  back,
  star,
  move,
  onDeleteForever,
  reply,
  replyAll,
  onMailto,
  forwarding,
  moreOpen,
  step,
  hasPrev,
  hasNext,
  scrollToReply,
  resume,
  loading,
  loadError,
  onRetry,
  retryLabel,
}: ReaderProps) {
  const body = useRef<HTMLElement>(null)
  const archived = m.folder === 'archive',
    junk = m.folder === 'junk',
    deleted = m.folder === 'trash',
    own = m.email.toLowerCase() === box.email.toLowerCase()
  const pending = m.loaded === false
  const thread = box.messages
    .filter(
      (item) =>
        m.threadId &&
        item.id !== m.id &&
        item.threadId === m.threadId &&
        item.folder !== 'trash' && (item.folder === 'junk') === junk &&
        item.loaded !== false,
    )
    .sort((a, b) => a.date - b.date)
  const all = replyAllRecipients(m, box.email)
  const name = own ? m.to || m.cc || '' : m.from || m.email
  const replyLabel = (resume ? '继续回复 ' : '回复 ') + name
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = scrollToReply ? body.current.scrollHeight : 0
  }, [m.id, scrollToReply])
  return (
    <>
      <div className="header">
        <Icon label="返回列表" className="back liquid-control" icon={ChevronLeft} onClick={back} />
        <div className="tools">
          {deleted ? (
            <>
              <Icon label="恢复邮件" icon={Undo2} onClick={() => move(restoreFolder(box, m))} />
              <Icon label="永久删除" className="trash-action" icon={Trash2} onClick={onDeleteForever} />
            </>
          ) : (
            <>
              <Icon
                label={m.starred ? '取消星标' : '加星标'}
                className={m.starred ? 'golden' : ''}
                icon={Star}
                onClick={star}
                aria-pressed={m.starred}
              />
              {junk ? <Icon label="不是垃圾邮件" icon={Inbox} onClick={() => move(restoreFolder(box, m))} /> : (archived || !own) && (
                <Icon
                  label={archived ? '取消归档' : '归档邮件'}
                  icon={archived ? ArchiveRestore : Archive}
                  onClick={() => move(archived ? 'inbox' : 'archive')}
                />
              )}
              <Icon label="移至回收站" className="trash-action" icon={Trash2} onClick={() => move('trash')} />
              <Icon
                label="更多操作"
                aria-expanded={moreOpen}
                icon={Ellipsis}
                onClick={(e) => more(e.currentTarget)}
              />
            </>
          )}
        </div>
      </div>
      <article className="reading" ref={body} tabIndex={0} aria-label="阅读邮件">
        <div className="paper-body" key={m.id}>
          <h1 className="remote-subject" title={m.subject}>
            {m.subject || '（无主题）'}
          </h1>
          <Letter
            msg={m}
            onMailto={onMailto}
            box={box}
            loading={loading}
            loadError={loadError}
            onRetry={onRetry}
            retryLabel={retryLabel}
          />
          {!pending && !deleted && thread.length > 0 && (
            <section className="thread" aria-label="同一会话">
              <h3>
                {own ? '同一会话' : '回复'} · {thread.length}
              </h3>
              {thread.map((item) => (
                <Letter key={item.id} msg={item} box={box} onMailto={onMailto} />
              ))}
            </section>
          )}
        </div>
      </article>
      <div className="bottom">
        <div className="quick">
          <button
            type="button"
            className="reply-action"
            disabled={pending}
            onClick={reply}
            aria-label={replyLabel}
          >
            <Reply />
            <span className="respond" key={m.id}>
              {replyLabel}…
            </span>
          </button>
          {all.cc && <>
            <span className="divider" aria-hidden />
            <button type="button" className="forward-action" disabled={pending}
              aria-label="全部回复" data-tip="全部回复" onClick={replyAll}>
              <ReplyAll /><span>全部回复</span>
            </button>
          </>}
          <span className="divider" aria-hidden />
          <button
            type="button"
            className="forward-action"
            disabled={pending || !!m.partial}
            aria-label={m.partial ? '仅预览正文，请在原邮箱转发' : '转发'}
            data-tip={m.partial || '转发'}
            onClick={forwarding}
          >
            <Forward />
            <span>转发</span>
          </button>
        </div>
        <div className="move liquid-control">
          <Icon
            className="prev"
            icon={ChevronUp}
            disabled={!hasPrev}
            label="上一封"
            onClick={() => step(-1)}
          />
          <Icon
            className="next"
            icon={ChevronDown}
            disabled={!hasNext}
            label="下一封"
            onClick={() => step(1)}
          />
        </div>
      </div>
    </>
  )
}
