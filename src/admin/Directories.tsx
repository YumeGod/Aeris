import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  Ban,
  Check,
  ChevronDown,
  CirclePower,
  Gauge,
  KeyRound,
  LogOut,
  MailPlus,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react'
import { SenderFace } from '../Controls'
import { GlassSelect } from '../GlassSelect'
import { useDisclosure } from '../transitions'
import { dateTime, fileSize, sources, userStates, useResource, type Source, type UserFilter } from './api'
import { Empty, limit, Pages, Pending, SearchField, type PageProps } from './Controls'
import './directory.css'

function useDirectory(filter?: UserFilter) {
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [selected, select] = useState<string>()
  function move(next = 1) {
    select(undefined)
    setPage(next)
  }
  // The status can also change through the browser's Back / Forward buttons.
  useEffect(() => move(), [filter])
  function search(value: string) {
    setQuery(value)
    move()
  }
  function row(id: string) {
    const open = selected === id
    return { open, toggle: () => select(open ? undefined : id) }
  }
  return { page, move, query, search, row }
}

function DirectoryRow({
  name,
  email,
  status,
  level,
  summary,
  open,
  toggle,
  children,
}: {
  name: string
  email: string
  status: string
  level: 'good' | 'idle' | 'off'
  summary: ReactNode
  open: boolean
  toggle: () => void
  children: ReactNode
}) {
  const id = useId()
  const disclosure = useDisclosure(open)
  return (
    <>
      <button className="adm-directory-row" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <SenderFace name={name} email={email} />
        <span className="adm-directory-name">
          <strong dir="auto">{name || email.split('@')[0]}</strong>
          <bdi title={email}>{email}</bdi>
        </span>
        <span className="adm-directory-summary">{summary}</span>
        <span className="adm-status" data-level={level}>
          {status}
        </span>
        <ChevronDown size={16} aria-hidden />
      </button>
      <div className="adm-fold" ref={disclosure} id={id} inert={!open}>
        <div>
          <div className="adm-directory-detail">{children}</div>
        </div>
      </div>
    </>
  )
}

function Command({
  label,
  account,
  icon: Glyph,
  danger,
  action,
}: {
  label: string
  account: string
  icon: LucideIcon
  danger?: boolean
  action: () => void
}) {
  return (
    <button aria-label={label + ' ' + account} data-warning={danger} onClick={action}>
      <Glyph size={16} />
      <span>{label}</span>
    </button>
  )
}

const services = Object.entries({ all: '全部来源', ...sources }).map(([value, label]) => ({
  value: value as 'all' | Source,
  label,
}))
const states = Object.entries({ ...userStates, all: '全部状态' }).map(([value, label]) => ({
  value: value as UserFilter,
  label,
}))

export function Users({ revision, ask, refresh, go, filter: state }: PageProps) {
  const { page, move, query, search, row } = useDirectory(state)
  const [provider, setProvider] = useState<Source | 'all'>('all')
  const [expanded, expand] = useState(state !== 'all')
  const id = useId()
  const disclosure = useDisclosure(expanded)
  const filters = Number(provider !== 'all') + Number(state !== 'all')
  const result = useResource('users', revision, { query, page, limit, state, provider }, query ? 180 : 0)
  const data = result.data

  function apply(source: Source | 'all', status: UserFilter) {
    move()
    setProvider(source)
    if (status !== state) go('users', status)
  }

  return (
    <>
      <div className="adm-tools adm-directory-tools">
        <SearchField label="搜索姓名或邮箱" value={query} set={search} />
        <button
          className="adm-directory-toggle"
          data-adm-lens=""
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => expand(!expanded)}
        >
          <SlidersHorizontal size={16} aria-hidden />
          筛选{filters ? ' · ' + filters : ''}
          <ChevronDown size={14} aria-hidden />
        </button>
      </div>
      <div className="adm-fold" ref={disclosure} id={id} inert={!expanded}>
        <div>
          <div className="adm-tools adm-directory-filters">
            <GlassSelect label="登录方式" options={services} value={provider} onChange={(v) => apply(v, state)} />
            <GlassSelect label="用户状态" options={states} value={state} onChange={(v) => apply(provider, v)} />
            <div className="adm-commands" data-adm-flow="horizontal">
              <button aria-label="清除筛选" disabled={!filters} onClick={() => apply('all', 'all')}>
                重置
              </button>
            </div>
          </div>
        </div>
      </div>
      {!data ? (
        <Pending state={result} retry={refresh} />
      ) : (
        <>
          <div className="adm-directory" data-adm-flow="rows" aria-busy={result.loading}>
            {data.items.map((u) => (
              <DirectoryRow
                key={u.id}
                {...row(u.id)}
                name={u.name}
                email={u.email}
                status={u.suspended ? '已停用' : u.sessions ? '在线' : '离线'}
                level={u.suspended ? 'off' : u.sessions ? 'good' : 'idle'}
                summary={sources[u.provider]}
              >
                <div className="adm-directory-facts">
                  <span className="adm-directory-mobile">
                    登录方式 <b>{sources[u.provider]}</b>
                  </span>
                  <span>
                    最近登录 <b>{dateTime(u.lastLogin)}</b>
                  </span>
                  <span>
                    本站存储 <b>{fileSize(u.bytes)}</b>
                  </span>
                  {!!u.sessions && (
                    <span>
                      在线会话 <b>{u.sessions}</b>
                    </span>
                  )}
                </div>
                <div className="adm-commands">
                  {!!u.sessions && (
                    <Command
                      label="强制下线"
                      account={u.email}
                      icon={LogOut}
                      action={() =>
                        ask({
                          op: 'revoke',
                          title: '强制下线？',
                          submit: '强制下线',
                          success: '该用户已在所有设备下线',
                          data: { id: u.id },
                          detail:
                            u.email +
                            ' 将在所有设备退出 Aeris，待发邮件将停止发送，未保存的内容可能丢失。用户可重新登录。',
                        })
                      }
                    />
                  )}
                  <Command
                    label={u.suspended ? '恢复访问' : '停用用户'}
                    account={u.email}
                    icon={u.suspended ? CirclePower : Ban}
                    danger={!u.suspended}
                    action={() =>
                      ask({
                        op: 'user-state',
                        title: u.suspended ? '恢复本站访问？' : '停用本站用户？',
                        danger: !u.suspended,
                        data: { id: u.id, suspended: !u.suspended },
                        submit: u.suspended ? '恢复访问' : '确认停用',
                        success: u.suspended ? '已恢复访问' : '已停用该用户',
                        detail:
                          u.email +
                          (u.suspended
                            ? ' 可以再次登录 Aeris。'
                            : ' 将立即下线，无法再登录 Aeris，待发邮件将停止发送。邮箱本身不受影响，已保存的资料会保留。'),
                      })
                    }
                  />
                </div>
              </DirectoryRow>
            ))}
            {!data.items.length && <Empty>{query || filters ? '没有匹配的用户' : '还没有本站用户'}</Empty>}
          </div>
          <Pages page={page} total={data.total} set={move} />
        </>
      )}
    </>
  )
}

