import { t as tr } from '../../locales/i18n.ts'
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
import { useDisclosure } from '../../motion/transitions'
import { reviewLabel } from '../auth/Review'
import { dateTime, fileSize, useResource, type Mode, type Invite } from './api'
import { Empty, limit, Pages, Pending, Tabs, type PageProps } from './Controls'
import { Status } from './Directories'
import { Events } from './Overview'

export function Registration({ revision, refresh, ask, go, config }: PageProps) {
  const state = useResource('registration', revision)
  const [shown, setShown] = useState(limit)
  const d = state.data
  if (!d) return <Pending state={state} retry={refresh} />
  if (!d.enabled)
    return (
      <Empty>
        {tr("站点未启用自有域名自助注册")}
        <button data-adm-lens="" onClick={() => go('config')}>
          {tr("查看登录配置")}
        </button>
      </Empty>
    )
  const modes: Record<Mode, string> = {
    configured: d.configuredInvite ? tr("固定邀请码") : tr("公开注册"),
    invite: tr("邀请注册"),
    review: tr("人工审核"),
    closed: tr("暂停注册"),
  }
  const notes = {
    configured: d.configuredInvite
      ? tr("用户需要填写站点配置中的固定邀请码。")
      : tr("任何人都可以在登录页创建 @") + d.domain + " " + tr("邮箱。"),
    invite: tr("将邀请码交给受邀人。每个码可以限制邮箱地址、有效期和使用次数。"),
    review: tr('申请人凭查询码查看结果和留言。通过后可在 7 天内自行设置密码。'),
    closed: tr("登录页已关闭注册，现有用户仍可登录。"),
  }
  function select(mode: Mode) {
    if (mode === d!.mode) return
    ask({
      op: 'registration-mode',
      data: { mode },
      title: tr("切换为「") + modes[mode] + tr("」？"),
      detail:
        notes[mode] + (d!.invites.some(live) ? " " + tr("其他方式签发的邀请码会暂停，切回后仍在有效期内的可用码会恢复。") : ''),
      submit: tr("确认切换"),
      danger: mode === 'configured' && !d!.configuredInvite,
      success: tr("已切换为") + modes[mode],
    })
  }
  const review = d.mode === 'review'
  const now = Date.now()
  const live = (i: Invite) => !i.revoked && i.uses < i.maxUses && i.expiresAt > now
  const reviews = d.reviews ?? []
  const grants = new Map(reviews.map(row => [row.inviteId, row]))
  const invitations = d.invites.filter(i => !grants.has(i.id))
  const active = invitations.filter(live)
  const history = invitations.filter((i) => !live(i))
  return (
    <div className="adm-register">
      <div className="adm-heading">
        <h2>{tr("注册方式")}</h2>
        <span>@{d.domain}</span>
      </div>
      <Tabs options={modes} label={tr("注册方式")} value={d.mode} set={select} />
      <p className="adm-note" key={d.mode}>
        {notes[d.mode]}
      </p>
      {d.mode === 'closed' && config.data?.management && (
        <button className="adm-jump" onClick={() => go('mailboxes')}>
          {tr("前往域名邮箱手动开通")}
          <ArrowRight size={15} />
        </button>
      )}
      {(review || d.applications.length > 0) && (
        <section>
          <div className="adm-heading">
            <h2>{tr("待审核申请")}</h2>
            {!!d.applications.length && <span>{d.applications.length} {tr("份")}</span>}
          </div>
          {!d.applications.length && <Empty>{tr("暂无待审核申请")}</Empty>}
          {!review && <p className="adm-note">{tr("切换到「人工审核」后才能通过这些申请。")}</p>}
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
                      title: tr("拒绝注册申请？"),
                      detail: tr('拒绝 {email} 的申请，申请人将看到审核结果。', { email: a.email }),
                      submit: tr("确认拒绝"),
                      danger: true,
                      success: tr("申请已拒绝"),
                    })
                  }
                >
                  <X size={15} />
                  {tr("拒绝")}
                </button>
                {review && (
                  <button
                    onClick={() =>
                      ask({
                        op: 'registration-review',
                        data: { id: a.id, approve: true },
                        title: tr('通过这份申请？'),
                        detail: a.email,
                        submit: tr("通过申请"),
                        success: tr("申请已通过"),
                      })
                    }
                  >
                    <Check size={15} />
                    {tr("通过")}
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
      {!!reviews.length && (
        <div className="adm-groups" data-adm-flow="rows">
          <Group name={tr('已处理申请')} icon={ShieldCheck} summary={tr('{count} 份', { count: reviews.length })}>
            {reviews.slice(0, shown).map(row => (
              <div className="adm-line" key={row.id}>
                <div>
                  <strong dir="auto">{row.email}</strong>
                  <small>
                    {dateTime(row.reviewedAt ?? row.expiresAt)}
                    {row.status === 'approved' && tr(' · 有效至 {date}', { date: dateTime(row.expiresAt) })}
                  </small>
                  {row.message && <small className="adm-review-note" dir="auto">{row.message}</small>}
                </div>
                <div className="adm-commands" data-adm-flow="horizontal">
                  <span className="adm-status" data-level={row.status === 'approved' && !row.paused ? 'good' : 'idle'}>
                    {reviewLabel(row)}
                  </span>
                  {row.status === 'approved' && row.inviteId && (
                    <button data-warning="true" onClick={() => ask({
                      op: 'invite-revoke',
                      title: tr('撤销注册资格？'),
                      data: { id: row.inviteId },
                      detail: tr('{email} 的查询码与邀请码都将无法用于注册。', { email: row.email }),
                      submit: tr('确认撤销'),
                      danger: true,
                      success: tr('注册资格已撤销'),
                    })}>{tr('撤销')}</button>
                  )}
                </div>
              </div>
            ))}
            {shown < reviews.length && <button className="adm-jump" data-adm-lens=""
              onClick={() => setShown(count => count + limit)}>{tr('查看更多')}<ChevronDown size={15} /></button>}
          </Group>
        </div>
      )}
      {(active.length > 0 || d.mode === 'invite') && (
        <section>
          <div className="adm-heading">
            <h2>{tr("邀请码")}</h2>
            {d.mode === 'invite' && (
              <button
                className="adm-primary"
                data-adm-lens="action"
                onClick={() =>
                  ask({
                    op: 'invite-create',
                    title: tr("生成邀请码"),
                    detail: tr("用于注册 @") + d.domain + " " + tr("邮箱。生成后请及时复制。"),
                    submit: tr("生成邀请码"),
                    success: tr("邀请码已创建"),
                  })
                }
              >
                <TicketPlus size={17} />
                {tr("生成邀请码")}
              </button>
            )}
          </div>
          {!active.length && <Empty>{tr("暂无可用的邀请码")}</Empty>}
          {active.map(inviteRow)}
        </section>
      )}
      {!!history.length && (
        <div className="adm-groups" data-adm-flow="rows">
          <Group name={tr("失效的邀请码")} icon={TicketPlus} summary={history.length + " " + tr("个")}>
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
      ? tr("已撤销")
      : used
        ? tr("已用完")
        : expired
          ? tr("已过期")
          : i.kind === mode
            ? tr("可使用")
            : tr("已暂停")
    return (
      <div className="adm-line" key={i.id}>
        <div>
          <strong>
            {tr("尾号")} {i.hint} · {i.email || tr("不限地址")}
          </strong>
          <small>
            {i.kind === 'review' ? tr("审核") : tr("邀请")} · {i.uses} / {i.maxUses} {tr("次 ·")} {dateTime(i.expiresAt)} {tr("到期")}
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
                title: tr("撤销邀请码？"),
                data: { id: i.id },
                detail: tr("尾号") + " " + i.hint + " " + tr("的邀请码将永久失效，不影响已注册的用户。"),
                submit: tr("确认撤销"),
                danger: true,
                success: tr("邀请码已撤销"),
              })
            }
          >
            {tr("撤销")}
          </button>
        )}
      </div>
    )
  }
}

