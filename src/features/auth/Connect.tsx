import { t as tr } from '../../locales/i18n.ts'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { LoaderCircle, LockKeyhole, X } from 'lucide-react'
import { PasswordEye } from '../../components/PasswordEye'
import { runtime, FactorRequired } from '../../services/persistence'
import { preview } from '../../services/preview'
import { Icon } from '../../components/Controls'
import { FactorChallenge } from './FactorChallenge'
import { GlassSelect } from '../../components/GlassSelect'
import { useDialog } from '../../components/dialog'
import { GlassDialog } from '../../components/GlassDialog'
import { StepHeader, StepAction, StepFeedback } from './LoginStep'
import type { ChangeStep } from '../../motion/loginMotion'
import type { ConnectionConfig, Mailbox } from '../../domain/model'
import { emailAddress } from '../../domain/recipients'
import '../settings/settings.css'
import './connect.css'

interface ConnectProps {
  changeStep?: ChangeStep
  account?: Mailbox
  repairEmail?: string
  onVerified: (box:Mailbox)=>void | Promise<void>
  onConnect: (config: ConnectionConfig, password: string) => Promise<void>
  onClose: () => void
}

type Servers = Pick<ConnectionConfig, 'imapHost' | 'smtpHost' | 'smtpPort'>
type Field = 'email' | 'password' | 'imapHost' | 'smtpHost'
type Problem = { field?: Field; message: string }
const smtpPorts = [{ value: 465, label: '465 · TLS' }, { value: 587, label: '587 · STARTTLS' }] as const

