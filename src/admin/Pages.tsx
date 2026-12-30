import { useId, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Database,
  ShieldCheck,
  Server,
  TicketPlus,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useDisclosure } from '../transitions'
import { dateTime, fileSize, useResource, type Mode, type Invite } from './api'
import { Empty, limit, Pages, Pending, Tabs, type PageProps } from './Controls'
import { Status } from './Directories'
import { Events } from './Overview'

export function Registration({ revision, refresh, ask, go, config }: PageProps) {
  const state = useResource('registration', revision)
  const d = state.data
  if (!d) return <Pending state={state} retry={refresh} />
  if (!d.enabled)
    return (
      <Empty>
        站点未启用自有域名自助注册
        <button data-adm-lens="" onClick={() => go('config')}>
          查看登录配置
        </button>
      </Empty>
    )
  const modes: Record<Mode, string> = {
    configured: d.configuredInvite ? '固定邀请码' : '公开注册',
    invite: '邀请注册',
    review: '人工审核',
    closed: '暂停注册',
  }
  const notes = {
    configured: d.configuredInvite
      ? '用户需要填写站点配置中的固定邀请码。'
      : '任何人都可以在登录页创建 @' + d.domain + ' 邮箱。',
    invite: '将邀请码交给受邀人。每个码可以限制邮箱地址、有效期和使用次数。',
    review: '用户先提交申请。审核通过后，将专属邀请码交给申请人，由本人设置密码。',
    closed: '登录页已关闭注册，现有用户仍可登录。',
  }
  function select(mode: Mode) {
    if (mode === d!.mode) return
    ask({
      op: 'registration-mode',
      data: { mode },
      title: '切换为「' + modes[mode] + '」？',
      detail:
        notes[mode] + (active.length ? ' 其他方式签发的邀请码会暂停，切回后仍在有效期内的可用码会恢复。' : ''),
      submit: '确认切换',
      danger: mode === 'configured' && !d!.configuredInvite,
      success: '已切换为' + modes[mode],
    })
  }
  const review = d.mode === 'review'
  const now = Date.now()
  const live = (i: Invite) => !i.revoked && i.uses < i.maxUses && i.expiresAt > now
  const active = d.invites.filter(live)
  const history = d.invites.filter((i) => !live(i))
  return (
    <div className="adm-register">
      <div className="adm-heading">
        <h2>注册方式</h2>
        <span>@{d.domain}</span>
      </div>
      <Tabs options={modes} label="注册方式" value={d.mode} set={select} />
      <p className="adm-note" key={d.mode}>
        {notes[d.mode]}
      </p>
      {d.mode === 'closed' && config.data?.management && (
        <button className="adm-jump" onClick={() => go('mailboxes')}>
          前往域名邮箱手动开通
          <ArrowRight size={15} />
        </button>
      )}
      {(review || d.applications.length > 0) && (
        <section>
          <div className="adm-heading">
            <h2>待审核申请</h2>
            {!!d.applications.length && <span>{d.applications.length} 份</span>}
          </div>
          {!d.applications.length && <Empty>暂无待审核申请</Empty>}
          {!review && <p className="adm-note">切换到「人工审核」后才能通过这些申请。</p>}
          {d.applications.map((a) => (
            <div className="adm-line" key={a.id}>
              <div>
                <strong dir="auto">{a.name}</strong>
                <small>
                  {a.email} · {dateTime(a.createdAt)}
                </small>
              </div>
              <div className="adm-commands" data-adm-flow="horizontal">
                <button
                  data-warning="true"
                  onClick={() =>
                    ask({
                      op: 'registration-review',
                      data: { id: a.id, approve: false },
                      title: '拒绝注册申请？',
                      detail: a.email + ' 的申请将被移除。',
                      submit: '确认拒绝',
                      danger: true,
                      success: '申请已拒绝',
                    })
                  }
                >
                  <X size={15} />
                  拒绝
                </button>
                {review && (
                  <button
                    onClick={() =>
                      ask({
                        op: 'registration-review',
                        data: { id: a.id, approve: true },
                        title: '通过申请并生成专属邀请码？',
                        detail: a.email,
                        submit: '通过申请',
                        success: '申请已通过',
                      })
                    }
                  >
                    <Check size={15} />
                    通过
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
      {(active.length > 0 || d.mode === 'invite') && (
        <section>
          <div className="adm-heading">
            <h2>邀请码</h2>
            {d.mode === 'invite' && (
              <button
                className="adm-primary"
                data-adm-lens="action"
                onClick={() =>
                  ask({
                    op: 'invite-create',
                    title: '生成邀请码',
                    detail: '用于注册 @' + d.domain + ' 邮箱。生成后请及时复制。',
                    submit: '生成邀请码',
                    success: '邀请码已创建',
                  })
                }
              >
                <TicketPlus size={17} />
                生成邀请码
              </button>
            )}
          </div>
          {!active.length && <Empty>暂无可用的邀请码</Empty>}
          {active.map(inviteRow)}
        </section>
      )}
      {!!history.length && (
        <div className="adm-groups" data-adm-flow="rows">
          <Group name="失效的邀请码" icon={TicketPlus} summary={history.length + ' 个'}>
            {history.map(inviteRow)}
          </Group>
        </div>
      )}
    </div>
  )

  function inviteRow(i: Invite) {
    const mode = d!.mode
    const expired = i.expiresAt <= now
    const used = i.uses >= i.maxUses
    const valid = live(i)
    const label = i.revoked
      ? '已撤销'
      : used
        ? '已用完'
        : expired
          ? '已过期'
          : i.kind === mode
            ? '可使用'
            : '已暂停'
    return (
      <div className="adm-line" key={i.id}>
        <div>
          <strong>
            尾号 {i.hint} · {i.email || '不限地址'}
          </strong>
          <small>
            {i.kind === 'review' ? '审核' : '邀请'} · {i.uses} / {i.maxUses} 次 · {dateTime(i.expiresAt)} 到期
          </small>
        </div>
        <span className="adm-status" data-level={valid && i.kind === mode ? 'good' : 'idle'}>
          {label}
        </span>
        {valid && (
          <button
            data-warning="true"
            onClick={() =>
              ask({
                op: 'invite-revoke',
                title: '撤销邀请码？',
                data: { id: i.id },
                detail: '尾号 ' + i.hint + ' 的邀请码将永久失效，不影响已注册的用户。',
                submit: '确认撤销',
                danger: true,
                success: '邀请码已撤销',
              })
            }
          >
            撤销
          </button>
        )}
      </div>
    )
  }
}

const kinds = { all: '全部', login: '邮箱登录', admin: '管理操作', alert: '异常事件' }
export function EventsPage({ revision, refresh }: PageProps) {
  const [kind, setKind] = useState<keyof typeof kinds>('all')
  const [page, setPage] = useState(1)
  const state = useResource('events', revision, { kind, page, limit })
  const d = state.data
  return (
    <>
      <div className="adm-tools">
        <Tabs
          options={kinds}
          label="日志类型"
          value={kind}
          set={(v) => {
            setKind(v)
            setPage(1)
          }}
        />
      </div>
      {!d ? (
        <Pending state={state} retry={refresh} />
      ) : (
        <>
          <div className="adm-log" aria-busy={state.loading}>
            <Events items={d.items} />
          </div>
          <Pages total={d.total} page={page} set={setPage} />
        </>
      )}
    </>
  )
}

function Details({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="adm-details">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Group({
  name,
  icon: Glyph,
  summary,
  children,
}: {
  name: string
  icon?: LucideIcon
  summary: ReactNode
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const ref = useDisclosure(open)
  const label = (
    <>
      {Glyph && <Glyph size={18} />}
      <strong>{name}</strong>
      <span>{summary}</span>
    </>
  )
  if (!children) return <div className="adm-group">{label}</div>
  return (
    <>
      <button className="adm-group" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label}
        <ChevronDown size={16} />
      </button>
      <div className="adm-fold" ref={ref} id={id} inert={!open}>
        <div>
          <div className="adm-group-body">{children}</div>
        </div>
      </div>
    </>
  )
}

export function Config({ config: state, refresh, go }: PageProps) {
  const d = state.data
  if (!d) return <Pending state={state} retry={refresh} />
  return (
    <>
      <div className="adm-heading">
        <h2>登录方式</h2>
        <span>只读</span>
      </div>
      <div className="adm-groups adm-providers" data-adm-flow="rows">
        <Group name="自有域名" summary={<Status on={!!d.domain} yes={d.domain || undefined} />}>
          {d.domain && (
            <>
              <Details
                rows={[
                  ['收信服务器', d.imapHost + ':' + d.imapPort],
                  ['发信服务器', d.smtpHost + ':' + d.smtpPort],
                  ['管理域名邮箱', <Status on={d.management} />],
                  ['默认容量', d.quotaMiB ? fileSize(d.quotaMiB * 1024 ** 2) : '未配置'],
                  ['修改密码', <Status on={d.passwordChange} />],
                  ['找回密码', <Status on={d.recovery} />],
                  ['自助注册功能', <Status on={d.registration} />],
                ]}
              />
              {d.registration && (
                <button className="adm-jump" onClick={() => go('registration')}>
                  查看注册方式
                  <ArrowRight size={15} />
                </button>
              )}
            </>
          )}
        </Group>
        <Group name="Google" summary={<Status on={d.google} />} />
        <Group name="Microsoft" summary={<Status on={d.microsoft} />} />
        <Group name="其他邮箱" summary={<Status on={d.imap} />}>
          {d.imap && (
            <Details
              rows={[
                ['自定义服务器', <Status on={d.custom} />],
                ['预设域名', d.presets.join('、') || '无'],
              ]}
            />
          )}
        </Group>
        <Group name="请求限制" icon={ShieldCheck} summary="每分钟允许的次数">
          <Details
            rows={[
              ['注册 · 每个来源', d.rateLimits.registration + ' 次'],
              ['登录 · 每个来源', d.rateLimits.login + ' 次'],
              ['发送 · 每个邮箱', d.rateLimits.send + ' 次'],
            ]}
          />
        </Group>
      </div>
      <p className="adm-note">修改站点配置文件并重启服务后，刷新此页即可查看变更。</p>
    </>
  )
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor(seconds / 3600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  return (
    (days ? days + ' 天 ' : '') +
    (hours ? hours + ' 小时 ' : '') +
    (seconds < 60 ? '不到 1 分钟' : minutes + ' 分钟')
  )
}

export function System({ revision, refresh }: PageProps) {
  const state = useResource('system', revision)
  const d = state.data
  if (!d) return <Pending state={state} retry={refresh} />
  const available =
    d.diskTotal && d.diskFree != null ? Math.min(100, Math.max(0, (100 * d.diskFree) / d.diskTotal)) : null
  return (
    <>
      <div className="adm-heading">
        <h2>Aeris 服务</h2>
        <Status on={d.healthy} yes="运行正常" no="需要检查" />
      </div>
      <Details
        rows={[
          ['连续运行', uptime(d.uptime)],
          ['最近成功备份', d.backupAt ? dateTime(d.backupAt) : '未上报'],
          [
            '可用磁盘空间',
            d.diskFree == null ? '未知' : fileSize(d.diskFree) + (d.diskTotal ? ' / ' + fileSize(d.diskTotal) : ''),
          ],
        ]}
      />
      {available != null && (
        <div
          className="adm-meter"
          role="meter"
          aria-label="磁盘可用空间百分比"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(available)}
        >
          <i style={{ width: available + '%' }} />
        </div>
      )}
      <div className="adm-groups" data-adm-flow="rows">
        <Group name="服务详情" icon={Server} summary={d.sessions + ' 个用户会话'}>
          <Details
            rows={[
              ['内存占用', fileSize(d.rss)],
              ['Node.js', d.version],
            ]}
          />
        </Group>
        <Group name="数据库" icon={Database} summary={'主库 ' + fileSize(d.databaseBytes)}>
          <Details
            rows={[
              ['SQLite', <Status on={d.healthy} yes="可用" no="异常" />],
              ['预写日志', fileSize(d.walBytes)],
              ['账户快照', d.snapshots + ' 份'],
              ['快照占用', fileSize(d.snapshotBytes)],
            ]}
          />
        </Group>
      </div>
      <p className="adm-note">状态仅覆盖 Aeris 和本地数据库。备份时间由服务器上报，Aeris 不会自动备份。</p>
    </>
  )
}
