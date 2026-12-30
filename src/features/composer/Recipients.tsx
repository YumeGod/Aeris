import { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BookUser, CornerDownLeft, X } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import { SenderFace } from '../../components/Controls'
import { type deliveryGroups, recipientFields, recipientLabels, type RecipientField } from '../../domain/delivery'
import {
  type Contact,
  type RecipientEntry,
  beginEntry,
  changeEntry,
  entryValue,
  emailAddress,
  suggestions,
} from '../../domain/recipients'
import { moveMarker } from '../../glass/optics/surfaces'
import { useDeparture } from '../../motion/transitions'
import { popupExitMs, usePopupMotion } from '../../motion/usePopupMotion'

export function useRecipient() {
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

export function Recipients({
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
