import { t as tr } from '../../locales/i18n.ts'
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
import { SenderFace } from '../../components/Controls'
import { GlassSelect } from '../../components/GlassSelect'
import { useDisclosure } from '../../motion/transitions'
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

const getServices = () => Object.entries({ all: tr("全部来源"), ...sources }).map(([value, label]) => ({
  value: value as 'all' | Source,
  label,
}))
const getStates = () => Object.entries({ ...userStates, all: tr("全部状态") }).map(([value, label]) => ({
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
        <SearchField label={tr("搜索姓名或邮箱")} value={query} set={search} />
        <button
          className="adm-directory-toggle"
          data-adm-lens=""
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => expand(!expanded)}
        >
          <SlidersHorizontal size={16} aria-hidden />
          {tr("筛选")}{filters ? ' · ' + filters : ''}
          <ChevronDown size={14} aria-hidden />
        </button>
      </div>
      <div className="adm-fold" ref={disclosure} id={id} inert={!expanded}>
        <div>
          <div className="adm-tools adm-directory-filters">
            <GlassSelect label={tr("登录方式")} options={getServices()} value={provider} onChange={(v) => apply(v, state)} />
            <GlassSelect label={tr("用户状态")} options={getStates()} value={state} onChange={(v) => apply(provider, v)} />
            <div className="adm-commands" data-adm-flow="horizontal">
              <button aria-label={tr("清除筛选")} disabled={!filters} onClick={() => apply('all', 'all')}>
                {tr("重置")}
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
                status={u.suspended ? tr("已停用") : u.sessions ? tr("在线") : tr("离线")}
                level={u.suspended ? 'off' : u.sessions ? 'good' : 'idle'}
                summary={sources[u.provider]}
              >
                <div className="adm-directory-facts">
                  <span className="adm-directory-mobile">
                    {tr("登录方式")} <b>{sources[u.provider]}</b>
                  </span>
                  <span>
                    {tr("最近登录")} <b>{dateTime(u.lastLogin)}</b>
                  </span>
                  <span>
                    {tr("本站存储")} <b>{fileSize(u.bytes)}</b>
                  </span>
                  {!!u.sessions && (
                    <span>
                      {tr("在线会话")} <b>{u.sessions}</b>
                    </span>
                  )}
                </div>
                <div className="adm-commands">
                  {!!u.sessions && (
                    <Command
                      label={tr("强制下线")}
                      account={u.email}
                      icon={LogOut}
                      danger
                      action={() =>
                        ask({
                          op: 'revoke',
                          danger: true,
                          title: tr("强制下线？"),
                          submit: tr("强制下线"),
                          success: tr("该用户已在所有设备下线"),
                          data: { id: u.id },
                          detail:
                            u.email +
                            " " + tr("将在所有设备退出 Aeris，待发邮件将停止发送，未保存的内容可能丢失。用户可重新登录。"),
                        })
                      }
                    />
                  )}
                  <Command
                    label={u.suspended ? tr("恢复访问") : tr("停用用户")}
                    account={u.email}
                    icon={u.suspended ? CirclePower : Ban}
                    danger={!u.suspended}
                    action={() =>
                      ask({
                        op: 'user-state',
                        title: u.suspended ? tr("恢复本站访问？") : tr("停用本站用户？"),
                        danger: !u.suspended,
                        data: { id: u.id, suspended: !u.suspended },
                        submit: u.suspended ? tr("恢复访问") : tr("确认停用"),
                        success: u.suspended ? tr("已恢复访问") : tr("已停用该用户"),
                        detail:
                          u.email +
                          (u.suspended
                            ? " " + tr("可以再次登录 Aeris。")
                            : " " + tr("将立即下线，无法再登录 Aeris，待发邮件将停止发送。邮箱本身不受影响，已保存的资料会保留。")),
                      })
                    }
                  />
                </div>
              </DirectoryRow>
            ))}
            {!data.items.length && <Empty>{query || filters ? tr("没有匹配的用户") : tr("还没有本站用户")}</Empty>}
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
        {tr("尚未配置自有域名邮箱管理")}
        <button data-adm-lens="" onClick={() => go('config')}>
          {tr("查看登录配置")}
        </button>
      </Empty>
    )
  const items = d.mailboxes.filter((b) =>
    (b.name + ' ' + b.email).toLowerCase().includes(query.toLowerCase().trim()),
  )
  return (
    <>
      <div className="adm-tools adm-directory-tools">
        <SearchField label={tr("搜索域名邮箱")} value={query} set={search} />
        <button
          className="adm-primary"
          data-adm-lens="action"
          onClick={() =>
            ask({
              op: 'mailbox-create',
              title: tr("开通邮箱"),
              domain: d.domain!,
              quota: d.quotaMiB,
              detail: tr("将在") + " " + d.domain + " " + tr("创建可独立收发邮件的邮箱。"),
              submit: tr("确认开通"),
              success: tr("邮箱已开通"),
            })
          }
        >
          <MailPlus size={17} />
          {tr("开通邮箱")}
        </button>
      </div>
      <div className="adm-directory" data-adm-flow="rows" aria-busy={result.loading}>
        {items.slice((page - 1) * limit, page * limit).map((b) => {
          const quota = b.quotaMiB ? fileSize(b.quotaMiB * 1024 ** 2) : tr("无限制")
          const ratio = b.quotaMiB ? b.usedBytes / (b.quotaMiB * 1024 ** 2) : 0
          const usage = fileSize(b.usedBytes) + ' / ' + quota
          return (
            <DirectoryRow
              key={b.email}
              {...row(b.email)}
              name={b.name}
              email={b.email}
              status={b.active ? tr("已启用") : tr("已停用")}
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
                  {tr("已用 / 配额")} <b>{usage}</b>
                </span>
                <span>{d.canReset ? tr("更改将直接应用到域名邮箱。") : tr("本站未配置邮箱密码重置权限。")}</span>
              </div>
              <div className="adm-commands">
                <Command
                  label={tr("修改配额")}
                  icon={Gauge}
                  account={b.email}
                  action={() =>
                    ask({
                      op: 'mailbox-quota',
                      title: tr("修改邮箱配额"),
                      detail: b.email + " " + tr("已使用") + " " + fileSize(b.usedBytes) + tr("，当前配额为") + " " + quota + '。',
                      data: { email: b.email },
                      quota: b.quotaMiB,
                      submit: tr("保存配额"),
                      success: tr("邮箱配额已更新"),
                    })
                  }
                />
                {d.canReset && (
                  <Command
                    label={tr("重置密码")}
                    icon={KeyRound}
                    account={b.email}
                    danger
                    action={() =>
                      ask({
                        op: 'mailbox-reset',
                        title: tr("重置邮箱密码？"),
                        danger: true,
                        data: { email: b.email },
                        detail:
                          tr("将更改") + " " +
                          b.email +
                          " " + tr("的邮箱密码。所有设备将退出 Aeris，待发邮件将停止发送，原恢复密钥将失效。其他邮件客户端也需要更新密码。"),
                        submit: tr("确认重置"),
                        success: tr("邮箱密码已重置"),
                      })
                    }
                  />
                )}
              </div>
            </DirectoryRow>
          )
        })}
        {!items.length && <Empty>{query ? tr("没有匹配的邮箱") : tr("还没有域名邮箱")}</Empty>}
      </div>
      <Pages page={page} total={items.length} set={move} />
    </>
  )
}

export function Status({ on, yes = tr("已启用"), no = tr("未启用") }: { on: boolean; yes?: string; no?: string }) {
  return (
    <span className="adm-status" data-level={on ? 'good' : 'idle'}>
      {on ? <Check size={15} /> : null}
      {on ? yes : no}
    </span>
  )
}
