import { t as tr } from '../../locales/i18n.ts'
import { InterfaceTools, useLanguage } from '../../components/LanguageSwitch'
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChartNoAxesCombined,
  CheckCircle2,
  Gauge,
  KeyRound,
  LoaderCircle,
  LogOut,
  RefreshCw,
  ShieldCheck,
  ShieldUser,
  Ticket,
  Users,
  X,
} from 'lucide-react'
import { motionStyle } from '../../motion/motion'
import type { Theme } from '../../domain/model'
import { useNight } from '../../app/useNight'
import { glassMaterial } from '../../glass/appearance'
import { useReflections } from '../../glass/optics/surfaces'
import { usePopupOptics } from '../../glass/renderer/popupOptics'
import { useAdminOptics } from '../../glass/renderer/adminOptics'
import { popupExitMs, usePopupMotion } from '../../motion/usePopupMotion'
import { useDeparture } from '../../motion/transitions'
import { GlassSelect } from '../../components/GlassSelect'
import { Icon } from '../../components/Controls'
import { Hint } from '../../components/Hint'
import { PasswordEye } from '../../components/PasswordEye'
import { FactorInput, FactorPanel, type FactorStatus } from '../settings/FactorPanel'
import { dismissDialog, useDialog } from '../../components/dialog'
import { GlassDialog } from '../../components/GlassDialog'
import { preview } from '../../services/preview'
import { adminCall, useResource, type UserFilter, type Section, type Session } from './api'
import { parseRoute, navigation, routeHash } from './navigation'
import { ActionDialog, Pending, Tabs, type Action } from './Controls'
import { Overview } from './Overview'
import { Mailboxes, Users as UserDirectory } from './Directories'
import { Config, EventsPage, Registration, System } from './Pages'
import './admin.css'

const pages = {
  overview: Overview,
  users: UserDirectory,
  mailboxes: Mailboxes,
  registration: Registration,
  events: EventsPage,
  system: System,
  config: Config,
}
const glyphs = {
  overview: ChartNoAxesCombined,
  users: Users,
  registration: Ticket,
  events: ShieldCheck,
  system: Gauge,
}
function current() {
  return parseRoute(location.hash)
}
function go(section: Section, filter: UserFilter = 'all') {
  location.hash = routeHash(section, filter)
}
const material = glassMaterial({ transparency: 100, blur: 0 })
const style = {
  ...motionStyle,
  '--veil': material.veil,
  '--frost': material.blurPx + 'px',
  '--interaction-light': 0.5,
  '--wave-strength': 30,
} as CSSProperties
const sessions = typeof BroadcastChannel === 'function' ? new BroadcastChannel('aeris-admin') : null
const getExpired = () => tr("管理会话已结束，请重新登录。")

