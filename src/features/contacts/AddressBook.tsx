import { t as tr } from '../../locales/i18n.ts'
import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { AtSign, BookUser, Check, History, Mail, MailPlus, NotebookPen, Pencil, Search, Trash2, UserRound, UserRoundPlus, X } from 'lucide-react'
import { Icon, SenderFace } from '../../components/Controls'
import { PanelConfirmation } from '../../components/PanelConfirmation'
import { dismissDialog, useDialog } from '../../components/dialog'
import { GlassDialog } from '../../components/GlassDialog'
import { localId } from '../../domain/mail'
import { addressBook, emailAddress } from '../../domain/recipients'
import { cleanContact, contactDetails, contactIssue, contactLengths, matchesContact, sameDetails, type Correspondent } from './contactBook'
import { useFluidList } from '../../components/useFluidList'
import type { Contact, Mailbox } from '../../domain/model'
import '../mailbox/labels.css'
import './addressBook.css'

const getGroups = () => [[tr("已保存"), BookUser], [tr("最近往来"), History]] as const
const getFields = () => [
  ['name', tr("姓名"), UserRound],
  ['email', tr("邮箱地址"), AtSign],
  ['note', tr("备注（选填）"), NotebookPen],
] as const
const batch = 32
const empty: Contact[] = []

function entry(person: Correspondent | undefined, contacts: Contact[]) {
  const original = person && contacts.find(c => c.email.toLowerCase() === person.email.trim().toLowerCase())
  const start = original ?? contactDetails(person)
  return { original, start, draft: start }
}

