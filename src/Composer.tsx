import { preview } from './preview'
import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type RefObject,
} from 'react'
import { CircleAlert, CornerDownLeft, Paperclip, Send, Trash2, UserRoundPlus, X } from 'lucide-react'
import type { Draft, Mailbox } from './model'
import {
  type RecipientEntry,
  addressBook,
  beginEntry,
  changeEntry,
  entryValue,
  emailAddress,
  recipientError,
  suggestions,
} from './recipients'
import { Attachments, MailDialog } from './Attachments'
import { SenderFace } from './Controls'
import { ComposeHeader, DraftStatus } from './ComposeHeader'
import { dismissDialog } from './dialog'
import { moveMarker, useWritingFocus } from './surfaces'
import { useDeparture } from './transitions'
import './composer.css'

interface ComposerProps {
  draft: Draft
  status: string
  onBack: () => void
  account: Mailbox
  onChange: (next: Draft) => void
  onDiscard: () => void
  onSend: () => void | Promise<void>
  sendError?: string
  busy: boolean
}

interface RecipientProps {
  input: RefObject<HTMLInputElement | null>
  focusInvalid: RefObject<(() => void) | null>
  account: Mailbox
  value: string
  busy: boolean
  error?: string
  onChange: (to: string) => void
  onInvalid: (message: string) => void
}

