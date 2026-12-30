import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Check, Copy, Database, Globe, KeyRound, Laptop, Mail, Server } from 'lucide-react'
import { LoginFrame, ProviderIcon } from '../auth/Login'
import { StepAction, StepFeedback, StepHeader } from '../auth/LoginStep'
import { Choice } from '../../components/Choice'
import { PasswordEye } from '../../components/PasswordEye'
import { GlassSelect } from '../../components/GlassSelect'
import { useLoginMotion } from '../../motion/loginMotion'
import { useDisclosure } from '../../motion/transitions'
import { t } from '../../locales/i18n'
import { useLanguage } from '../../components/LanguageSwitch'
import './setup.css'

type Session = { path: string; adminKey: string; session: string; presets: Record<string, unknown> }
const initial = {
  hosted: false, origin: '', data: 'accounts', admin: true, saved: false,
  domain: false, google: false, microsoft: false, imap: true,
  name: '', imapHost: '', smtpHost: '', port: 587, mailcow: false,
  cowOrigin: '', apiKey: '', recoveryKey: '', invite: '', adminKey: '', quota: '1024',
  allowCustom: true, presets: true, googleId: '', googleSecret: '', microsoftId: '', microsoftSecret: '',
}
type Form = typeof initial
type Page = 'unlock' | 'site' | 'access' | 'domain' | 'mailcow' | 'imap' | 'google' | 'microsoft' | 'admin' | 'review' | 'done'
type SecretField = 'apiKey' | 'adminKey' | 'recoveryKey' | 'invite' | 'googleSecret' | 'microsoftSecret'
const methods = ['domain', 'google', 'microsoft', 'imap'] as const
const destination: Record<string, Page> = {
  SITE: 'site', DOMAIN: 'domain', GOOGLE: 'google', MICROSOFT: 'microsoft', MAILCOW: 'mailcow', INVITE: 'mailcow',
  EXTERNAL: 'imap', CONFIG: 'access',
}

function payload(form: Form, session: Session) {
  const { google, microsoft, imap, domain, admin, data, mailcow, allowCustom, apiKey, recoveryKey, adminKey } = form
  const name = form.name.trim().toLowerCase()
  const host = 'mail.' + name
  const presets = form.presets ? Object.fromEntries(Object.entries(session.presets)
    .filter(([address]) => !domain || address !== name)) : {}
  return {
    admin, data, origin: form.hosted ? form.origin.trim().replace(/\/$/, '') : '',
    config: {
      login: { domain, google, microsoft, imap },
      ...(domain && { domain: {
        name, imap: { host: form.imapHost.trim() || host, port: 993 },
        smtp: { host: form.smtpHost.trim() || host, port: form.port },
        registration: mailcow ? 'mailcow' : 'closed', passwordRecovery: mailcow ? 'mailcow' : 'disabled',
        ...(mailcow && { mailcow: { apiKey, recoveryKey, ...(admin && { adminKey }), inviteCode: form.invite,
          origin: form.cowOrigin.trim() || 'https://' + host, quotaMiB: Number(form.quota) } }),
      } }),
      ...(imap && { external: { allowCustom, presets } }),
      oauth: {
        ...(google && { google: { clientId: form.googleId.trim(), clientSecret: form.googleSecret } }),
        ...(microsoft && { microsoft: { clientId: form.microsoftId.trim(), clientSecret: form.microsoftSecret } }),
      },
    },
  }
}

