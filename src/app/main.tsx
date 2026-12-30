import { mailParts } from '../glass/surfaces/mailbox'
import { t as tr } from '../locales/i18n'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CheckCircle2, CircleAlert, Mail, ShieldAlert } from 'lucide-react'
import { motionStyle } from '../motion/motion'
import { useNight } from './useNight'
import { loginTheme, rememberLoginTheme } from './loginTheme'
import { useReflections } from '../glass/optics/surfaces'
import { usePopupOptics } from '../glass/renderer/popupOptics'
import { UndoLabel } from '../features/agenda/TimePicker'
import { Agenda, Remind, Templates } from '../features/agenda/Agenda'
import { LetterTools, type LetterTool } from '../features/reader/LetterTools'
import { Composer } from '../features/composer/Composer'
import { PanelConfirmation } from '../components/PanelConfirmation'
import { AddressBook } from '../features/contacts/AddressBook'
import { divider } from '../domain/recipients'
import { useBatch } from '../features/mailbox/Batch'
import { useWebmail } from './useWebmail'
import { useMailboxAgenda } from './useMailboxAgenda'
import type { Section } from '../features/agenda/useAgenda'
import { insertTemplate } from '../features/agenda/planner'
import { Reader } from '../features/reader/Reader'
import { useMailboxSession } from './useMailboxSession'
import { TagEditor } from '../features/mailbox/TagEditor'
import { Hint } from '../components/Hint'
import { useRowCommands } from '../features/mailbox/MailRow'
import { railDisclosure, type RailGroupHandle } from '../features/mailbox/RailGroup'
import { useFolderRail } from '../features/mailbox/useFolderRail'
import { FolderEditor } from '../features/mailbox/FolderEditor'
import { movedKey, type FolderAction } from '../domain/folderChanges'
import { dismissDialog, useModalOpen } from '../components/dialog'
import { popupExitMs, usePopupMotion } from '../motion/usePopupMotion'
import { DepartingPane, useDeparture, useListMode } from '../motion/transitions'
import type { CustomFolderId, Draft, Mailbox, Message, Reminder, View } from '../domain/model'
import { glassMaterial } from '../glass/appearance'
import { runtime } from '../services/persistence'
import { isCustom, start, type Session } from '../domain/mail'
import { useMailboxView } from '../features/mailbox/useMailboxView'
import { MailboxList } from '../features/mailbox/MailboxList'
import { MailboxMenu } from '../features/mailbox/MailboxMenu'
import { MailboxRail } from '../features/mailbox/MailboxRail'
import { useMailbox } from './useMailbox'
import { useMailboxAlerts, type Notice, type Arrivals } from './useMailboxAlerts'
import { useCompact, useMailboxLayout, useKeyboardViewport, useSwipeBack } from './useMailboxLayout'
import { useMailboxSearch } from './useMailboxSearch'
import { useMailboxKeys } from './useMailboxKeys'
import { draftActions } from './draftActions'
import { messageActions } from './messageActions'
import { AccountPanels, type ConnectionPanel, type SettingsPanel } from './AccountPanels'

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
  const navigation = useMailboxSession(id, store.select, notice, setNotice)
  const {
    session, choose, forgetSession, activeId, returnIndex, menu, setMenu, toggle,
    suggestion, setSuggestion, showReply, sendError, setSendError,
  } = navigation
  const { view, selected, writing, searching, query } = session
  const message = box.messages.find((m) => m.id === selected)
  const spread = !!(writing || message)
  const narrow = useCompact()
  const single = narrow && spread
  const searchOnPhone = narrow && searching && !spread
  const night = useNight(prefs.theme, !arriving)
  useEffect(() => { rememberLoginTheme(prefs.theme) }, [prefs.theme])
  const [book, setBook] = useState<{ initial?: { name: string; email: string } }>()
  async function finishConnection(next: Mailbox) {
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
  useEffect(() => {
    setAgenda(undefined)
    setTemplates(false)
    setReminding(undefined)
  }, [id])
  useEffect(() => setLetterTool(undefined), [id, message?.id])
  const [settings, setSettings] = useState<SettingsPanel>(false)
  const [folderPanel, setFolderPanel] = useState(false)
  const [tags, setTags] = useState(false)
  const [connection, setConnection] = useState<ConnectionPanel>()
  const [moving, setMoving] = useState(false)
  const [purging, setPurging] = useState<Message | Draft>()
  const removingDraft = purging && 'mode' in purging
  const [discarding, setDiscarding] = useState(false)
  const [arrivals, setArrivals] = useState<Arrivals>()
  const web = useWebmail(store, text => setNotice({ text }), session, ids => {
    setArrivals(previous => ({ account: id, ids: previous?.account === id ? [...previous.ids, ...ids] : ids }))
  })
  const busy = store.busy || web.sending || moving || discarding
  const root = useRef<HTMLElement>(null)
  const { plans, agendaLabel, alarm, handling, openAgenda, setReminder, remind, handleJob, editPrefs } = useMailboxAgenda({
    store, web, activeId, root, message, writing, busy, agenda,
    setAgenda, setReminding, closeMenu: () => setMenu(undefined), setNotice, navigate,
  })
  const offline = web.connected === false || store.expired
  const syncLabel = offline ? tr("重新连接邮箱") : web.paging ? tr("正在载入更早的邮件") : web.syncing ? tr("正在同步邮件") : tr("同步邮件")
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
        }
        forgetSession(removed)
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
  useReflections(root)
  const { opaque } = usePopupOptics(root)
  const list = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLElement>(null)
  const mode = useListMode(list, spread, narrow, id)
  const { split } = mode
  const rail = useFolderRail(id, view, split)
  const groups = useMemo(() => ({
    folders: railDisclosure(id, 'folders'),
    tags: railDisclosure(id, 'tags'),
  }), [id])
  const folderGroup = useRef<RailGroupHandle>(null)
  const tagGroup = useRef<RailGroupHandle>(null)
  const model = useMailboxView(box, session, message, web)
  const { directory, rows, listKey, index, searchScope } = model

  const { openDraft, startDraft, changeDraft, sendDraft, discardDraft } = draftActions({
    store, web, plans, navigation, root, message, rows, busy, offline, notice,
    navigate, connect, setNotice, setDiscarding,
  })
  const { readMessage, changeMessage, toggleRow, star, moveRow, requestRemoval, purge, undo: undoMove, toggleTag } = messageActions({
    box, session, message, model, busy, offline, web, edit, navigate, connect,
    closeMenu: () => setMenu(undefined), returnIndex, setMoving, setPurging, setNotice,
  })
  function undo() {
    if (notice?.undo) return undoMove(notice.undo)
  }
  async function confirmPurge() {
    if (busy || !purging) return
    return 'mode' in purging ? discardDraft(purging) : purge(purging)
  }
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
  const failed = store.state === 'failed'
  usePopupMotion(toastRef, failed || !!notice, 'notice')

  function navigate(changes: Partial<Session>) {
    if (!busy) navigation.transition(changes)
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
      navigation.patchSession({
        view: missing(view) ? 'inbox' : view, searchScope: undefined, selected: message?.id,
      })
    }
  }, [box.folders, view, searchScope, busy, id])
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
    if ('mode' in item) return openDraft(item)
    navigate({ selected: item.id, writing: undefined, searching: !!query })
    readMessage(item)
  }
  function step(n: number) {
    if (index < 0 && spread) return
    const next = rows[index < 0 ? (n < 0 ? rows.length - 1 : 0) : index + n]
    if (next) open(next)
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

  const searchActions = useMailboxSearch({
    id, session, message, spread, narrow, root, list, rows, setSuggestion, navigate, open,
  })
  useKeyboardViewport(root, writing, searchOnPhone)
  const modalOpen = useModalOpen()
  const pauseAlerts = !!(modalOpen || agenda || reminding || templates || letterTool || notice || busy ||
    failed || book || settings || folderPanel || tags || connection || purging)
  const securityAlert = useMailboxAlerts({
    box, pauseAlerts, arriving, connected: !!web.connected, settingsOpen: !!settings, writing, plans,
    arrivals, setArrivals, notice, setNotice, hoveredToast, focusedToast,
  })
  const { glass, rememberScroll } = useMailboxLayout({
    root, pane, list, mode, model, returnIndex, id, session, spread, single, prefs, night, opaque, moving, discarding,
  })
  const swipe = useSwipeBack(root, glass, spread && !menu, back)
  useMailboxKeys({
    blocked: busy || arriving || !!menu || batch.active, session, message, rows, list, searchActions,
    notice, undo, handleJob, back, open, step, startDraft, star,
  })

  const folderNavigation = {
    box, model, groups, folderGroup, tagGroup, folder, openFolders, openTags, agendaLabel, plans, openAgenda,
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
      {...swipe}
    >
      <canvas aria-hidden className="glass-canvas" {...mailParts.canvas.props} />
      <div aria-hidden className="rain">
        {rain}
      </div>
      <div className="case" {...mailParts.shell.props} aria-hidden />
      <svg aria-hidden className="waterline" {...mailParts.outline.props}>
        <path />
        <path className="tinywave" {...mailParts.echo.props} style={{ fill: 'none', strokeLinecap: 'round' }} opacity="0" />
      </svg>
      <MailboxRail
        navigation={folderNavigation} rail={rail} split={split} night={night} disabled={busy || single}
        composing={writing?.mode === 'new'} securityAlert={!!securityAlert} accountsOpen={menu?.type === 'accounts'}
        onWrite={() => {
          if (writing?.mode === 'new')
            root.current?.querySelector<HTMLInputElement>('.am-compose [name=to]')?.focus()
          else startDraft('new')
        }}
        onTheme={theme => edit({ ...box, prefs: { ...prefs, theme } })}
        onContacts={() => { setMenu(undefined); setBook({}) }}
        onSettings={() => setSettings(true)}
        onAccounts={anchor => toggle('accounts', anchor)}
      />
      <MailboxList
        box={box} session={session} model={model} web={web} batch={batch} rowCommands={rowCommands}
        root={root} list={list} rememberScroll={rememberScroll} spread={spread} narrow={narrow} busy={busy}
        menu={menu} toggle={toggle} navigate={navigate} folder={folder} searchActions={searchActions}
        suggestion={suggestion} offline={offline} syncLabel={syncLabel} refresh={refresh}
        reconnect={() => connect(box)} onWrite={() => startDraft('new')}
      />
      <section
        ref={pane}
        className="front base" {...mailParts.front.props}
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
        <MailboxMenu
          panel={panel} exiting={!menu} setMenu={setMenu} navigation={folderNavigation}
          filter={searchActions.filter} chooseScope={searchActions.chooseScope}
          accounts={{ boxes, states: store.states, connect, choose, offline, syncLabel, error: web.error, refresh }}
          reader={{
            message, moveRow, toggleTag, remind, hasReminder: !!alarm, setLetterTool,
            markUnread: () => { changeMessage({ unread: true }); back() },
            addContact: item => setBook({ initial: { name: item.from, email: item.email } }),
          }}
        />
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
          readMessage(item)
        }}/>}
      {reminding && <Remind item={reminding} close={() => setReminding(undefined)}
        save={item => setReminder(reminding, item)} />}
      <AccountPanels
        store={store} web={web} root={root} night={night} sessionEvents={sessionEvents}
        settings={settings} setSettings={setSettings} connection={connection} setConnection={setConnection}
        connect={connect} closeConnection={closeConnection} finishConnection={finishConnection}
        forgetSession={forgetSession} notify={text => setNotice({ text })} onRelogin={onRelogin}
      />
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
                readMessage(item)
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