function SignIn({
  session,
  retry,
  enter,
  reason,
  tools,
}: {
  tools: React.ReactNode
  session?: Session
  retry: () => void
  enter: (session: Session) => void
  reason: string
}) {
  const [show, toggle] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [challenge, setChallenge] = useState('')
  const [code, setCode] = useState('')
  function step(next: string) {
    setChallenge(next)
    setCode('')
    toggle(false)
    setProblem('')
  }
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const body = challenge
      ? { challenge, code }
      : { key: String(new FormData(e.currentTarget).get('key') || '').trim() }
    setBusy(true)
    try {
      const next = await adminCall('login', body)
      if (next.challenge) step(next.challenge)
      else if (next.authenticated) enter(next)
      else throw Error(tr("未能确认站长身份，请重试。"))
    } catch (err) {
      const failure = err as Error & { code?: string }
      if (failure.code === 'CHALLENGE_EXPIRED') step('')
      setProblem(failure.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="adm-entry" data-adm-scroll="">
      {tools}
      <section className="adm-auth" data-adm-panel="">
        <div className="adm-mark" data-adm-lens="emblem">
          <img alt="" src="/aeris.svg" />
        </div>
        <h1 key={challenge ? 'factor' : 'login'}>{challenge ? tr("站长双重验证") : tr("Aeris 站点管理")}</h1>
        {session?.enabled ? (
          <form key={challenge ? 'proof' : 'key'} method="post" onSubmit={login} onChange={() => setProblem('')}>
            {challenge ? (
              <FactorInput admin autoFocus value={code} onChange={setCode} disabled={busy} />
            ) : (
              <div className="adm-search" data-adm-lens="field">
                <KeyRound size={17} />
                <input
                  aria-label={tr("管理密钥")}
                  placeholder={tr("管理密钥")}
                  name="key"
                  required
                  autoComplete="current-password"
                  spellCheck={false}
                  autoCapitalize="none"
                  type={show ? 'text' : 'password'}
                  readOnly={busy}
                  defaultValue={preview?.adminKey}
                />
                <PasswordEye label={tr("管理密钥")} visible={show} onToggle={() => toggle(!show)} disabled={busy} />
              </div>
            )}
            <button type="submit" data-adm-lens="action" disabled={busy} className="adm-primary">
              {busy ? (
                <>
                  <LoaderCircle className="login-busy" size={17} />
                  {tr("验证中")}
                </>
              ) : (
                <>
                  {challenge ? tr("验证并进入") : tr("进入后台")}
                  <ArrowRight size={17} />
                </>
              )}
            </button>
            {problem || (!challenge && reason) ? (
              <p role="alert">{problem || reason}</p>
            ) : challenge ? (
              <p>{tr("请在 3 分钟内完成验证")}</p>
            ) : (
              <p>{preview ? tr("本地模拟 · 已填入临时管理密钥") : tr("请使用部署时设置的独立管理密钥")}</p>
            )}
          </form>
        ) : session ? (
          <p>{tr("管理后台尚未启用，请联系站点部署者。")}</p>
        ) : reason ? (
          <>
            <p role="alert">{reason}</p>
            <button className="adm-primary" data-adm-lens="action" onClick={retry}>
              {tr("重试")}
            </button>
          </>
        ) : (
          <LoaderCircle size={22} className="login-busy" />
        )}
        {challenge ? (
          <button type="button" className="adm-back" onClick={() => step('')} disabled={busy}>
            <ArrowLeft size={15} />
            {tr("返回管理密钥")}
          </button>
        ) : (
          <a href="/">
            <ArrowLeft size={15} />
            {tr("返回邮箱")}
          </a>
        )}
      </section>
    </div>
  )
}

function AdminSecurity({ close, refresh }: { close: () => void; refresh: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [protect, setProtect] = useState(false)
  const [status, setStatus] = useState<FactorStatus>()
  const [problem, setProblem] = useState('')
  const [attempt, retry] = useState(0)
  useDialog(ref)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setProblem('')
    adminCall('factor-status', {}, signal)
      .then((value) => {
        if (!signal.aborted) setStatus(value)
      })
      .catch((error) => {
        if (!signal.aborted) setProblem(error.message)
      })
    return () => controller.abort()
  }, [attempt])
  function dismiss() {
    dismissDialog(ref.current, close)
  }
  return (
    <GlassDialog
      ref={ref}
      aria-label={tr("站长双重验证")}
      className="adm-security"
      locked={busy || protect} onRequestClose={dismiss}
    >
      <header className="aeris-panel-head">
        <div>
          <h2>{tr("站长双重验证")}</h2>
        </div>
        {!protect && <Icon icon={X} label={tr("关闭")} onClick={dismiss} disabled={busy} />}
      </header>
      {status ? (
        <FactorPanel
          admin
          status={status}
          run={(op, data) => adminCall(`factor-${op}`, data)}
          onChange={(next) => {
            setStatus(next)
            refresh()
          }}
          onBusy={setBusy}
          onProtect={setProtect}
          onClose={dismiss}
        />
      ) : (
        <Pending state={{ problem }} retry={() => retry((v) => v + 1)} />
      )}
    </GlassDialog>
  )
}