async function request<T>(op: 'unlock' | 'check' | 'install', token: string, data: object): Promise<T> {
  const response = await fetch('/api/setup/' + op, {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Aeris-Setup': token }, body: JSON.stringify(data),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.code)
  return result
}

function Secret({ title, value, onChange, required, readOnly, track }: {
  title: string; value: string; onChange?: (value: string) => void; required?: boolean; readOnly?: boolean; track?: string
}) {
  const [visible, show] = useState(false)
  const id = useId()
  return <div><label htmlFor={id}>{title}</label><span className="connect-password setup-secret">
    <input id={id} data-track={track} type={visible ? 'text' : 'password'} value={value} onChange={e => onChange?.(e.target.value)}
      required={required} autoComplete="new-password" maxLength={1024} spellCheck={false} readOnly={readOnly} aria-label={title} />
    <PasswordEye label={title} visible={visible} tip onToggle={() => show(!visible)} />
  </span></div>
}

function Toggle({ label, detail, image, checked, change }: {
  label: string; detail?: string; image?: ReactNode; checked: boolean; change: (checked: boolean) => void
}) {
  return <button className="setup-switch pref-weather" type="button" role="switch" aria-label={label}
    aria-checked={checked} onClick={() => change(!checked)}>
    {image}<span>{label}{detail && <small>{detail}</small>}</span><span className="pref-toggle" aria-hidden />
  </button>
}

function Disclosure({ active, children }: { active: boolean; children: ReactNode }) {
  const ref = useDisclosure(active)
  return <div ref={ref} className="setup-open" inert={!active}><div>{children}</div></div>
}

function CopyText({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => setStatus(''), 2200)
    return () => clearTimeout(timer)
  }, [status])
  return <button type="button" className="setup-copy liquid-control" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setStatus('ok') }
    catch { setStatus('failed') }
  }}>
    {status === 'ok' ? <Check /> : <Copy />}<span aria-live="polite">{status === 'ok' ? t('已复制') :
      status === 'failed' ? t('请手动复制') : label}</span>
  </button>
}

function setupError(code: string) {
  const messages: Record<string, string> = {
    TOKEN: t('安装码不正确，请核对终端中的一次性安装码。'),
    ORIGIN: t('请使用终端显示的本机地址打开向导。'),
    EXPIRED: t('安装码或会话已过期，请重新运行 npm run setup。'),
    SITE: t('请检查 HTTPS 站点地址和数据目录名称。'),
    ACCESS: t('请至少选择一种登录方式。'),
    DOMAIN: t('请检查邮箱域名、IMAP 和 SMTP 主机名。'),
    GOOGLE: t('请检查 Google 客户端 ID 和密钥。'),
    MICROSOFT: t('请检查 Microsoft 应用程序 ID 和密钥。'),
    INVITE: t('请为自助注册设置邀请码。'),
    MAILCOW: t('请核对 mailcow 地址、密钥、邀请码和配额。'),
    EXTERNAL: t('请至少启用预设或自定义邮件服务器。'),
    SAVED: t('请妥善保存站长密钥，再确认继续。'),
    CONFIG: t('登录配置未通过检查，请核对所选方式。'),
    EXISTS: t('安装目录已存在，请检查配置文件和数据库。向导不会覆盖已有数据。'),
    WRITE: t('无法创建私有目录或账户库，请检查磁盘空间和权限。'),
    UNKNOWN: t('未收到安装回执。请先在终端运行 npm run config:check 核对结果。'),
  }
  return messages[code] ?? t('无法连接向导，请确认终端中的安装进程仍在运行。')
}

