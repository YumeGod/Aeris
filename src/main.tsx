import { t as tr, language, serverText } from './i18n.ts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import {
  Archive,
  BellRing,
  CalendarClock,
  FileCode2,
  Printer,
  BookUser,
  ChevronLeft,
  Folder as FolderIcon,
  FolderCog,
  FolderInput,
  ShieldAlert,
  Check,
  ChevronDown,
  ChevronsUpDown,
  Paperclip,
  Plus,
  CircleAlert,
  FilePenLine,
  Inbox,
  ListFilter,
  Mail,
  MailPlus,
  CloudOff,
  RefreshCw,
  CheckCircle2,
  Search,
  Send,
  Settings2,
  SquarePen,
  Star,
  Tags,
  Trash2,
} from 'lucide-react'
import { motionStyle } from './motion'
import { useNight } from './useNight'
import { InterfaceTools } from './LanguageSwitch'
import { loginTheme, rememberLoginTheme } from './loginTheme'
import { useReflections } from './surfaces'
import { usePopupOptics } from './popupOptics'
import { createGlass } from './glass'
import { UndoLabel } from './TimePicker'
import { Agenda, Remind, Templates } from './Agenda'
import { useAgenda, type Section } from './useAgenda'
import { insertTemplate, reminderMessage, restoreQueued, type Payload, type Job } from './planner'
import { LetterTools, type LetterTool } from './LetterTools'
import { Composer } from './Composer'
import { useSecurityAlerts } from './SecurityAlerts'
import { PanelConfirmation, Settings } from './Settings'
import { Connect } from './Connect'
import { arrivalText } from './incoming'
import { AddressBook } from './AddressBook'
import { divider, emailAddress } from './recipients'
import { BatchBar, BatchToggle, useBatch } from './Batch'
import { useWebmail, errorText } from './useWebmail'
import { request } from './remote'
import { historyFor, partialUnreadViews } from './history'
import { Reader } from './Reader'
import { Icon, Owner, Popover, type Menu } from './Controls'
import { TagEditor } from './TagEditor'
import { Hint } from './Hint'
import { MailSearch, SearchMore } from './MailSearch'
import { MailRow, useRowCommands } from './MailRow'
import { conversationCounts } from './conversations'
import { revealRow } from './listLayout'
import { RailGroup, railDisclosure, type RailGroupHandle } from './RailGroup'
import { useFolderRail } from './useFolderRail'
import { deliveryError } from './delivery'
import { FolderEditor } from './FolderEditor'
import { movedKey, type FolderAction } from './folderChanges'
import { dismissDialog, useModalOpen } from './dialog'
import { popupExitMs, usePopupMotion } from './usePopupMotion'
import {
  DepartingPane,
  useDeparture,
  useListLayout,
  useListMode,
  useListMotion,
  useReversal,
  useRowCount,
  focusResult,
  saveListPosition,
  restoreListPosition,
  type ListPosition,
} from './transitions'
import type { CustomFolderId, Draft, Folder, Mailbox, Message, Preferences, Reminder, View } from './model'
import { glassMaterial } from './appearance'
import { AddAccount } from './Login'
import { clearProtectedDrafts, runtime, signIn } from './persistence'
import { useMailbox } from './useMailbox'
import {
  belongs,
  folderName,
  isCustom,
  restoreFolder,
  scopeFor,
  unreadCounts,
  names,
  newDraft,
  patchMessage,
  rowsFor,
  changeQuery,
  localId,
  saveDraft,
  start,
  type Session,
} from './mail'

