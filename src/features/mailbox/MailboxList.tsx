import { mailParts } from '../../glass/surfaces/mailbox'
import { GlassToolbar } from '../../components/GlassToolbar'
import type { ReactNode, RefObject } from 'react'
import { ChevronDown, CloudOff, Folder as FolderIcon, ListFilter, Mail, Paperclip, RefreshCw, Search, Tags } from 'lucide-react'
import { language, t as tr } from '../../locales/i18n'
import { Icon, type Menu } from '../../components/Controls'
import { isCustom, names, type Session } from '../../domain/mail'
import type { Mailbox, View } from '../../domain/model'
import type { useWebmail } from '../../app/useWebmail'
import type { useMailboxSearch } from '../../app/useMailboxSearch'
import { BatchBar, BatchToggle, type useBatch } from './Batch'
import { MailSearch, SearchMore } from './MailSearch'
import { MailRow, type useRowCommands } from './MailRow'
import { folders, scopeKeys, scopes, type MailboxView } from './useMailboxView'

interface ListContent {
  box: Mailbox
  session: Session
  model: MailboxView
  web: Pick<ReturnType<typeof useWebmail>, 'drafts' | 'search' | 'syncing' | 'paging' | 'error' | 'sync'>
  offline: boolean
  refresh: () => void
  reconnect: () => void
  searchActions: ReturnType<typeof useMailboxSearch>
  navigate: (changes: Partial<Session>) => void
  onWrite: () => void
  folder: (view: View) => void
}

interface ListProps extends ListContent {
  root: RefObject<HTMLElement | null>
  list: RefObject<HTMLDivElement | null>
  batch: ReturnType<typeof useBatch>
  rowCommands: ReturnType<typeof useRowCommands>
  menu?: Menu
  toggle: (type: Menu['type'], anchor: HTMLElement) => void
  suggestion: number
  spread: boolean
  narrow: boolean
  busy: boolean
  syncLabel: string
  rememberScroll: (el: HTMLDivElement) => void
}

function ListHeading({ box, session, model, web, offline, refresh, searchActions, navigate,
  batch, menu, toggle, suggestion, spread, narrow, syncLabel }: ListProps) {
  const { id } = box
  const { view, query, unread, withFiles, searching } = session
  const { viewTitle, count, tallyDescription, tallyText, selectedScope, searchScope, scopeLabel, rows } = model
  const { search, changeSearch, clearSearch, exitSearch, find, suggest, filter, openResult } = searchActions
  const refreshing = web.syncing && !web.paging
  const ConnectionIcon = offline || web.error ? CloudOff : RefreshCw
  return (
    <div className="heading" {...mailParts.heading.props}>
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
      <GlassToolbar kind="inbox">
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
      </GlassToolbar>
      {view !== 'drafts' && (
        <GlassToolbar kind="scope" role="group" aria-label={tr("筛选邮件")} data-scope={selectedScope}>
          {scopeKeys.map((key) => (
            <button key={key} aria-pressed={selectedScope === key} onClick={() => filter(key)}>
              {scopes[key]}
            </button>
          ))}
        </GlassToolbar>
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
        open={openResult}
      />
      <BatchBar batch={batch} />
    </div>
  )
}

function EmptyList({ box, session, model, web, offline, refresh, reconnect, searchActions,
  navigate, onWrite, folder, historyButton }: ListContent & { historyButton: ReactNode }) {
  const { view, query, unread, withFiles } = session
  const { count, partial, outsideScope, hasHistory } = model
  const { search, clearSearch } = searchActions
  const refreshing = web.syncing && !web.paging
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
  return (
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
        <SearchMore search={web.search} reconnect={reconnect} empty />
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
        <button className="empty-action" onClick={onWrite}>
          {tr("写邮件")}
        </button>
      ) : (
        <button className="empty-action" onClick={() => folder('inbox')}>
          {tr("返回收件箱")}
        </button>
      )}
    </div>
  )
}

export function MailboxList(props: ListProps) {
  const { box, session, model, web, offline, reconnect, batch, busy, spread, narrow,
    list, root, rememberScroll, suggestion, rowCommands } = props
  const { id } = box
  const { view, searching, query } = session
  const { rows, current, today, threadCounts, hasHistory } = model
  const single = narrow && spread
  const historyButton = hasHistory && (
    <button type="button" className={`history-page ${rows.length ? 'liquid-control' : 'empty-action'}`}
      disabled={web.syncing} aria-busy={web.paging === view} onClick={() => offline ? reconnect() : void web.sync(true)}>
      <ChevronDown aria-hidden />
      <RefreshCw aria-hidden />
      <span>{offline ? tr("重新连接") : web.paging === view ? tr("正在载入…") : tr("载入更早的邮件")}</span>
    </button>
  )
  return (
    <section className="pile base" {...mailParts.stack.props} aria-label={tr("邮件列表")} data-batch={batch.active || undefined} inert={single || (busy && !batch.running)}>
      <ListHeading {...props} />
      <div
        className="list" {...mailParts.list.props}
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
        onScroll={e => rememberScroll(e.currentTarget)}
      >
        <div className="focus" {...mailParts.selectRow.props} aria-hidden />
        {!rows.length && <EmptyList {...props} historyButton={historyButton} />}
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
        {!!rows.length && <SearchMore search={web.search} reconnect={reconnect} />}
        {!!rows.length && view === 'drafts' && web.drafts.error && <div className="mail-load">
          <button className="liquid-control" onClick={web.drafts.reload}>{tr("重新同步原邮箱草稿")}</button>
        </div>}
        {!!rows.length && historyButton && <div className="mail-load">{historyButton}</div>}
      </div>
    </section>
  )
}
