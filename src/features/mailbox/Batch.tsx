import { GlassToolbar } from '../../components/GlassToolbar'
import { t as tr } from '../../locales/i18n.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive, ArchiveRestore, CheckSquare, Folder as FolderIcon, FolderInput, Inbox, Mail, MailOpen,
  MinusSquare, Send, Square, Star, Trash2, Undo2, X,
} from 'lucide-react'
import { Icon, Popover, type Menu } from '../../components/Controls'
import { PanelConfirmation } from '../../components/PanelConfirmation'
import {
  applyLocalBatch, destinations, runRemoteBatch, selectRow,
  type BatchAction, type BatchWeb, type Selection,
} from './batchActions'
import { folderName } from '../../domain/mail'
import type { Draft, Folder, Mailbox, Message } from '../../domain/model'
import { focusResult, useDeparture } from '../../motion/transitions'
import { popupExitMs, usePopupMotion } from '../../motion/usePopupMotion'
import './batch.css'

interface Options {
  box: Mailbox
  rows: (Message | Draft)[]
  listKey: string
  list: RefObject<HTMLDivElement | null>
  web: BatchWeb & { report: (error: unknown) => void }
  disabled: boolean
  edit: (box: Mailbox) => void
  onEnter: () => void
  onBusy: (value: boolean) => void
  notify: (text: string) => void
}

interface Progress {
  count: number
  total: number
  stopping?: boolean
}

function completed(box: Mailbox, count: number, action: BatchAction) {
  const result = 'flag' in action
    ? action.flag === 'unread' ? action.value ? tr("标为未读") : tr("标为已读") : action.value ? tr("添加星标") : tr("取消星标")
    : action.folder === 'restore' ? tr("恢复") : action.folder === 'archive' ? tr("归档") : tr("移至「") + folderName(box, action.folder) + tr("」")
  return count === 1 ? tr("1 封邮件已{action}", { action: result }) : tr("{count} 封邮件已{action}", { count, action: result })
}

