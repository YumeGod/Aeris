import { t as tr } from './i18n.ts'
import { DeliveryTime, type Timing } from './TimePicker'
import { validTime } from './planner'
import { LayoutTemplate } from 'lucide-react'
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
  type ReactNode,
} from 'react'
import { BookUser, ChevronDown, CircleAlert, CornerDownLeft, Paperclip, Trash2, X } from 'lucide-react'
import type { Draft, Mailbox } from './model'
import { runtime, vaultUsage, watchDraft } from './persistence'
import { deliveryError, deliveryGroups, recipientFields, recipientLabels, type RecipientField } from './delivery'
import {
  type Contact,
  type RecipientEntry,
  addressBook,
  beginEntry,
  changeEntry,
  entryValue,
  emailAddress,
  suggestions,
} from './recipients'
import { Attachments, MailDialog } from './Attachments'
import { SenderFace } from './Controls'
import { ComposeHeader, type DraftProgress, type DraftRetry } from './ComposeHeader'
import { useRichLetter } from './RichLetter'
import { inlineImage } from './richText'
import { dismissDialog } from './dialog'
import { moveMarker, useWritingFocus } from './surfaces'
import { useDeparture, useDisclosure } from './transitions'
import { popupExitMs, usePopupMotion } from './usePopupMotion'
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

function useRecipient() {
  const input = useRef<HTMLInputElement>(null)
  const focusInvalid = useRef<((start: number, end: number) => void) | null>(null)
  return { input, focusInvalid }
}

interface RecipientProps extends ReturnType<typeof useRecipient> {
  field: RecipientField
  ownerId: string
  contacts: Contact[]
  known: Map<string, Contact>
  groups: ReturnType<typeof deliveryGroups>
  value: string
  busy: boolean
  error?: string
  onChange: (value: string) => void
  onInvalid: (message: string) => void
  children?: ReactNode
}

