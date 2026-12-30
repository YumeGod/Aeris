import { t as tr } from './i18n.ts'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Icon } from './Controls'
import { PanelConfirmation } from './Settings'
import { useDialog } from './dialog'
import { localId, withoutTag } from './mail'
import { useFluidList } from './useFluidList'
import type { Mailbox, Tag } from './model'
import './labels.css'

const getColors = () => [
  [tr("蓝色"), '#347ada'],
  [tr("绿色"), '#128674'],
  [tr("橙色"), '#f1a431'],
  [tr("粉色"), '#e17a91'],
  [tr("紫色"), '#9262ce'],
  [tr("灰蓝色"), '#7194ba'],
]

export function TagEditor({
  box,
  close,
  apply,
}: {
  box: Mailbox
  close: (created?: string) => void
  apply: (next: Mailbox) => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const { list, stack, revealLast } = useFluidList(box.tags)
  const editor = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const created = useRef<string>(undefined)
  const error = useId()
  const countId = useId()
  const [active, setActive] = useState<Tag>()
  const [name, setName] = useState('')
  const [composing, setComposing] = useState(false)
  const [color, setColor] = useState(getColors()[0][1])
  const [remove, setRemove] = useState<Tag>()
  const trimmed = name.trim()
  const exists =
    !composing && box.tags.some((t) => t.id !== active?.id && t.name.toLowerCase() === trimmed.toLowerCase())
  const unchanged = active?.name === trimmed && active.color === color
  const canSave = !composing && !!trimmed && !exists && !unchanged
  const palette =
    active && !getColors().some(([, value]) => value === active.color)
      ? [...getColors(), [tr("原色"), active.color]]
      : getColors()
  const counts = new Map<string, number>()
  for (const message of box.messages) {
    for (const id of message.tags) counts.set(id, (counts.get(id) ?? 0) + 1)
  }

  useDialog(modal)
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
      setColor(tag?.color ?? getColors()[0][1])
    }
    if (focus) editor.current?.focus()
  }

  function save() {
    if (!canSave) return
    const tag = { id: active?.id ?? localId(), name: trimmed, color }
    const tags = active ? box.tags.map((t) => (t.id === tag.id ? tag : t)) : [...box.tags, tag]
    revealLast.current = !active
    if (!active) created.current = tag.id
    apply({ ...box, tags })
    edit()
  }

  function confirmDelete(tag: Tag) {
    if (created.current === tag.id) created.current = undefined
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
      aria-label={tr("管理标签")}
      aria-describedby="label-account"
      onCancel={(event) => {
        event.preventDefault()
        close(created.current)
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close(created.current)
      }}
    >
      <div className="label-content">
        <header className="aeris-panel-head">
          <div>
            <h2>{tr("管理标签")}</h2>
            <p id="label-account">
              {box.label} · {box.email}
            </p>
          </div>
          <Icon label={tr("关闭标签管理")} icon={X} onClick={() => close(created.current)} />
        </header>

        <div className="label-stack" ref={stack}>
          <ul className="label-list" aria-label={tr("已有标签")} hidden={!box.tags.length} ref={list}>
            {box.tags.map((tag) => (
              <li key={tag.id} data-active={tag.id === (remove ?? active)?.id}>
                <button
                  type="button"
                  className="label-edit"
                  aria-label={tr("编辑标签") + " " + tag.name}
                  aria-describedby={countId + tag.id}
                  aria-current={tag.id === active?.id || undefined}
                  onClick={() => edit(tag)}
                >
                  <i className="dot" style={{ backgroundColor: tag.color }} />
                  <span dir="auto">{tag.name}</span>
                  <small id={countId + tag.id}>{counts.get(tag.id) === 1 ? tr("1 封") : tr("{count} 封", { count: counts.get(tag.id) ?? 0 })}</small>
                  <Pencil size={16} aria-hidden />
                </button>
                <Icon
                  icon={Trash2}
                  className="label-remove"
                  label={tr("删除标签") + " " + tag.name}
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
              aria-label={tr("标签名称")}
              aria-invalid={exists}
              aria-describedby={exists ? error : undefined}
              dir="auto"
              maxLength={18}
              value={name}
              autoComplete="off"
              enterKeyHint="done"
              placeholder={active ? tr("标签名称") : tr("新标签名称")}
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
            aria-label={tr("标签颜色")}
            style={
              {
                '--label-base': getColors().length,
                '--label-extra': palette.length > getColors().length ? '1fr' : '0fr',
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
                {tr("标签名已存在")}
              </small>
            )}
            {active && (
              <button type="button" onClick={() => edit()}>
                {tr("取消")}
              </button>
            )}
            <button type="submit" className="panel-primary" disabled={!canSave}>
              {active ? <Check size={16} aria-hidden /> : <Plus size={16} aria-hidden />}
              {active ? tr("保存") : tr("新建标签")}
            </button>
          </footer>
        </form>
      </div>
      {remove && (
        <PanelConfirmation
          className="label-confirm"
          title={
            <>
              {tr("删除「")}<bdi>{remove.name}</bdi>{tr("」？")}
            </>
          }
          action={tr("确认删除")}
          onDismiss={() => setRemove(undefined)}
          onConfirm={() => confirmDelete(remove)}
        >
          {counts.has(remove.id)
            ? tr("将从") + " " + counts.get(remove.id) + " " + tr("封邮件中移除这个标签，邮件会保留。")
            : tr("此标签没有关联的邮件。")}
        </PanelConfirmation>
      )}
    </dialog>
  )
}
