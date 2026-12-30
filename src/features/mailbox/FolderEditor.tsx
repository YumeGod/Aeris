import { t as tr } from '../../locales/i18n.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { Check, Folder, FolderPlus, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Icon } from '../../components/Controls'
import { PanelConfirmation } from '../../components/PanelConfirmation'
import { dismissDialog, useDialog } from '../../components/dialog'
import { GlassDialog } from '../../components/GlassDialog'
import { revealNewFolder } from '../../motion/listLayout'
import { useFluidList } from '../../components/useFluidList'
import type { FolderAction } from '../../domain/folderChanges'
import type { CustomFolderId, Mailbox, MailFolder } from '../../domain/model'

export function FolderEditor({ box, close, apply }: {
  box: Mailbox
  close: (created?: CustomFolderId) => void
  apply: (action: FolderAction, id?: CustomFolderId, name?: string) => Promise<CustomFolderId | undefined>
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const editor = useRef<HTMLInputElement>(null)
  const { list, stack } = useFluidList(box.folders)
  const [created, setCreated] = useState<CustomFolderId>()
  const [active, setActive] = useState<MailFolder>()
  const [remove, setRemove] = useState<MailFolder>()
  const [name, setName] = useState('')
  const [problem, setProblem] = useState('')
  const [pending, setPending] = useState(false)
  const [composing, setComposing] = useState(false)
  const trimmed = name.trim()
  const disabled = !trimmed || pending || composing || trimmed === (active?.leaf ?? active?.name)
  const dismiss = () => { if (!pending) dismissDialog(modal.current, () => close(created)) }
  useDialog(modal)
  useLayoutEffect(() => {
    if (created) revealNewFolder(list.current, created)
  }, [created, list])
  useLayoutEffect(() => {
    if (!pending) editor.current?.select()
  }, [active, pending])

  useLayoutEffect(() => {
    // The account can sync while this panel is open on another device.
    if (active && !pending && !box.folders?.some(f => f.id === active.id)) {
      setActive(undefined)
      setName('')
      setProblem(tr("文件夹已变动，请重新选择。"))
    }
  }, [box.folders, active, pending])

  function edit(folder?: MailFolder) {
    setActive(folder)
    setName(folder?.leaf ?? folder?.name ?? '')
    setProblem('')
    editor.current?.focus()
  }

  async function save(deleting?: MailFolder) {
    if (pending || (!deleting && disabled)) return
    setPending(true)
    setProblem('')
    try {
      const target = deleting ?? active
      const id = await apply(deleting ? 'delete' : active ? 'rename' : 'create', target?.id, deleting ? undefined : trimmed)
      if (!target || target.id === created) setCreated(id)
      if (!deleting || deleting.id === active?.id) edit()
    } catch (e) {
      setProblem(e instanceof Error ? e.message : tr("操作失败，请同步后重试。"))
    } finally { setPending(false) }
  }

  return (
    <GlassDialog className="tag-edit folder-editor" ref={modal} aria-label={tr("管理文件夹")}
      onRequestClose={dismiss}>
      <div className="label-content" aria-busy={pending}>
        <header className="aeris-panel-head">
          <div><h2>{tr("管理文件夹")}</h2><p>{box.label} · {box.email}</p></div>
          <Icon label={tr("关闭文件夹管理")} icon={X} onClick={dismiss} disabled={pending} />
        </header>
        <div className="label-stack" ref={stack}>
          <ul className="label-list" aria-label={tr("自定义文件夹")} hidden={!box.folders?.length} ref={list}>
            {box.folders?.map(folder => {
              const reason = folder.readOnly ? tr("只读") : folder.hasChildren ? tr("含子文件夹") : ''
              return <li key={folder.id} data-folder={folder.id} data-active={folder.id === (remove ?? active)?.id}>
                <button className="label-edit" aria-label={tr("重命名文件夹") + " " + folder.name}
                  disabled={pending || !!reason} aria-current={active?.id === folder.id || undefined}
                  onClick={() => edit(folder)}>
                  <Folder aria-hidden /><span dir="auto">{folder.name}</span>
                  {reason ? <small>{reason}</small> : <Pencil aria-hidden />}
                </button>
                {!reason && <Icon className="label-remove" icon={Trash2} label={tr("删除文件夹") + " " + folder.name}
                  disabled={pending} onClick={() => setRemove(folder)} />}
              </li>
            })}
          </ul>
        </div>
        <form onSubmit={e => { e.preventDefault(); void save() }}>
          <label className="label-field">
            {active ? <Pencil size={17} aria-hidden /> : <FolderPlus size={18} aria-hidden />}
            <input ref={editor} aria-label={tr("文件夹名称")} dir="auto" autoComplete="off" enterKeyHint="done"
              maxLength={80} disabled={pending} placeholder={active ? tr("文件夹名称") : tr("新文件夹名称")}
              value={name} onChange={e => { setName(e.target.value); setProblem('') }}
              onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
              onBlur={() => setComposing(false)} />
          </label>
          {problem && <small className="label-error" role="alert">{problem}</small>}
          <footer className="aeris-panel-actions">
            {active && <button type="button" onClick={() => edit()} disabled={pending}>{tr("取消")}</button>}
            <button type="submit" className="panel-primary" disabled={disabled}>
              {active ? <Check size={16} aria-hidden /> : <Plus size={16} aria-hidden />}
              {pending ? tr("正在同步…") : active ? tr("保存") : tr("新建文件夹")}
            </button>
          </footer>
        </form>
      </div>
      {remove && <PanelConfirmation className="label-confirm" title={<>{tr("删除「")}<bdi>{remove.name}</bdi>{tr("」？")}</>}
        action={tr("确认删除")} onConfirm={() => void save(remove)} onDismiss={() => setRemove(undefined)}>
        {tr("仅可删除空文件夹。删除后，其他设备也会同步此更改。")}
      </PanelConfirmation>}
    </GlassDialog>
  )
}