const folders = {
  inbox: Inbox,
  starred: Star,
  drafts: FilePenLine,
  sent: Send,
  archive: Archive,
  junk: ShieldAlert,
  trash: Trash2,
}
const folderKeys = Object.keys(folders) as (keyof typeof names)[]
const scopes = { get all() { return tr("全部") }, get unread() { return tr("未读") }, get files() { return tr("附件") } }
const scopeKeys = Object.keys(scopes) as (keyof typeof scopes)[]
const compact = matchMedia('(max-width:685px)')
function observeCompact(update: () => void) {
  compact.addEventListener('change', update)
  return () => compact.removeEventListener('change', update)
}
const isCompact = () => compact.matches
interface Notice {
  job?: Job
  agenda?: Section
  text: string
  undo?: { id: string; folder: Folder; previousFolder?: Message['previousFolder']; reopen: boolean }
  resumeId?: string
  incoming?: string[]
  security?: boolean
}
export function Aeris({ initial, arriving, onEmpty, onRelogin, rain, sessionEvents }: {
  rain: ReactNode
  sessionEvents: BroadcastChannel | null
  initial: Mailbox[]
  arriving: boolean
  onEmpty: () => void
  onRelogin: (remaining: Mailbox[], reason: string) => void
}) {
  const [notice, setNotice] = useState<Notice>()
  const store = useMailbox(initial, onEmpty, text => setNotice({ text }), arriving ? loginTheme().choice : undefined)
  const { box, boxes, edit } = store
  const { id, prefs } = box
  const material = glassMaterial(prefs)
  const [sessions, setSessions] = useState<Record<string, Session>>({})
  const session = sessions[id] ?? start
  const { view, selected, writing, searching, query, unread, withFiles } = session
  const message = box.messages.find((m) => m.id === selected)
  const spread = !!(writing || message)
  const narrow = useSyncExternalStore(observeCompact, isCompact)
  const single = narrow && spread
  const searchOnPhone = narrow && searching && !spread
  const night = useNight(prefs.theme, !arriving)
  useEffect(() => { rememberLoginTheme(prefs.theme) }, [prefs.theme])
  const [menu, setMenu] = useState<Menu>()
  const [book, setBook] = useState<{ initial?: { name: string; email: string } }>()
  async function finishConnection(next:Mailbox) {
    await store.install(next)
    sessionEvents?.postMessage({ account: next.id })
    closeConnection()
    setSendError(undefined)
    navigate({ selected: undefined })
    void web.sync(false, true)
    setNotice({ text: tr("邮箱连接已更新") })
  }
  const [agenda, setAgenda] = useState<Section>()
  const [reminding, setReminding] = useState<Reminder>()
  const [templates, setTemplates] = useState(false)
  const [letterTool, setLetterTool] = useState<LetterTool>()
  const [handling, setHandling] = useState(false)
  const claiming = useRef(false)
  const draftTicket = useRef(0)
  const activeId = useRef(id)
  activeId.current = id
  useEffect(() => {
    setAgenda(undefined)
    setTemplates(false)
    setReminding(undefined)
  }, [id])
  useEffect(() => setLetterTool(undefined), [id, message?.id])
  const [settings, setSettings] = useState<boolean | 'security'>(false)
  const [folderPanel, setFolderPanel] = useState(false)
  const [tags, setTags] = useState(false)
  const [connection, setConnection] = useState<{ account?: Mailbox }>()
  const [sendError, setSendError] = useState<string>()
  const [moving, setMoving] = useState(false)
  const [purging, setPurging] = useState<Message | Draft>()
  const removingDraft = purging && 'mode' in purging
  const [discarding, setDiscarding] = useState(false)
  const [arrivals, setArrivals] = useState<{ account: string; ids: string[] }>()
  const web = useWebmail(store, text => setNotice({ text }), session, ids => {
    setArrivals(previous => ({ account: id, ids: previous?.account === id ? [...previous.ids, ...ids] : ids }))
  })
  const busy = store.busy || web.sending || moving || discarding
  const plans = useAgenda(box, !!runtime.outbox && !!web.connected && !store.expired, !!agenda, () => void web.sync(false, true))
  const agendaLabel = runtime.outbox ? tr("发送与提醒") : tr("稍后提醒")
  const alarm = message && prefs.reminders?.find(r => reminderMessage(r, [message]))
  const offline = web.connected === false || store.expired
  const canEditConnection = !!runtime.login?.allowImap && !box.remote?.provider &&
    !(runtime.login.domain && box.email.toLowerCase().endsWith('@' + runtime.login.domain))
  const refreshing = web.syncing && !web.paging
  const syncLabel = offline ? tr("重新连接邮箱") : web.paging ? tr("正在载入更早的邮件") : refreshing ? tr("正在同步邮件") : tr("同步邮件")
  const ConnectionIcon = offline || web.error ? CloudOff : RefreshCw
  function leaveExpiredSession() {
    if (store.protectDrafts()) onRelogin([], tr("此页面暂存了未保存的草稿，请用原邮箱和密码重新登录。"))
    else window.location.replace('/')
  }
  useEffect(() => {
    if (!runtime.hosted || !sessionEvents) return
    const signedOut = (event: MessageEvent) => {
      if (event.data?.removed) {
        const removed = event.data.account
        if (!store.get(removed)) return
        if (removed === id) {
          setSettings(false)
          setConnection(undefined)
          setPurging(undefined)
          setTags(false)
          setFolderPanel(false)
          setMenu(undefined)
          setSendError(undefined)
        }
        setSessions(old => { const next = { ...old }; delete next[removed]; return next })
        void store.remove(removed)
      } else if (event.data?.all || store.get(event.data?.account)) leaveExpiredSession()
    }
    sessionEvents.addEventListener('message', signedOut)
    return () => sessionEvents.removeEventListener('message', signedOut)
  }, [boxes, id])
  useEffect(() => {
    if (!runtime.hosted || !offline) return
    // A hosted session is the only authority for access to a cached mailbox.
    leaveExpiredSession()
  }, [offline])
  function connect(account?: Mailbox) {
    setMenu(undefined)
    setNotice(undefined)
    setConnection({ account })
  }
  function closeConnection() {
    dismissDialog(root.current?.querySelector<HTMLDialogElement>('.aeris-connect[open]') ?? null,
      () => setConnection(undefined))
  }
  function refresh() {
    if (offline) connect(box)
    else if (!web.syncing) void web.sync()
  }
  const panel = useDeparture(menu, id, popupExitMs)
  const toast = useDeparture(notice, id, popupExitMs)
  const toastRef = useRef<HTMLDivElement>(null)
  const [hoveredToast, setHoveredToast] = useState<Notice>()
  const [focusedToast, setFocusedToast] = useState<Notice>()
  const [suggestion, setSuggestion] = useState(-1)
  const [showReply, setShowReply] = useState(false)
  const root = useRef<HTMLElement>(null)
  useReflections(root)
  const { opaque } = usePopupOptics(root)
  const glass = useRef<ReturnType<typeof createGlass> | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLElement>(null)
  const { split, pending: pendingLayout } = useListMode(list, spread, narrow, id)
  const rail = useFolderRail(id, view, split)
  const groups = useMemo(() => ({
    folders: railDisclosure(id, 'folders'),
    tags: railDisclosure(id, 'tags'),
  }), [id])
  const folderGroup = useRef<RailGroupHandle>(null)
  const tagGroup = useRef<RailGroupHandle>(null)
  const returnIndex = useRef<number | 'compose' | undefined>(undefined)
  const positions = useRef(new Map<string, ListPosition>())
  const search = useRef<HTMLInputElement>(null)
  const focusSearch = useRef(false)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const cancelSwipe = () => {
    touch.current = null
    const el = root.current!
    el.removeAttribute('data-swiping')
    el.style.removeProperty('--drag')
    el.style.removeProperty('--drag-alpha')
  }
  const searchScope = scopeFor(session)
  const scopeLabel = searchScope === 'all' ? tr("全部邮件") : folderName(box, searchScope)
  const directory = useMemo(() => new Map(box.folders?.map(f => [f.id, f])), [box.folders])
  const directories = useMemo<Folder[]>(() =>
    ['inbox', 'sent', 'archive', ...directory.keys(), 'junk', 'trash'], [directory])
  const listKey = id + '/' + searchScope + '/' + view + '/' + unread + '/' + withFiles + '/' + query
  const location = (split ? 'split/' : 'list/') + listKey
  const today = new Date().toDateString()
  const rows = useMemo(() => rowsFor(view === 'drafts' ? { ...box, drafts: web.drafts.list } : box, session, web.search.ids),
    [view === 'drafts' ? web.drafts.list : box.messages, view, query, searchScope, unread, withFiles,
      (unread || message?.searchOnly) && selected, web.search.ids])
  const rowIds = useMemo(() => rows.map(item => item.id).join('/'), [rows])
  const threadCounts = useMemo(() => conversationCounts(box.messages), [box.messages])
  const batch = useBatch({
    box, rows, listKey, list, web, edit,
    disabled: busy || offline || !!writing || view === 'drafts',
    onEnter: () => {
      setMenu(undefined)
      if (message) navigate({ selected: undefined })
      setSuggestion(-1)
    },
    onBusy: setMoving, notify: text => setNotice({ text }),
  })
  const rowCommands = useRowCommands({
    onOpen: open,
    onFetchFiles: async item => {
      if (item.partial) {
        setNotice({ text: tr("邮件超过 30 MiB，请在原邮箱下载附件。") })
        return false
      }
      if (offline) { connect(box); return false }
      return web.fetchFiles(item)
    },
    onToggle: toggleRow,
    onMove: moveRow,
    onRemove: requestRemoval,
  })
  const outsideScope =
    !rows.length && query.trim() && (unread || withFiles)
      ? rowsFor(box, { ...session, unread: false, withFiles: false }, web.search.ids).length
      : 0
  const current = writing ? (view === 'drafts' ? writing.id : writing.originalId) : selected
  const index = rows.findIndex((m) => m.id === current)
  const viewTitle = view.startsWith('tag:')
    ? box.tags.find((t) => t.id === view.slice(4))?.name
    : isCustom(view) ? folderName(box, view) : names[view as keyof typeof names]
  const totals = useMemo(() => unreadCounts(box.messages, box.unreadCounts), [box.messages, box.unreadCounts])
  const count = (v: View) => v === 'drafts' ? web.drafts.list.length : totals.get(v) ?? 0
  const partial = useMemo(() => partialUnreadViews(box), [box.history, box.skippedFolders, box.unreadCounts, box.tags])
  const tallyText = (v: View) => (v === 'drafts' ? web.drafts.truncated : partial.has(v)) ? count(v) + '+' : count(v)
  const tallyDescription = (v: View) => !count(v) ? undefined : v === 'drafts' ? tallyText(v) + " " + tr("封草稿")
    : (partial.has(v) ? tr("已载入的邮件中有") + " " : '') + count(v) + " " + tr("封未读")
  const hasHistory = !web.search.active && !!box.remote && !!historyFor(box, view) &&
    (!unread || partial.has(view) || count(view) > 0)
  const historyButton = hasHistory && (
    <button type="button" className={`history-page ${rows.length ? 'liquid-control' : 'empty-action'}`}
      disabled={web.syncing} aria-busy={web.paging === view} onClick={() => offline ? connect(box) : void web.sync(true)}>
      <ChevronDown aria-hidden />
      <RefreshCw aria-hidden />
      <span>{offline ? tr("重新连接") : web.paging === view ? tr("正在载入…") : tr("载入更早的邮件")}</span>
    </button>
  )
  const failed = store.state === 'failed'
  usePopupMotion(toastRef, failed || !!notice, 'notice')
  const EmptyIcon = query.trim()
    ? Search
    : withFiles
      ? Paperclip
      : unread
        ? Mail
        : (folders[view as keyof typeof folders] ?? (isCustom(view) ? FolderIcon : Tags))
  const preparing = !!box.remote && !box.lastSync && !web.error && !offline
  const pendingFolder = isCustom(view) && box.skippedFolders?.includes(view) && !query.trim()
  const emptyHistory = withFiles ? tr("已载入的邮件中没有附件")
    : unread && count(view) && !partial.has(view) ? tr('还有 {count} 封更早的未读邮件', { count: count(view) })
    : unread ? tr("已载入的邮件中没有未读邮件")
    : view === 'starred' ? tr("已载入的邮件中没有星标邮件") : tr("还有更早的邮件可供查看")
  const emptyText = view === 'drafts' && web.drafts.loading ? tr("正在同步草稿…")
    : view === 'drafts' && web.drafts.error ? tr("未能读取原邮箱草稿")
    : pendingFolder ? web.error || (offline ? tr("邮箱已断开，可以重新连接") : tr("正在同步文件夹…"))
    : web.search.busy ? tr("正在搜索邮箱…")
    : web.search.error ? web.search.error
    : box.remote && view !== 'drafts' && !query && !box.messages.length &&
    (preparing || refreshing || web.error || offline)
    ? (preparing || refreshing ? tr("正在同步邮件…") : web.error || tr("邮箱已断开，可以重新连接"))
    : query.trim()
    ? outsideScope
      ? unread ? tr('未读邮件中没有匹配结果') : tr('带附件的邮件中没有匹配结果')
      : tr("没有找到相关邮件")
    : hasHistory ? emptyHistory
    : withFiles
      ? tr("没有带附件的邮件")
      : unread
        ? tr("没有未读邮件")
        : view === 'drafts'
          ? tr("暂无草稿")
          : view === 'starred'
            ? tr("还没有星标邮件")
            : tr("暂无邮件")

  function navigate(changes: Partial<Session>) {
    if (busy) return
    draftTicket.current++
    if ('writing' in changes) setSendError(undefined)
    if (notice?.resumeId) setNotice(undefined)
    setMenu(undefined)
    setSuggestion(-1)
    setShowReply(false)
    setSessions((old) => ({ ...old, [id]: { ...session, ...changes } }))
  }
  function folder(next: View) {
    navigate({ ...start, view: next, searchScope: undefined, writing: undefined, selected: undefined })
  }
  // A folder can also be removed or renamed from another mail client.
  useEffect(() => {
    if (!box.folders || busy) return
    const missing = (value: string) => isCustom(value) && !directory.has(value)
    if (missing(view) || missing(searchScope)) {
      setMenu(undefined)
      setSessions(old => ({ ...old, [id]: { ...session, view: missing(view) ? 'inbox' : view,
        searchScope: undefined, selected: message?.id } }))
    }
  }, [box.folders, view, searchScope, busy, id])
  function chooseScope(next: Folder | 'all') {
    // Changing scope, like changing a keyword, only updates the results.
    // Keep the reader in place until the user opens another result.
    navigate({ searchScope: next })
    if (!query.trim()) search.current?.focus({ preventScroll: true })
  }
  const selectedScope = unread ? 'unread' : withFiles ? 'files' : 'all'
  function filter(scope: keyof typeof scopes) {
    navigate({
      unread: scope === 'unread',
      withFiles: scope === 'files',
      selected: undefined,
      writing: undefined,
    })
  }
  function toggle(type: Menu['type'], anchor: HTMLElement) {
    setMenu(menu?.type === type ? undefined : { type, anchor })
  }
  function choose(next: string) {
    if (next === id) {
      setMenu(undefined)
      return
    }
    setNotice(undefined)
    setSuggestion(-1)
    setMenu(undefined)
    setShowReply(false)
    setSendError(undefined)
    draftTicket.current++
    store.select(next)
  }
  function back() {
    if (writing) {
      const saved = box.drafts.some((draft) => draft.id === writing.id)
      navigate({ writing: undefined })
      if (saved && !failed) setNotice({ text: tr("已收起至草稿箱"), resumeId: writing.id })
    } else navigate({ selected: undefined })
    if (!writing || !selected) {
      if (index >= 0) returnIndex.current = index
      else if (writing) returnIndex.current = 'compose'
    }
  }
  function open(item: Message | Draft) {
    if ('mode' in item) {
      if (writing?.id === item.id) {
        // Editing the current row should return to the mounted editor and preserve its caret.
        const field = deliveryError(writing)?.field ?? (!writing.subject.trim() ? 'subject' : 'body')
        root.current?.querySelector<HTMLElement>(field === 'body' ? '.am-compose .am-body'
          : `.am-compose [name="${field}"]`)?.focus()
        return
      }
      if (item.envelopeOnly) {
        if (offline) return connect(box)
        const ticket = ++draftTicket.current
        void web.drafts.open(item).then(draft => {
          if (ticket === draftTicket.current && activeId.current === id)
            navigate({ selected: undefined, writing: draft, searching: !!query })
        }, error => {
          if (ticket === draftTicket.current && activeId.current === id) web.report(error)
        })
      } else navigate({ selected: undefined, writing: item, searching: !!query })
    } else {
      navigate({ selected: item.id, writing: undefined, searching: !!query })
      if (item.loaded === false && !offline) void web.read(item)
      else if (item.unread && !offline) void web.flag(item, 'unread', false)
    }
  }
  function step(n: number) {
    if (index < 0 && spread) return
    const next = rows[index < 0 ? (n < 0 ? rows.length - 1 : 0) : index + n]
    if (next) open(next)
  }
  function startDraft(mode: Draft['mode'], address?: string) {
    if (busy) return
    const original = mode === 'new' ? undefined : message
    if (original?.loaded === false) return
    if (mode === 'forward' && original?.partial) return setNotice({ text: serverText(original.partial) })
    const existing = original && box.drafts.find((d) => d.mode === mode && d.originalId === original.id)
    const draft = existing ?? newDraft(box, mode, original)
    // Prefilled addresses and quoted text alone should not create a draft.
    navigate({ writing: address ? { ...draft, to: address } : draft })
    setNotice(undefined)
  }
  function changeDraft(draft: Draft) {
    const current = store.get(id) ?? box
    const next = web.drafts.stage(current, draft)
    navigate({ writing: next })
    edit(saveDraft(current, next), draft.files === writing?.files)
  }
  function editPrefs(patch: Partial<Preferences>) {
    const current = store.get(id)
    if (current) edit({ ...current, prefs: { ...current.prefs, ...patch } })
  }
  function openAgenda(section?: Section) {
    setMenu(undefined)
    setAgenda(!runtime.outbox ? 'reminders' : section ?? (plans.due.length || (prefs.reminders?.length && !plans.jobs.length) ? 'reminders' : 'jobs'))
  }
  function setReminder(old: Reminder, item?: Reminder) {
    const rows = (store.get(id)?.prefs.reminders || []).filter(row => row.id !== old.id)
    editPrefs({ reminders: item ? [item, ...rows] : rows })
    if (!agenda) setNotice({ text: item ? tr("提醒已保存") : tr("已取消提醒"), agenda: 'reminders' })
  }
  function remind(item: Message) {
    setMenu(undefined)
    if (!alarm && (prefs.reminders?.length || 0) >= 200)
      return setNotice({ text: tr("已有 200 条提醒，请先完成部分提醒"), agenda: 'reminders' })
    setReminding(alarm || {
      id: localId(), messageId: item.id, internetId: item.internetId?.slice(0, 1000),
      subject: item.subject.slice(0, 256), from: (item.from || item.email).slice(0, 128), at: 0,
    })
  }
  async function handleJob(job: Job, clear = false) {
    if (claiming.current) return
    claiming.current = true
    setHandling(true)
    try {
      const payload = { id: job.id }
      if (!clear) {
        const { draft } = await request<{ draft: Payload }>(box, 'outbox/cancel', payload)
        const current = store.get(id)
        if (!current) return
        // A cancelled letter remains recoverable until the draft has actually been saved.
        const key = 'restored-' + job.id.slice(-110)
        const restored = current.drafts.find(d => d.id === key) || web.drafts.stage(current, restoreQueued(draft, key))
        edit(saveDraft(current, restored))
        await store.settle()
        if (activeId.current === id) {
          if (!writing && !busy) navigate({ writing: restored, selected: undefined })
          if (agenda) dismissDialog(root.current?.querySelector<HTMLDialogElement>('.plan-panel[open]') ?? null, () => setAgenda(undefined))
          setNotice({ text: job.status === 'pending' ? tr("已撤销发送，已存入草稿箱") : tr("已取回草稿") })
        }
      }
      await request(box, 'outbox/dismiss', payload)
      if (activeId.current === id) plans.change(job.id)
    } catch (e) {
      if (activeId.current === id) {
        plans.refresh()
        if (agenda) throw e
        setNotice({ text: errorText(e), agenda: 'jobs' })
      }
    } finally {
      claiming.current = false
      setHandling(false)
    }
  }
  async function sendDraft(at?: number) {
    if (!writing || busy) return
    setSendError(undefined)
    if (offline) {
      setSendError(tr("邮箱连接已断开。重新连接后，请再次确认发送。"))
      connect(box)
      return
    }
    try {
      if (runtime.outbox && (at || prefs.undoSeconds)) {
        const job = await web.send(writing, at ? { at } : { delay: prefs.undoSeconds! })
        if (activeId.current !== id) return
        plans.change(job.id, job)
        navigate({ writing: undefined })
        if (job.status !== 'pending') setNotice({ text: tr("请核对投递记录"), agenda: 'jobs' })
        else if (job.warning) setNotice({ text: serverText(job.warning), job })
        else if (at) setNotice({ text: tr("已安排定时发送"), agenda: 'jobs' })
        else setNotice({ text: prefs.undoSeconds + " " + tr("秒后发送"), job })
        return
      }
      const result = await web.send(writing)
      void web.sync(false, true)
      navigate({ writing: undefined })
      setShowReply(!!(message && writing.threadId === message.threadId))
      setNotice({ text: result.rejected.length
        ? tr("部分收件人未接受，已为他们单独保留草稿")
        : serverText(result.warning || '') || tr("已提交给发件服务器") })
    } catch (error) {
      setSendError(errorText(error))
    }
  }
  async function discardDraft(draft: Draft) {
    if (busy) return
    if (notice?.resumeId === draft.id) setNotice(undefined)
    setDiscarding(true)
    draftTicket.current++
    const committed = await web.discard(draft).catch(error => { web.report(error); return false })
    setDiscarding(false)
    if (committed) {
      // A different draft may still be open on the right.
      if (writing?.id === draft.id) navigate({ writing: undefined })
      if (view === 'drafts') {
        setSuggestion(-1)
        const removed = rows.findIndex(row => row.id === draft.id)
        if (removed >= 0) returnIndex.current = removed
      }
      setNotice({ text: tr("草稿已丢弃") })
    }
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
    setMenu(undefined)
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
    setMenu(undefined)
    setPurging(item)
  }
  async function confirmPurge() {
    if (busy || !purging) return
    if ('mode' in purging) return discardDraft(purging)
    setMoving(true)
    try {
      await web.purge(purging)
      afterRemoval(purging)
      setNotice({ text: tr("邮件已永久删除") })
    } catch (error) {
      web.report(error)
    } finally { setMoving(false) }
  }
  async function undo() {
    if (!notice?.undo || busy) return
    const { id, folder, previousFolder, reopen } = notice.undo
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
  function openFolders() {
    setMenu(undefined)
    if (offline) return connect(box)
    setFolderPanel(true)
  }
  async function applyFolder(action: FolderAction, from?: CustomFolderId, name?: string) {
    const result = await web.manageFolder(action, from, name)
    if (from) {
      const change = { from, to: result.id }
      navigate({
        view: view === from ? result.id ?? 'inbox' : view,
        searchScope: searchScope === from ? result.id : session.searchScope,
        selected: selected && movedKey(selected, change),
        writing: writing?.originalId ? { ...writing, originalId: movedKey(writing.originalId, change) } : writing,
      })
    }
    setNotice({ text: action === 'create' ? tr("文件夹已新建") : action === 'delete' ? tr("文件夹已删除") : tr("文件夹已重命名") })
    return result.id
  }
  function closeFolders(created?: CustomFolderId) {
    setFolderPanel(false)
    // Let the native dialog restore focus before revealing the new row.
    if (created) folderGroup.current?.reveal(created)
  }
  function openTags() {
    setMenu(undefined)
    setTags(true)
  }
  function applyTags(next: Mailbox) {
    edit(next)
    if (view.startsWith('tag:') && !next.tags.some((t) => 'tag:' + t.id === view)) folder('inbox')
  }
  function changeSearch(value: string) {
    navigate(changeQuery(session, message, value))
  }
  function clearSearch() {
    changeSearch('')
    search.current?.focus({ preventScroll: true })
  }
  function exitSearch() {
    search.current?.blur()
    navigate({ ...changeQuery(session, message, ''), searching: false })
    requestAnimationFrame(() => {
      const icon = root.current?.querySelector<HTMLButtonElement>('.heading .search-icon')
      if (icon?.offsetWidth) icon.focus({ preventScroll: true })
    })
  }
  function find() {
    if (searching && !single) {
      search.current?.focus({ preventScroll: true })
      search.current?.select()
      return
    }
    focusSearch.current = true
    navigate({ searching: true, ...(compact.matches ? { writing: undefined, selected: undefined } : {}) })
  }
  useLayoutEffect(() => {
    if (!focusSearch.current || !searching) return
    focusSearch.current = false
    search.current?.focus({ preventScroll: true })
    search.current?.select()
  }, [searching, spread, id])
  function suggest(cursor: number) {
    setSuggestion(cursor)
    if (cursor >= 0) list.current?.querySelector('#result-' + cursor)?.scrollIntoView({ block: 'nearest' })
  }

  // Safari may pan the visual viewport without changing the layout height
  // while a software keyboard is open. Preserve the mounted editor and caret.
  useLayoutEffect(() => {
    const screen = window.visualViewport,
      el = root.current!
    if (!screen || !(writing || searchOnPhone)) return
    const fit = () => {
      if (screen.scale !== 1) return
      el.style.height = Math.round(screen.height) + 'px'
      el.style.top = Math.round(screen.offsetTop) + 'px'
    }
    fit()
    screen.addEventListener('resize', fit)
    screen.addEventListener('scroll', fit)
    return () => {
      screen.removeEventListener('resize', fit)
      screen.removeEventListener('scroll', fit)
      el.style.removeProperty('height')
      el.style.removeProperty('top')
    }
  }, [writing?.id, searchOnPhone])
  // Finish the previous action (especially Undo) before showing new mail.
  // Keep only IDs until display so a later privacy change takes effect.
  const modalOpen = useModalOpen()
  const pauseAlerts = !!(modalOpen || agenda || reminding || templates || letterTool || notice || busy ||
    failed || book || settings || folderPanel || tags || connection || purging)
  useEffect(() => {
    if (!arrivals) return
    if (arrivals.account !== id || prefs.notifications === 'off') return setArrivals(undefined)
    if (pauseAlerts) return
    const show = () => {
      if (document.hidden) return
      const pending = new Set(arrivals.ids)
      const rows = box.messages.filter(m => pending.has(m.id) && m.folder === 'inbox' && m.unread)
      const text = arrivalText(prefs, rows)
      if (text) setNotice({ text, incoming: rows.map(m => m.id) })
      setArrivals(undefined)
    }
    if (!document.hidden) return show()
    document.addEventListener('visibilitychange', show)
    return () => document.removeEventListener('visibilitychange', show)
  }, [arrivals, id, pauseAlerts, prefs, box.messages])

  const { alert: securityAlert, announce } = useSecurityAlerts(box, !!runtime.login && !!web.connected, !!settings)
  useEffect(() => {
    if (!pauseAlerts && !document.hidden && !arriving && !arrivals && !writing) {
      const text = announce()
      if (text) setNotice({ text, security: true })
    }
  }, [pauseAlerts, arriving, arrivals, writing, announce])

  const announced = useRef(new Map<string, number>())
  useEffect(() => {
    if (pauseAlerts || document.hidden || arriving || writing || arrivals) return
    const fresh = plans.due.filter(r => announced.current.get(id + '/' + r.id) !== r.at)
    if (fresh.length) {
      for (const r of fresh) announced.current.set(id + '/' + r.id, r.at)
      setNotice({ text: fresh.length + " " + tr("封邮件到提醒时间了"), agenda: 'reminders' })
    } else if (plans.activity) {
      setNotice(plans.activity)
      plans.clear()
    }
  }, [id, pauseAlerts, arriving, writing, arrivals, plans])

  // Only hold an actionable notice while it is being used. Its replacement
  // (for example "已撤销移动") always starts with a fresh two seconds.
  const holdToast = !!(notice?.agenda || notice?.security || notice?.undo || notice?.resumeId || notice?.incoming) && (hoveredToast === notice || focusedToast === notice)
  useEffect(() => {
    if (!notice || holdToast) return
    const timer = setTimeout(() => setNotice(current => current === notice ? undefined : current), notice.job ? Math.max(0, notice.job.at - Date.now()) : 2000)
    return () => clearTimeout(timer)
  }, [notice, holdToast])
  // A horizontal phone dock has different geometry from the desktop rail.
  // Don't interpolate its padding through the desktop buttons on rotation.
  useLayoutEffect(() => {
    const host = root.current!
    const wide = matchMedia('(min-width:940px)')
    let frame = 0
    function realign() {
      cancelAnimationFrame(frame)
      host.dataset.realign = ''
      frame = requestAnimationFrame(() => {
        glass.current?.refresh()
        frame = requestAnimationFrame(() => { delete host.dataset.realign })
      })
    }
    compact.addEventListener('change', realign)
    wide.addEventListener('change', realign)
    return () => {
      cancelAnimationFrame(frame)
      compact.removeEventListener('change', realign)
      wide.removeEventListener('change', realign)
    }
  }, [])
  useLayoutEffect(() => {
    const gl = (glass.current = createGlass(root.current!, opaque))
    return () => gl.destroy()
  }, [opaque])
  useRowCount(list, split, prefs.density === 'compact', () => glass.current?.refresh())
  useLayoutEffect(() => {
    const el = list.current!
    const anchor = () =>
      positions.current.get(location) ?? (split ? positions.current.get('list/' + listKey) : undefined)
    restoreListPosition(el, anchor())
    const restore = () =>
      requestAnimationFrame(() => {
        restoreListPosition(el, anchor())
      })
    compact.addEventListener('change', restore)
    return () => compact.removeEventListener('change', restore)
  }, [location, split, prefs.density])
  useLayoutEffect(() => {
    const el = list.current!
    const row = el.querySelector<HTMLElement>('.row[aria-current=true]')
    if (!row) return
    const reveal = () => {
      if (!el.clientHeight || compact.matches) return
      revealRow(el, row)
    }
    reveal()
    const onResize = () => requestAnimationFrame(reveal)
    compact.addEventListener('change', onResize)
    return () => compact.removeEventListener('change', onResize)
  }, [current, id, prefs.density, location])
  // Restore keyboard focus and scroll before measuring the returning rows.
  useLayoutEffect(() => {
    if (split !== spread || moving || discarding) return
    const target = returnIndex.current
    returnIndex.current = undefined
    if (target === undefined || (spread && view !== 'drafts')) return
    if (target === 'compose') {
      root.current?.querySelector<HTMLElement>('.dock .compose')?.focus({ preventScroll: true })
      return
    }
    const el = list.current!
    if (el.querySelector('.open-message')) return focusResult(el, target)
    const actions = root.current!.querySelectorAll<HTMLElement>(
      '.scope [aria-pressed=true], .filter-icon, .current-folder, .heading .find input',
    )
    const visible = [...actions].filter((e) => e.offsetWidth && getComputedStyle(e).visibility === 'visible')
    const action =
      visible.find((e) => e.matches(query.trim() ? '.find input' : '.scope button, .filter-icon')) ?? visible[0]
    action?.focus({ preventScroll: true })
  }, [split, spread, id, moving, discarding])
  useListMotion(
    list,
    id + '/' + view,
    unread + '/' + withFiles + '/' + searchScope + '/' + query,
    rowIds,
    prefs.density + '/' + split,
  )
  useListLayout(list, split, listKey, pendingLayout)
  useReversal(pane, split && spread, 'transform')
  useLayoutEffect(() => {
    glass.current?.sync(prefs, night, id, !!writing)
  })
  useEffect(() => {
    // A held Escape belongs to the topmost layer that handled the first
    // press. It must not also close the draft or reader underneath.
    const ignoreRepeat = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !event.repeat || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', ignoreRepeat, true)
    return () => window.removeEventListener('keydown', ignoreRepeat, true)
  }, [])
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        busy ||
        arriving ||
        menu ||
        document.querySelector('dialog[open], .pop-select:not([inert])') ||
        e.defaultPrevented
      )
        return
      if (batch.active) return
      const field = (e.target as HTMLElement)?.closest('input,textarea,[contenteditable]')
      if (e.key === 'Escape') {
        if (searching && e.target === search.current) exitSearch()
        else if (spread) back()
        else if (searching) exitSearch()
        return
      }
      if ((e.key === '/' && !field) || ((e.metaKey || e.ctrlKey) && e.key === 'k')) {
        if (!writing) {
          e.preventDefault()
          find()
        }
        return
      }
      if (!field && (notice?.undo || notice?.job) && !e.shiftKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (notice.job) void handleJob(notice.job)
        else undo()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey || field) return
      const target = e.target as HTMLElement
      const strip = target.closest('.dock,.tools,.inbox-tools')
      if (strip && e.key.startsWith('Arrow')) {
        const items = [...strip.querySelectorAll<HTMLButtonElement>('button:enabled')].filter(
          (b) => b.offsetWidth && !b.closest('[inert]') && getComputedStyle(b).visibility === 'visible',
        )
        const cursor = items.indexOf(target as HTMLButtonElement)
        const delta = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
        items[(cursor + delta + items.length) % items.length]?.focus()
        e.preventDefault()
        return
      }
      const scope = target.closest('.scope')
      if (scope && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        const items = [...scope.querySelectorAll('button')]
        const i = items.indexOf(target as HTMLButtonElement)
        const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1
        e.preventDefault()
        items[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (i + delta + items.length) % items.length
        ]?.focus()
        return
      }
      if (writing) return
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (target.closest('.heading, .bottom, .notice, .empty, .header')) return
        const article = target.closest('article')
        if (article && article.scrollHeight > article.clientHeight) return
        e.preventDefault()
        const n = e.key === 'ArrowDown' ? 1 : -1
        if (target.closest('.row')) {
          const active = rows.findIndex(
            (m) => m.id === (e.target as HTMLElement).closest<HTMLElement>('[data-record]')?.dataset.record,
          )
          const next = active + n
          if (spread && target.matches('.open-message') && rows[next]) open(rows[next])
          focusResult(list.current, next)
        } else {
          step(n)
        }
      } else if (e.key === 'c') startDraft('new')
      else if (message && e.key.toLowerCase() === 'r') startDraft(e.shiftKey ? 'replyAll' : 'reply')
      else if (message && e.key === 's') star()
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })

  function directoryGroups(popup: boolean) {
    const item = (value: View) => popup ? undefined : 'ico nav-item' + (view === value ? ' active' : '')
    return <>
      {box.remote && <RailGroup disclosure={groups.folders} ref={popup ? undefined : folderGroup}
        count={box.folders?.length ?? 0} current={isCustom(view)}
        manage={<Icon label={tr("管理文件夹")} icon={FolderCog} onClick={openFolders} />}>
        {box.folders?.map(f => (
          <button type="button" key={f.id} data-folder={f.id} aria-pressed={view === f.id}
            className={item(f.id)} onClick={() => folder(f.id)}>
            <FolderIcon /><span dir="auto">{f.name}</span>
            {!!count(f.id) && <small className={popup ? 'tally' : 'total'} title={tallyDescription(f.id)}>{tallyText(f.id)}</small>}
          </button>
        ))}
      </RailGroup>}
      <RailGroup disclosure={groups.tags} ref={popup ? undefined : tagGroup}
        count={box.tags.length} current={view.startsWith('tag:')}
        manage={<Icon label={tr("管理标签")} icon={Plus} onClick={openTags} />}>
        {box.tags.map(t => {
          const category: View = `tag:${t.id}`
          return (
            <button type="button" key={t.id} data-folder={category} aria-pressed={view === category}
              className={item(category)} onClick={() => folder(category)}>
              <i className="dot" style={{ background: t.color }} />
              <span dir="auto">{t.name}</span>
            </button>
          )
        })}
      </RailGroup>
    </>
  }

  return (
    <main
      className="mail"
      ref={root}
      data-night={night}
      data-live="true"
      data-arriving={arriving || undefined}
      inert={arriving}
      data-writing={!!writing}
      data-searching={searching}
      data-menu={menu?.type}
      data-spread={split ? 'yes' : 'no'}
      data-arranging={spread !== split || undefined}
      data-neutral={prefs.background === 'plain'}
      data-finish="liquid"
      data-layers="on"
      data-density={prefs.density}
      data-background={prefs.background}
      data-rain={prefs.rain && !spread}
      aria-label={tr("Aeris 邮箱 ·") + " " + box.label}
      style={
        {
          ...motionStyle,
          '--body-size': prefs.fontSize + 'px',
          '--veil': material.veil,
          '--frost': material.blurPx + 'px',
          '--interaction-light': prefs.highlightStrength / 100,
          '--wave-strength': prefs.waveStrength,
        } as CSSProperties
      }
      onTouchCancel={cancelSwipe}
      onTouchMove={(e) => {
        const start = touch.current
        if (!start) return
        const { clientX, clientY } = e.touches[0]
        const dx = clientX - start.x,
          dy = Math.abs(clientY - start.y)
        if (e.touches.length > 1 || dy > Math.max(11, dx * 0.72) || dx < -5) {
          cancelSwipe()
          return
        }
        if (dx < 6) return
        const el = e.currentTarget
        const offset = 86 * (1 - Math.exp(-dx / 130))
        el.dataset.swiping = 'true'
        el.style.setProperty('--drag', offset + 'px')
        el.style.setProperty('--drag-alpha', String(1 - offset / 230))
        glass.current?.refresh()
      }}
      onTouchStart={(e) => {
        const p = e.touches[0]
        touch.current =
          compact.matches &&
          spread &&
          !menu &&
          e.touches.length === 1 &&
          p.clientX < 56 &&
          !(e.target as Element).closest('textarea,input,button,[contenteditable]') &&
          !document.querySelector('dialog[open]')
            ? { x: p.clientX, y: p.clientY }
            : null
      }}
      onTouchEnd={(e) => {
        const initial = touch.current,
          p = e.changedTouches[0]
        cancelSwipe()
        if (
          initial &&
          p.clientX - initial.x > 70 &&
          Math.abs(p.clientY - initial.y) < 45 &&
          !document.querySelector('dialog[open]')
        )
          back()
      }}
    >
      <canvas aria-hidden className="glass-canvas" />
      <div aria-hidden className="rain">
        {rain}
      </div>
      <div className="case" aria-hidden />
      <svg aria-hidden className="waterline">
        <path />
        <path className="tinywave" style={{ fill: 'none', strokeLinecap: 'round' }} opacity="0" />
      </svg>
      <nav className="dock base" aria-label={tr("邮箱操作")} inert={busy || single}>
        <div className="signature" aria-label="Aeris">
          <img src="/aeris.svg" alt="" width="36" height="36" />
          <span className="expanded">Aeris</span>
        </div>
        <button
          type="button"
          className="ico compose"
          data-tip={tr("写邮件")}
          aria-label={tr("写邮件")}
          aria-pressed={writing?.mode === 'new'}
          onClick={() => {
            if (writing?.mode === 'new')
              root.current?.querySelector<HTMLInputElement>('.am-compose [name=to]')?.focus()
            else startDraft('new')
          }}
        >
          <SquarePen />
          <span className="expanded">{tr("写邮件")}</span>
        </button>
        <div className="nav-tags" ref={rail}>
          {folderKeys.map((v) => {
            const Glyph = folders[v]
            const tally = count(v)
            return (
              <button
                type="button"
                key={v}
                aria-label={names[v]}
                aria-description={tallyDescription(v)}
                data-tip={names[v]}
                className={'ico nav-item nav-' + v + (view === v ? ' active' : '')}
                aria-pressed={view === v}
                onClick={() => folder(v)}
              >
                <Glyph />
                <span className="expanded">{names[v]}</span>
                {tally > 0 && (
                  <span className="expanded total" key={tally}>
                    {tallyText(v)}
                  </span>
                )}
              </button>
            )
          })}
          <button className="ico nav-item nav-agenda" type="button" aria-label={agendaLabel}
            aria-haspopup="dialog" data-tip={agendaLabel} data-due={plans.attention} onClick={() => openAgenda()}>
            <CalendarClock /><span className="expanded">{agendaLabel}</span>
            {plans.count > 0 && <span className="expanded total">{plans.count}</span>}
          </button>
          <div key={id} className="tag-section expanded" inert={split}>
            {directoryGroups(false)}
          </div>
        </div>
        <div className="utilities">
          <InterfaceTools compact night={night}
            onTheme={theme => edit({ ...box, prefs: { ...prefs, theme } })} />
          <Icon label={tr("通讯录")} icon={BookUser} className="contacts-button" aria-haspopup="dialog"
            onClick={() => { setMenu(undefined); setBook({}) }} />
          <Icon label={tr("设置")} icon={Settings2} className="preferences" data-alert={securityAlert ? 'unread' : undefined} onClick={() => setSettings(true)} />
        </div>
        <button
          className="account ico"
          data-tip={tr("切换账户 ·") + " " + box.label}
          aria-label={tr("切换账户 ·") + " " + box.label}
          aria-expanded={menu?.type === 'accounts'}
          onClick={(e) => toggle('accounts', e.currentTarget)}
        >
          <Owner box={box} />
          <span className="expanded account-copy">
            {box.name}
            <small title={box.email}>{box.email}</small>
          </span>
          <ChevronsUpDown className="expanded" />
        </button>
      </nav>
      <section className="pile base" aria-label={tr("邮件列表")} data-batch={batch.active || undefined} inert={single || (busy && !batch.running)}>
        <div className="heading">
          <h2>
            {query.trim() ? (
              view === 'drafts' ? <span className="results-title">{tr("搜索结果")}</span> :
                <button className="current-folder" aria-expanded={menu?.type === 'scope'}
                  aria-label={tr("搜索范围 ·") + " " + scopeLabel} onClick={e => toggle('scope', e.currentTarget)}>
                  <span key={searchScope}>{scopeLabel}</span><ChevronDown />
                </button>
            ) : (
              <button
                className="current-folder"
                aria-expanded={menu?.type === 'folders'}
                aria-label={tr("文件夹与标签 ·") + " " + viewTitle}
                aria-description={tallyDescription(view)}
                onClick={(e) => toggle('folders', e.currentTarget)}
              >
                <span key={id + view}>{viewTitle}</span>
                {count(view) > 0 && <small key={count(view)}>{tallyText(view)}</small>}
                <ChevronDown />
              </button>
            )}
          </h2>
          <div className="inbox-tools">
            <div className="actions">
              <button
                type="button"
                className={'ico mail-connection' + (refreshing ? ' is-syncing' : '')}
                aria-label={syncLabel}
                data-tip={syncLabel}
                onClick={refresh}
                aria-busy={!!web.syncing}
                aria-haspopup={offline ? 'dialog' : undefined}
              >
                <ConnectionIcon key={syncLabel} aria-hidden />
                {offline && <span>{tr("重新连接")}</span>}
              </button>
            </div>
            {view !== 'drafts' && <BatchToggle batch={batch} />}
            <div className="actions">
              <button
                type="button"
                className="ico search-icon"
                aria-label={tr("搜索邮件")}
                data-tip={tr("搜索邮件")}
                onClick={find}
              >
                <Search />
              </button>
              {view !== 'drafts' && (
                <Icon
                  icon={withFiles ? Paperclip : ListFilter}
                  className="filter-icon"
                  label={tr("筛选邮件 ·") + " " + scopes[selectedScope]}
                  aria-pressed={unread || withFiles}
                  aria-expanded={menu?.type === 'filter'}
                  onClick={(e) => toggle('filter', e.currentTarget)}
                />
              )}
            </div>
          </div>
          {view !== 'drafts' && (
            <div className="scope" role="group" aria-label={tr("筛选邮件")} data-scope={selectedScope}>
              {scopeKeys.map((key) => (
                <button key={key} aria-pressed={selectedScope === key} onClick={() => filter(key)}>
                  {scopes[key]}
                </button>
              ))}
            </div>
          )}

          <MailSearch
            key={id}
            searchingRemote={web.search.busy}
            scope={(spread || narrow) && view !== 'drafts' ? {
              label: scopeLabel, expanded: menu?.type === 'scope', open: button => toggle('scope', button),
            } : undefined}
            field={search}
            query={query}
            rows={rows}
            suggestion={suggestion}
            placeholder={
              view === 'drafts' || searchScope !== 'all'
                ? tr('搜索{scope}', { scope: view === 'drafts' ? names.drafts : scopeLabel })
                : unread
                  ? tr("搜索未读邮件")
                  : withFiles
                    ? tr("搜索带附件的邮件")
                    : offline ? tr("搜索已同步邮件") : tr("搜索邮件")
            }
            change={changeSearch}
            clear={clearSearch}
            exit={exitSearch}
            suggest={suggest}
            activate={() => {
              if (!searching) navigate({ searching: true })
            }}
            open={item => {
              // Enter in search should leave keyboard navigation on the
              // chosen result, or inside the single-column reader on mobile.
              open(item)
              if ('mode' in item) return
              if (!narrow) focusResult(list.current, rows.indexOf(item))
              else requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('.front .back')?.focus({ preventScroll: true }))
            }}
          />
          <BatchBar batch={batch} />
        </div>
        <div
          className="list"
          inert={batch.running}
          id="mail-results"
          ref={list}
          onPointerMove={(e) => {
            if (e.pointerType !== 'mouse' || (!narrow && root.current?.classList.contains('optical'))) return
            const row = (e.target as Element).closest<HTMLElement>('.row')
            if (!row || row.getAttribute('aria-current') === 'true') return
            const rect = row.getBoundingClientRect()
            row.style.setProperty('--spot', `${e.clientX - rect.left}px ${e.clientY - rect.top}px`)
          }}
          onScroll={(e) => {
            if (e.currentTarget.clientHeight && !single)
              saveListPosition(positions.current, location, e.currentTarget)
          }}
        >
          <div className="focus" aria-hidden />
          {!rows.length && (
            <div className="empty" key={emptyText}>
              <div className="empty-glass" aria-hidden>
                {box.remote && !box.messages.length && view !== 'drafts' && (preparing || refreshing)
                  ? <RefreshCw className="mail-pulse" size={23} strokeWidth={1.5} />
                  : <EmptyIcon size={26} strokeWidth={1.5} />}
              </div>
              <span role="status">{emptyText}</span>
              {view === 'drafts' && web.drafts.loading ? null : view === 'drafts' && web.drafts.error ? (
                <button className="empty-action" onClick={web.drafts.reload}>{tr("重新同步")}</button>
              ) : web.search.active && (web.search.busy || web.search.more || (web.search.error && !web.search.invalid)) ? (
                <SearchMore search={web.search} reconnect={() => connect(box)} empty />
              ) : box.remote && view !== 'drafts' && (pendingFolder || !box.messages.length) && (preparing || offline || web.error || refreshing) ? (
                !preparing && !web.syncing && <button className="empty-action" onClick={refresh}>
                  {offline ? tr("重新连接") : tr("重试")}
                </button>
              ) : outsideScope ? (
                <button
                  className="empty-action"
                  onClick={() => {
                    search.current?.focus({ preventScroll: true })
                    navigate({ unread: false, withFiles: false, searching: true })
                  }}
                >
                  {tr("查看全部")} {outsideScope} {tr("封匹配邮件")}
                </button>
              ) : historyButton ? (
                historyButton
              ) : query.trim() ? (
                <button className="empty-action" onClick={clearSearch}>
                  {tr("清空搜索")}
                </button>
              ) : unread || withFiles ? (
                <button
                  className="empty-action"
                  onClick={() => navigate({ unread: false, withFiles: false })}
                >
                  {tr("查看全部邮件")}
                </button>
              ) : view === 'drafts' || view === 'sent' || view === 'inbox' ? (
                <button className="empty-action" onClick={() => startDraft('new')}>
                  {tr("写邮件")}
                </button>
              ) : (
                <button className="empty-action" onClick={() => folder('inbox')}>
                  {tr("返回收件箱")}
                </button>
              )}
            </div>
          )}
          {rows.map((item, i) => (
            <MailRow
              locale={language()}
              {...batch.row(item)}
              key={id + '/' + item.id}
              item={item}
              view={view}
              threadCount={'mode' in item ? undefined : threadCounts.get(item.id)}
              tag={'tags' in item ? box.tags.find((t) => item.tags.includes(t.id)) : undefined}
              email={box.email}
              current={current === item.id}
              readingDraft={web.drafts.opening === item.id}
              readOnlyDraft={'mode' in item && item.envelopeOnly && web.drafts.readOnly}
              query={query}
              index={i}
              suggested={suggestion === i && searching}
              today={today}
              commands={rowCommands}
            />
          ))}
          {!!rows.length && <SearchMore search={web.search} reconnect={() => connect(box)} />}
          {!!rows.length && view === 'drafts' && web.drafts.error && <div className="mail-load">
            <button className="liquid-control" onClick={web.drafts.reload}>{tr("重新同步原邮箱草稿")}</button>
          </div>}
          {!!rows.length && historyButton && <div className="mail-load">{historyButton}</div>}
        </div>
      </section>
      <section
        ref={pane}
        className="front base"
        aria-label={writing ? tr("邮件编辑") : tr("邮件正文")}
        aria-hidden={!spread}
        inert={!spread || moving}
      >
        <DepartingPane key={id}>
          {writing ? (
            <Composer
              key={writing.id}
              draft={writing}
              account={box}
              status={
                failed
                  ? 'unsaved'
                  : store.state === 'saving' || busy
                    ? 'saving'
                    : web.drafts.status(writing)
              }
              linked={web.drafts.linked(writing)}
              retry={web.drafts.retry(writing)}
              onBack={back}
              onChange={changeDraft}
              onDiscard={() => discardDraft(writing)}
              onTemplates={() => setTemplates(true)}
              onSend={sendDraft}
              sendError={sendError}
              busy={busy}
            />
          ) : message ? (
            <Reader
              key={id}
              box={box}
              message={message}
              loading={web.reading === message.id}
              loadError={offline ? tr("重新连接邮箱后即可读取这封邮件。") : web.readError}
              retryLabel={offline ? tr("重新连接") : undefined}
              onRetry={() => offline ? connect(box) : void web.read(message)}
              back={back}
              step={step}
              move={to => moveRow(message, to)}
              onDeleteForever={() => requestRemoval(message)}
              hasPrev={index > 0}
              hasNext={index >= 0 && index < rows.length - 1}
              star={star}
              scrollToReply={showReply}
              resume={box.drafts.some((draft) => draft.mode === 'reply' && draft.originalId === message.id)}
              forwarding={() => startDraft('forward')}
              moreOpen={menu?.type === 'more' || menu?.type === 'move'}
              more={(button) => toggle('more', button)}
              reply={() => startDraft('reply')}
              replyAll={() => startDraft('replyAll')}
              onMailto={address => startDraft('new', address)}
            />
          ) : null}
        </DepartingPane>
      </section>
      {panel && (
        <Popover key={panel.type} menu={panel} exiting={!menu} close={() => setMenu(undefined)}>
          {panel.type === 'filter' ? (
            scopeKeys.map((key) => {
              const Glyph = { all: Inbox, unread: Mail, files: Paperclip }[key]
              return (
                <button key={key} aria-pressed={selectedScope === key} onClick={() => filter(key)}>
                  <Glyph />
                  <span>{scopes[key]}</span>
                  {selectedScope === key && <Check />}
                </button>
              )
            })
          ) : panel.type === 'accounts' ? (
            <>
              <h3>{tr("邮箱账户")}</h3>
              <button onClick={() => connect()}><MailPlus /><span>{tr("连接新邮箱")}</span></button>
              {box.remote && (
                <button onClick={() => { setMenu(undefined); refresh() }}>
                  {offline ? <CloudOff /> : <RefreshCw />}
                  <span>{syncLabel}<small>{web.error || (offline ? tr("正在查看本机缓存") :
                    box.lastSync ? tr("上次同步") + " " + new Date(box.lastSync).toLocaleTimeString(language()) : tr("正在准备邮箱"))}</small></span>
                </button>
              )}
              {boxes.map((b) => (
                <button key={b.id} aria-pressed={id === b.id} onClick={() => choose(b.id)}>
                  <Owner box={b} />
                  <span>
                    {b.label}
                    <small>{b.email}</small>
                  </span>
                  {store.states[b.id] === 'failed' ? <CircleAlert /> : id === b.id && <Check />}
                </button>
              ))}
            </>
          ) : panel.type === 'move' || panel.type === 'scope' ? (
            <>
              {panel.type === 'move'
                ? <button onClick={() => setMenu({ type: 'more', anchor: panel.anchor })}><ChevronLeft /><span>{tr("返回更多操作")}</span></button>
                : <><h3>{tr("搜索范围")}</h3>
                  <button aria-pressed={searchScope === 'all'} onClick={() => chooseScope('all')}>
                    <Search /><span>{tr("全部邮件")}<small>{tr("不含垃圾邮件和回收站")}</small></span>{searchScope === 'all' && <Check />}
                  </button></>}
              {directories.map(dir => {
                const move = panel.type === 'move'
                if (move && (dir === message?.folder || dir === 'trash' || dir === 'junk' ||
                    (dir === 'sent' && message?.email.toLowerCase() !== box.email.toLowerCase()) ||
                    (isCustom(dir) && directory.get(dir)?.readOnly))) return null
                const Glyph = isCustom(dir) ? FolderIcon : folders[dir]
                return <button key={dir} aria-pressed={move ? undefined : searchScope === dir}
                  onClick={() => move ? message && void moveRow(message, dir) : chooseScope(dir)}>
                  <Glyph /><span dir="auto">{isCustom(dir) ? directory.get(dir)?.name : names[dir]}</span>
                  {!move && searchScope === dir && <Check />}
                </button>
              })}
              {panel.type === 'move' && <button onClick={openFolders}><FolderCog /><span>{tr("管理文件夹")}</span></button>}
            </>
          ) : panel.type === 'folders' ? (
            <>
              {folderKeys.map((v) => {
                const Glyph = folders[v]
                return (
                  <button key={v} aria-pressed={view === v} onClick={() => folder(v)}>
                    <Glyph />
                    <span>{names[v]}</span>
                    {count(v) > 0 && <b className="tally" title={tallyDescription(v)}>{tallyText(v)}</b>}
                  </button>
                )
              })}
              <button onClick={() => openAgenda()} aria-haspopup="dialog">
                <CalendarClock /><span>{agendaLabel}</span>{plans.count > 0 && <b className="tally">{plans.count}</b>}
              </button>
              {directoryGroups(true)}
            </>
          ) : (
            message && (
              <>
                <button
                  onClick={() => {
                    changeMessage({ unread: true })
                    back()
                  }}
                >
                  <Mail />
                  {tr("标为未读")}
                </button>
                <button onClick={() => remind(message)}><BellRing /><span>{alarm ? tr("调整提醒") : tr("稍后提醒")}</span></button>
                {box.remote && !message.localSent && (
                  <button onClick={() => { setMenu(undefined); setLetterTool('source') }}>
                    <FileCode2 /><span>{tr("查看原始邮件")}</span>
                  </button>
                )}
                <button disabled={message.loaded === false} onClick={() => { setMenu(undefined); setLetterTool('print') }}>
                  <Printer /><span>{tr("打印邮件")}</span>
                </button>
                {emailAddress.test(message.email) && message.email.toLowerCase() !== box.email.toLowerCase() && (
                  <button onClick={() => {
                    setMenu(undefined)
                    setBook({ initial: { name: message.from, email: message.email } })
                  }}>
                    <BookUser /><span>{box.contacts?.some(c => c.email.toLowerCase() === message.email.toLowerCase())
                      ? tr("编辑联系人") : tr("添加到通讯录")}</span>
                  </button>
                )}
                {box.remote && !message.localSent && <>
                  <button onClick={() => setMenu({ type: 'move', anchor: panel.anchor })}>
                    <FolderInput /><span>{tr("移至文件夹")}</span>
                  </button>
                  {message.folder !== 'sent' && (message.folder === 'junk'
                    ? <button onClick={() => moveRow(message, restoreFolder(box, message))}><Inbox /><span>{tr("不是垃圾邮件")}</span></button>
                    : <button onClick={() => moveRow(message, 'junk')}><ShieldAlert /><span>{tr("移至垃圾邮件")}</span></button>)}
                </>}
              </>
            )
          )}
          {panel.type === 'more' && (
            <>
              {box.tags.length > 0 && <h3>{tr("添加标签")}</h3>}
              {box.tags.map((t) => (
                <button
                  key={t.id}
                  onClick={() => toggleTag(t.id)}
                  aria-pressed={!!message?.tags.includes(t.id)}
                >
                  <i className="dot" style={{ background: t.color }} />
                  <span>{t.name}</span>
                  {message?.tags.includes(t.id) && <Check />}
                </button>
              ))}
              <button onClick={openTags}>
                <Tags />
                {tr("管理标签")}
              </button>
            </>
          )}
        </Popover>
      )}
      {purging && (
        <PanelConfirmation
          className="purge-confirm"
          title={removingDraft ? tr("丢弃这封草稿？") : tr("永久删除这封邮件？")}
          action={removingDraft ? tr("确认丢弃") : tr("永久删除")}
          onDismiss={() => setPurging(undefined)}
          onConfirm={confirmPurge}
        >
          <bdi className="purge-subject">
            {purging.subject.trim() || (removingDraft && (purging.to.trim() || purging.cc?.trim() || purging.bcc?.trim() || purging.files[0]?.name)) || tr("（无主题）")}
          </bdi>
          {removingDraft
            ? web.drafts.linked(purging) ? tr("这封草稿及附件也将从原邮箱删除，无法恢复。") : tr("草稿和附件将一并删除，无法恢复。")
            : <>{tr("这封邮件及其附件将从")} <bdi>{box.email}</bdi> {tr("的回收站中永久删除。此操作无法撤销。")}</>}
        </PanelConfirmation>
      )}
      {book && <AddressBook key={id} box={box} selecting={!!writing} initial={book.initial}
        onClose={() => setBook(undefined)}
        onChange={contacts => edit({ ...box, contacts })}
        onWrite={email => {
          setBook(undefined)
          if (!writing) {
            if (batch.active) batch.exit()
            return startDraft('new', email)
          }
          const included = [writing.to, writing.cc, writing.bcc].some(group =>
            group?.split(divider).some(value => value.trim().toLowerCase() === email.toLowerCase()))
          if (included) return setNotice({ text: tr("此联系人已在收件人中") })
          changeDraft({ ...writing, to: [writing.to.trim(), email].filter(Boolean).join(', '), date: Date.now() })
        }}
      />}
      {letterTool && message && <LetterTools key={id + message.id} kind={letterTool} message={message}
        box={box} close={() => setLetterTool(undefined)} />}
      {templates && writing && <Templates box={box} draft={writing} close={() => setTemplates(false)}
        save={templates => editPrefs({ templates })} insert={item => changeDraft(insertTemplate(writing, item))} />}
      {agenda && <Agenda section={agenda} agenda={plans} box={box} select={setAgenda} close={() => setAgenda(undefined)}
        act={handleJob} busy={handling || busy} updateReminder={setReminder}
        open={item => {
          navigate({ ...start, view: item.folder, searchScope: undefined, selected: item.id, writing: undefined })
          if (item.loaded === false && !offline) void web.read(item)
          else if (item.unread && !offline) void web.flag(item, 'unread', false)
        }}/>}
      {reminding && <Remind item={reminding} close={() => setReminding(undefined)}
        save={item => setReminder(reminding, item)} />}
      {settings && (
        <Settings
          key={box.id}
          applyExistingRule={web.applyExistingRule}
          openSecurity={settings === 'security'}
          managed={!!runtime.login}
          beforeChange={async () => {
            try { await store.settle() }
            catch { throw new Error(tr("请先确认更改已保存，再继续操作。")) }
          }}
          onRename={name => {
            const active = store.get(id) ?? box
            store.replace({ ...active, name, label: name, remote: active.remote && { ...active.remote, name } })
          }}
          onRemoved={() => {
            sessionEvents?.postMessage({ account: id, removed: true })
            setSettings(false)
            setSessions(old => { const next = { ...old }; delete next[id]; return next })
            setSendError(undefined)
            setNotice({ text: tr("已移除") + " " + box.email + " " + tr("的 Aeris 资料") })
            void store.remove(id)
          }}
          onRelogin={reason => {
            sessionEvents?.postMessage({ account: id })
            if (store.protectDrafts()) onRelogin([], tr("此页面暂存了未保存的草稿，请用原邮箱和密码重新登录。"))
            else void store.remove(id).then(() => onRelogin(boxes.filter(b => b.id !== id), reason))
          }}
          night={night}
          account={box}
          onChange={(next) => edit({ ...box, prefs: next }, true)}
          onClose={() =>
            dismissDialog(
              root.current?.querySelector<HTMLDialogElement>('.aeris-settings[open]') ?? null,
              () => setSettings(false),
            )
          }
          connected={web.connected}
          onConnect={() => {
            dismissDialog(root.current?.querySelector<HTMLDialogElement>('.aeris-settings[open]') ?? null, () => {
              setSettings(false)
              connect(box)
            })
          }}
          canEditConnection={canEditConnection}
          hosted={runtime.hosted}
          onDisconnect={runtime.hosted ? async () => {
            await web.remove()
            setSettings(false)
            setNotice({ text: tr("已退出") + " " + box.email })
            setSessions(old => { const next = { ...old }; delete next[id]; return next })
            setSendError(undefined)
            sessionEvents?.postMessage({ account: id })
          } : web.disconnect}
          onLogout={async () => {
            await store.settle()
            await request(null, 'logout')
            clearProtectedDrafts()
            sessionEvents?.postMessage({ all: true })
            try { localStorage.removeItem('aeris-current-account') } catch { /* optional */ }
            window.location.replace('/')
          }}
          onRemove={async () => {
            await web.remove()
            setSettings(false)
            setNotice({ text: tr("已移除本机账户") })
            setSessions(old => { const next = { ...old }; delete next[id]; return next })
            setSendError(undefined)
          }}
        />
      )}
      {connection && (!connection.account || !canEditConnection ? (
        <AddAccount boxes={boxes} beforeLeave={store.settle}
          onClose={() => setConnection(undefined)}
          enter={next => {
            void store.install(next)
            setConnection(undefined)
            setNotice({ text: tr("邮箱已连接") })
          }} />
      ) : (
        <Connect
          account={connection.account}
          onClose={closeConnection}
          onConnect={async (config, password) => {
            await store.settle()
            await finishConnection(await signIn('update', { config, password }, boxes, connection.account))
          }}
          onVerified={finishConnection}
        />
      ))}
      {folderPanel && <FolderEditor box={box} close={closeFolders} apply={applyFolder} />}
      {tags && (
        <TagEditor
          box={box}
          close={created =>
            dismissDialog(root.current?.querySelector<HTMLDialogElement>('.tag-edit[open]') ?? null, () => {
              setTags(false)
              if (created) tagGroup.current?.reveal('tag:' + created)
            })
          }
          apply={applyTags}
        />
      )}
      {failed ? (
        <div ref={toastRef} role="alert" className="notice liquid-surface">
          <CircleAlert size={16} aria-hidden />
          <span>{runtime.hosted ? store.error || tr("无法保存更改，请检查网络") : tr("未保存，请检查本地空间")}</span>
          <button onClick={store.retry}>{tr("重试")}</button>
        </div>
      ) : (
        toast && (
          <div
            role="status"
            ref={toastRef}
            className="notice liquid-surface"
            data-leaving={!notice}
            inert={!notice}
            key={toast.text}
            onPointerEnter={e => { if (e.pointerType !== 'touch') setHoveredToast(toast) }}
            onPointerLeave={() => setHoveredToast(undefined)}
            onPointerCancel={() => setHoveredToast(undefined)}
            onFocus={() => setFocusedToast(toast)}
            onBlur={() => setFocusedToast(undefined)}
          >
            {toast.security ? <ShieldAlert size={16} aria-hidden /> : toast.incoming ? <Mail size={16} aria-hidden /> : <CheckCircle2 size={16} aria-hidden />}
            {toast.job ? <UndoLabel key={toast.job.id} until={toast.job.at} /> : <span>{toast.text}</span>}
            {toast.agenda && <button type="button" onClick={() => {
              setNotice(undefined)
              openAgenda(toast.agenda)
            }}>{tr("查看")}</button>}
            {toast.job && <button type="button" disabled={handling} onClick={() => void handleJob(toast.job!)}>
              {handling ? tr("正在撤销") : tr("撤销发送")}
            </button>}
            {toast.security && <button type="button" onClick={() => {
              setNotice(undefined)
              setSettings('security')
            }}>{tr("查看")}</button>}
            {toast.incoming && !writing && !batch.active && (
              <button disabled={busy} onClick={() => {
                const item = toast.incoming?.length === 1
                  ? box.messages.find(m => m.id === toast.incoming![0] && m.folder === 'inbox') : undefined
                setNotice(undefined)
                navigate({ ...start, view: 'inbox', searchScope: undefined, selected: item?.id })
                if (item?.loaded === false && !offline) void web.read(item)
                else if (item?.unread && !offline) void web.flag(item, 'unread', false)
              }}>{tr("查看")}</button>
            )}
            {toast.resumeId && (
              <button
                onClick={() => {
                  const draft = box.drafts.find((item) => item.id === toast.resumeId)
                  if (draft) navigate({ writing: draft })
                }}
              >
                {tr("继续写")}
              </button>
            )}
            {toast.undo && (
              <button title="⌘ / Ctrl + Z" onClick={undo}>
                {tr("撤销")}
              </button>
            )}
          </div>
        )
      )}
      <Hint />
    </main>
  )
}