function Recipients({
  input,
  focusInvalid,
  account,
  value,
  busy,
  error,
  onChange,
  onInvalid,
}: RecipientProps) {
  const id = useId()
  const menu = useRef<HTMLUListElement>(null)
  const composing = useRef(false)
  const original = useRef<string | null>(null)
  const restore = useRef<'select' | 'focus' | null>(null)
  const [entry, setEntry] = useState(() => beginEntry(value))
  const [mode, setMode] = useState<'closed' | 'query' | 'recent'>('closed')
  const [active, setActive] = useState<{ index: number; byKey: boolean } | null>(null)
  const contacts = useMemo(
    () => addressBook(account.messages, account.email),
    [account.messages, account.email],
  )
  const known = useMemo(
    () => new Map(contacts.map((person) => [person.email.toLowerCase(), person])),
    [contacts],
  )
  const query = entry.text.trim().toLowerCase()
  const used = useMemo(
    () => new Set(entry.addresses.map((address) => address.toLowerCase())),
    [entry.addresses],
  )
  const available = contacts.some((person) => !used.has(person.email.toLowerCase()))
  const matches = useMemo(
    () =>
      suggestions(
        contacts,
        { query: mode === 'recent' ? '' : query, used },
        mode === 'recent' ? contacts.length : 6,
      ),
    [contacts, used, query, mode],
  )
  const show = mode === 'recent' || (mode === 'query' && !!query)
  const open = show && !busy && matches.length > 0
  const complete = emailAddress.test(query)
  // Enter accepts the first suggestion even before the user navigates the list.
  const current = Math.min(active?.index ?? (complete && mode !== 'recent' ? -1 : 0), matches.length - 1)
  // Keep the highlight with its actual suggestion while the list fades.
  // Committing a recipient resets both the query and the live selection.
  const menuState = useMemo(
    () => open ? { matches, current, byKey: active?.byKey } : undefined,
    [open, matches, current, active?.byKey],
  )
  const visible = useDeparture(menuState, account.id)
  const close = () => setMode('closed')

  function apply(next: RecipientEntry, focus?: 'select' | 'focus') {
    if (busy) return
    restore.current = focus ?? null
    setEntry(next)
    setActive(null)
    const to = entryValue(next)
    if (value !== to) onChange(to)
  }

  function type(text: string) {
    const next = composing.current ? { ...entry, text } : changeEntry(entry, text)
    if (!composing.current && next.addresses.length !== entry.addresses.length) original.current = null
    apply(next)
    setMode(!composing.current && input.current === document.activeElement ? 'query' : 'closed')
  }

  function commit(text: string, focus = true) {
    original.current = null
    close()
    apply(changeEntry(entry, text, true), focus ? 'focus' : undefined)
  }

  function editAddress(address: string) {
    const all = changeEntry(entry, entry.text, true)
    const index = all.addresses.indexOf(address)
    close()
    if (index >= 0) {
      original.current = address
      apply(beginEntry(entryValue(all), index), 'select')
    }
  }

  function removeAddress(index: number) {
    const addresses = entry.addresses.filter((_, i) => i !== index)
    close()
    apply({ ...entry, addresses, index: index < entry.index ? entry.index - 1 : entry.index }, 'focus')
  }

  function choose() {
    if (open) {
      close()
      input.current?.focus()
      return
    }
    if (complete) commit(entry.text)
    input.current?.focus({ preventScroll: true })
    setMode('recent')
    setActive(null)
  }

  useImperativeHandle(
    focusInvalid,
    () => () => {
      close()
      original.current = null
      restore.current = 'select'
      setEntry(beginEntry(value))
    },
    [value],
  )

  useLayoutEffect(() => {
    if (!restore.current || !input.current) return
    const field = input.current
    field.focus({ preventScroll: true })
    if (restore.current === 'select') field.select()
    field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    restore.current = null
  }, [input, entry])

  // Keep suggestions within the visible editing area as the soft keyboard opens.
  useLayoutEffect(() => {
    const list = menu.current
    const area = list?.closest<HTMLElement>('.am-scroll')
    if (!open || !list || !area) return
    const fit = () => {
      const field = list.parentElement!
      const top = field.getBoundingClientRect().bottom - area.getBoundingClientRect().top + 5
      const room = area.clientHeight - top - 5
      list.style.maxHeight = Math.min(260, Math.max(60, room)) + 'px'
      if (room < 60) area.scrollTop += 60 - room
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(area)
    observer.observe(list.parentElement!)
    return () => observer.disconnect()
  }, [open])

  useLayoutEffect(() => {
    const list = menu.current
    const item = list?.querySelectorAll<HTMLElement>('[role=option]')[current]
    if (!open || !list || !item) return
    moveMarker(list, item)
    // Hovering a partly visible row should not pull it out from under the pointer.
    if (active && !active.byKey) return
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight
  }, [open, current, matches, active])

  return (
    <div
      className="am-recipient am-field"
      data-invalid={Boolean(error)}
      onClick={(e) => {
        if (e.target === e.currentTarget) input.current?.focus()
      }}
    >
      <label className="am-address-label" htmlFor={id + '-to'}>
        收件人
      </label>
      <div
        className="am-addresses"
        onClick={(e) => {
          if (e.target === e.currentTarget) input.current?.focus()
        }}
      >
        {entry.addresses.map((address, i) => {
          const person = known.get(address.toLowerCase())
          const invalid = !emailAddress.test(address)
          return (
            <span
              className="am-token liquid-control"
              key={address}
              data-invalid={invalid}
              style={{ order: i * 2 + 1 }}
            >
              <button
                type="button"
                className="am-token-name"
                title={address}
                disabled={busy}
                aria-label={'编辑收件人 ' + (person?.name ?? '') + ' ' + address}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => editAddress(address)}
              >
                {person?.name && <SenderFace name={person.name} email={person.email} />}
                <span>{person?.name || address}</span>
              </button>
              <button
                type="button"
                title="移除收件人"
                aria-label={'移除收件人 ' + address}
                disabled={busy}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => removeAddress(i)}
              >
                <X aria-hidden />
              </button>
            </span>
          )
        })}
        <input
          ref={input}
          id={id + '-to'}
          data-filled={!!entry.text}
          style={{ order: entry.index * 2 }}
          value={entry.text}
          name="to"
          aria-label="收件人"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-activedescendant={open && current >= 0 ? id + '-' + current : undefined}
          aria-invalid={Boolean(error)}
          aria-describedby={error ?? id + '-help'}
          enterKeyHint="next"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="off"
          placeholder={entry.addresses.length ? '' : '姓名或邮箱地址'}
          required={!entry.addresses.length}
          readOnly={busy}
          onBlur={() => {
            composing.current = false
            close()
            if (complete) commit(entry.text, false)
          }}
          onCompositionStart={() => {
            composing.current = true
            close()
          }}
          onCompositionEnd={(e) => {
            composing.current = false
            type(e.currentTarget.value)
          }}
          onChange={(e) => type(e.currentTarget.value)}
          onPaste={(e) => {
            if (e.clipboardData.files.length) return
            const text = e.clipboardData.getData('text/plain')
            if (!/[\r\n]/.test(text)) return
            e.preventDefault()
            const el = e.currentTarget
            const addresses = text.trim().replace(/[\r\n]+/g, ', ')
            type(
              el.value.slice(0, el.selectionStart ?? 0) +
                addresses +
                el.value.slice(el.selectionEnd ?? el.value.length),
            )
          }}
          onKeyDown={(e) => {
            if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
              e.stopPropagation()
              return
            }
            if (e.metaKey || e.ctrlKey || e.altKey) {
              if (e.key === 'Enter') close()
              return
            }
            if (e.key === 'Escape' && open) close()
            else if (e.key === 'Escape' && original.current) commit(original.current)
            else if (e.key === 'Enter' && open && current >= 0) commit(matches[current].email)
            else if (e.key === 'Enter' && query) {
              if (complete) commit(entry.text)
              else {
                onInvalid('请填写完整的邮箱地址，或选择一位联系人。')
                e.currentTarget.select()
              }
            } else if (e.key === 'Backspace' && !entry.text && entry.index > 0)
              editAddress(entry.addresses[entry.index - 1])
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              if (!matches.length) return
              const down = e.key === 'ArrowDown'
              const index = !open || current < 0
                ? (down ? 0 : contacts.length - 1)
                : (current + (down ? 1 : -1) + matches.length) % matches.length
              if (!open) setMode(query ? 'query' : 'recent')
              setActive({ index, byKey: true })
            } else return
            e.preventDefault()
            e.stopPropagation()
          }}
        />
      </div>
      <button
        type="button"
        className="am-choose"
        aria-label="选择联系人"
        title="选择联系人"
        aria-expanded={open}
        aria-haspopup="listbox"
        onPointerDown={(e) => e.preventDefault()}
        onClick={choose}
        disabled={busy || !available}
      >
        <UserRoundPlus aria-hidden />
      </button>
      <span className="am-sr" id={id + '-help'}>
        按回车或逗号确认收件人。按方向键选择联系人，退格编辑上一位，Esc 取消修改。
      </span>
      {visible && (
        <ul
          ref={menu}
          id={id}
          className="am-contacts liquid-surface"
          role="listbox"
          aria-label="联系人建议"
          data-navigating={visible.byKey || undefined}
          inert={!open}
          aria-hidden={!open}
          onPointerDown={(e) => e.preventDefault()}
        >
          {visible.matches.map((person, i) => (
            <li
              key={person.email}
              id={id + '-' + i}
              role="option"
              aria-selected={i === visible.current}
              onPointerMove={(e) => {
                if (e.pointerType === 'mouse' && (i !== current || active?.byKey))
                  setActive({ index: i, byKey: false })
              }}
              onClick={() => commit(person.email)}
            >
              <SenderFace name={person.name || person.email} email={person.email} />
              <div>
                <strong>{person.name || person.email}</strong>
                {person.name && <small>{person.email}</small>}
              </div>
              <CornerDownLeft aria-hidden="true" />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function DeliverySummary({ draft, sender }: { draft: Draft; sender: string }) {
  const addresses = draft.to
    .split(/[,，;；]/)
    .map((address) => address.trim())
    .filter(Boolean)
  return (
    <dl className="am-delivery-summary">
      <div>
        <dt>发件人</dt>
        <dd dir="ltr">{sender}</dd>
      </div>
      <div>
        <dt>收件人</dt>
        <dd>
          {addresses.map((address, i) => (
            <bdi key={i} dir="ltr">
              {address}
            </bdi>
          ))}
        </dd>
      </div>
      <div>
        <dt>主题</dt>
        <dd dir="auto">{draft.subject.trim() || '（无主题）'}</dd>
      </div>
      {draft.files.length > 0 && (
        <div>
          <dt>附件</dt>
          <dd>{draft.files.length} 个</dd>
        </div>
      )}
    </dl>
  )
}

export function Composer({
  draft,
  account,
  status,
  onBack,
  onChange,
  onDiscard,
  onSend,
  sendError,
  busy: pending,
}: ComposerProps) {
  const recipient = useRef<HTMLInputElement>(null)
  const focusInvalid = useRef<(() => void) | null>(null)
  const subject = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  useWritingFocus(scroller)
  const errorId = useId()
  const confirmDescription = useId()
  const [error, setError] = useState('')
  const errorMessage = useDeparture(error || undefined, account.id)
  const [dragging, setDragging] = useState(false)
  const [fileNotice, setFileNotice] = useState('')
  const [confirm, setConfirm] = useState<'discard' | 'send' | null>(null)
  const dragDepth = useRef(0)
  const discard = confirm === 'discard'
  const inFlight = useRef(false)
  const [sending, setSending] = useState(false)
  const [submissionError, setSubmissionError] = useState('')
  const busy = pending || sending
  const failure = !sending && (sendError || submissionError)
  const failureMessage = useDeparture(failure || undefined, account.id)

  useLayoutEffect(() => {
    // Leave the software keyboard closed on small screens until the user taps a field.
    if (matchMedia('(pointer: coarse)').matches) return
    const field = recipientError(draft.to) ? recipient : !subject.current?.value ? subject : body
    field.current?.focus({ preventScroll: true })
  }, [])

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

  function addFiles(files: FileList, reveal = true) {
    if (!files.length || busy) return
    const next = [...draft.files, ...files]
    if (next.length > 100 || next.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 ** 2) {
      setSubmissionError('未添加这批文件。每封邮件最多可添加 100 个附件，总大小不超过 20 MB。')
      return
    }
    edit({ files: next })
    setFileNotice(`已添加 ${files.length} 个附件，共 ${next.length} 个。`)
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
    setFileNotice(`已移除 ${draft.files[index].name}，还剩 ${next.length} 个附件。`)
    edit({ files: next })
  }

  async function send() {
    if (busy || inFlight.current) return
    inFlight.current = true
    setSending(true)
    setSubmissionError('')
    try {
      await onSend()
    } catch {
      setSubmissionError('未能确认发送结果。草稿已保留，请查看「已发送」后再试。')
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  function submit() {
    if (busy || confirm || inFlight.current) return
    const reason = recipientError(draft.to)
    if (reason) {
      setError(reason.message)
      focusInvalid.current?.()
      return
    }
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
      aria-label="写信"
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
        } else if (e.target === recipient.current || e.target === subject.current) {
          e.preventDefault()
          if (e.target === recipient.current) subject.current?.focus()
          else body.current?.focus()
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
        const atEnd = e.target === body.current && body.current?.selectionEnd === draft.body.length
        addFiles(
          e.clipboardData.files,
          atEnd && !!area && area.scrollHeight - area.clientHeight - area.scrollTop < 24,
        )
      }}
    >
      <ComposeHeader
        title={{ new: '写邮件', forward: '转发', reply: '回复' }[draft.mode]}
        sender={account.email}
        onBack={onBack}
        busy={busy}
        sending={sending}
      />
      <div className="am-error" data-open={Boolean(failure)} aria-hidden={!failure}>
        <div>
          {failureMessage && (
            <div role="alert" className="am-send-error">
              <CircleAlert size={16} aria-hidden />
              <span>{failureMessage}</span>
            </div>
          )}
        </div>
      </div>
      <div className="am-scroll" ref={scroller}>
        <div className="am-editor">
          <div className="am-reflection" aria-hidden="true" />
          <Recipients
            input={recipient}
            focusInvalid={focusInvalid}
            onInvalid={setError}
            value={draft.to}
            account={account}
            busy={busy}
            error={error ? errorId : undefined}
            onChange={(to) => {
              if (error) setError(recipientError(to)?.message ?? '')
              edit({ to })
            }}
          />
          <div className="am-error" data-open={Boolean(error)}>
            <div>
              <span id={errorId} role="alert" aria-hidden={!error}>
                {errorMessage}
              </span>
            </div>
          </div>
          <label className="am-subject am-field">
            <span className="am-address-label">主题</span>
            <input
              aria-label="主题"
              ref={subject}
              value={draft.subject}
              name="subject"
              enterKeyHint="next"
              placeholder="邮件标题"
              readOnly={busy}
              onChange={(e) => edit({ subject: e.target.value })}
            />
          </label>
          <div
            className="am-letter"
            style={{ fontSize: `max(var(--am-min-size, 0px), ${account.prefs.fontSize}px)` }}
          >
            <textarea
              ref={body}
              aria-label="正文"
              name="body"
              placeholder="写下正文…"
              readOnly={busy}
              value={draft.body}
              onChange={(e) => edit({ body: e.target.value })}
            />
            {/* Match soft wraps and keep a line for the caret after a final newline. */}
            <div className="am-measure" aria-hidden="true">
              <div>{draft.body + '\u200b'}</div>
            </div>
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
          aria-label="选择附件"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <button
          type="button"
          className="am-attach liquid-control"
          aria-label="添加附件"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <Paperclip aria-hidden="true" />
          <span>添加附件</span>
          {draft.files.length > 0 && (
            <small key={draft.files.length} aria-hidden="true">
              {draft.files.length}
            </small>
          )}
        </button>
        <span role="status" className="am-sr">
          {fileNotice}
        </span>
        <DraftStatus status={sending ? '正在发送…' : status} />
        <button
          type="button"
          className="am-discard liquid-control"
          data-tip="丢弃草稿"
          aria-label="丢弃草稿"
          disabled={busy}
          aria-haspopup="dialog"
          onClick={() => setConfirm('discard')}
        >
          <Trash2 aria-hidden="true" />
        </button>
      </footer>
      <div className="am-drop" aria-hidden={!dragging}>
        <Paperclip aria-hidden="true" />
        松开以添加附件
      </div>
      {confirm && (
        <MailDialog
          small
          title={discard ? '丢弃草稿' : '确认发送邮件'}
          descriptionId={confirmDescription}
          close={cancel}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.repeat || e.ctrlKey || e.metaKey)) e.preventDefault()
          }}
        >
          <h2 className="am-confirm-heading">
            {discard ? <Trash2 aria-hidden /> : <Send aria-hidden />}
            {discard ? '丢弃这封草稿？' : '确认发送这封邮件？'}
          </h2>
          <p id={confirmDescription}>
            {discard ? '草稿和附件将一并删除，无法恢复。' : preview ? '本地模拟只会保存一份已发送副本，不会投递给收件人。' : '确认后，邮件将通过你的邮箱发送给以下收件人。'}
          </p>
          {!discard && <DeliverySummary draft={draft} sender={account.email} />}
          <div className="am-confirm-choices">
            <button
              type="button"
              onClick={(e) => dismissDialog(e.currentTarget.closest('dialog'), cancel)}
            >
              {discard ? '取消' : '返回编辑'}
            </button>
            <button
              type="button"
              className={discard ? 'am-destructive' : 'panel-primary'}
              disabled={busy}
              onClick={(e) =>
                dismissDialog(e.currentTarget.closest('dialog'), () => {
                  setConfirm(null)
                  if (discard) {
                    setSending(false)
                    onDiscard()
                  } else send()
                })
              }
            >
              {discard ? '确认丢弃' : '确认发送'}
            </button>
          </div>
        </MailDialog>
      )}
    </form>
  )
}
