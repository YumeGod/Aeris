import { t as tr } from '../locales/i18n.ts'
import { belongs, folderName, isCustom, patchMessage, rowsFor, type Session } from '../domain/mail.ts'
import type { Draft, Folder, Mailbox, Message } from '../domain/model'
import type { MailboxView } from '../features/mailbox/useMailboxView'
import type { Notice } from './useMailboxAlerts'
import type { ReturnIndex } from './useMailboxLayout'
import type { useWebmail } from './useWebmail'

interface MessageOptions {
  box: Mailbox
  session: Session
  message?: Message
  model: Pick<MailboxView, 'directory' | 'rows'>
  busy: boolean
  offline: boolean
  web: Pick<ReturnType<typeof useWebmail>, 'flag' | 'search' | 'move' | 'purge' | 'read' | 'report'>
  edit: (box: Mailbox) => void
  navigate: (patch: Partial<Session>) => void
  connect: (account: Mailbox) => void
  closeMenu: () => void
  returnIndex: ReturnIndex
  setMoving: (value: boolean) => void
  setPurging: (value: Message | Draft) => void
  setNotice: (notice: Notice) => void
}

// Row shortcuts, reader controls and keyboard actions all operate on the
// same render's selection. A move may assign a different ID on the server.
export function messageActions({
  box, session, message, model, busy, offline, web, edit, navigate, connect,
  closeMenu, returnIndex, setMoving, setPurging, setNotice,
}: MessageOptions) {
  const { selected, writing, view, query } = session
  const { directory, rows } = model

  function readMessage(item?: Message) {
    if (!item || offline) return
    if (item.loaded === false) void web.read(item)
    else if (item.unread) void web.flag(item, 'unread', false)
  }

  function changeMessage(patch: Partial<Message>) {
    if (!message || busy) return
    if (offline && (patch.starred !== undefined || patch.unread !== undefined)) return connect(box)
    const next = patchMessage(box, message.id, patch)
    const updated = { ...message, ...patch }
    if (!query.trim() && !belongs(updated, view)) navigate({ selected: undefined })
    if (patch.starred !== undefined) void web.flag(message, 'starred', patch.starred)
    else if (patch.unread !== undefined) void web.flag(message, 'unread', patch.unread)
    else edit(next)
  }
  function toggleRow(item: Message, key: 'starred' | 'unread') {
    if (busy || item.folder === 'trash') return
    if (offline) return connect(box)
    const next = patchMessage(box, item.id, { [key]: !item[key] })
    if (
      item.id === selected &&
      ((key === 'unread' && !item.unread) || !rowsFor(next, session, web.search.ids).some((m) => m.id === item.id))
    ) {
      navigate({ selected: undefined })
    }
    void web.flag(item, key, !item[key])
  }
  function star() {
    if (message && message.folder !== 'trash') changeMessage({ starred: !message.starred })
  }
  function afterRemoval(item: Message, newId?: string | null) {
    if (item.id === selected || writing?.originalId === item.id) {
      navigate({
        selected: selected === item.id ? undefined : selected,
        writing: writing?.originalId === item.id ? { ...writing, originalId: newId ?? undefined } : writing,
      })
    }
    if (!writing && (!selected || selected === item.id))
      returnIndex.current = rows.findIndex(m => m.id === item.id)
  }
  async function moveRow(item: Message, to: Folder) {
    if (busy || item.folder === to) return
    closeMenu()
    if (isCustom(to) && (!directory.has(to) || directory.get(to)?.readOnly)) {
      if (item.folder !== 'trash' && item.folder !== 'junk') return
      to = 'inbox'
    }
    if (offline) return connect(box)
    const { folder, previousFolder } = item
    let movedId: string | null
    setMoving(true)
    try {
      movedId = await web.move(item, to)
    } catch (e) {
      web.report(e)
      return
    } finally { setMoving(false) }
    afterRemoval(item, movedId)
    setNotice({
      text: to === 'trash' ? tr("已移至回收站") : to === 'archive' ? tr("已归档")
        : folder === 'archive' && to === 'inbox' ? tr("已取消归档，移回收件箱")
        : (folder === 'trash' || folder === 'junk' ? tr("已恢复到「") : tr("已移至「")) + folderName(box, to) + tr("」"),
      undo: movedId ? { id: movedId, folder, previousFolder, reopen: selected === item.id } : undefined,
    })
  }
  function requestRemoval(item: Message | Draft) {
    if (busy) return
    if (!('mode' in item)) {
      if (item.folder !== 'trash') return
      if (offline) return connect(box)
    }
    closeMenu()
    setPurging(item)
  }
  async function purge(purging: Message) {
    if (busy) return
    setMoving(true)
    try {
      await web.purge(purging)
      afterRemoval(purging)
      setNotice({ text: tr("邮件已永久删除") })
    } catch (error) {
      web.report(error)
    } finally { setMoving(false) }
  }
  async function undo(move: NonNullable<Notice['undo']>) {
    if (busy) return
    const { id, folder, previousFolder, reopen } = move
    const item = box.messages.find(m => m.id === id)
    if (!item) return setNotice({ text: tr("这封邮件已变动，请同步后查看。") })
    setMoving(true)
    try {
      const newId = await web.move(item, folder, previousFolder)
      setNotice({ text: tr("已撤销移动") })
      if (writing?.originalId === id) navigate({ writing: { ...writing, originalId: newId ?? undefined } })
      if (reopen && !writing && !selected && newId && view === folder) {
        navigate({ selected: newId })
        if (item.loaded === false) void web.read({ ...item, id: newId })
      }
    } catch (e) { web.report(e) }
    finally { setMoving(false) }
  }
  function toggleTag(tag: string) {
    if (!message) return
    const before = message.tags
    changeMessage({ tags: before.includes(tag) ? before.filter((t) => t !== tag) : [...before, tag] })
  }

  return { readMessage, changeMessage, toggleRow, star, moveRow, requestRemoval, purge, undo, toggleTag }
}
