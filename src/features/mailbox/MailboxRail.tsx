import { mailParts } from '../../glass/surfaces/mailbox'
import { GlassToolbar } from '../../components/GlassToolbar'
import type { RefObject } from 'react'
import { BookUser, CalendarClock, ChevronsUpDown, Folder as FolderIcon, FolderCog, Plus, Settings2, SquarePen } from 'lucide-react'
import { t as tr } from '../../locales/i18n'
import { isCustom, names } from '../../domain/mail'
import type { Mailbox, Theme, View } from '../../domain/model'
import { Icon, Owner } from '../../components/Controls'
import { InterfaceTools } from '../../components/LanguageSwitch'
import { RailGroup, type railDisclosure, type RailGroupHandle } from './RailGroup'
import { folderKeys, folders, type MailboxView } from './useMailboxView'

// The rail and the compact folder picker share disclosure state. Only the
// permanent rail owns the refs that reveal a newly created folder or tag.
export interface FolderNavigation {
  box: Mailbox
  model: MailboxView
  groups: Record<'folders' | 'tags', ReturnType<typeof railDisclosure>>
  folderGroup: RefObject<RailGroupHandle | null>
  tagGroup: RefObject<RailGroupHandle | null>
  folder: (view: View) => void
  openFolders: () => void
  openTags: () => void
  agendaLabel: string
  plans: { count: number; attention: boolean }
  openAgenda: () => void
}

export function DirectoryGroups({ navigation, popup = false }: { navigation: FolderNavigation; popup?: boolean }) {
  const { box, model, groups, folderGroup, tagGroup, folder, openFolders, openTags } = navigation
  const { view, count, tallyText, tallyDescription } = model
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

interface RailProps {
  navigation: FolderNavigation
  rail: RefObject<HTMLDivElement | null>
  disabled: boolean
  split: boolean
  night: boolean
  composing: boolean
  securityAlert: boolean
  accountsOpen: boolean
  onWrite: () => void
  onTheme: (theme: Theme) => void
  onContacts: () => void
  onSettings: () => void
  onAccounts: (anchor: HTMLElement) => void
}

export function MailboxRail({
  navigation, rail, disabled, split, night, composing, securityAlert,
  accountsOpen, onWrite, onTheme, onContacts, onSettings, onAccounts,
}: RailProps) {
  const { box, model, folder, agendaLabel, plans, openAgenda } = navigation
  const { view, count, tallyText, tallyDescription } = model
  const { id } = box
  return (
    <nav className="dock base" {...mailParts.rail.props} aria-label={tr("邮箱操作")} inert={disabled}>
      <div className="signature" aria-label="Aeris">
        <img src="/aeris.svg" alt="" width="36" height="36" />
        <span className="expanded">Aeris</span>
      </div>
      <button
        type="button"
        className="ico compose" {...mailParts.compose.props}
        data-tip={tr("写邮件")}
        aria-label={tr("写邮件")}
        aria-pressed={composing}
        onClick={onWrite}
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
          <DirectoryGroups navigation={navigation} />
        </div>
      </div>
      <GlassToolbar kind="utilities">
        <InterfaceTools compact night={night}
          onTheme={onTheme} />
        <Icon label={tr("通讯录")} icon={BookUser} className="contacts-button" aria-haspopup="dialog"
          onClick={onContacts} />
        <Icon label={tr("设置")} icon={Settings2} className="preferences" data-alert={securityAlert ? 'unread' : undefined} onClick={onSettings} />
      </GlassToolbar>
      <button
        className="account ico"
        data-tip={tr("切换账户 ·") + " " + box.label}
        aria-label={tr("切换账户 ·") + " " + box.label}
        aria-expanded={accountsOpen}
        onClick={(e) => onAccounts(e.currentTarget)}
      >
        <Owner box={box} />
        <span className="expanded account-copy">
          {box.name}
          <small title={box.email}>{box.email}</small>
        </span>
        <ChevronsUpDown className="expanded" />
      </button>
    </nav>
  )
}