function Workspace({ leave, tools }: { leave: () => void; tools: React.ReactNode }) {
  const [{ section, filter }, setRoute] = useState(current)
  const [revision, update] = useState(0)
  const [action, ask] = useState<Action>()
  const [notice, notify] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [security, setSecurity] = useState(false)
  const toastRef = useRef<HTMLDivElement>(null)
  const toast = useDeparture(notice, 'admin', popupExitMs)
  usePopupMotion(toastRef, !!notice, 'notice')
  const config = useResource('config', revision)
  const { title, group, links, mailboxes } = navigation(section, config.data)
  const Page = pages[section]
  function selectGroup(value: typeof group) {
    if (value !== group) go(value)
  }
  useEffect(() => {
    const navigate = () => setRoute(current())
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => notify(undefined), 1850)
    return () => clearTimeout(timer)
  }, [notice])
  function refresh() {
    update((v) => v + 1)
  }
  function done(message: string) {
    refresh()
    if (message) notify(message)
  }
  async function logout() {
    if (busy) return
    setBusy(true)
    try {
      await adminCall('logout')
      sessions?.postMessage('logout')
      leave()
    } catch {
      notify(tr("退出未确认，请重试"))
      setBusy(false)
    }
  }
  return (
    <>
      <div className="adm-work">
        <aside data-adm-panel="">
          <a href="/" className="adm-brand" aria-label={tr("返回 Aeris 邮箱")} data-tip={tr("返回邮箱")}>
            <img src="/aeris.svg" alt="" />
            <strong>Aeris</strong>
          </a>
          <nav data-adm-flow="vertical" aria-label={tr("管理导航")}>
            {links.map(({ value, label }) => {
              const Glyph = glyphs[value]
              return (
                <button key={value} aria-pressed={value === group} onClick={() => selectGroup(value)}>
                  <Glyph size={18} />
                  {label}
                </button>
              )
            })}
          </nav>
          <footer data-adm-flow="horizontal">
            <Icon label={tr("站长双重验证")} icon={ShieldUser} aria-haspopup="dialog"
              onClick={() => setSecurity(true)} disabled={busy} />
            {tools}
            <Icon className="sign-out" label={tr("退出管理后台")} icon={LogOut} onClick={logout} disabled={busy} />
          </footer>
        </aside>
        <section className="adm-sheet" data-adm-panel="" aria-label={title}>
          <header className="adm-header">
            <h1 key={group}>{title}</h1>
            <div className="adm-mobile adm-tools">
              <GlassSelect label={tr("管理导航")} options={links} value={group} onChange={selectGroup} />
            </div>
            {group === 'users' && mailboxes && (
              <Tabs
                label={tr("管理对象")}
                value={section === 'mailboxes' ? 'mailboxes' : 'users'}
                options={{ users: tr("本站用户"), mailboxes: tr("域名邮箱") }}
                set={(v) => go(v)}
              />
            )}
            {group === 'system' && (
              <Tabs
                label={tr("系统与配置")}
                value={section === 'config' ? 'config' : 'system'}
                options={{ system: tr("运行状态"), config: tr("登录配置") }}
                set={(v) => go(v)}
              />
            )}
            <div id="adm-health" />
            {preview && <small>{tr("本地模拟")}</small>}
            <Icon
              data-adm-lens=""
              icon={RefreshCw}
              label={tr("刷新数据")}
              className={revision ? 'adm-refresh' : ''}
              key={revision}
              onClick={refresh}
            />
          </header>
          <div className="adm-content" data-adm-scroll="" key={section}>
            <Page {...{ revision, go, ask, refresh, filter, config }} />
          </div>
        </section>
      </div>
      {toast && (
        <div ref={toastRef} className="notice liquid-surface" data-leaving={!notice} role="status" inert={!notice}>
          <CheckCircle2 size={16} />
          <span>{toast}</span>
        </div>
      )}
      {action && <ActionDialog action={action} close={() => ask(undefined)} done={done} />}
      {security && <AdminSecurity close={() => setSecurity(false)} refresh={refresh} />}
    </>
  )
}

const adminThemeKey = 'aeris-admin-theme'
function initialTheme(): Theme {
  try {
    const saved = sessionStorage.getItem(adminThemeKey)
    if (saved === 'dark' || saved === 'light') return saved
  } catch { /* Storage is optional. */ }
  return 'system'
}

export function Admin() {
  useLanguage()
  const root = useRef<HTMLElement>(null)
  const [mode, setMode] = useState(initialTheme)
  const night = useNight(mode)
  const [session, setSession] = useState<Session>()
  const [reason, setReason] = useState('')
  const [attempt, retry] = useState(0)
  useReflections(root)
  const { opaque } = usePopupOptics(root)
  useAdminOptics(root, night, opaque)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setReason('')
    adminCall('session', {}, signal)
      .then((value) => {
        if (!signal.aborted) setSession(value)
      })
      .catch((e) => {
        if (!signal.aborted) setReason(e.message)
      })
    return () => controller.abort()
  }, [attempt])
  // Session probes do not extend the server's idle timeout. Re-check after
  // sleep and on tab return, including the case where another tab signed out.
  useEffect(() => {
    if (!session?.authenticated) return
    const controller = new AbortController()
    const { signal } = controller
    let timer = 0
    function lock() {
      setSession({ enabled: true, authenticated: false })
      setReason(getExpired())
    }
    function schedule() {
      clearTimeout(timer)
      timer = window.setTimeout(check, 60_000)
    }
    async function check() {
      try {
        const next = await adminCall('session', {}, signal)
        if (signal.aborted) return
        if (!next.authenticated) lock()
        else schedule()
      } catch {
        if (!signal.aborted) lock()
      }
    }
    schedule()
    document.addEventListener(
      'visibilitychange',
      () => {
        if (!document.hidden) void check()
      },
      { signal },
    )
    window.addEventListener('admin-expired', lock, { signal })
    sessions?.addEventListener('message', lock, { signal })
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [session])
  function toggleTheme(next: Theme) {
    setMode(next)
    try { sessionStorage.setItem(adminThemeKey, next) } catch { /* Keep the in-memory choice. */ }
  }
  const tools = <InterfaceTools compact={!!session?.authenticated} night={night} onTheme={toggleTheme} />
  return (
    <main
      className="mail adm"
      ref={root}
      data-night={night}
      data-background="dusk"
      data-finish="liquid"
      data-layers="on"
      style={style}
      aria-label={tr("Aeris 站点管理")}
    >
      <canvas className="adm-canvas" aria-hidden />
      {session?.authenticated ? (
        <Workspace
          tools={tools}
          leave={() => {
            setReason('')
            setSession({ enabled: true, authenticated: false })
          }}
        />
      ) : (
        <SignIn session={session} retry={() => retry((v) => v + 1)} enter={setSession} reason={reason} tools={tools} />
      )}
      <Hint />
    </main>
  )
}