function Recipients({
  input,
  focusInvalid,
  field,
  ownerId,
  contacts,
  known,
  groups,
  value,
  busy,
  error,
  onChange,
  onInvalid,
  children,
}: RecipientProps) {
  const id = useId()
  const label = recipientLabels[field]
  const menu = useRef<HTMLUListElement>(null)
  const composing = useRef(false)
  const original = useRef<string | null>(null)
  const restore = useRef<'select' | 'focus' | null>(null)
  const [entry, setEntry] = useState(() => beginEntry(value))
  const [mode, setMode] = useState<'closed' | 'query' | 'recent'>('closed')
  const [active, setActive] = useState<{ index: number; byKey: boolean } | null>(null)
  const query = entry.text.trim().toLowerCase()
  const used = useMemo(() => {
    const set = new Set(entry.addresses.map((address) => address.toLowerCase()))
    for (const other of recipientFields) {
      if (other !== field) for (const address of groups[other]) set.add(address.toLowerCase())
    }
    return set
  }, [entry.addresses, field, groups])
  const available = contacts.some((person) => !used.has(person.email.toLowerCase()))
  const matches = useMemo(
    () => mode === 'closed' ? [] :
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
  const visible = useDeparture(menuState, ownerId, popupExitMs)
  const close = () => setMode('closed')

  // The address book can append recipients without remounting the draft.
  // Keep a partially typed address in its editable slot, and leave local
  // edits alone so an input-method composition is never reset mid-word.
  useLayoutEffect(() => {
    if (entryValue(entry) === value) return
    original.current = null
    restore.current = null
    setEntry(beginEntry(value))
    setActive(null)
    close()
  }, [value])

  function apply(next: RecipientEntry, focus?: 'select' | 'focus') {
    if (busy) return
    restore.current = focus ?? null
    setEntry(next)
    setActive(null)
    const nextValue = entryValue(next)
    if (value !== nextValue) onChange(nextValue)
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
    () => (start, end) => {
      close()
      original.current = null
      restore.current = 'select'
      // A valid address may still be a duplicate blind copy or the 101st person.
      const all = changeEntry({ addresses: [], index: 0, text: '' }, value, true)
      setEntry(beginEntry(value, all.addresses.indexOf(value.slice(start, end))))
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
  usePopupMotion(menu, open, 'contacts')

  return (
    <div
      className="am-recipient am-field"
      data-recipient={field}
      data-invalid={Boolean(error)}
      onClick={(e) => {
        if (e.target === e.currentTarget) input.current?.focus()
      }}
    >
      <label className="am-address-label" htmlFor={id + '-address'}>
        {label}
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
                aria-label={tr("编辑") + label + ' ' + (person?.name ?? '') + ' ' + address}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => editAddress(address)}
              >
                {person?.name && <SenderFace name={person.name} email={person.email} />}
                <span>{person?.name || address}</span>
              </button>
              <button
                type="button"
                title={tr("移除") + label}
                aria-label={tr("移除") + label + ' ' + address}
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
          id={id + '-address'}
          data-filled={!!entry.text}
          style={{ order: entry.index * 2 }}
          value={entry.text}
          name={field}
          aria-label={label}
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
          placeholder={entry.addresses.length ? '' : field === 'bcc' ? tr("对其他人隐藏地址") : tr("姓名或邮箱")}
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
                onInvalid(tr("请填写完整的邮箱地址，或选择一位联系人。"))
                e.currentTarget.select()
              }
            } else if (e.key === 'Backspace' && !entry.text && entry.index > 0)
              editAddress(entry.addresses[entry.index - 1])
            else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              if (!available) return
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
      {children}
      <button
        type="button"
        className="am-choose"
        aria-label={field === 'to' ? tr("选择联系人") : tr("选择") + label + tr("联系人")}
        data-tip={field === 'to' ? tr("选择联系人") : tr("选择") + label + tr("联系人")}
        aria-expanded={open}
        aria-haspopup="listbox"
        onPointerDown={(e) => e.preventDefault()}
        onClick={choose}
        disabled={busy || !available}
      >
        <BookUser aria-hidden />
      </button>
      <span className="am-sr" id={id + '-help'}>
        {tr("按回车或逗号确认")}{label}{tr("。按方向键选择联系人，退格编辑上一位，Esc 取消修改。")}
      </span>
      {visible && (
        <ul
          ref={menu}
          id={id}
          className="am-contacts liquid-surface"
          role="listbox"
          aria-label={(field === 'to' ? '' : label) + tr("联系人建议")}
          data-navigating={visible.byKey || undefined}
          data-leaving={!open}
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

function PaperPlane() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinejoin="round" aria-hidden>
      <path d="M2 10 21.5 3 16 21l-5-6-3 3v-5.5Z" fill="currentColor" fillOpacity=".09" />
      <path d="M8 12.5 21.5 3 11 15l-3 3Z" fill="currentColor" fillOpacity=".25" />
    </svg>
  )
}

function DeliverySummary({ draft, sender }: { draft: Draft; sender: string }) {
  const groups = deliveryGroups(draft)
  return (
    <dl className="am-delivery-summary">
      <div>
        <dt>{tr("发件人")}</dt>
        <dd dir="ltr">{sender}</dd>
      </div>
      {recipientFields.map((field) => groups[field].length > 0 && (
        <div key={field}>
          <dt>{recipientLabels[field]}</dt>
          <dd>
            {groups[field].map((address) => (
              <bdi key={address} dir="ltr">{address}</bdi>
            ))}
            {field === 'bcc' && <small>{tr("其他收件人看不到这些地址。")}</small>}
          </dd>
        </div>
      ))}
      <div>
        <dt>{tr("主题")}</dt>
        <dd dir="auto">{draft.subject.trim() || tr("（无主题）")}</dd>
      </div>
      {draft.files.length > 0 && (
        <div>
          <dt>{tr("附件")}</dt>
          <dd>{draft.files.length === 1 ? tr("1 个") : tr("{count} 个", { count: draft.files.length })}</dd>
        </div>
      )}
    </dl>
  )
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
  // Recalculate on attachment changes and large pastes, never on every
  // keystroke. The save path checks the exact encoded size again.
  const usage = useMemo(
    () => runtime.hosted ? vaultUsage(account, draft) : undefined,
    [account.id, account.drafts.length, account.prefs.wallpaper, draft.files, draft.body.length >> 14, (draft.html?.length ?? 0) >> 14],
  )
  const outOfSpace = usage && usage.bytes > usage.limit
  const warning = usage && usage.bytes >= usage.limit * 0.8
    ? outOfSpace ? tr("草稿和壁纸等资料已超出 36 MiB，无法保存，请移除部分附件。")
      : tr("账户资料已用") + " " + (usage.bytes / 1024 ** 2).toFixed(1) + " " + tr("/ 36 MiB，建议清理不再需要的草稿。")
    : letter.plainFallback ? tr("格式内容过长，当前将以纯文本保存和发送，图片仍保留为附件。") : ''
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
    if (inline && (files.length !== 1 || !inlineImage(files[0]))) {
      setSubmissionError(tr("正文图片支持 PNG、JPEG、GIF 或 WebP。"))
      return
    }
    const next = [...draft.files, ...files]
    if (next.length > 100 || next.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 ** 2) {
      setSubmissionError(tr("未添加这批文件。每封邮件最多可添加 100 个附件，总大小不超过 20 MB。"))
      return
    }
    if (runtime.hosted) {
      const { bytes, limit } = vaultUsage(account, { ...draft, files: next })
      // Leave room for the rest of the message and a few label changes.
      if (bytes > limit - 32 * 1024) {
        setSubmissionError(tr("未添加这批文件。账户资料空间不足，请移除部分附件或清理其他草稿。"))
        return
      }
    }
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
        <div className="am-insert tools" role="group" aria-label={tr("写信工具")}>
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
        </div>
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
        <MailDialog
          small
          title={discard ? tr("丢弃草稿") : tr("确认发送邮件")}
          descriptionId={confirmDescription}
          close={cancel}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.repeat || e.ctrlKey || e.metaKey)) e.preventDefault()
          }}
        >
          <h2 className="am-confirm-heading">
            {discard ? <Trash2 aria-hidden /> : <PaperPlane />}
            {discard ? tr("丢弃这封草稿？") : tr("确认发送这封邮件？")}
          </h2>
          <p id={confirmDescription}>
            {discard ? linked ? tr("这封草稿及附件也将从原邮箱删除，无法恢复。") : tr("草稿和附件将一并删除，无法恢复。") : preview ? tr("本地模拟只会保存一份已发送副本，不会投递给收件人。") : tr("确认后，邮件将通过你的邮箱发送给以下收件人。")}
          </p>
          {!discard && <DeliverySummary draft={draft} sender={account.email} />}
          {!discard && runtime.outbox && <DeliveryTime value={timing} onChange={setTiming}
            delay={account.prefs.undoSeconds} hostedPassword={!!account.remote?.passwordMode} />}
          <div className="am-confirm-choices">
            <button
              type="button"
              onClick={(e) => dismissDialog(e.currentTarget.closest('dialog'), cancel)}
            >
              {discard ? tr("取消") : tr("返回编辑")}
            </button>
            <button
              type="button"
              className={discard ? 'am-destructive' : 'panel-primary'}
              disabled={busy || (!discard && !!timing && !validTime(timing.at))}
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
              {discard ? tr("确认丢弃") : timing ? tr("确认定时发送") : tr("确认发送")}
            </button>
          </div>
        </MailDialog>
      )}
    </form>
  )
}
