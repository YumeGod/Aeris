import { GlassToolbar } from '../../components/GlassToolbar'
import { t as tr } from '../../locales/i18n.ts'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { ChevronDown, CircleAlert, LayoutTemplate, Paperclip } from 'lucide-react'
import type { Timing } from '../agenda/TimePicker'
import { validTime } from '../agenda/planner'
import type { Draft, Mailbox } from '../../domain/model'
import { watchDraft } from '../../services/persistence'
import { deliveryError, deliveryGroups, type RecipientField } from '../../domain/delivery'
import { addressBook } from '../../domain/recipients'
import { Attachments } from '../attachments/Attachments'
import { ComposeHeader, type DraftProgress, type DraftRetry } from './ComposeHeader'
import { ComposeConfirmation, PaperPlane } from './ComposeConfirmation'
import { Recipients, useRecipient } from './Recipients'
import { prepareAttachments, useDraftCapacity } from './draftLimits'
import { useRichLetter } from './RichLetter'
import { useWritingFocus } from '../../glass/optics/surfaces'
import { useDeparture, useDisclosure } from '../../motion/transitions'
import './composer.css'

interface ComposerProps {
  draft: Draft
  status: DraftProgress
  linked?: boolean
  retry?: DraftRetry
  onBack: () => void
  account: Mailbox
  onChange: (next: Draft) => void
  onDiscard: () => void
  onTemplates: () => void
  onSend: (at?: number) => void | Promise<void>
  sendError?: string
  busy: boolean
}