export function useBatch({ box, rows, listKey, list, web, disabled, edit, onEnter, onBusy, notify }: Options) {
  const [selection, setSelection] = useState<Selection>()
  const [progress, setProgress] = useState<Progress>()
  const job = useRef<AbortController | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const active = !!selection
  const messages = useMemo(() => rows.filter((m): m is Message => !('mode' in m)), [rows])
  const items = useMemo(() => selection ? messages.filter(m => selection.ids.has(m.id)) : [], [messages, selection])
  const all = !!items.length && items.length === messages.length
  const available = !disabled && !!messages.length

  // Selection belongs to one account, view and search. A refresh may remove
  // old hits but it must never select a new arrival on the user's behalf.
  useLayoutEffect(() => {
    setSelection(undefined)
    return () => {
      job.current?.abort()
      job.current = null
    }
  }, [listKey])
  useLayoutEffect(() => {
    if (!progress && !available) setSelection(undefined)
    else if (!progress && selection && items.length !== selection.ids.size)
      setSelection({ ids: new Set(items.map(m => m.id)), anchor: selection.anchor })
  }, [available, items, selection, progress])

  const enter = (selectAll = false) => {
    if (!available) return
    if (!active) onEnter()
    setSelection({ ids: new Set(selectAll ? messages.map(m => m.id) : []) })
  }
  const exit = () => {
    if (job.current) return
    setSelection(undefined)
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }

  // Keep one function identity across all memoized rows even as the set changes.
  const pick = useRef<(id: string, range: boolean) => void>(undefined)
  useLayoutEffect(() => {
    pick.current = (id, range) => {
      if (!available || job.current) return
      if (!active) onEnter()
      setSelection(prev => selectRow(prev ?? { ids: new Set() }, messages, id, range))
    }
  })
  const onBatchSelect = useCallback((id: string, range: boolean) => pick.current?.(id, range), [])

  useEffect(() => {
    if (!active || disabled) return
    function keys(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || e.keyCode === 229 || !(e.target instanceof HTMLElement) ||
        e.target.closest('input, textarea, [contenteditable]') || document.querySelector('dialog[open], .popover:not([inert])')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        exit()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        enter(true)
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const row = e.target.closest<HTMLElement>('[data-record]')
        if (!row && !e.target.closest('.batch-bar')) return
        e.preventDefault()
        const index = row ? messages.findIndex(m => m.id === row.dataset.record) : -1
        const next = Math.max(0, Math.min(messages.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))
        if (e.shiftKey && row && next !== index) {
          const anchor = row.dataset.record
          setSelection(prev => prev && selectRow({ ...prev, anchor: prev.anchor ?? anchor }, messages, messages[next].id, true))
        }
        focusResult(list.current, next)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })

  async function apply(action: BatchAction) {
    if (job.current || !items.length || disabled) return
    const total = items.length
    if (!box.remote) {
      edit(applyLocalBatch(box, new Set(items.map(m => m.id)), action))
      notify(completed(box, total, action))
      exit()
      return
    }
    const controller = new AbortController()
    job.current = controller
    setProgress({ count: 0, total })
    onBusy(true)
    try {
      const result = await runRemoteBatch(box, items, action, web, controller.signal, count =>
        setProgress(previous => previous && { ...previous, count }))
      if (job.current !== controller) return
      const { remaining, failures, error } = result
      if (remaining.size) {
        setSelection({ ids: remaining })
        if (error && typeof error === 'object' && 'code' in error && error.code === 'DISCONNECTED') web.report(error)
        else if (failures && error instanceof Error) notify(tr("已完成") + " " + (total - remaining.size) + '/' + total + " " + tr("封 ·") + " " + error.message)
        else notify(tr("已停止，剩余") + " " + remaining.size + " " + tr("封仍已选中"))
      } else {
        setSelection(undefined)
        notify(completed(box, total, action))
        requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
      }
    } finally {
      job.current = null
      setProgress(undefined)
      onBusy(false)
    }
  }
  function stop() {
    job.current?.abort('stop')
    setProgress(previous => previous && { ...previous, stopping: true })
  }
  return {
    active, running: !!progress, progress, trigger, available, items, messages, box, all, enter, exit, apply, stop,
    row: (item: Message | Draft) => ({
      batchSelected: selection?.ids.has(item.id),
      onBatchSelect: available || active ? onBatchSelect : undefined,
    }),
  }
}

type Batch = ReturnType<typeof useBatch>
export function BatchToggle({ batch }: { batch: Batch }) {
  return <Icon ref={batch.trigger} className="batch-button batch-toggle" icon={CheckSquare} label={tr("批量选择")}
    aria-pressed={batch.active} disabled={!batch.available}
    onClick={() => batch.enter()} />
}

function BatchControls({ batch }: { batch: Batch }) {
  // Fast local actions must not flash a progress indicator or an empty
  // selection. Keep the same controls through the reversible exit motion.
  const previous = useRef(batch)
  const lastProgress = useRef<Progress>(undefined)
  const [waiting, setWaiting] = useState(false)
  useLayoutEffect(() => {
    if (batch.active && !batch.progress) previous.current = batch
    if (batch.active) lastProgress.current = batch.progress
  })
  useEffect(() => {
    if (!batch.running) {
      if (batch.active) setWaiting(false)
      return
    }
    const timer = window.setTimeout(() => setWaiting(true), 180)
    return () => clearTimeout(timer)
  }, [batch.running, batch.active])
  const { all, box, items, messages } = batch.active && !batch.progress ? batch : previous.current
  const progress = batch.active ? batch.progress : lastProgress.current
  const { apply } = batch
  const [confirm, setConfirm] = useState(false)
  const [menu, setMenu] = useState<Menu>()
  const panel = useDeparture(menu, box.id, popupExitMs)
  const present = !!items.length
  const context = present ? items : messages
  const trash = context.length > 0 && context.every(m => m.folder === 'trash')
  const restore = trash || (context.length > 0 && context.every(m => m.folder === 'junk'))
  const archived = context.length > 0 && context.every(m => m.folder === 'archive')
  const starred = present && items.every(m => m.starred)
  const unread = !present || items.some(m => m.unread)
  const selectedCount = items.length === 1 ? tr("已选 1 封") : tr("已选 {count} 封", { count: items.length })
  const pill = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!batch.active) {
      setMenu(undefined)
      setConfirm(false)
    } else if (!progress && !document.activeElement?.closest('.open-message')) {
      pill.current?.focus({ preventScroll: true })
    }
  }, [batch.active, !!progress])
  const host = (panel?.anchor ?? batch.trigger.current)?.closest('.mail')
  function move(folder: Folder) {
    setMenu(undefined)
    void apply({ folder })
  }
  return (
    <>
      <GlassToolbar kind="batch" inert={!!progress} data-waiting={waiting && !!progress}>
        <Icon ref={pill} icon={all ? CheckSquare : present ? MinusSquare : Square} className="batch-button"
          label={all ? tr("取消全选") : tr("全选当前结果")} aria-pressed={all ? true : present ? 'mixed' : false}
          onClick={() => batch.enter(!all)} />
        <span role="status" className="batch-count" aria-label={selectedCount} aria-atomic data-count={items.length}>
          <span>{selectedCount}</span>
        </span>
        {!trash && <>
          <Icon className="batch-button" icon={unread ? MailOpen : Mail} label={unread ? tr("标为已读") : tr("标为未读")}
            disabled={!present} onClick={() => apply({ flag: 'unread', value: !unread })} />
          <Icon className="batch-button" icon={Star} label={starred ? tr("取消星标") : tr("添加星标")} aria-pressed={starred}
            disabled={!present} onClick={() => apply({ flag: 'starred', value: !starred })} />
        </>}
        <Icon className="batch-button" icon={restore ? Undo2 : archived ? ArchiveRestore : Archive}
          label={restore ? tr("恢复邮件") : archived ? tr("取消归档") : tr("归档")} disabled={!present}
          onClick={() => apply({ folder: restore ? 'restore' : archived ? 'inbox' : 'archive' })} />
        <Icon className="batch-button" icon={FolderInput} label={tr("移至文件夹")} disabled={!present}
          aria-expanded={!!menu} onClick={e => setMenu(menu ? undefined : { type: 'move', anchor: e.currentTarget })} />
        {!trash && <Icon className="batch-button batch-trash" icon={Trash2} label={tr("移至回收站")}
          aria-haspopup="dialog" disabled={!present} onClick={() => setConfirm(true)} />}
        <Icon className="batch-button batch-close" icon={X} label={tr("退出批量选择")} onClick={batch.exit} />
      </GlassToolbar>
      {waiting && progress && <div className="batch-progress">
        <span role="status">
          {progress.stopping ? tr("正在停止") : tr("正在处理")} · {progress.count} / {progress.total}
        </span>
        <button className="ico batch-button batch-stop" autoFocus aria-disabled={progress.stopping} onClick={batch.stop}>
          {tr("停止")}
        </button>
      </div>}
      {panel && host && createPortal(
        <Popover menu={panel} exiting={!menu} close={() => setMenu(undefined)}>
          <h3>{tr("移至文件夹")}</h3>
          {destinations(box, items).map(folder => {
            const Glyph = folder === 'inbox' ? Inbox : folder === 'archive' ? Archive : folder === 'sent' ? Send : FolderIcon
            return <button key={folder} onClick={() => move(folder)}><Glyph /><span dir="auto">{folderName(box, folder)}</span></button>
          })}
        </Popover>, host,
      )}
      {confirm && host && createPortal(
        <PanelConfirmation title={items.length === 1 ? tr("将 1 封邮件移至回收站？") : tr("将 {count} 封邮件移至回收站？", { count: items.length })}
          className="pref-confirm" action={tr("移至回收站")} onDismiss={() => setConfirm(false)} onConfirm={() => move('trash')}>
          {items.length === 1 ? tr("你可以在回收站中恢复这封邮件。") : tr("你可以在回收站中恢复这些邮件。")}
        </PanelConfirmation>, host,
      )}
    </>
  )
}

export function BatchBar({ batch }: { batch: Batch }) {
  const bar = useRef<HTMLDivElement>(null)
  const retained = useDeparture(batch.active || undefined, batch.box.id, popupExitMs)
  usePopupMotion(bar, batch.active, 'contacts')
  if (!retained) return null
  return <div id="batch-actions" className="batch-bar" ref={bar} inert={!batch.active}
    data-leaving={!batch.active} role="group" aria-label={tr("批量操作")}>
    <BatchControls batch={batch} />
  </div>
}
