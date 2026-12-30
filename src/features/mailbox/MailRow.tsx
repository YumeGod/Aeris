import { t as tr, language } from '../../locales/i18n.ts'
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArchiveRestore, Inbox, ChevronDown, Download, Eye, FileWarning, Info, LoaderCircle, Mail, MailOpen, MessagesSquare, Paperclip, SquarePen, Star, Trash2, Undo2, X } from 'lucide-react'
import { Attachments, MailDialog, Preview } from '../attachments/Attachments'
import { attachmentKind } from '../attachments/attachmentPreview'
import { Icon, SenderFace } from '../../components/Controls'
import { dismissDialog } from '../../components/dialog'
import { timeLabel } from '../../domain/mail'
import type { Draft, Folder, Message, Tag, View } from '../../domain/model'
import './remoteMail.css'
import './mailRow.css'

// Previewing a file must not mark the message as read or change the list.
function QuickFiles({
  files,
  subject,
  fetchFiles,
}: {
  files: File[]
  subject: string
  fetchFiles?: () => Promise<boolean>
}) {
  const [phase, setPhase] = useState<'idle' | 'fetching' | 'open'>('idle')
  const request = useRef(0)
  const single = files.length === 1
  const downloadOnly = single && attachmentKind(files[0]) === 'file'
  const label = !files.length
    ? tr("预览附件")
    : single
      ? (downloadOnly ? tr('仅下载') : tr("预览")) + " " + files[0].name
      : tr("查看") + " " + files.length + " " + tr("个附件")
  // The fetch and React's commit of the downloaded files can complete in either order.
  const show = phase === 'open' && files.length > 0
  const waiting = phase !== 'idle' && !show
  function close() {
    request.current++
    setPhase('idle')
  }
  async function preview(button: HTMLButtonElement) {
    button.focus({ preventScroll: true })
    if (waiting) return close()
    if (files.length) return setPhase('open')
    if (!fetchFiles) return
    const attempt = ++request.current
    setPhase('fetching')
    const available = await fetchFiles().catch(() => false)
    if (attempt !== request.current || !button.isConnected) return
    if (!available || document.activeElement !== button || !document.hasFocus()) return close()
    // Scrolling can move a still-focused button outside the visible list.
    const list = button.closest('.list')?.getBoundingClientRect()
    const rect = button.getBoundingClientRect()
    if (!rect.width || (list && (rect.bottom <= list.top || rect.top >= list.bottom))) return close()
    setPhase('open')
  }
  return (
    <>
      <button
        className="row-file"
        type="button"
        aria-label={waiting ? tr("取消附件预览") : label}
        aria-busy={waiting}
        aria-haspopup="dialog"
        data-tip={waiting ? tr("正在加载附件，点击取消预览") : label}
        onClick={(e) => preview(e.currentTarget)}
        onBlur={waiting ? close : undefined}
        onKeyDown={(e) => {
          if (!waiting || e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          close()
        }}
      >
        <Paperclip aria-hidden />
        {waiting ? <LoaderCircle aria-hidden /> : downloadOnly ? <Download aria-hidden /> : <Eye aria-hidden />}
      </button>
      {show &&
        (single ? (
          <Preview file={files[0]} close={close} />
        ) : (
          <MailDialog title={label} close={close} small>
            <div className="file-picker">
              <header>
                <h2>{subject}</h2>
                <Icon
                  icon={X}
                  label={tr("关闭附件列表")}
                  onClick={(e) => dismissDialog(e.currentTarget.closest('dialog'), close)}
                />
              </header>
              <Attachments files={files} />
            </div>
          </MailDialog>
        ))}
    </>
  )
}

function highlighted(text: string, query: string) {
  if (!query.trim()) return text
  const terms = query.trim().toLowerCase().split(/\s+/)
  const lower = text.toLowerCase()
  const runs = []
  let start = 0
  for (let i = 0; i < lower.length; i++) {
    const word = terms.find((t) => lower.startsWith(t, i))
    if (!word) continue
    const end = i + word.length
    runs.push(
      <Fragment key={i}>
        {text.slice(start, i)}
        <mark>{text.slice(i, end)}</mark>
      </Fragment>,
    )
    start = end
    i = end - 1
  }
  return runs.length ? [...runs, text.slice(start)] : text
}

interface RowCommands {
  onOpen: (item: Message | Draft) => void
  onFetchFiles: (item: Message) => Promise<boolean>
  onToggle: (message: Message, key: 'starred' | 'unread') => void
  onMove: (message: Message, to: Folder) => void
  onRemove: (item: Message | Draft) => void
}

// Rows need current commands even when only the reader or draft has changed.
// Share a single set of handlers instead of invalidating every row per key.
export function useRowCommands(commands: RowCommands) {
  const latest = useRef(commands)
  useLayoutEffect(() => { latest.current = commands })
  return useMemo<RowCommands>(() => ({
    onOpen: item => latest.current.onOpen(item),
    onFetchFiles: item => latest.current.onFetchFiles(item),
    onToggle: (item, key) => latest.current.onToggle(item, key),
    onMove: (item, to) => latest.current.onMove(item, to),
    onRemove: item => latest.current.onRemove(item),
  }), [])
}

interface Props {
  // Locale invalidates the memoized row even when the message itself is unchanged.
  locale: string
  item: Draft | Message
  threadCount?: number
  view: View
  tag?: Tag
  email: string
  current: boolean
  query: string
  index: number
  suggested: boolean
  today: string
  commands: RowCommands
  readOnlyDraft?: boolean
  readingDraft?: boolean
  batchSelected?: boolean
  onBatchSelect?: (id: string, range: boolean) => void
}
export const MailRow = memo(function MailRow({
  item,
  threadCount = 1,
  view,
  tag,
  email,
  current,
  query,
  index,
  suggested,
  commands,
  readOnlyDraft,
  readingDraft,
  batchSelected,
  onBatchSelect,
}: Props) {
  const { onFetchFiles, onToggle, onMove, onRemove } = commands
  const onOpen = () => commands.onOpen(item)
  const [actionsOpen, setActionsOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const actions = useRef<HTMLSpanElement>(null)
  // On touch screens, the time opens the same actions available on hover.
  // Only the expanded row listens for dismissal, never the whole mailbox.
  useEffect(() => {
    if (!actionsOpen) return
    if (batchSelected !== undefined) return setActionsOpen(false)
    const events = new AbortController()
    const options = { signal: events.signal, capture: true }
    const close = () => setActionsOpen(false)
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!actions.current?.contains(target) && !trigger.current?.contains(target)) close()
    }
    document.addEventListener('pointerdown', outside, options)
    document.addEventListener('focusin', outside, options)
    document.addEventListener('scroll', close, options)
    window.addEventListener('resize', close, options)
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
      trigger.current?.focus({ preventScroll: true })
    }, options)
    return () => events.abort()
  }, [actionsOpen, batchSelected])
  const draft = 'mode' in item
  const choosing = batchSelected !== undefined && !draft
  const outgoing = draft || item.email.toLowerCase() === email.toLowerCase()
  const recipients = item.to || item.cc || item.bcc || ''
  const name = outgoing ? recipients || tr("未填写收件人") : item.from || item.email || tr("未知发件人")
  const address = outgoing ? recipients.split(/[,，;；]/, 1)[0] : item.email
  const unread = !draft && item.unread
  const starred = !draft && item.starred
  const junk = !draft && item.folder === 'junk'
  const trash = !draft && item.folder === 'trash'
  // Search can surface messages from other folders. An archived favourite
  // still offers Unstar in the starred list, and Restore in the archive.
  const archive = !draft && item.folder === 'archive' &&
    (view === 'archive' || (!!query.trim() && view !== 'starred'))
  const title = item.subject || tr("（无主题）")
  const threadLabel = threadCount > 1 ? tr('会话中有 {count} 封邮件', { count: threadCount }) : ''
  const date = new Date(item.date)
  const dateTitle = date.toLocaleString(language())
  const stamp = timeLabel(item.date)
  // Prior-year dates can run into the shortcut chevron on touch devices.
  // The complete date remains available on hover and to screen readers.
  const compactDate = stamp.includes(String(date.getFullYear()))
    ? date.toLocaleDateString(language(), { year: '2-digit', month: 'numeric', day: 'numeric' }) : ''
  const hasFiles = item.files.length > 0 || item.hasFiles
  const fetchFiles =
    !draft && item.loaded === false && item.hasFiles ? () => onFetchFiles(item) : undefined
  const teaserAddress = address && name !== address ? address : ''
  let teaser = readingDraft ? tr("正在读取草稿…") : draft && item.envelopeOnly
    ? readOnlyDraft ? tr("原邮箱只读 · 编辑副本") : tr("来自原邮箱 · 点击续写")
    : item.body.slice(0, 130) || item.files[0]?.name || teaserAddress || '　'
  if (query.trim()) {
    const word = query.trim().toLowerCase().split(/\s+/)[0]
    const file = item.files.find((f) => f.name.toLowerCase().includes(word))
    const at = item.body.toLowerCase().indexOf(word)
    if (file) teaser = file.name
    else if (at > 12) teaser = '…' + item.body.slice(at - 12, at + 104)
    else if (!draft && item.email.toLowerCase().includes(word)) teaser = item.email
  }
  return (
    <div
      className={'row' + (unread ? ' unread' : '')}
      data-record={item.id}
      data-actions-open={actionsOpen || undefined}
      data-batch-checked={batchSelected}
      data-starred={starred || undefined}
      data-suggested={suggested}
      aria-current={current}
    >
      <button className="open-message" id={'result-' + index} aria-current={current} aria-pressed={batchSelected}
        onClick={e => {
          if (!draft && onBatchSelect && (choosing || e.ctrlKey || e.metaKey || e.shiftKey))
            onBatchSelect(item.id, e.shiftKey)
          else onOpen()
        }}>
        {!draft && <Star className="row-star" size={14} aria-hidden />}
        <SenderFace name={name} email={address} />
        <span className="copy">
          <span className="from">
            <strong title={name}>
              <span className="row-sender" dir="auto">{highlighted(name, query)}</span>
              {threadLabel && (
                <span className="row-conversation" role="img" aria-label={threadLabel} title={threadLabel}>
                  <MessagesSquare aria-hidden />{threadCount > 99 ? '99+' : threadCount}
                </span>
              )}
            </strong>
            {unread && <span className="sr-mail">{tr("未读")}</span>}
            {starred && <span className="sr-mail">{tr("星标")}</span>}
            {hasFiles && <span className="sr-mail">{tr("有附件")}</span>}
            <time title={dateTitle} aria-label={compactDate ? dateTitle : undefined}>
              {compactDate ? <>
                <span className="row-date-long">{stamp}</span>
                <span className="row-date-short">{compactDate}</span>
              </> : stamp}
            </time>
          </span>
          <span className="subject" title={title}>
            {draft && (item.id.startsWith('copy-') || item.imap?.state === 'conflict') && <span className="draft-copy">{tr("冲突副本")}</span>}
            {highlighted(title, query)}
          </span>
          <span className="tease">{highlighted(teaser, query)}</span>
        </span>
        {tag && (
          <span className="row-tag">
            <i className="dot" style={{ background: tag.color }} />
            {tag.name}
          </span>
        )}
      </button>
      {choosing ? (
        hasFiles && <span className="row-file row-file-pending" aria-hidden><Paperclip /></span>
      ) : !draft && hasFiles && item.partial ? (
        <button type="button" className="row-file" aria-label={tr("附件仅可在原邮箱下载，查看说明")}
          data-tip={tr("附件仅可在原邮箱下载")} onClick={() => void onFetchFiles(item)}>
          <FileWarning aria-hidden />
          <Info aria-hidden />
        </button>
      ) : item.files.length > 0 || fetchFiles ? (
        <QuickFiles key={email + ':' + item.id} files={item.files} subject={title} fetchFiles={fetchFiles} />
      ) : hasFiles ? (
        <span className="row-file row-file-pending" aria-hidden>
          <Paperclip />
        </span>
      ) : null}
      <button
        ref={trigger}
        hidden={choosing}
        type="button"
        className="row-action-toggle"
        aria-label={tr('{title}快捷操作', { title })}
        aria-controls={'row-actions-' + index}
        aria-expanded={actionsOpen}
        onClick={() => setActionsOpen(!actionsOpen)}
      >
        <ChevronDown aria-hidden />
      </button>
      <span
        ref={actions}
        hidden={choosing}
        id={'row-actions-' + index}
        className="row-actions"
        role="group"
        aria-label={tr('{title}快捷操作', { title })}
        onClick={e => {
          if (!actionsOpen) return
          if (e.detail === 0 && e.currentTarget.contains(document.activeElement))
            trigger.current?.focus({ preventScroll: true })
          setActionsOpen(false)
        }}
      >
        {draft || trash ? <>
          {draft
            ? <Icon icon={SquarePen} label={tr("编辑草稿")} onClick={onOpen} />
            : <Icon icon={Undo2} label={tr("恢复邮件")} onClick={() => onMove(item, item.previousFolder ?? 'inbox')} />}
          {!readOnlyDraft && <Icon
            icon={Trash2}
            className="trash-action delete-forever"
            label={draft ? tr("丢弃草稿") : tr("永久删除")}
            aria-haspopup="dialog"
            onClick={() => onRemove(item)}
          />}
        </> : archive || junk ? <>
          {junk ? <Icon icon={Inbox} label={tr("不是垃圾邮件")} onClick={() => onMove(item, item.previousFolder ?? 'inbox')} />
            : <Icon icon={ArchiveRestore} label={tr("取消归档")} onClick={() => onMove(item, 'inbox')} />}
          <Icon icon={Trash2} className="trash-action" label={tr("移至回收站")} onClick={() => onMove(item, 'trash')} />
        </> : <>
          <Icon
            icon={Star}
            className={starred ? 'golden' : ''}
            label={starred ? tr("取消此邮件星标") : tr("星标此邮件")}
            aria-pressed={starred}
            onClick={() => onToggle(item, 'starred')}
          />
          <Icon
            icon={unread ? MailOpen : Mail}
            label={unread ? tr("将此邮件标为已读") : tr("将此邮件标为未读")}
            onClick={() => onToggle(item, 'unread')}
          />
        </>}
      </span>
    </div>
  )
})
