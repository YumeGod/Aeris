import {
  BellRing, BookUser, CalendarClock, Check, ChevronLeft, CircleAlert, CloudOff, FileCode2, Folder as FolderIcon,
  FolderCog, FolderInput, Inbox, Mail, MailPlus, Paperclip, Printer, RefreshCw, Search, ShieldAlert, Tags,
} from 'lucide-react'
import { language, t as tr } from '../../locales/i18n'
import { Owner, Popover, type Menu } from '../../components/Controls'
import { isCustom, names, restoreFolder } from '../../domain/mail'
import type { Folder, Mailbox, Message } from '../../domain/model'
import { emailAddress } from '../../domain/recipients'
import type { LetterTool } from '../reader/LetterTools'
import { DirectoryGroups, type FolderNavigation } from './MailboxRail'
import { folderKeys, folders, scopeKeys, scopes, type MailFilter } from './useMailboxView'

interface MenuProps {
  panel: Menu
  exiting: boolean
  setMenu: (menu?: Menu) => void
  navigation: FolderNavigation
  filter: (scope: MailFilter) => void
  chooseScope: (scope: Folder | 'all') => void
  accounts: {
    boxes: Mailbox[]
    states: Record<string, string>
    connect: () => void
    choose: (id: string) => void
    offline: boolean
    syncLabel: string
    error?: string
    refresh: () => void
  }
  reader: {
    message?: Message
    hasReminder: boolean
    moveRow: (item: Message, to: Folder) => void
    markUnread: () => void
    remind: (item: Message) => void
    setLetterTool: (tool: LetterTool) => void
    addContact: (item: Message) => void
    toggleTag: (id: string) => void
  }
}

export function MailboxMenu({ panel, exiting, setMenu, navigation, filter, chooseScope, accounts, reader }: MenuProps) {
  const { box, model, folder, openFolders, openTags, agendaLabel, plans, openAgenda } = navigation
  const { view, directory, directories, searchScope, selectedScope, count, tallyText, tallyDescription } = model
  const { boxes, states, connect, choose, offline, syncLabel, error, refresh } = accounts
  const { message, moveRow, markUnread, remind, hasReminder, setLetterTool, addContact, toggleTag } = reader
  const { id } = box

  return (
    <Popover key={panel.type} menu={panel} exiting={exiting} close={() => setMenu(undefined)}>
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
              <span>{syncLabel}<small>{error || (offline ? tr("正在查看本机缓存") :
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
              {states[b.id] === 'failed' ? <CircleAlert /> : id === b.id && <Check />}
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
          <DirectoryGroups navigation={navigation} popup />
        </>
      ) : (
        message && (
          <>
            <button
              onClick={markUnread}
            >
              <Mail />
              {tr("标为未读")}
            </button>
            <button onClick={() => remind(message)}><BellRing /><span>{hasReminder ? tr("调整提醒") : tr("稍后提醒")}</span></button>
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
                addContact(message)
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
  )
}
