import { t as tr, language } from '../../locales/i18n.ts'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Copy } from 'lucide-react'
import { SenderFace } from '../../components/Controls'
import { timeLabel } from '../../domain/mail'
import { motion } from '../../motion/motion'
import { useDeparture, useDisclosure } from '../../motion/transitions'
import type { Mailbox, Message } from '../../domain/model'
import './addresses.css'

const fullDate = () => new Intl.DateTimeFormat(language(), {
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
  const fields: Detail[] = [{ label: tr("发件人"), value: sender, kind: 'address' }]
  recipients.forEach((value, index) =>
    fields.push({ label: tr("收件人"), value, kind: 'address', repeated: index > 0 }),
  )
  copies.forEach((value, index) =>
    fields.push({ label: tr("抄送"), value, kind: 'address', repeated: index > 0 }),
  )
  blind.forEach((value, index) =>
    fields.push({ label: tr("密送"), value, kind: 'address', repeated: index > 0 }),
  )
  if (replyTo && replyTo !== sender) fields.push({ label: tr("回复至"), value: replyTo, kind: 'address' })
  fields.push(
    { label: tr("主题"), value: subject, kind: 'subject' },
    { label: tr("时间"), value: fullDate().format(date), kind: 'time' },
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
          const name = kind === 'address' ? tr('{label}地址', { label }) : label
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
                    {tr("已复制")}
                  </span>
                )}
              </dt>
              <dd>
                {!value ? (
                  <span className="remote-no-address">{kind === 'subject' ? tr("（无主题）") : tr("未提供地址")}</span>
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
                    <small id={hint}>{tr("已选中")}{name}{tr("，请手动复制。")}</small>
                  </>
                ) : (
                  <button
                    type="button"
                    className="routing-value"
                    aria-label={tr('复制{label} {value}', { label: name, value })}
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
        {active?.state === 'copied' && tr('已复制{label}', { label: fields[active.index].label })}
      </span>
    </div>
  )
}

export function MessageHeader({ msg, box, collapsed = false, toggleMessage, contentId, summary, markCurrent }: {
  msg: Message
  box: Mailbox
  collapsed?: boolean
  toggleMessage?: () => void
  contentId?: string
  summary?: string
  markCurrent?: boolean
}) {
  const own = msg.email.toLowerCase() === box.email.toLowerCase()
  const name = msg.from || msg.email || tr("未知发件人")
  const [showDetails, setExpanded] = useState(false)
  const expanded = showDetails && !collapsed
  useLayoutEffect(() => {
    if (collapsed) setExpanded(false)
  }, [collapsed])
  const detailsId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const details = useDisclosure(expanded)
  const showFields = useDeparture(expanded || undefined, msg.id, motion.smooth)
  const addresses = (value = '') => value
    .split(/[,，;；]/)
    .map((address) => address.trim())
    .filter(Boolean)
  const recipients = addresses(msg.to)
  const copies = addresses(msg.cc)
  const blind = own && msg.folder === 'sent' ? addresses(msg.bcc) : []
  const mine = (address: string) => address.toLowerCase() === box.email.toLowerCase()
  const copied = !own && !recipients.some(mine) && copies.some(mine)
  const recipient = copied ? tr("抄送给我")
    : recipients.length > 1 ? tr('发给 {count} 人', { count: recipients.length })
    : !own && (recipients.some(mine) || (!recipients.length && !copies.length)) ? tr("发给我")
    : recipients.length ? tr('发给 {address}', { address: recipients[0] })
    : blind.length ? tr('密送 {count} 人', { count: blind.length }) : ''
  const cc = !copied && copies.length ? tr('抄送 {count} 人', { count: copies.length }) : ''
  const caption = [recipient, cc].filter(Boolean).join(' · ') || tr('未列出收件人')
  function detailsKey(e: KeyboardEvent<HTMLElement>) {
    if (!expanded || e.defaultPrevented || e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setExpanded(false)
      toggle.current?.focus({ preventScroll: true })
      // The last detail can be several screens below the sender. Return
      // to the whole header instead of leaving focus under the toolbar.
      toggle.current?.closest('.who')?.scrollIntoView({
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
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
    <>
      <div className="who" data-collapsed={collapsed} data-related={!!toggleMessage}>
        {toggleMessage && (
          <button className="thread-row-toggle" type="button" aria-expanded={!collapsed}
            aria-controls={contentId} onClick={toggleMessage}
            aria-label={tr('{action} · {sender} · {subject}', {
              action: collapsed ? tr('展开邮件') : tr('收起邮件'), sender: own ? tr('我') : name,
              subject: msg.subject || tr('（无主题）'),
            })} />
        )}
        <SenderFace name={name} email={msg.email} />
        <div className="sender-block">
          <div className="sender-name">
            <b dir="auto" title={name}>{own ? tr("我") : name}</b>
            {markCurrent && <span className="current-letter">{tr("当前邮件")}</span>}
          </div>
          <div className="recipient-line">
            {toggleMessage && <span className="thread-excerpt" dir="auto" aria-hidden={!collapsed}>{summary}</span>}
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
              inert={collapsed}
              aria-hidden={collapsed}
              aria-label={tr('{recipient} · {action}', {
                recipient: caption,
                action: expanded ? tr("收起邮件详情") : tr("查看邮件详情"),
              })}
            >
              <small>
                <span>{caption}</span>
                <ChevronDown size={12} aria-hidden />
              </small>
            </button>
          </div>
        </div>
        {!collapsed && tags.length > 0 && (
          <div className="stamps">
            {tags.map((t) => (
              <span key={t.id}>
                <i className="dot" style={{ background: t.color }} />
                {t.name}
              </span>
            ))}
          </div>
        )}
        <time dateTime={new Date(msg.date).toISOString()} title={new Date(msg.date).toLocaleString(language())}>
          {timeLabel(msg.date, true)}
        </time>
        {toggleMessage && <ChevronDown className="thread-chevron" size={15} aria-hidden />}
      </div>
      <div
        ref={details}
        id={detailsId}
        className="envelope-wrap"
        role="group"
        aria-label={tr("邮件详情")}
        aria-hidden={!expanded}
        inert={!expanded}
        onKeyDown={detailsKey}
      >
        {showFields && <MessageDetails
          sender={msg.email}
          recipients={recipients}
          copies={copies}
          blind={blind}
          replyTo={msg.replyTo}
          subject={msg.subject}
          date={msg.date}
          expanded={expanded}
        />}
      </div>
    </>
  )
}