// This only catches invalid names and reserved suffixes. The mail service
// resolves and checks the actual destination before establishing a connection.
function publicHost(host: string) {
  return (
    host.length <= 253 &&
    /\.(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(host) &&
    !/\.(?:local|localhost|internal|localdomain|lan|home|intranet|arpa|invalid|example|test|onion)$/.test(
      host,
    ) &&
    host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  )
}

function domainOf(email: string) {
  return email.trim().split('@')[1]?.toLowerCase() ?? ''
}

export function Connect({ account, repairEmail, onConnect, onVerified, onClose, changeStep }: ConnectProps) {
  const form = useRef<HTMLFormElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const secret = useRef<HTMLInputElement>(null)
  const saved = account?.remote
  const [email, setEmail] = useState(saved?.email ?? repairEmail ?? preview?.external ?? '')
  const editing = !!saved || !!repairEmail
  const [step, setStep] = useState(1)
  const loginSecret = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLInputElement>(null)
  const allowCustom = runtime.login?.allowCustom === true
  const [name, setName] = useState(saved?.name ?? '')
  const [manual, setManual] = useState<Servers>()
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem>()
  const [factor, setFactor] = useState<FactorRequired>()
  const domain = domainOf(email)
  const known = runtime.login?.presets[domain]
  const servers = manual ?? saved ?? known ?? { imapHost: '', smtpHost: '', smtpPort: 465 }
  const title = step === 2 ? editing ? tr("确认修改") : tr("设置 Aeris 密码") : editing ? tr("修改邮箱连接") : tr("添加已有邮箱")
  useLayoutEffect(() => {
    if (!changeStep && step === 2) loginSecret.current?.focus({ preventScroll: true })
    panel.current?.querySelector('.connect-body')?.scrollTo(0, 0)
  }, [step])
  const oauth = runtime.providers.includes('microsoft') && ['outlook.com', 'hotmail.com', 'msn.com', 'live.com'].includes(domain)

  useDialog(panel, !changeStep)
  useLayoutEffect(() => {
    const dialog = form.current!
    const password = secret.current!
    const first = editing ? password : dialog.querySelector<HTMLInputElement>('input[type=email]')
    if (!changeStep && window.matchMedia('(pointer: fine)').matches) first?.focus({ preventScroll: true })
    return () => {
      password.value = ''
    }
  }, [editing])

  useLayoutEffect(() => {
    if (problem) form.current?.querySelector<HTMLElement>('[aria-invalid=true], [role=alert]')?.focus()
  }, [problem])

  function close() {
    if (busy) return
    factor?.cancel()
    if (!changeStep && secret.current) secret.current.value = ''
    onClose()
  }
  function move(next: 1 | 2) {
    const update = () => { setProblem(undefined); setStep(next) }
    if (changeStep) changeStep(next === 2 ? 'expand' : 'return', update)
    else update()
  }
  function back() {
    if (busy) return
    if (step === 1) close()
    else move(1)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || panel.current?.dataset.closing) return
    const address = email.trim()
    const password = secret.current!.value
    const imapHost = servers.imapHost.trim().toLowerCase()
    const smtpHost = servers.smtpHost.trim().toLowerCase()
    if (
      !saved &&
      (!emailAddress.test(address) || event.currentTarget.querySelector(':invalid[type=email]'))
    ) {
      return setProblem({ field: 'email', message: tr("请填写完整的邮箱地址。") })
    }
    if (runtime.login?.domain === domain) return setProblem({ field: 'email', message: tr("这个域名请直接使用邮箱账号密码登录。") })
    if (runtime.domains && !runtime.domains.includes(domain)) return setProblem({ field: 'email', message: tr("当前支持") + " " + runtime.domains.join('、') })
    if (!password.trim())
      return setProblem({ field: 'password', message: tr("请输入邮箱授权码或应用专用密码。") })
    if (!publicHost(imapHost))
      return setProblem({ field: 'imapHost', message: tr("请填写 IMAP 公网域名，不含协议或端口。") })
    if (!publicHost(smtpHost))
      return setProblem({ field: 'smtpHost', message: tr("请填写 SMTP 公网域名，不含协议或端口。") })
    if (!editing && !(known?.imapHost === imapHost && known.smtpHost === smtpHost && known.smtpPort === servers.smtpPort)) {
      const related = (host: string) => host === domain || host.endsWith('.' + domain)
      if (!related(imapHost) || !related(smtpHost))
        return setProblem({ message: tr("首次绑定请使用邮箱同域的服务器。跨域托管请让管理员添加服务商预设。") })
    }
    setShow(false)
    if (step === 1) {
      move(2)
      return
    }
    const loginPassword = loginSecret.current!.value
    if (!loginPassword || (!editing && Array.from(loginPassword).length < 12))
      return setProblem({ message: editing ? tr("请填写当前 Aeris 登录密码。") : tr("请设置至少 12 个字符的密码。") })
    if (!editing && loginPassword !== confirmation.current!.value)
      return setProblem({ message: tr("两次输入的密码不一致。") })
    if (loginPassword === password)
      return setProblem({ message: tr("Aeris 登录密码须与邮箱授权码不同。") })
    setBusy(true)
    setProblem(undefined)
    try {
      await onConnect({
        email: address,
        name: editing && runtime.login ? '' : name.trim() || address.split('@')[0],
        password,
        imapHost,
        imapPort: 993,
        smtpHost,
        smtpPort: servers.smtpPort,
      }, loginPassword)
      if (secret.current) secret.current.value = ''
    } catch (error) {
      if (error instanceof FactorRequired) {
        if (secret.current) secret.current.value = ''
        if (loginSecret.current) loginSecret.current.value = ''
        setBusy(false)
        if (changeStep) changeStep('expand', () => setFactor(error))
        else setFactor(error)
        return
      }
      setProblem({
        message:
          error instanceof Error && error.message && !error.message.includes(password)
            ? error.message
            : tr("暂时无法连接，请检查邮箱授权码和服务器设置。"),
      })
      setBusy(false)
    }
  }

  function errorProps(field: Field) {
    if (problem?.field === field) return { 'aria-invalid': true, 'aria-describedby': 'connect-error' }
  }

  function error(field?: Field) {
    return <StepFeedback inline message={problem?.field === field ? problem?.message : undefined}/>
  }

  const fields = factor ? (
    <FactorChallenge challenge={factor} enter={onVerified} back={onClose} onBusy={setBusy}/>
  ) : (
      <form
        ref={form}
        aria-label={title}
        aria-describedby="connect-policy"
        method="post"
        noValidate
        autoComplete="off"
        onSubmit={submit}
        onChange={() => setProblem(undefined)}
      >
        {changeStep
          ? <StepHeader title={title} back={back} previous={step === 2} busy={busy}>{editing && email}</StepHeader>
          : <header className="aeris-panel-head">
          <div>
            <h2 id="connect-title">{title}</h2>
            {editing && (
              <p>
                <bdi>{email}</bdi>
              </p>
            )}
          </div>
          <Icon label={tr("关闭连接窗口")} icon={X} onClick={close} disabled={busy} />
        </header>}
        <div className="connect-body">
          <div className="connect-fields" hidden={step !== 1}>
          {!editing && (
            <div className="connect-identity">
              <div>
                <label htmlFor="connect-email">{tr("邮箱地址")}</label>
                <input
                  id="connect-email" data-track="first"
                  type="email"
                  inputMode="email"
                  dir="ltr"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoComplete="off"
                  required
                  placeholder="name@example.com"
                  maxLength={254}
                  value={email}
                  readOnly={busy}
                  {...errorProps('email')}
                  onChange={(event) => {
                    const next = event.currentTarget.value
                    if (domainOf(next) !== domain) {
                      setManual(undefined)
                      if (secret.current) secret.current.value = ''
                      setShow(false)
                    }
                    setEmail(next)
                  }}
                />
                {error('email')}
              </div>
              <label>
                {tr("显示名称")}
                <input
                  autoComplete="off"
                  dir="auto"
                  placeholder={tr("选填，默认邮箱前缀")}
                  maxLength={80}
                  value={name}
                  readOnly={busy}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </label>
            </div>
          )}
          <div>
            <label htmlFor="connect-password">{tr("授权码或应用专用密码")}</label>
            <div className="connect-password">
              <input
                id="connect-password" data-track={editing ? 'first' : 'second'}
                defaultValue={preview?.appCode}
                ref={secret}
                type={show ? 'text' : 'password'}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                readOnly={busy}
                placeholder={editing ? tr("重新输入授权码以验证新连接") : tr("请输入邮箱授权码")}
                maxLength={1024}
                aria-describedby="connect-help"
                {...errorProps('password')}
              />
              <PasswordEye label={tr("授权码")} visible={show} disabled={busy} tip onToggle={() => setShow(!show)} />
            </div>
            {error('password')}
            <p id="connect-help">
              {preview ? tr("本地模拟 · 只需填写测试授权码，请勿输入真实凭据。") : oauth
                ? tr("请返回并点击 Microsoft 图标登录。")
                : tr("请在邮箱设置中开启 IMAP 和 SMTP，使用服务商提供的授权码。")}
            </p>
          </div>
          <section className="connect-servers" aria-label={tr("邮件服务器")}>
            {!saved && (
              <div className="connect-server-head">
                <h3>{tr("邮件服务器")}</h3>
                <span>{manual ? tr("手动设置") : known ? tr("已自动识别") : allowCustom ? tr("请填写公网域名") : runtime.domains?.join('、')}</span>
              </div>
            )}
            {(['imapHost', 'smtpHost'] as const).map((key) => {
              const incoming = key === 'imapHost'
              const label = incoming ? 'IMAP' : 'SMTP'
              return (
                <div key={key}>
                  <div className="connect-server">
                    <label htmlFor={'connect-' + key}>{label}</label>
                    {!allowCustom ? (
                      <bdi>{servers[key] || tr("按邮箱域名自动识别")}</bdi>
                    ) : (
                      <input
                        id={'connect-' + key}
                        type="text"
                        dir="ltr"
                        inputMode="url"
                        maxLength={253}
                        required
                        autoCapitalize="none"
                        autoComplete="off"
                        spellCheck={false}
                        readOnly={busy}
                        aria-label={label + " " + tr("服务器")}
                        value={servers[key]}
                        placeholder={label.toLowerCase() + '.example.com'}
                        {...errorProps(key)}
                        onChange={(event) => setManual({ ...servers, [key]: event.currentTarget.value })}
                      />
                    )}
                    {incoming || !allowCustom ? (
                      <span className="connect-port">
                        {incoming ? '993 · TLS' : servers.smtpPort === 465 ? '465 · TLS' : '587 · STARTTLS'}
                      </span>
                    ) : (
                      <div className="connect-port">
                        <GlassSelect label={tr("SMTP 端口")} options={smtpPorts} value={servers.smtpPort}
                          disabled={busy || step !== 1} onChange={smtpPort => {
                            if (smtpPort === servers.smtpPort) return
                            setProblem(undefined)
                            setManual({ ...servers, smtpPort })
                          }}/>
                      </div>
                    )}
                  </div>
                  {error(key)}
                </div>
              )
            })}
          </section>
          </div>
          {step === 2 && <div className="connect-fields connect-second">
            <p>{editing ? tr("确认你的身份后，Aeris 将验证新的收发连接。验证失败会保留原设置。") : <>{tr("以后可用")} <bdi>{email}</bdi> {tr("和此密码登录，无需再次填写收发服务器。")}</>}</p>
            <label>{editing ? tr("当前 Aeris 密码") : tr("Aeris 登录密码")}
              <input type="password" defaultValue={preview?.password} ref={loginSecret} data-track="first" autoComplete={editing ? 'current-password' : 'new-password'}
                placeholder={editing ? tr("请输入你的登录密码") : tr("至少 12 个字符")} maxLength={256} readOnly={busy}/>
            </label>
            {!editing && <label>{tr("确认密码")}<input type="password" defaultValue={preview?.password} ref={confirmation} data-track="second" autoComplete="new-password"
              placeholder={tr("再次输入登录密码")} maxLength={256} readOnly={busy}/></label>}
          </div>}
          <div>
            <p className="connect-policy" id="connect-policy">
              <LockKeyhole size={15} aria-hidden />
              {preview ? tr("模拟连接仅在本次预览有效，请勿使用真实密码。") : tr("邮箱授权码和服务器设置会加密保存，用于以后自动连接。")}
            </p>
            {error()}
          </div>
        </div>
        {changeStep
          ? <StepAction busy={busy}>{step === 1 ? tr("下一步") : editing ? tr("验证并保存") : tr("绑定并登录")}</StepAction>
          : <footer className="aeris-panel-actions">
          <button type="button" disabled={busy} onClick={back}>
            {step === 1 ? tr("取消") : tr("上一步")}
          </button>
          <button type="submit" className="panel-primary" aria-live="polite" disabled={busy}>
            {busy ? (
              <>
                <LoaderCircle size={16} aria-hidden />
                {tr("正在连接…")}
              </>
            ) : step === 1 ? tr("下一步") : editing ? tr("验证并保存") : tr("绑定并登录")}
          </button>
        </footer>}
      </form>
  )
  if (changeStep) return fields
  return (
    <GlassDialog
      ref={panel}
      className="aeris-connect"
      aria-label={factor ? tr("双重验证") : undefined}
      aria-labelledby={factor ? undefined : 'connect-title'}
      aria-describedby={factor ? undefined : 'connect-policy'}
      onRequestClose={close}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {factor ? <div className="login-inner"><div className="login-detail">{fields}</div></div> : fields}
    </GlassDialog>
  )
}