export function AddressBook({
  box,
  initial,
  selecting = false,
  onChange,
  onWrite,
  onClose,
}: {
  box: Mailbox
  initial?: { name: string; email: string }
  selecting?: boolean
  onChange: (contacts: Contact[]) => void
  onWrite: (email: string) => void
  onClose: () => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const errorId = useId()
  const contacts = box.contacts ?? empty
  const history = useMemo(() => addressBook(box.messages, box.email), [box.messages, box.email])
  const recent = useMemo(() => {
    const saved = new Set(contacts.map(c => c.email.toLowerCase()))
    return history.filter(c => !saved.has(c.email.toLowerCase()))
  }, [history, contacts])

  const [group, setGroup] = useState(!contacts.length && recent.length ? 1 : 0)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(batch)
  const [status, setStatus] = useState('')
  const [editing, setEditing] = useState(!!initial)
  const [editor, setEditor] = useState(() => entry(initial, contacts))
  const [confirmation, setConfirmation] = useState<'remove' | 'cancel'>()
  const [composing, setComposing] = useState(false)
  const [submitted, setSubmitted] = useState(false)

  const items = group ? recent : contacts
  const matches = useMemo(() => items.filter(c => matchesContact(c, query)), [items, query])
  const shown = useMemo(() => matches.slice(0, limit), [matches, limit])
  const { list, stack } = useFluidList(shown)
  const { original, start, draft } = editor
  const details = cleanContact(draft)
  const dirty = !sameDetails(details, start)
  const issue = editing ? contactIssue(details, contacts, original) : undefined
  const locked = issue?.field === 'record'
  const duplicate = issue?.field === 'email' && emailAddress.test(details.email)
  // A save from the reader leaves the original form in place as the dialog
  // fades. Do not announce the local update as a concurrent edit.
  const error = !status && !composing && (submitted || locked || duplicate) ? issue : undefined

  useDialog(modal)
  useLayoutEffect(() => {
    if (editing) nameInput.current?.select()
    else if (trigger.current) {
      const target = trigger.current.isConnected ? trigger.current : add.current?.hidden ? search.current : add.current
      target?.focus({ preventScroll: true })
      trigger.current = null
    }
  }, [editing])

  function browse(index: number, value: string) {
    setGroup(index)
    setQuery(value)
    setStatus('')
    setLimit(batch)
    if (list.current) list.current.scrollTop = 0
  }

  function edit(button: HTMLButtonElement, person?: Correspondent) {
    trigger.current = button
    setEditor(entry(person, contacts))
    setEditing(true)
    setComposing(false)
    setSubmitted(false)
    setStatus('')
  }

  function navigate(event: KeyboardEvent<HTMLUListElement>) {
    const button = event.target
    if (!(button instanceof HTMLButtonElement)) return
    const row = button.parentElement!
    const up = event.key === 'ArrowUp'
    if (!up && event.key !== 'ArrowDown') return
    event.preventDefault()
    const next = up ? row.previousElementSibling : row.nextElementSibling
    if (next) (next.children[Array.from(row.children).indexOf(button)] as HTMLButtonElement).focus()
    else if (up) search.current?.focus()
  }

  function collect(button: HTMLButtonElement, person: Correspondent) {
    const next = contactDetails(person)
    if (contactIssue(next, contacts)) return edit(button, person)
    const row = button.closest('li')!
    const neighbour = row.nextElementSibling ?? row.previousElementSibling
    onChange([{ id: localId(), ...next }, ...contacts])
    if (!neighbour) browse(0, '')
    setStatus(tr("已保存") + " " + next.name)
    const target = neighbour?.querySelector<HTMLButtonElement>('.contact-add') ?? add.current
    target?.focus({ preventScroll: true })
  }

  function back() {
    if (initial) dismissDialog(modal.current, onClose)
    else setEditing(false)
  }

  function cancel() {
    if (editing && dirty) setConfirmation('cancel')
    else if (editing) back()
    else dismissDialog(modal.current, onClose)
  }

  function save(form: HTMLFormElement) {
    if (composing || (!dirty && original) || status) return
    setSubmitted(true)
    if (issue) {
      const field = form.elements.namedItem(issue.field)
      if (field instanceof HTMLInputElement) field.focus()
      return
    }
    const person = { id: original?.id ?? localId(), ...details }
    onChange(original ? contacts.map(c => c.id === person.id ? person : c) : [person, ...contacts])
    if (!original || !matchesContact(person, query)) browse(0, '')
    setStatus(tr("已保存") + " " + person.name)
    back()
  }

  function remove() {
    if (!original || locked) return
    onChange(contacts.filter(c => c.id !== original.id))
    setStatus(tr("已删除") + " " + original.name)
    back()
  }

  function write(email: string) {
    dismissDialog(modal.current, () => onWrite(email))
  }

  const title = editing ? (original ? tr("编辑联系人") : tr("新建联系人")) : (selecting ? tr("选择收件人") : tr("通讯录"))
  const WriteIcon = selecting ? MailPlus : Mail
  return (
    <GlassDialog
      ref={modal}
      className="tag-edit address-book"
      aria-label={title}
      onRequestClose={cancel}
    >
      <div className="label-content">
        <header className="aeris-panel-head">
          <div>
            <h2 key={title}>{title}</h2>
            <p dir="auto">{box.email}</p>
          </div>
          <div className="contact-tools">
            <Icon ref={add} hidden={editing || (!group && !query.trim() && !contacts.length)}
              label={tr("新建联系人")} icon={UserRoundPlus} onClick={event => edit(event.currentTarget)} />
            <Icon label={editing ? tr("取消编辑") : tr("关闭通讯录")} icon={X} onClick={cancel} />
          </div>
        </header>
        <div className="pref-pages">
          <div inert={editing}>
            <div className="label-field" onClick={() => search.current?.focus()}>
              <Search size={17} aria-hidden />
              <input
                ref={search}
                aria-label={tr("搜索联系人")}
                placeholder={group ? tr("搜索姓名、邮箱") : tr("搜索姓名、邮箱或备注")}
                autoComplete="off"
                value={query}
                onChange={event => browse(group, event.target.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'ArrowDown' && shown.length) {
                    event.preventDefault()
                    list.current?.querySelector('button')?.focus()
                  }
                  if (event.key === 'Escape' && query) {
                    event.preventDefault()
                    browse(group, '')
                  }
                }}
              />
              {query && <Icon label={tr("清除搜索")} icon={X} onClick={() => browse(group, '')} />}
            </div>
            <div className="pref-sections">
              <div
                className="pref-choices"
                role="radiogroup"
                aria-label={tr("联系人来源")}
                style={{ '--pref-count': getGroups().length, '--pref-index': group } as CSSProperties}
              >
                <i className="pref-selection" aria-hidden />
                {getGroups().map(([label, Glyph], index) => (
                  <label key={label}>
                    <input type="radio" name={tr("联系人来源")} checked={group === index} onChange={() => browse(index, query)} />
                    <span><Glyph aria-hidden />{label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="label-stack" ref={stack}>
              <ul
                className="label-list"
                ref={list}
                aria-label={getGroups()[group][0]}
                hidden={!shown.length}
                onKeyDown={navigate}
                onFocus={event => {
                  if (limit < matches.length && event.target.closest('li') === list.current?.lastElementChild)
                    setLimit(limit + batch)
                }}
                onScroll={({ currentTarget: el }) => {
                  if (limit < matches.length && el.scrollHeight - el.scrollTop - el.clientHeight < 180)
                    setLimit(limit + batch)
                }}
              >
                {shown.map(person => {
                  const { email } = person
                  const name = person.name || email.split('@')[0]
                  return (
                    <li key={email}>
                      <button type="button" className="label-edit"
                        aria-label={(group ? tr("编辑后添加") + " " : tr("编辑联系人") + " ") + name + ' ' + email}
                        onClick={event => edit(event.currentTarget, person)}
                      >
                        <SenderFace name={name} email={email} />
                        <span className="contact-summary">
                          <bdi>{name}</bdi>
                          <small>{email}</small>
                        </span>
                        {!group && <Pencil size={16} aria-hidden />}
                      </button>
                      {!!group && (
                        <Icon icon={UserRoundPlus} label={tr("保存联系人") + " " + name} className="contact-add"
                          onClick={event => collect(event.currentTarget, person)} />
                      )}
                      <Icon icon={WriteIcon} label={(selecting ? tr("添加收件人") + " " : tr("写信给") + " ") + name}
                        onClick={() => write(email)} />
                    </li>
                  )
                })}
              </ul>
              {!shown.length && (
                <div className="contact-empty">
                  <BookUser size={30} strokeWidth={1.4} aria-hidden />
                  <p>{query.trim() ? tr("没有匹配的联系人") : group ? tr("没有新的往来联系人") : tr("还没有保存联系人")}</p>
                  {!group && !query.trim() && (
                    <div className="aeris-panel-actions">
                      <button type="button" className="panel-primary" onClick={event => edit(event.currentTarget)}>
                        <UserRoundPlus size={16} aria-hidden />{tr("新建联系人")}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <p className="contact-count" role="status">{status || (matches.length + " " + tr("位联系人"))}</p>
          </div>
          <div inert={!editing} className="contact-editor">
            <form noValidate onSubmit={event => { event.preventDefault(); save(event.currentTarget) }}>
              <SenderFace name={details.name} email={details.email} />
              {getFields().map(([field, label, Glyph]) => (
                <label key={field} className="label-field">
                  <Glyph size={17} aria-hidden />
                  <input
                    ref={field === 'name' ? nameInput : undefined}
                    name={field}
                    aria-label={label}
                    aria-invalid={error?.field === field}
                    aria-describedby={error?.field === field ? errorId : undefined}
                    placeholder={label}
                    required={field !== 'note'}
                    autoComplete="off"
                    type={field === 'email' ? 'email' : 'text'}
                    maxLength={contactLengths[field]}
                    dir={field === 'email' ? 'ltr' : 'auto'}
                    value={draft[field] ?? ''}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={() => setComposing(false)}
                    onBlur={() => setComposing(false)}
                    onChange={event => setEditor({ ...editor, draft: { ...draft, [field]: event.target.value } })}
                  />
                </label>
              ))}
              <p className="label-error" id={errorId} role="alert">{error?.message}</p>
              <footer className="aeris-panel-actions">
                {original && (
                  <Icon className="panel-danger" label={tr("删除联系人")} icon={Trash2} disabled={locked}
                    onClick={() => setConfirmation('remove')} />
                )}
                {original && emailAddress.test(original.email) && (
                  <button type="button" disabled={dirty || locked} onClick={() => write(original.email)}>
                    <WriteIcon size={16} aria-hidden />{selecting ? tr("添加收件人") : tr("写邮件")}
                  </button>
                )}
                <button type="submit" className="panel-primary" disabled={composing || (!!original && !dirty) || locked}>
                  <Check size={16} aria-hidden />{tr("保存")}
                </button>
              </footer>
            </form>
          </div>
        </div>
      </div>
      {confirmation && (
        <PanelConfirmation
          className="label-confirm"
          title={confirmation === 'remove' ? <>{tr("删除「")}<bdi>{original?.name}</bdi>{tr("」？")}</> : tr("放弃本次编辑？")}
          action={confirmation === 'remove' ? tr("确认删除") : tr("放弃编辑")}
          onConfirm={confirmation === 'remove' ? remove : back}
          onDismiss={() => setConfirmation(undefined)}
        >
          {confirmation === 'remove' ? tr("往来邮件会保留，此地址仍可能出现在最近往来中。") : tr("未保存的联系人信息将丢失。")}
        </PanelConfirmation>
      )}
    </GlassDialog>
  )
}
