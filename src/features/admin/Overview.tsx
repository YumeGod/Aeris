import { t as tr, language, serverText } from '../../locales/i18n.ts'
import { createPortal } from 'react-dom'
import { useId, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  ChevronRight,
  Laptop,
  LogIn,
  ShieldAlert,
  ShieldCheck,
  Users,
  UserRoundCheck,
} from 'lucide-react'
import {
  clock,
  dateTime,
  sources,
  today,
  useResource,
  type Day,
  type Entry,
  type Source,
  type Summary,
  type UserFilter,
} from './api'
import { Empty, Pending, Tabs, type PageProps } from './Controls'

export function Events({ items, compact = false }: { items: Entry[]; compact?: boolean }) {
  if (!items.length) return <Empty>{tr("还没有相关记录")}</Empty>
  return (
    <ul className="adm-events">
      {items.map((event) => {
        const Glyph = event.failed ? ShieldAlert : event.kind === 'admin' ? ShieldCheck : LogIn
        return (
          <li key={event.id} data-warning={event.failed}>
            <Glyph size={17} aria-hidden />
            <div>
              <span>{serverText(event.action)}</span>
              {!compact && event.target && <small>{tr("关联编号")} {event.target}</small>}
            </div>
            <time dateTime={new Date(event.at).toISOString()} title={dateTime(event.at)}>
              {compact && today(event.at) ? clock(event.at) : new Date(event.at).toLocaleString(language(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}
            </time>
          </li>
        )
      })}
    </ul>
  )
}

// Horizontal handles keep the curve inside the actual interval of each pair.
function curve(points: number[]) {
  return points.reduce(
    (path, y, i) =>
      i
        ? path +
          ' C' +
          (i * 100 - 55) +
          ' ' +
          points[i - 1] +
          ' ' +
          (i * 100 - 45) +
          ' ' +
          y +
          ' ' +
          i * 100 +
          ' ' +
          y
        : 'M0 ' + y,
    '',
  )
}
function Logins({ days }: { days: Day[] }) {
  const gradient = useId()
  const [hover, setHover] = useState<number>()
  const current = hover === undefined ? undefined : days[hover]
  const counts =
    current ??
    days.reduce(
      (sum, d) => ({
        logins: sum.logins + d.logins,
        failures: sum.failures + d.failures,
      }),
      { logins: 0, failures: 0 },
    )
  const max = Math.max(4, ...days.map((d) => Math.max(d.logins, d.failures)))
  const step = Math.ceil(max / 4)
  const position = (n: number) => 100 - (n * 25) / step
  const good = days.map((d) => position(d.logins))
  const bad = days.map((d) => position(d.failures))
  return (
    <section className="adm-chart">
      <div className="adm-key" aria-live="polite">
        <span>
          {tr("成功")} <b>{counts.logins}</b>
        </span>
        <span>
          {tr("失败")} <b>{counts.failures}</b>
        </span>
        <small>{current ? current.day.slice(5).replace('-', '/') : tr("近 7 天合计")} · UTC</small>
      </div>
      <div className="adm-plot" onPointerLeave={() => setHover(undefined)}>
        <svg viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".32" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
            </linearGradient>
          </defs>
          {[0, 25, 50, 75, 100].map((y) => (
            <path className="adm-gridline" key={y} d={'M0 ' + y + 'H600'} />
          ))}
          <path d={curve(good) + ' V100 H0Z'} fill={'url(#' + gradient + ')'} />
          <path className="adm-curve" d={curve(good)} />
          <path className="adm-curve adm-errorline" d={curve(bad)} />
        </svg>
        {[0, 1, 2, 3, 4].map((i) => (
          <span className="adm-axis" key={i} style={{ bottom: i * 25 + '%' }}>
            {i * step}
          </span>
        ))}
        {days.map((day, i) => (
          <button
            key={day.day}
            style={{ left: (i / 6) * 100 + '%' }}
            aria-label={day.day + tr("，登录成功") + " " + day.logins + " " + tr("次，失败") + " " + day.failures + " " + tr("次")}
            data-selected={i === hover}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(undefined)}
            onPointerEnter={() => setHover(i)}
            onClick={() => setHover(i)}
          >
            <i style={{ top: good[i] + '%' }} />
            <small>{day.day.slice(5).replace('-', '/')}</small>
          </button>
        ))}
      </div>
    </section>
  )
}

const providers = Object.keys(sources) as Source[]
function Distribution({ data }: { data: Summary }) {
  return (
    <ul className="adm-distribution">
      {providers.map((key) => {
        const count = data.providers[key] || 0
        const pct = (100 * count) / Math.max(1, data.users)
        return (
          <li key={key}>
            <span>{sources[key]}</span>
            <div>
              <i style={{ width: pct + '%', background: 'var(--adm-' + key + ')' }} />
            </div>
            <strong>{count.toLocaleString()} {tr("人")}</strong>
          </li>
        )
      })}
    </ul>
  )
}

const charts = { get logins() { return tr("登录趋势") }, get providers() { return tr("用户来源") } }
export function Overview({ revision, go, refresh }: PageProps) {
  const [chart, show] = useState<keyof typeof charts>('logins')
  const state = useResource('overview', revision)
  const d = state.data
  if (!d) return <Pending state={state} retry={refresh} />
  const users = (filter: UserFilter) => () => go('users', filter)
  const stats = [
    { label: tr("用户总数"), value: d.users, icon: Users, open: users('all') },
    { label: tr("当前在线"), value: d.online, icon: Laptop, open: users('online') },
    { label: tr("近 7 天活跃"), value: d.active, icon: UserRoundCheck, open: users('recent') },
  ]
  return (
    <div className="adm-overview" aria-busy={state.loading}>
      {createPortal(
        <button className="adm-health" onClick={() => go('system')}>
          <i data-warning={!d.healthy} />
          {d.healthy ? tr("服务正常") : tr("服务异常")}
        </button>,
        document.getElementById('adm-health')!,
      )}
      {!!d.pending && (
        <button className="adm-alert" onClick={() => go('registration')}>
          <Activity size={16} />
          {d.pending} {tr("份注册申请待审核")}
          <ChevronRight size={16} />
        </button>
      )}
      <div className="adm-stats">
        {stats.map(({ label, value, icon: Glyph, open }) => (
          <button className="adm-stat" key={label} onClick={open}>
            <span>
              <Glyph size={17} />
              {label}
            </span>
            <strong>{value.toLocaleString()}</strong>
            <ArrowUpRight className="adm-hint-arrow" size={16} />
          </button>
        ))}
      </div>
      <section className="adm-figures">
        <Tabs label={tr("概览图表")} value={chart} set={show} options={charts} />
        {chart === 'logins' ? <Logins days={d.days} /> : <Distribution data={d} />}
      </section>
      <section className="adm-recent">
        <div className="adm-heading">
          <h2>{tr("最近动态")}</h2>
          <button onClick={() => go('events')}>
            {tr("查看全部")}
            <ChevronRight size={15} />
          </button>
        </div>
        <Events items={d.events.slice(0, 3)} compact />
      </section>
    </div>
  )
}