export function Mailboxes({ revision, ask, refresh, go }: PageProps) {
  const result = useResource('mailboxes', revision)
  const { page, move, query, search, row } = useDirectory()
  const d = result.data
  if (!d) return <Pending state={result} retry={refresh} />
  if (!d.enabled || !d.domain)
    return (
      <Empty>
        尚未配置自有域名邮箱管理
        <button data-adm-lens="" onClick={() => go('config')}>
          查看登录配置
        </button>
      </Empty>
    )
  const items = d.mailboxes.filter((b) =>
    (b.name + ' ' + b.email).toLowerCase().includes(query.toLowerCase().trim()),
  )
  return (
    <>
      <div className="adm-tools adm-directory-tools">
        <SearchField label="搜索域名邮箱" value={query} set={search} />
        <button
          className="adm-primary"
          data-adm-lens="action"
          onClick={() =>
            ask({
              op: 'mailbox-create',
              title: '开通邮箱',
              domain: d.domain!,
              quota: d.quotaMiB,
              detail: '将在 ' + d.domain + ' 创建可独立收发邮件的邮箱。',
              submit: '确认开通',
              success: '邮箱已开通',
            })
          }
        >
          <MailPlus size={17} />
          开通邮箱
        </button>
      </div>
      <div className="adm-directory" data-adm-flow="rows" aria-busy={result.loading}>
        {items.slice((page - 1) * limit, page * limit).map((b) => {
          const quota = b.quotaMiB ? fileSize(b.quotaMiB * 1024 ** 2) : '无限制'
          const ratio = b.quotaMiB ? b.usedBytes / (b.quotaMiB * 1024 ** 2) : 0
          const usage = fileSize(b.usedBytes) + ' / ' + quota
          return (
            <DirectoryRow
              key={b.email}
              {...row(b.email)}
              name={b.name}
              email={b.email}
              status={b.active ? '已启用' : '已停用'}
              level={b.active ? 'good' : 'off'}
              summary={
                <span className="adm-directory-quota">
                  {usage}
                  {!!b.quotaMiB && (
                    <span>
                      <i style={{ width: Math.min(100, 100 * ratio) + '%' }} data-warning={ratio > 0.9} />
                    </span>
                  )}
                </span>
              }
            >
              <div className="adm-directory-facts">
                <span className="adm-directory-mobile">
                  已用 / 配额 <b>{usage}</b>
                </span>
                <span>{d.canReset ? '更改将直接应用到域名邮箱。' : '本站未配置邮箱密码重置权限。'}</span>
              </div>
              <div className="adm-commands">
                <Command
                  label="修改配额"
                  icon={Gauge}
                  account={b.email}
                  action={() =>
                    ask({
                      op: 'mailbox-quota',
                      title: '修改邮箱配额',
                      detail: b.email + ' 已使用 ' + fileSize(b.usedBytes) + '，当前配额为 ' + quota + '。',
                      data: { email: b.email },
                      quota: b.quotaMiB,
                      submit: '保存配额',
                      success: '邮箱配额已更新',
                    })
                  }
                />
                {d.canReset && (
                  <Command
                    label="重置密码"
                    icon={KeyRound}
                    account={b.email}
                    danger
                    action={() =>
                      ask({
                        op: 'mailbox-reset',
                        title: '重置邮箱密码？',
                        danger: true,
                        data: { email: b.email },
                        detail:
                          '将更改 ' +
                          b.email +
                          ' 的邮箱密码。所有设备将退出 Aeris，待发邮件将停止发送，原恢复密钥将失效。其他邮件客户端也需要更新密码。',
                        submit: '确认重置',
                        success: '邮箱密码已重置',
                      })
                    }
                  />
                )}
              </div>
            </DirectoryRow>
          )
        })}
        {!items.length && <Empty>{query ? '没有匹配的邮箱' : '还没有域名邮箱'}</Empty>}
      </div>
      <Pages page={page} total={items.length} set={move} />
    </>
  )
}

export function Status({ on, yes = '已启用', no = '未启用' }: { on: boolean; yes?: string; no?: string }) {
  return (
    <span className="adm-status" data-level={on ? 'good' : 'idle'}>
      {on ? <Check size={15} /> : null}
      {on ? yes : no}
    </span>
  )
}