export function Composer({
  draft,
  account,
  status,
  linked,
  retry,
  onBack,
  onChange,
  onDiscard,
  onTemplates,
  onSend,
  sendError,
  busy: pending,
}: ComposerProps) {
  const recipients = { to: useRecipient(), cc: useRecipient(), bcc: useRecipient() }
  const contacts = useMemo(
    () => addressBook(account.messages, account.email, account.contacts),
    [account.messages, account.email, account.contacts],
  )
  const known = useMemo(
    () => new Map(contacts.map((person) => [person.email.toLowerCase(), person])),
    [contacts],
  )
  const groups = useMemo(() => deliveryGroups(draft), [draft.to, draft.cc, draft.bcc])
  const copyId = useId()
  const [expanded, setExpanded] = useState(Boolean(draft.cc || draft.bcc))
  const copyCount = groups.cc.length + groups.bcc.length
  const copyFields = useDisclosure(expanded)
  const focusCopy = useRef(false)
  const subject = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  useWritingFocus(scroller)
  const errorId = useId()
  const confirmDescription = useId()
  const [error, setError] = useState<{ field: RecipientField; message: string }>()
  const errorMessage = useDeparture(error?.message, account.id)
  const [dragging, setDragging] = useState(false)
  const [fileNotice, setFileNotice] = useState('')
  const [timing, setTiming] = useState<Timing>()
  const [confirm, setConfirm] = useState<'discard' | 'send' | null>(null)
  const dragDepth = useRef(0)
  const discard = confirm === 'discard'
  const inFlight = useRef(false)
  const [sending, setSending] = useState(false)
  const [submissionError, setSubmissionError] = useState('')
  const busy = pending || sending
  const letter = useRichLetter(draft, busy, account.prefs.signature, edit, files => addFiles(files, false, true))
  const { body } = letter
  const { warning, outOfSpace } = useDraftCapacity(account, draft, letter.plainFallback)
  const feedback = useMemo(() => {
    const text = !sending && (sendError || submissionError || warning)
    return text ? { text, warning: !outOfSpace && text === warning } : undefined
  }, [sending, sendError, submissionError, warning, outOfSpace])
  const visibleFeedback = useDeparture(feedback, account.id)

  useLayoutEffect(() => watchDraft(account.id, draft.id), [account.id, draft.id])

  useLayoutEffect(() => {
    if (error) setError(deliveryError(draft))
  }, [draft.to, draft.cc, draft.bcc])

  useLayoutEffect(() => {
    // Leave the software keyboard closed on small screens until the user taps a field.
    if (matchMedia('(pointer: coarse)').matches) return
    const invalid = deliveryError(draft)
    const field = invalid ? recipients[invalid.field].input : !subject.current?.value ? subject : body
    // When resuming a long draft, keep the recipients visible. Some engines
    // reveal the entire contenteditable even with preventScroll on focus.
    const area = scroller.current
    const review = field === body && draft.body && area && area.scrollHeight > area.clientHeight
    const target = review ? area : field.current
    target?.focus({ preventScroll: true })
  }, [])

  useLayoutEffect(() => {
    if (expanded && focusCopy.current) recipients.cc.input.current?.focus({ preventScroll: true })
    focusCopy.current = false
  }, [expanded])

  useEffect(() => {
    function resetDrag() {
      dragDepth.current = 0
      setDragging(false)
    }
    // A drag can end outside the editor or the browser window.
    window.addEventListener('dragend', resetDrag)
    window.addEventListener('drop', resetDrag)
    window.addEventListener('blur', resetDrag)
    return () => {
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('drop', resetDrag)
      window.removeEventListener('blur', resetDrag)
    }
  }, [])

  function edit(changes: Partial<Draft>) {
    if (busy || inFlight.current) return
    if (submissionError) setSubmissionError('')
    onChange({ ...draft, ...changes, date: Date.now() })
  }

  function addressRow(field: RecipientField, children?: ReactNode) {
    return (
      <Recipients
        {...recipients[field]}
        field={field}
        ownerId={account.id}
        value={draft[field] ?? ''}
        contacts={contacts}
        known={known}
        groups={groups}
        busy={busy}
        error={error?.field === field ? errorId : undefined}
        onInvalid={(message) => setError({ field, message })}
        onChange={(value) => edit({ [field]: value })}
      >
        {children}
      </Recipients>
    )
  }

  function addFiles(files: FileList, reveal = true, inline = false) {
    if (!files.length || busy) return
    const batch = prepareAttachments(account, draft, files, inline)
    if ('error' in batch) {
      setSubmissionError(batch.error)
      return
    }
    const next = batch.files
    if (inline) letter.insertImage(next)
    else edit({ files: next })
    setFileNotice(tr('已添加 {count} 个附件，共 {total} 个。', { count: files.length, total: next.length }))
    if (!reveal) return
    requestAnimationFrame(() => {
      const area = scroller.current
      area?.scrollTo({
        top: area.scrollHeight,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
    })
  }

  function removeFile(index: number) {
    const next = draft.files.filter((_, i) => i !== index)
    setFileNotice(tr('已移除 {name}，还剩 {count} 个附件。', { name: draft.files[index].name, count: next.length }))
    letter.save(next)
  }

  async function send() {
    if (busy || inFlight.current) return
    inFlight.current = true
    setSending(true)
    setSubmissionError('')
    try {
      if (timing && !validTime(timing.at)) throw new Error(tr("请重新选择发送时间。"))
      await onSend(timing?.at)
    } catch {
      setSubmissionError(tr("未能确认发送结果。草稿已保留，请查看「已发送」后再试。"))
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  function submit() {
    if (busy || confirm || inFlight.current) return
    const reason = deliveryError(draft)
    if (reason) {
      if (reason.field !== 'to') setExpanded(true)
      setError(reason)
      recipients[reason.field].focusInvalid.current?.(reason.start, reason.end)
      return
    }
    setError(undefined)
    setTiming(undefined)
    setConfirm('send')
  }

  function cancel() {
    setConfirm(null)
    if (!discard && !draft.subject.trim()) requestAnimationFrame(() => subject.current?.focus())
  }

  function acceptsFiles(e: DragEvent) {
    return e.dataTransfer.types.includes('Files')
  }

  return (
    <form
      noValidate
      className="am-compose"
      aria-label={tr("写信")}
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      onKeyDown={(e) => {
        if (
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          e.nativeEvent.keyCode === 229 ||
          e.key !== 'Enter'
        )
          return
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault()
          if (!e.repeat) submit()
        } else {
          const fields = expanded ? [recipients.to, recipients.cc, recipients.bcc] : [recipients.to]
          const order = [...fields.map(({ input }) => input), subject, body]
          const index = order.findIndex((field) => field.current === e.target)
          if (index < 0 || index === order.length - 1) return
          e.preventDefault()
          order[index + 1].current?.focus()
        }
      }}
      onDragEnter={(e) => {
        if (!acceptsFiles(e)) return
        e.preventDefault()
        dragDepth.current++
        if (!busy) setDragging(true)
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragging(false)
      }}
      onDragOver={(e) => {
        if (!acceptsFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = busy ? 'none' : 'copy'
      }}
      onDrop={(e) => {
        if (!acceptsFiles(e)) return
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        addFiles(e.dataTransfer.files)
      }}
      onPaste={(e) => {
        if (!e.clipboardData.files.length) return
        e.preventDefault()
        // Keep the insertion point visible when pasting into the middle of a
        // long letter. The attachment count still updates next to the picker.
        const area = scroller.current
        const atEnd = e.target === body.current
        addFiles(
          e.clipboardData.files,
          atEnd && !!area && area.scrollHeight - area.clientHeight - area.scrollTop < 24,
        )
      }}
    >
      <ComposeHeader
        title={{ new: tr("写邮件"), forward: tr("转发"), reply: tr("回复"), replyAll: tr("全部回复") }[draft.mode]}
        account={account}
        onBack={onBack}
        busy={busy}
        retry={retry}
        status={sending ? 'sending' :
          status === 'saved' && draft.id.startsWith('copy-') ? 'copy' : status}
        onDiscard={() => setConfirm('discard')}
      />
      <div className="am-error" data-open={Boolean(feedback)} aria-hidden={!feedback}>
        <div>
          {visibleFeedback && (
            <div
              role={visibleFeedback.warning ? 'status' : 'alert'}
              className="am-send-error"
              style={visibleFeedback.warning ? { color: 'var(--sub)' } : undefined}
            >
              <CircleAlert size={16} aria-hidden />
              <span>{visibleFeedback.text}</span>
            </div>
          )}
        </div>
      </div>
      <div className="am-scroll" ref={scroller} role="group" aria-label={tr("邮件内容")} tabIndex={-1}>
        <div className="am-editor">
          <div className="am-reflection" aria-hidden="true" />
          {addressRow('to',
            <button
              className="am-choose am-copy-toggle"
              type="button"
              disabled={busy}
              aria-label={tr("抄送和密送") + (copyCount ? tr("，共") + " " + copyCount + " " + tr("人") : '')}
              aria-expanded={expanded}
              aria-controls={copyId}
              onClick={() => {
                focusCopy.current = !expanded
                setExpanded(!expanded)
              }}
            >
              <span>{tr("抄送")}<span className="am-copy-dot" aria-hidden>·</span>{tr("密送")}</span>
              <span className="am-copy-count" data-show={!expanded && copyCount > 0} aria-hidden>
                <span>{copyCount}</span>
              </span>
              <ChevronDown aria-hidden />
            </button>,
          )}
          <div
            className="am-copy-fields"
            ref={copyFields}
            id={copyId}
            inert={!expanded}
            aria-hidden={!expanded}
            onTransitionEnd={(e) => {
              if (e.target !== e.currentTarget || e.propertyName !== 'grid-template-rows' || !expanded) return
              const active = document.activeElement
              if (active && e.currentTarget.contains(active)) active.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
            }}
          >
            <div>
              {addressRow('cc')}
              {addressRow('bcc')}
            </div>
          </div>
          <div className="am-error" data-open={Boolean(error)}>
            <div>
              <span id={errorId} role="alert" aria-hidden={!error}>
                {errorMessage && <CircleAlert aria-hidden />}
                {errorMessage}
              </span>
            </div>
          </div>
          <label className="am-subject am-field">
            <span className="am-title-size" aria-hidden dir="auto">{draft.subject || tr("邮件主题")}</span>
            <textarea
              aria-label={tr("主题")}
              aria-multiline="false"
              dir="auto"
              rows={1}
              ref={subject}
              value={draft.subject}
              name="subject"
              enterKeyHint="next"
              placeholder={tr("邮件主题")}
              readOnly={busy}
              onChange={(e) => edit({ subject: e.target.value.replace(/[\r\n]+/g, ' ') })}
            />
          </label>
          <div
            className="am-letter"
            style={{ fontSize: `max(var(--am-min-size, 0px), ${account.prefs.fontSize}px)` }}
          >
            {letter.editor}
          </div>
        </div>
        <Attachments files={draft.files} disabled={busy} onRemove={removeFile} />
      </div>

      <footer className="am-actions">
        <input
          type="file"
          ref={picker}
          multiple
          hidden
          disabled={busy}
          aria-label={tr("选择附件")}
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <GlassToolbar kind="composer" role="group" aria-label={tr("写信工具")}>
          <button
            type="button"
            className="ico am-attach liquid-control"
            aria-label={tr("添加附件")}
            data-tip={tr("添加附件")}
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            <Paperclip aria-hidden />
            {draft.files.length > 0 && (
              <small key={draft.files.length} aria-hidden>
                {draft.files.length}
              </small>
            )}
          </button>
          {letter.insertTools}
          <button type="button" className="ico liquid-control" aria-label={tr("邮件模板")} data-tip={tr("邮件模板")}
            aria-haspopup="dialog" disabled={busy} onClick={onTemplates}>
            <LayoutTemplate aria-hidden />
          </button>
          <span className="am-tool-divider" aria-hidden />
          {letter.toggle}
        </GlassToolbar>
        {letter.toolbar}
        <span role="status" className="am-sr">
          {fileNotice}
        </span>
        <button
          type="submit"
          className="primary am-send"
          aria-keyshortcuts="Meta+Enter Control+Enter"
          aria-haspopup="dialog"
          data-tip={tr("核对后发送")}
          data-sending={sending}
          disabled={busy}
        >
          <PaperPlane />
          <span>{sending ? tr("发送中…") : tr("发送")}</span>
        </button>
      </footer>
      <div className="am-drop" aria-hidden={!dragging}>
        <Paperclip aria-hidden="true" />
        {tr("松开以添加附件")}
      </div>
      {confirm && (
        <ComposeConfirmation
          draft={draft}
          account={account}
          discard={discard}
          linked={linked}
          busy={busy}
          descriptionId={confirmDescription}
          timing={timing}
          onTimingChange={setTiming}
          onCancel={cancel}
          onConfirm={() => {
            setConfirm(null)
            if (discard) {
              setSending(false)
              onDiscard()
            } else send()
          }}
        />
      )}
    </form>
  )
}