export function Setup({ rain }: { rain: ReactNode }) {
  useLanguage()
  const center = useRef<HTMLElement>(null)
  const changeStep = useLoginMotion(center)
  const [page, setPage] = useState<Page>('unlock')
  const [form, setForm] = useState(initial)
  const [code, setCode] = useState('')
  const [session, setSession] = useState<Session>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pages: Page[] = ['site', 'access']
  if (form.domain) pages.push('domain')
  if (form.domain && form.mailcow) pages.push('mailcow')
  for (const id of ['imap', 'google', 'microsoft'] as const) if (form[id]) pages.push(id)
  pages.push('admin', 'review')
  const index = pages.indexOf(page)
  const update = (patch: Partial<Form>) => { setForm(old => ({ ...old, ...patch })); setError('') }
  const back = () => {
    if (index > 0 && !busy) changeStep('return', () => { setPage(pages[index - 1]); setError('') })
  }
  // Installation stops the loopback server. Keep both the translations and
  // their typefaces available for language changes on the completion screen.
  useEffect(() => {
    if (page === 'review') void Promise.allSettled([
      import('../../locales/english.ts'), import('../../locales/zh-TW.ts'),
      document.fonts.load('14px "Aeris UI SC"', '简'),
      document.fonts.load('14px "Aeris UI TC"', '繁'),
    ])
  }, [page])
  const title = {
    unlock: t('安装 Aeris'), site: t('站点与存储'), access: t('登录方式'), imap: t('其他邮箱'),
    domain: t('自有域名邮箱'), mailcow: t('自助注册'), google: 'Google OAuth', microsoft: 'Microsoft OAuth',
    admin: t('站长后台'), review: t('确认安装'), done: t('安装完成'),
  }[page]
  const methodsLabel = { domain: t('自有域名邮箱'), google: 'Google', microsoft: 'Microsoft', imap: t('其他邮箱') }
  const mailhost = 'mail.' + (form.name.trim() || 'example.com')
  const origin = form.hosted ? form.origin.trim().replace(/\/$/, '') : ''
  const provider = page === 'google' ? 'google' : 'microsoft'
  const callback = (origin || (provider === 'google' ? 'http://127.0.0.1:5173' : 'http://localhost:5173')) +
    '/api/mail/oauth/' + provider + '/callback'
  const secret = (field: SecretField, title: string, required = true, track?: string) =>
    <Secret title={title} required={required} value={form[field]} onChange={value => update({ [field]: value })} track={track} />

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || page === 'done') return
    setError('')
    if (page === 'unlock' && !/^[a-f0-9]{32}$/.test(code.trim())) return setError('TOKEN')
    if (page === 'access' && !methods.some(id => form[id])) return setError('ACCESS')
    if (page === 'imap' && !form.allowCustom && !form.presets) return setError('EXTERNAL')
    if (page === 'admin' && form.admin && !form.saved) return setError('SAVED')
    if (page === 'site' && form.hosted && (!origin.startsWith('https://') || !URL.canParse(origin) ||
      new URL(origin).origin !== origin)) return setError('SITE')
    if (page !== 'unlock' && page !== 'review' && page !== 'admin') {
      return changeStep('expand', () => setPage(pages[index + 1]))
    }
    setBusy(true)
    try {
      if (page === 'unlock') {
        const auth = await request<Session>('unlock', code.trim(), {})
        if (!auth.session || !auth.adminKey) throw Error()
        setCode('')
        setSession(auth)
        // Consuming the code is irreversible. Escape must not cancel this transition.
        changeStep('return', () => setPage('site'))
      } else if (page === 'admin') {
        const result = await request<{ valid: boolean }>('check', session!.session, payload(form, session!))
        if (!result.valid) throw Error()
        changeStep('expand', () => setPage('review'))
      } else {
        const result = await request<{ installed: boolean }>('install', session!.session, payload(form, session!))
        if (!result.installed) throw Error()
        changeStep('return', () => { setSession(undefined); setForm(initial); setPage('done') })
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : ''
      const field = destination[reason]
      if (field && pages.includes(field)) {
        changeStep('return', () => { setPage(field); setError(reason) })
      } else setError(page === 'review' && !(err instanceof Error && /^[A-Z]+$/.test(reason)) ? 'UNKNOWN' : reason || 'NETWORK')
    } finally { setBusy(false) }
  }
  return <LoginFrame title={t('安装 Aeris')} rain={rain}>
    <section ref={center} className="login-center setup-card" data-page={page} onKeyDown={e => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) back()
    }}>
      <div className="login-emblem" aria-hidden><img src="/aeris.svg" width={60} height={60} alt="" /></div>
      <div className="login-content">
        <form className="login-detail" key={page} onSubmit={submit} autoComplete="off" method="post" aria-label={title}>
          {index > 0 ? <StepHeader title={title} back={back} busy={busy} previous />
            : <header className="flow-heading"><h2 tabIndex={-1}>{title}</h2></header>}
          {index >= 0 && <div className="setup-progress" role="progressbar" aria-label={t('安装进度')}
            aria-valuemin={1} aria-valuemax={pages.length} aria-valuenow={index + 1}>
            <i style={{ width: (index + 1) / pages.length * 100 + '%' }} />
          </div>}
          <fieldset className="setup-content" disabled={busy}>
            {page === 'unlock' && <div className="connect-body">
              <p>{t('使用运行安装命令时生成的一次性安装码，在本机配置新站点。')}</p>
              <Secret title={t('一次性安装码')} value={code} required track="first" onChange={value => { setCode(value); setError('') }} />
            </div>}
            {page === 'site' && <>
              <Choice navigation label={t('部署方式')} choices={[
                ['local', t('本机使用'), <Laptop />], ['hosted', t('HTTPS 托管'), <Globe />],
              ]} value={form.hosted ? 'hosted' : 'local'} onSelect={mode => update({ hosted: mode === 'hosted' })} />
              <Disclosure active={form.hosted}><div className="connect-body">
                <label>{t('站点地址')}<input type="url" dir="ltr" placeholder="https://mail.example.com"
                  disabled={!form.hosted} required={form.hosted} data-track="first" value={form.origin}
                  onChange={e => update({ origin: e.target.value })} /></label>
                <p>{t('托管模式需要独立的 HTTPS 域名和反向代理。')}</p>
              </div></Disclosure>
              <div className="connect-body setup-block">
                <label>{t('SQLite 数据目录')}<input data-track="second" value={form.data} dir="ltr" required
                  pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,62}" maxLength={63} onChange={e => update({ data: e.target.value })} /></label>
                <p><bdi>{session?.path}/{form.data}</bdi></p>
                <p>{t('自动创建加密账户库并生成独立主密钥。请备份整个安装目录。')}</p>
              </div>
            </>}
            {page === 'access' && <>
              <p>{t('可同时开启多种登录方式。')}</p>
              <Toggle label={methodsLabel.domain} detail={t('通过 IMAP 和 SMTP 收发，可接入 mailcow')}
                image={<Globe />} checked={form.domain} change={domain => update({ domain })} />
              <Toggle label={methodsLabel.google} detail="Gmail · OAuth" image={<ProviderIcon provider="google" />}
                checked={form.google} change={google => update({ google })} />
              <Toggle label={methodsLabel.microsoft} detail="Outlook · OAuth" image={<ProviderIcon provider="microsoft" />}
                checked={form.microsoft} change={microsoft => update({ microsoft })} />
              <Toggle label={methodsLabel.imap} detail={t('允许绑定已有的外部邮箱')} image={<Mail />}
                checked={form.imap} change={imap => update({ imap })} />
            </>}
            {page === 'domain' && <>
              <div className="connect-body">
                <label>{t('邮箱域名')}<input data-track="first" value={form.name} required dir="ltr"
                  placeholder="example.com" onChange={e => update({ name: e.target.value })} /></label>
                <label>IMAP · 993 TLS<input data-track="second" placeholder={mailhost} value={form.imapHost}
                  dir="ltr" onChange={e => update({ imapHost: e.target.value })} /></label>
                <div className="setup-smtp">
                  <label>SMTP<input value={form.smtpHost} placeholder={mailhost} dir="ltr"
                    onChange={e => update({ smtpHost: e.target.value })} /></label>
                  <div>{t('端口')}<GlassSelect label={t('SMTP 端口')} value={form.port}
                    options={[{ value: 465, label: '465 · TLS' }, { value: 587, label: '587 · STARTTLS' }]}
                    onChange={port => update({ port })} /></div>
                </div>
              </div>
              <Toggle label={t('使用 mailcow 自助注册')} checked={form.mailcow} change={mailcow => update({ mailcow })} />
            </>}
            {page === 'mailcow' && <div className="connect-body">
              <label>{t('mailcow 地址')}<input data-track="first" type="url" value={form.cowOrigin} dir="ltr"
                placeholder={'https://' + mailhost} onChange={e => update({ cowOrigin: e.target.value })} /></label>
              {secret('apiKey', t('开户 API 密钥'), true, 'second')}
              {secret('invite', t('初始邀请码'))}
              {secret('recoveryKey', t('找回密码密钥（选填）'), false)}
              {form.admin && secret('adminKey', t('管理 API 密钥（选填）'), false)}
              <label>{t('每个邮箱的配额（MiB）')}<input type="number" min="1" required value={form.quota}
                onChange={e => update({ quota: e.target.value })} /></label>
              <p>{t('初始注册需要邀请码。安装后可在站长后台改为人工审核。')}</p>
            </div>}
            {page === 'imap' && <>
              <Toggle image={<Server />} label={t('常用邮箱预设')} detail="QQ · 163 · iCloud · Yahoo · Gmail"
                checked={form.presets} change={presets => update({ presets })} />
              <Toggle image={<Globe />} label={t('允许自定义服务器')} detail={t('用户可自行填写 IMAP 和 SMTP 地址')}
                checked={form.allowCustom} change={allowCustom => update({ allowCustom })} />
            </>}
            {(page === 'google' || page === 'microsoft') && <div className="connect-body">
              <label>{provider === 'google' ? t('客户端 ID') : t('应用程序 ID')}
                <input data-track="first" required value={form[provider === 'google' ? 'googleId' : 'microsoftId']}
                  onChange={e => update({ [provider + 'Id']: e.target.value })} /></label>
              {secret(provider === 'google' ? 'googleSecret' : 'microsoftSecret', t('客户端密钥'),
                provider === 'google' || form.hosted, 'second')}
              <p>{t('在服务商控制台登记以下回调地址。')}<br /><bdi>{callback}</bdi></p>
              <CopyText label={t('复制回调地址')} value={callback} />
            </div>}
            {page === 'admin' && <>
              <Toggle image={<KeyRound />} label={t('启用站长后台')} detail="/admin" checked={form.admin}
                change={admin => update({ admin })} />
              <Disclosure active={form.admin}><div className="connect-body">
                <Secret title={t('站长密钥')} value={session!.adminKey} track="first" readOnly />
                <CopyText label={t('复制站长密钥')} value={session!.adminKey} />
                <p>{t('请将密钥保存在密码管理器。安装结束后，页面将不再显示密钥。')}</p>
                <Toggle label={t('我已保存站长密钥')} checked={form.saved} change={saved => update({ saved })} />
              </div></Disclosure>
            </>}
            {page === 'review' && <>
              <dl className="setup-review">
                <div><dt><Globe />{t('站点')}</dt><dd>{origin || t('本机使用')}</dd></div>
                <div><dt><Database />SQLite</dt><dd><bdi>{session!.path}/{form.data}</bdi></dd></div>
                <div><dt><Mail />{t('登录方式')}</dt><dd>{methods.filter(id => form[id]).map(id => methodsLabel[id]).join(' · ')}</dd></div>
                {form.domain && <div><dt><Server />{t('邮箱域名')}</dt><dd>@{form.name}</dd></div>}
                <div><dt><KeyRound />{t('站长后台')}</dt><dd>{form.admin ? '/admin' : t('未启用')}</dd></div>
              </dl>
              <p>{t('配置格式已通过检查。尚未连接邮件服务或验证第三方授权。')}</p>
            </>}
            {page === 'done' && <div className="connect-body">
              <p role="status">{t('站点配置和 SQLite 账户库已创建。请在原终端启动 Aeris。')}</p>
              <code>npm start</code>
              <CopyText label={t('复制启动命令')} value="npm start" />
              <p>{t('若使用了 AERIS_INSTALL_DIR，启动时请保留相同设置。')}</p>
            </div>}
          </fieldset>
          <StepFeedback inline message={error ? setupError(error) : ''} />
          {page !== 'done' && <StepAction busy={busy}>
            {page === 'review' ? t('确认安装') : page === 'unlock' ? t('开始安装') : t('下一步')}
          </StepAction>}
        </form>
      </div>
    </section>
  </LoginFrame>
}
