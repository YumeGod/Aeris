import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Icon } from './Controls'
import { PanelConfirmation } from './Settings'
import { useDialog } from './dialog'
import { localId, withoutTag } from './mail'
import { motion } from './motion'
import type { Mailbox, Tag } from './model'
import './labels.css'

const colors = [
  ['蓝色', '#347ada'],
  ['绿色', '#128674'],
  ['橙色', '#f1a431'],
  ['粉色', '#e17a91'],
  ['紫色', '#9262ce'],
  ['灰蓝色', '#7194ba'],
]

export function TagEditor({
  box,
  close,
  apply,
}: {
  box: Mailbox
  close: () => void
  apply: (next: Mailbox) => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const stack = useRef<HTMLDivElement>(null)
  const layout = useRef<{ height: number; rows: Map<Element, number>; resize?: Animation }>(undefined)
  const revealLast = useRef(false)
  const editor = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const error = useId()
  const countId = useId()
  const [active, setActive] = useState<Tag>()
  const [name, setName] = useState('')
  const [composing, setComposing] = useState(false)
  const [color, setColor] = useState(colors[0][1])
  const [remove, setRemove] = useState<Tag>()
  const trimmed = name.trim()
  const exists =
    !composing && box.tags.some((t) => t.id !== active?.id && t.name.toLowerCase() === trimmed.toLowerCase())
  const unchanged = active?.name === trimmed && active.color === color
  const canSave = !composing && !!trimmed && !exists && !unchanged
  const palette =
    active && !colors.some(([, value]) => value === active.color)
      ? [...colors, ['原色', active.color]]
      : colors
  const counts = new Map<string, number>()
  for (const message of box.messages) {
    for (const id of message.tags) counts.set(id, (counts.get(id) ?? 0) + 1)
  }

  useDialog(modal)
  useLayoutEffect(() => {
    const host = stack.current!, scroller = list.current!
    const previous = layout.current
    const from = previous?.resize?.playState === 'running' ? host.offsetHeight : previous?.height
    previous?.resize?.cancel()
    // Keep focus and the dialog's scroll position on the field when the keyboard is open.
    if (revealLast.current) scroller.scrollTop = scroller.scrollHeight
    revealLast.current = false
    const rows = new Map<Element, number>()
    const height = host.offsetHeight
    const live = previous && !matchMedia('(prefers-reduced-motion: reduce)').matches
    const curve = { duration: motion.smooth, easing: motion.ease }
    // Grow the centred dialog around the list. Only move surviving rows
    // within the scroller, never scale the text, caret or glass controls.
    const resize = live && from !== undefined && from !== height
      ? host.animate([{ height: from + 'px' }, { height: height + 'px' }], curve) : undefined
    for (const row of scroller.querySelectorAll('li')) {
      const top = row.offsetTop
      const before = previous?.rows.get(row)
      rows.set(row, top)
      if (live && before !== undefined && before !== top && !scroller.scrollTop)
        row.animate([{ translate: '0 ' + (before - top) + 'px' }, { translate: '0 0' }], curve)
    }
    layout.current = { height, rows, resize }
  }, [box.tags])

  useLayoutEffect(() => {
    if (active) editor.current?.select()
  }, [active])

  useLayoutEffect(() => {
    if (!remove && trigger.current) {
      trigger.current.focus()
      trigger.current = null
    }
  }, [remove])

  function edit(tag?: Tag, focus = true) {
    if (!tag || tag.id !== active?.id) {
      setComposing(false)
      setActive(tag)
      setName(tag?.name ?? '')
      setColor(tag?.color ?? colors[0][1])
    }
    if (focus) editor.current?.focus()
  }

  function save() {
    if (!canSave) return
    const tag = { id: active?.id ?? localId(), name: trimmed, color }
    const tags = active ? box.tags.map((t) => (t.id === tag.id ? tag : t)) : [...box.tags, tag]
    revealLast.current = !active
    apply({ ...box, tags })
    edit()
  }

  function confirmDelete(tag: Tag) {
    const row = trigger.current?.closest('li')
    const next = row?.nextElementSibling ?? row?.previousElementSibling
    trigger.current = next?.querySelector('button') ?? modal.current?.querySelector('header button') ?? null
    if (active?.id === tag.id) edit(undefined, false)
    apply(withoutTag(box, tag.id))
  }

  return (
    <dialog
      ref={modal}
      className="aeris-panel liquid-surface tag-edit"
      aria-label="管理标签"
      aria-describedby="label-account"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="label-content">
        <header className="aeris-panel-head">
          <div>
            <h2>管理标签</h2>
            <p id="label-account">
              {box.label} · {box.email}
            </p>
          </div>
          <Icon label="关闭标签管理" icon={X} onClick={close} />
        </header>

        <div className="label-stack" ref={stack}>
          <ul className="label-list" aria-label="已有标签" hidden={!box.tags.length} ref={list}>
            {box.tags.map((tag) => (
              <li key={tag.id} data-active={tag.id === (remove ?? active)?.id}>
                <button
                  type="button"
                  className="label-edit"
                  aria-label={'编辑标签 ' + tag.name}
                  aria-describedby={countId + tag.id}
                  aria-current={tag.id === active?.id || undefined}
                  onClick={() => edit(tag)}
                >
                  <i className="dot" style={{ backgroundColor: tag.color }} />
                  <span dir="auto">{tag.name}</span>
                  <small id={countId + tag.id}>{counts.get(tag.id) ?? 0} 封</small>
                  <Pencil size={16} aria-hidden />
                </button>
                <Icon
                  icon={Trash2}
                  className="label-remove"
                  label={'删除标签 ' + tag.name}
                  onClick={(event) => {
                    trigger.current = event.currentTarget
                    setRemove(tag)
                  }}
                />
              </li>
            ))}
          </ul>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <label className="label-field">
            <i className="dot" style={{ backgroundColor: color }} />
            <input
              ref={editor}
              aria-label="标签名称"
              aria-invalid={exists}
              aria-describedby={exists ? error : undefined}
              dir="auto"
              maxLength={18}
              value={name}
              autoComplete="off"
              enterKeyHint="done"
              placeholder={active ? '标签名称' : '新标签名称'}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onBlur={() => setComposing(false)}
              onChange={(event) => setName(event.target.value)}
            />
            <small aria-hidden={name.length < 14}>{name.length}/18</small>
          </label>
          <div
            className="label-palette"
            role="radiogroup"
            aria-label="标签颜色"
            style={
              {
                '--label-base': colors.length,
                '--label-extra': palette.length > colors.length ? '1fr' : '0fr',
                '--label-count': palette.length,
                '--label-selected': palette.findIndex(([, value]) => color === value),
                '--label-color': color,
              } as CSSProperties
            }
          >
            {palette.map(([title, value]) => (
              <label key={value} title={title}>
                <input
                  type="radio"
                  name="label-color"
                  value={value}
                  aria-label={title}
                  checked={color === value}
                  onChange={() => setColor(value)}
                />
                <span style={{ color: value }}>
                  <Check size={16} aria-hidden />
                </span>
              </label>
            ))}
          </div>
          <footer className="aeris-panel-actions">
            {exists && (
              <small id={error} className="label-error" role="alert">
                标签名已存在
              </small>
            )}
            {active && (
              <button type="button" onClick={() => edit()}>
                取消
              </button>
            )}
            <button type="submit" className="panel-primary" disabled={!canSave}>
              {active ? <Check size={16} aria-hidden /> : <Plus size={16} aria-hidden />}
              {active ? '保存' : '新建标签'}
            </button>
          </footer>
        </form>
      </div>
      {remove && (
        <PanelConfirmation
          className="label-confirm"
          title={
            <>
              删除「<bdi>{remove.name}</bdi>」？
            </>
          }
          action="确认删除"
          onDismiss={() => setRemove(undefined)}
          onConfirm={() => confirmDelete(remove)}
        >
          {counts.has(remove.id)
            ? '将从 ' + counts.get(remove.id) + ' 封邮件中移除这个标签，邮件会保留。'
            : '此标签没有关联的邮件。'}
        </PanelConfirmation>
      )}
    </dialog>
  )
}
