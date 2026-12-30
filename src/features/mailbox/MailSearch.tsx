import { t as tr } from '../../locales/i18n.ts'
import { useRef, useState, type RefObject } from 'react'
import { ChevronDown, FolderSearch, LoaderCircle, Search, X } from 'lucide-react'
import { Icon } from '../../components/Controls'
import type { Message, Draft } from '../../domain/model'
import type { useRemoteSearch } from './useRemoteSearch'
import './mailStatus.css'

export function SearchMore({ search, empty, reconnect }: {
  search: ReturnType<typeof useRemoteSearch>
  empty?: boolean
  reconnect: () => void
}) {
  const { active, busy, error, invalid, more, loadMore, offline } = search
  if (!active || (!busy && !error && !more)) return null
  const action = !invalid && (!busy || more) && (
    <button className={empty ? 'empty-action' : 'liquid-control'} disabled={busy} onClick={offline ? reconnect : loadMore}>
      {offline ? tr("重新连接") : busy ? tr("正在搜索…") : error ? tr("重新搜索") : tr("载入更多搜索结果")}
    </button>
  )
  if (empty) return action || null
  return (
    <div className="mail-load search-status">
      {error && <span role="status">{error}</span>}
      {busy && !more && <span role="status">{tr("正在搜索邮箱…")}</span>}
      {action}
    </div>
  )
}

interface SearchProps {
  field: RefObject<HTMLInputElement | null>
  rows: (Message | Draft)[]
  query: string
  searchingRemote: boolean
  scope?: { label: string; expanded: boolean; open: (button: HTMLElement) => void }
  placeholder: string
  suggestion: number
  activate: () => void
  change: (value: string) => void
  clear: () => void
  exit: () => void
  suggest: (index: number) => void
  open: (row: Message | Draft) => void
}

// The same native field survives focus, filtering and switching into a split view.
export function MailSearch({
  field,
  rows,
  query,
  searchingRemote,
  scope,
  placeholder,
  suggestion,
  activate,
  change,
  clear,
  exit,
  suggest,
  open,
}: SearchProps) {
  const composing = useRef(false)
  const [pending, setPending] = useState<string>()
  const chosen = rows[suggestion]
  function commit(value: string) {
    composing.current = false
    setPending(undefined)
    if (value !== query) change(value)
  }
  return (
    <div className="search-lane" role="search" aria-label={tr("邮件搜索")}>
      <div
        className="find"
        onClick={(e) => {
          if (!(e.target as Element).closest('button,input')) field.current?.focus({ preventScroll: true })
        }}
      >
        {scope ? (
          <button type="button" className="scope-picker" aria-label={tr("搜索范围 ·") + " " + scope.label}
            data-tip={scope.label} aria-expanded={scope.expanded} onClick={e => scope.open(e.currentTarget)}>
            {searchingRemote ? <LoaderCircle className="search-spinner" aria-hidden /> : <FolderSearch aria-hidden />}
            <ChevronDown aria-hidden />
          </button>
        ) : searchingRemote ? <LoaderCircle className="search-spinner" aria-hidden /> : <Search aria-hidden />}
        <input
          ref={field}
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          aria-label={tr("搜索邮件")}
          aria-busy={searchingRemote}
          aria-controls="mail-results"
          aria-keyshortcuts="/ Meta+k Control+k"
          aria-describedby="search-help"
          placeholder={placeholder}
          value={pending ?? query}
          onFocus={activate}
          onCompositionStart={(e) => {
            composing.current = true
            setPending(e.currentTarget.value)
            suggest(-1)
          }}
          onCompositionEnd={(e) => commit(e.currentTarget.value)}
          onChange={(e) =>
            composing.current ? setPending(e.currentTarget.value) : commit(e.currentTarget.value)
          }
          onBlur={(e) => {
            if (composing.current) commit(e.currentTarget.value)
            suggest(-1)
          }}
          onKeyDown={(e) => {
            if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
              e.stopPropagation()
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              if (query) clear()
              else exit()
            } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
              e.preventDefault()
              const direction = e.key === 'ArrowDown' ? 1 : -1
              suggest(
                chosen
                  ? (suggestion + direction + rows.length) % rows.length
                  : direction > 0
                    ? 0
                    : rows.length - 1,
              )
            } else if (e.key === 'Enter' && rows.length) {
              e.preventDefault()
              if (e.repeat) return
              e.currentTarget.blur()
              open(chosen ?? rows[0])
            }
          }}
        />
        <span id="search-help" className="sr-mail" role="status">
          {chosen
            ? tr('第 {index} 封，{subject}', { index: suggestion + 1, subject: chosen.subject || tr('无主题') })
            : rows.length === 1
              ? tr('1 封邮件，按回车打开')
              : rows.length ? tr('{count} 封邮件，按上下键选择，回车打开', { count: rows.length }) : ''}
        </span>
        {query ? (
          <>
            <small aria-hidden>
              {chosen ? `${suggestion + 1} / ` : ''}
              {rows.length}
            </small>
            <Icon
              className="erase"
              label={tr("清空关键词")}
              icon={X}
              onPointerDown={(e) => e.preventDefault()}
              onClick={clear}
            />
          </>
        ) : (
          <kbd aria-hidden>
            <span>/</span>
            <span>esc</span>
          </kbd>
        )}
      </div>
      <button className="cancel-search" aria-label={tr("退出搜索")} onClick={exit}>
        {tr("取消")}
      </button>
    </div>
  )
}