const kinds = { get all() { return tr("全部") }, get login() { return tr("邮箱登录") }, get admin() { return tr("管理操作") }, get alert() { return tr("异常事件") } }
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
          label={tr("日志类型")}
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
        <h2>{tr("登录方式")}</h2>
        <span>{tr("只读")}</span>
      </div>
      <div className="adm-groups adm-providers" data-adm-flow="rows">
        <Group name={tr("自有域名")} summary={<Status on={!!d.domain} yes={d.domain || undefined} />}>
          {d.domain && (
            <>
              <Details
                rows={[
                  [tr("收信服务器"), d.imapHost + ':' + d.imapPort],
                  [tr("发信服务器"), d.smtpHost + ':' + d.smtpPort],
                  [tr("管理域名邮箱"), <Status on={d.management} />],
                  [tr("默认容量"), d.quotaMiB ? fileSize(d.quotaMiB * 1024 ** 2) : tr("未配置")],
                  [tr("修改密码"), <Status on={d.passwordChange} />],
                  [tr("找回密码"), <Status on={d.recovery} />],
                  [tr("自助注册功能"), <Status on={d.registration} />],
                ]}
              />
              {d.registration && (
                <button className="adm-jump" onClick={() => go('registration')}>
                  {tr("查看注册方式")}
                  <ArrowRight size={15} />
                </button>
              )}
            </>
          )}
        </Group>
        <Group name="Google" summary={<Status on={d.google} />} />
        <Group name="Microsoft" summary={<Status on={d.microsoft} />} />
        <Group name={tr("其他邮箱")} summary={<Status on={d.imap} />}>
          {d.imap && (
            <Details
              rows={[
                [tr("自定义服务器"), <Status on={d.custom} />],
                [tr("预设域名"), d.presets.join('、') || tr("无")],
              ]}
            />
          )}
        </Group>
        <Group name={tr("请求限制")} icon={ShieldCheck} summary={tr("每分钟允许的次数")}>
          <Details
            rows={[
              [tr("注册 · 每个来源"), d.rateLimits.registration + " " + tr("次")],
              [tr("登录 · 每个来源"), d.rateLimits.login + " " + tr("次")],
              [tr("发送 · 每个邮箱"), d.rateLimits.send + " " + tr("次")],
            ]}
          />
        </Group>
      </div>
      <p className="adm-note">{tr("修改站点配置文件并重启服务后，刷新此页即可查看变更。")}</p>
    </>
  )
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor(seconds / 3600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  return (
    (days ? days + " " + tr("天") + " " : '') +
    (hours ? hours + " " + tr("小时") + " " : '') +
    (seconds < 60 ? tr("不到 1 分钟") : minutes + " " + tr("分钟"))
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
        <h2>{tr("Aeris 服务")}</h2>
        <Status on={d.healthy} yes={tr("运行正常")} no={tr("需要检查")} />
      </div>
      <Details
        rows={[
          [tr("连续运行"), uptime(d.uptime)],
          [tr("最近成功备份"), d.backupAt ? dateTime(d.backupAt) : tr("未上报")],
          [
            tr("可用磁盘空间"),
            d.diskFree == null ? tr("未知") : fileSize(d.diskFree) + (d.diskTotal ? ' / ' + fileSize(d.diskTotal) : ''),
          ],
        ]}
      />
      {available != null && (
        <div
          className="adm-meter"
          role="meter"
          aria-label={tr("磁盘可用空间百分比")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(available)}
        >
          <i style={{ width: available + '%' }} />
        </div>
      )}
      <div className="adm-groups" data-adm-flow="rows">
        <Group name={tr("服务详情")} icon={Server} summary={d.sessions + " " + tr("个用户会话")}>
          <Details
            rows={[
              [tr("内存占用"), fileSize(d.rss)],
              ['Node.js', d.version],
            ]}
          />
        </Group>
        <Group name={tr("数据库")} icon={Database} summary={tr("主库") + " " + fileSize(d.databaseBytes)}>
          <Details
            rows={[
              ['SQLite', <Status on={d.healthy} yes={tr("可用")} no={tr("异常")} />],
              [tr("预写日志"), fileSize(d.walBytes)],
              [tr("账户快照"), d.snapshots + " " + tr("份")],
              [tr("快照占用"), fileSize(d.snapshotBytes)],
            ]}
          />
        </Group>
      </div>
      <p className="adm-note">{tr("状态仅覆盖 Aeris 和本地数据库。备份时间由服务器上报，Aeris 不会自动备份。")}</p>
    </>
  )
}
