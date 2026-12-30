import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Check, LoaderCircle, LockKeyhole, Mail, X } from 'lucide-react'
import { PasswordEye } from './PasswordEye'
import { FactorChallenge } from './FactorChallenge'
import { Recovery } from './Recovery'
import { Connect } from './Connect'
import { Icon } from './Controls'
import { GlassSelect } from './GlassSelect'
import { loginAddress, loginSuffixes } from './mailSuffix'
import { useSuffixMotion } from './useSuffixMotion'
import { dismissDialog, useDialog } from './dialog'
import { motionStyle } from './motion'
import { FactorRequired, finishOAuth, hasProtectedDrafts, signIn, runtime, type Enrollment } from './persistence'
import { MailError, request } from './remote'
import { defaultPreferences, type Mailbox, type Provider } from './model'
import { useLoginMotion, type ChangeStep } from './loginMotion'
import { StepAction, StepFeedback, StepHeader } from './LoginStep'
import { useReflections } from './surfaces'
import { createLoginOptics } from './loginOptics'
import { usePopupOptics } from './popupOptics'
import { preview, previewEntry } from './preview'
import './login.css'

type LoginAction = Provider | 'password' | undefined
const labels = { google: 'Google', microsoft: 'Microsoft' }
export function ProviderIcon({ provider }: { provider: Provider }) {
  return provider === 'google' ? (
    <svg aria-hidden viewBox="0 0 24 24">
      <path fill="#4285f4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09Z"/>
      <path fill="#34a853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"/>
      <path fill="#fbbc05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11.02 11.02 0 0 0 0 9.88Z"/>
      <path fill="#ea4335" d="M12 5.38c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.56 10.56 0 0 0 12 1a11 11 0 0 0-9.82 6.06L5.84 9.9C6.71 7.3 9.14 5.38 12 5.38Z"/>
    </svg>
  ) : (
    <svg aria-hidden viewBox="0 0 24 24">
      <path fill="#f35325" d="M1 1h10.45v10.45H1z"/><path fill="#81bc06" d="M12.55 1H23v10.45H12.55z"/>
      <path fill="#05a6f0" d="M1 12.55h10.45V23H1z"/><path fill="#ffba08" d="M12.55 12.55H23V23H12.55z"/>
    </svg>
  )
}

type Options = {
  boxes: Mailbox[]
  enter: (box: Mailbox) => void
  beforeLeave?: () => Promise<void>
  disabled?: boolean
  initialFactor?: FactorRequired
  enrollment?: Enrollment
  clearEnrollment?: () => void
  onStart?: () => void
}

function Registration({ enrollment, close, submit, changeStep }: {
  changeStep: ChangeStep
  enrollment?: Enrollment
  close: () => void
  submit: (data: { email?: string; name?: string; password: string; inviteCode?: string }) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [complete, setComplete] = useState(false)
  const login = runtime.login!
  const review = !enrollment && login.approvalRequired
  const [approved, setApproved] = useState(false)
  const applying = review && !approved
  const [submitted, setSubmitted] = useState(false)
  const back = () => { if (!busy) close() }
  async function register(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    if (complete || submitted) return back()
    const form = new FormData(e.currentTarget)
    const email = String(form.get('username')).trim() + '@' + login.domain
    const name = String(form.get('name') || '').trim()
    if (applying) {
      setBusy(true)
      try {
        const result = await request<{ submitted:boolean }>(null, 'account/apply', { email, name })
        if (!result?.submitted) throw Error('未能确认申请状态，请稍后再试。')
        changeStep('return', () => setSubmitted(true))
      } catch (err) {
        setProblem((err as Error).message)
      } finally { setBusy(false) }
      return
    }
    const password = String(form.get('password'))
    if (Array.from(password).length < 12 || !password.trim()) return setProblem('请设置至少 12 个字符的密码。')
    if (password !== form.get('confirm')) return setProblem('两次输入的密码不一致。')
    setBusy(true)
    setProblem('')
    try {
      await submit({ password, ...(!enrollment && {
        email, name, inviteCode: String(form.get('inviteCode') || ''),
      }) })
    } catch (err) {
      if (err instanceof MailError && ['CREATED','REGISTER_UNKNOWN','OAUTH','ACCOUNT_EXISTS'].includes(err.code))
        setComplete(true)
      setProblem((err as Error).message)
      setBusy(false)
    }
  }
  const title = enrollment ? '设置 Aeris 密码' : submitted ? '申请已提交' : applying ? '申请邮箱' : '创建邮箱'
  return (
    <form aria-label={title} onSubmit={register} method="post" onChange={() => { if (!complete) setProblem('') }}>
      <StepHeader title={title} back={back} busy={busy}>{enrollment?.email}</StepHeader>
      <div className="connect-body connect-second">
        {submitted ? <p role="status">请联系站长领取审核通过后的专属邀请码，再回来完成注册。</p> : !enrollment && <>
          <label>邮箱账号
            <span className="register-address" data-track="first">
              <input name="username" defaultValue={preview?.newUser} autoComplete="username" required spellCheck={false} maxLength={64}
                autoCapitalize="none" placeholder="用户名" readOnly={busy} pattern="[a-zA-Z0-9._\-]+"/>
              <bdi>@{login.domain}</bdi>
            </span>
          </label>
          <label>显示名称<input data-track="second" name="name" autoComplete="name" placeholder="选填" maxLength={80} readOnly={busy}/></label>
          {!applying && login.inviteRequired && <label>邀请码<input name="inviteCode" defaultValue={login.generatedInvite ? '' : preview?.invite} required type="password"
            placeholder="管理员提供的邀请码" autoComplete="off" maxLength={256} readOnly={busy}/></label>}
        </>}
        {!applying && <><label>{enrollment ? 'Aeris 登录密码' : '邮箱密码'}
          <input name="password" type="password" data-track={enrollment ? 'first' : undefined} defaultValue={preview?.password} autoComplete="new-password" placeholder="至少 12 个字符"
            required maxLength={256} readOnly={busy}/>
        </label>
        <label>确认密码<input name="confirm" type="password" data-track={enrollment ? 'second' : undefined} defaultValue={preview?.password} autoComplete="new-password" required
          placeholder="再次输入密码" maxLength={256} readOnly={busy}/></label></>}
        {applying && !submitted ? <p>站长审核通过后会提供专属邀请码，届时再设置邮箱密码。</p>
          : !submitted && preview ? <p>本地模拟 · 已填入测试资料，请勿使用真实密码。</p>
          : enrollment && <p>授权信息将加密保存。下次可以用邮箱地址和此密码直接登录。</p>}
      </div>
      <StepFeedback inline message={problem}/>
      <StepAction busy={busy}>
        {complete || submitted ? '返回登录' : applying ? '提交申请' : enrollment ? '设置并登录' : '创建并登录'}
      </StepAction>
      {review && !complete && !submitted && <div className="account-links">
        <button type="button" disabled={busy} onClick={() => changeStep(approved ? 'return' : 'expand', () => {
          setProblem('')
          setApproved(!approved)
        })}>{approved ? '还没有邀请码，先申请' : '已有邀请码，完成注册'}</button>
      </div>}
    </form>
  )
}

type Screen = 'recover' | 'create' | 'connect' | 'repair' | 'password'
function LoginForm({ boxes, enter, beforeLeave, disabled, initialFactor, enrollment, clearEnrollment, onStart,
  pending, setPending, header, footer, verifying = false, embedded = false }: Options & {
  pending: LoginAction
  setPending: (action: LoginAction) => void
  header: ReactNode
  footer?: ReactNode
  verifying?: boolean
  embedded?: boolean
}) {
  const center = useRef<HTMLElement>(null)
  const changeStep = useLoginMotion(center)
  const login = runtime.login!
  const [email, setEmail] = useState(!beforeLeave && login.domain ? preview?.username ?? '' : '')
  const [visible, setVisible] = useState(false)
  const locked = !!pending || !!disabled
  const providers = runtime.providers
  const manual = login.allowImap
  const oauthOnly = !login.domain && !manual && providers.length > 0
  const [problem, setProblem] = useState('')
  const [recovered, setRecovered] = useState(false)
  const [repair, setRepair] = useState(false)
  const [sheet, setSheet] = useState<Screen | undefined>(() => {
    const view = !beforeLeave && !enrollment ? previewEntry() : undefined
    if (view === 'create' && login.registration) return view
    if (view === 'connect' && manual) return view
  })
  const secret = useRef<HTMLInputElement>(null)
  const username = useRef<HTMLInputElement>(null)
  const suffixId = useId()
  const suffixes = useMemo(() => loginSuffixes(login, providers).map(value => ({ value, label: '@' + value })), [login, providers])
  const [suffix, setSuffix] = useState(suffixes[0]?.value)
  const explicit = email.includes('@')
  const suffixMotion = useSuffixMotion(explicit, suffix)
  const address = loginAddress(email, suffix)
  const ownMailbox = login.domain && (explicit ? address.toLowerCase().endsWith('@' + login.domain) : suffix === login.domain)
  const [factor, setFactor] = useState<FactorRequired>()
  useEffect(() => {
    if (!initialFactor) return
    const frame = requestAnimationFrame(() => changeStep('expand', () => setFactor(initialFactor)))
    return () => cancelAnimationFrame(frame)
  }, [initialFactor])
  const page = factor ? 'factor' : enrollment ? 'authorize' : sheet ?? 'login'
  const open = (next: Screen) => {
    setVisible(false)
    changeStep('expand', () => {
      if (next !== 'repair') clear()
      setSheet(next)
    })
  }
  const dismiss = () => changeStep('return', () => {
    setFactor(undefined)
    if (sheet === 'password') clear()
    setSheet(undefined)
    clearEnrollment?.()
  })
  useEffect(() => {
    if (embedded || page === 'login') return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      center.current?.querySelector<HTMLButtonElement>('.flow-back')?.click()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [embedded, page])
  function clear() { setRecovered(false); setProblem(''); setRepair(false); onStart?.() }
  async function begin(provider: Provider) {
    if (locked) return
    clear()
    setVisible(false)
    setPending(provider)
    try {
      await beforeLeave?.()
      if (hasProtectedDrafts()) throw new Error('跳转授权会丢失尚未恢复的草稿。请先在本页用原邮箱和密码登录。')
      const { url } = await request<{ url: string }>(null, 'oauth/start', { provider })
      const valid = provider === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com'
      const target = new URL(url)
      const allowed = preview
        ? target.origin === location.origin && target.pathname === '/api/mail/oauth/' + provider + '/callback'
        : target.origin === valid
      if (!allowed) throw new Error('无法打开授权页，请检查登录配置。')
      window.location.assign(url)
    } catch (err) {
      setProblem((err as Error).message)
      setPending(undefined)
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (locked) return
    clear()
    setPending('password')
    setVisible(false)
    try {
      await beforeLeave?.()
      const box = await signIn('login', { email: address, password: secret.current!.value }, boxes)
      if (secret.current) secret.current.value = ''
      enter(box)
    } catch (err) {
      setPending(undefined)
      if (err instanceof FactorRequired) {
        if (secret.current) secret.current.value = ''
        changeStep('expand', () => setFactor(err))
        return
      }
      setRepair(manual && err instanceof MailError && err.code === 'RELINK')
      setProblem((err as Error).message)
    }
  }
  const passwordForm = (
    <form className="account-form" method="post" onSubmit={submit} onChange={clear} aria-label="账号登录">
      <div className="login-choice credential account-address" data-track="first"
        onClick={e => { if (!(e.target as Element).closest('button')) username.current?.focus() }}>
        <Mail aria-hidden/>
        <input ref={username} name="username" aria-label="邮箱账号" aria-describedby={suffix && !explicit ? suffixId : undefined}
          placeholder={suffix ? '邮箱账号' : '邮箱地址'} type={suffix ? 'text' : 'email'}
          autoCapitalize="none" autoComplete="username" spellCheck={false} inputMode="email" dir="ltr" required
          maxLength={254} value={email} onChange={e => setEmail(e.currentTarget.value)} readOnly={locked}/>
        {suffix && <span ref={suffixMotion.ref} className="login-suffix" id={suffixId} inert={explicit} aria-hidden={explicit}>
          {suffixes.length === 1 ? <bdi title={'@' + suffix}>@{suffix}</bdi> :
            <GlassSelect label="邮箱后缀" value={suffix} options={suffixes} inline disabled={locked || explicit}
              onChange={value => { suffixMotion.capture(value); setSuffix(value); clear(); username.current?.focus({ preventScroll: true }) }}/>}
        </span>}
      </div>
      <label className="login-choice credential" data-track="second">
        <LockKeyhole aria-hidden/>
        <input name="password" aria-label="登录密码" defaultValue={recovered ? undefined : preview?.password} ref={secret} placeholder={ownMailbox ? '登录密码' : 'Aeris 登录密码'} required
          type={visible ? 'text' : 'password'} autoComplete="current-password" maxLength={1024} readOnly={locked}/>
        <PasswordEye label="密码" visible={visible} disabled={locked} onToggle={() => setVisible(!visible)} />
      </label>
      <button type="submit" className="login-choice login-go liquid-control primary" data-track="submit" disabled={locked}
        aria-label="登录" aria-busy={pending === 'password'}>
        {disabled ? <Check/> : pending === 'password' ? <LoaderCircle className="login-busy"/> : <><span>登录</span><ArrowRight/></>}
      </button>
    </form>
  )
  const forgot = <button disabled={locked} onClick={() => open('recover')}>忘记密码</button>
  const complete = <div className="flow-feedback" inert={!recovered}>
    <div><p className="recovery-complete" role={recovered ? 'status' : undefined}>密码已重设，请使用新密码登录。</p></div>
  </div>
  const credentials = <>
    {!oauthOnly && passwordForm}
    {!oauthOnly && complete}
    <StepFeedback message={page === 'login' ? problem : ''} repair={repair ? () => open('repair') : undefined}/>
    {providers.length > 0 && <div className={oauthOnly ? 'account-form oauth-actions' : 'login-providers'} role="group" aria-label="快捷登录">
      {providers.map((provider, index) => (
        <button key={provider} type="button" data-provider={provider}
          className={oauthOnly ? 'login-choice login-go liquid-control primary' : 'login-provider liquid-control'}
          data-track={oauthOnly ? index === 0 ? 'first' : 'second' : undefined}
          aria-label={'使用 ' + labels[provider] + ' 登录'} aria-busy={pending === provider}
          disabled={locked} onClick={() => void begin(provider)}>
          {pending === provider ? <LoaderCircle className="login-busy" aria-hidden/> : <ProviderIcon provider={provider}/>}
          <span aria-hidden>{oauthOnly ? '使用 ' + labels[provider] + ' 登录' : labels[provider]}</span>
        </button>
      ))}
    </div>}
    <div className="account-links">
      {oauthOnly && <button disabled={locked} onClick={() => open('password')}>使用 Aeris 密码登录</button>}
      {login.registration && <button disabled={locked} onClick={() => open('create')}>创建邮箱</button>}
      {manual && <button disabled={locked} onClick={() => open('connect')}>
        {login.domain || providers.length ? '其他邮箱' : '添加已有邮箱'}
      </button>}
      {!oauthOnly && forgot}
    </div>
    {preview && <p className="preview-note">本地模拟 · 仅使用测试资料，邮件不会投递</p>}
  </>
  return (
    <section className={embedded ? 'login-inner' : 'login-center'} data-page={page} ref={center}>
      {!embedded && <div className="login-emblem" aria-hidden><img src="/aeris.svg" width={60} height={60} alt=""/></div>}
      <div className="login-content">
        <div className="login-home" hidden={page !== 'login'}>
          {header}
          <div className={embedded ? 'add-account-form' : 'login-stage'}>
            <div className="login-fields" inert={verifying}>{credentials}</div>
            {verifying && <div className="login-verifying" role="status" aria-label={disabled ? '登录成功' : '正在验证邮箱'}>
              {disabled ? <Check/> : <LoaderCircle className="login-busy"/>}
            </div>}
          </div>
          {footer}
        </div>
        {page !== 'login' && <div className="login-detail">
          {factor ? <FactorChallenge challenge={factor} enter={enter} back={dismiss}/> :
          page === 'recover' ? <Recovery address={address} back={() => changeStep('return', () => setSheet(oauthOnly ? 'password' : undefined))}
            done={value => changeStep('return', () => {
              setEmail(value)
              setRecovered(true)
              if (secret.current) secret.current.value = ''
              setSheet(oauthOnly ? 'password' : undefined)
            })}/> : page === 'password' ? <>
            <StepHeader title="密码登录" back={dismiss} busy={locked}>使用绑定邮箱时设置的 Aeris 密码</StepHeader>
            {passwordForm}
            {complete}
            <StepFeedback message={problem}/>
            <div className="account-links">{forgot}</div>
            {preview && <p className="preview-note">本地模拟 · 请勿使用真实密码</p>}
          </> : page === 'connect' || page === 'repair' ? (
            <Connect changeStep={changeStep} onClose={dismiss} onVerified={enter} repairEmail={page === 'repair' ? address : undefined}
              onConnect={async (config, password) => {
                await beforeLeave?.()
                enter(await signIn(page === 'repair' ? 'update' : 'link', {config, password}, boxes))
              }}/>
          ) : (
            <Registration enrollment={enrollment} close={dismiss} changeStep={changeStep} submit={async data => {
              await beforeLeave?.()
              try {
                enter(await signIn(enrollment ? 'authorize' : 'create', { ...data, ticket: enrollment?.enroll }, boxes))
              } catch (err) {
                if (!(err instanceof FactorRequired)) throw err
                changeStep('expand', () => setFactor(err))
              }
            }}/>
          )}
        </div>}
      </div>
    </section>
  )
}

export function AddAccount(props: Options & { onClose: () => void }) {
  const panel = useRef<HTMLDialogElement>(null)
  useDialog(panel)
  const [pending, setPending] = useState<LoginAction>()
  function close() {
    const back = panel.current?.querySelector<HTMLButtonElement>('.flow-back')
    if (back) return back.click()
    if (!pending) dismissDialog(panel.current, props.onClose)
  }
  return <dialog className="liquid-surface aeris-panel login-add" ref={panel} aria-label="添加邮箱"
    onCancel={e => { e.preventDefault(); close() }} onClick={e => { if (e.target === panel.current) close() }}>
    <LoginForm {...props} embedded pending={pending} setPending={setPending}
      header={<header className="aeris-panel-head">
        <h2>添加邮箱</h2><Icon label="关闭登录窗口" icon={X} disabled={!!pending} onClick={close}/>
      </header>}
      enter={box => dismissDialog(panel.current, () => props.enter(box))}/>
  </dialog>
}

type WelcomeProps = {
  prepare: () => void
  reason: string
  boxes: Mailbox[]; ticket?: string; rain: ReactNode; opening: boolean
  enter: (box: Mailbox) => void; done?: () => void; cancel: () => void
}

function LoginFrame({ opening = false, waiting = false, done, rain, title, children }: {
  opening?: boolean; waiting?: boolean; done?: () => void; rain: ReactNode; title: string; children: ReactNode
}) {
  const root = useRef<HTMLElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const optics = useRef<ReturnType<typeof createLoginOptics> | null>(null)
  const scheme = matchMedia('(prefers-color-scheme:dark)')
  const [night, setNight] = useState(scheme.matches)
  useReflections(root)
  const { opaque } = usePopupOptics(root)
  useLayoutEffect(() => {
    const gl = optics.current = opaque ? null : createLoginOptics(root.current!)
    const theme = () => setNight(scheme.matches)
    scheme.addEventListener('change', theme)
    return () => { scheme.removeEventListener('change', theme); gl?.destroy() }
  }, [opaque])
  useLayoutEffect(() => { optics.current?.refresh() })
  useLayoutEffect(() => {
    if (!opening || !done) return
    const host = root.current!, card = shell.current!
    const inbox = document.querySelector<HTMLElement>('.mail:not(.login-page)')!
    const target = inbox.querySelector<HTMLElement>('.case')!
    const desktop = !!target.offsetWidth
    const box = (desktop ? target : inbox.querySelector<HTMLElement>('.pile')!).getBoundingClientRect()
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const ease = 'cubic-bezier(.28,.02,.12,1)'
    const play = (element: Element, frames: Keyframe[], delay: number, duration: number) =>
      element.animate(frames, { delay, duration, easing: ease, fill: 'both' })
    if (!reduced) {
      const emblem = host.querySelector<HTMLElement>('.login-emblem')!
      const content = host.querySelector<HTMLElement>('.login-content')!
      const logo = inbox.querySelector<HTMLElement>('.signature img')!.getBoundingClientRect()
      const start = card.getBoundingClientRect()
      const from = emblem.getBoundingClientRect()
      const opacity = getComputedStyle(content).opacity
      // A quick submit can interrupt the form expansion. Start from the
      // visible geometry, measured against the unanimated layout below.
      for (const node of [card, emblem, content]) for (const a of node.getAnimations()) a.cancel()
      const base = card.getBoundingClientRect()
      const mark = emblem.getBoundingClientRect()
      const top = (r: DOMRect, relative: DOMRect) => r.y + r.height / 2 - relative.y - relative.height / 2 + 'px'
      const left = logo.width ? logo.x + logo.width / 2 - mark.x - mark.width / 2 : 0
      const scale = logo.width ? logo.width / emblem.querySelector('img')!.offsetWidth : .71
      // A compositor-only translation can outrun the WebGL rim by a frame.
      // Keep the logo's centre on the layout clock sampled by the shader.
      const origin = { left: '0px', top: top(from, mark) }
      play(emblem, [
        { ...origin, transform: 'scale(' + from.width / mark.width + ')' },
        { ...origin, transform: 'scale(1.055)', offset: .12 },
        { left: left + 'px', top: logo.width ? top(logo, mark) : '-46px', transform: 'scale(' + scale + ')' },
      ], 110, 855)
      play(card, [
        { width: start.width + 'px', height: start.height + 'px', transform: 'translateY(' + top(start, base) + ')' },
        { width: box.width + 'px', height: box.height + 'px', transform: 'translateY(' + top(box, base) + ')' },
      ], 142, 865)
      play(content, [{ opacity }, { opacity: 0 }], 0, 248)
    }
    const fade = play(host, [{ opacity: 1 }, { opacity: 0 }], reduced ? 0 : 646, reduced ? 140 : 485)
    fade.onfinish = done
    return () => { fade.onfinish = null }
  }, [opening])
  return (
    <main className="mail login-page" data-finish="liquid" data-background={defaultPreferences.background} data-night={night}
      data-opening={opening || undefined} data-rain={!opening} ref={root} aria-label={title}
      style={{
        ...motionStyle, '--veil': .115, '--frost': '2px',
        '--interaction-light': defaultPreferences.highlightStrength / 100,
      } as CSSProperties}>
      <canvas aria-hidden className="login-canvas"/>
      <div aria-hidden className="rain">{rain}</div>
      <div className="login-scroll" inert={opening || waiting} aria-busy={waiting || undefined}>
        <div className="login-frame">
          <div ref={shell} className="login-shell liquid-surface" aria-hidden />
          {children}
        </div>
      </div>
    </main>
  )
}

export function StartupError({ retry, rain }: { retry: () => Promise<void>; rain: ReactNode }) {
  const [pending, setPending] = useState(false)
  return (
    <LoginFrame title="打开 Aeris" rain={rain}>
      <section className="login-center">
        <div className="login-emblem" aria-hidden><img src="/aeris.svg" width={60} height={60} alt=""/></div>
        <h1>Aeris</h1>
        <p role="alert" className="login-subtitle">无法打开邮箱，请检查网络、服务和浏览器存储。</p>
        <div className="account-form">
          <button className="login-go liquid-control primary" disabled={pending} onClick={async () => {
            setPending(true)
            try { await retry() } finally { setPending(false) }
          }}>
            {pending ? <><LoaderCircle className="login-busy" />正在重试…</> : '重试'}
          </button>
        </div>
      </section>
    </LoginFrame>
  )
}

export function Welcome({ boxes, prepare, reason, ticket, rain, opening, enter, done, cancel }: WelcomeProps) {
  const siteDomain = !runtime.login?.allowImap && !runtime.providers.length && runtime.login?.domain
  const [error, setError] = useState(reason)
  const [pending, setPending] = useState<LoginAction>()
  const [enrollment, setEnrollment] = useState<Enrollment>()
  const [factor, setFactor] = useState<FactorRequired>()
  const [verifying, setVerifying] = useState(!!ticket)
  const canGoBack = useRef(boxes.length > 0)
  useEffect(() => {
    if (ticket || pending === 'password') prepare()
  }, [ticket, pending, prepare])
  useEffect(() => {
    if (!ticket) return
    void finishOAuth(ticket, boxes).then(result => {
      if ('enroll' in result) {
        setEnrollment(result)
        setVerifying(false)
      } else enter(result)
    }, e => {
      if (e instanceof FactorRequired) setFactor(e)
      else {
        setVerifying(false)
        setError(e.message)
      }
    })
  }, [ticket])
  return (
    <LoginFrame title="登录 Aeris" rain={rain} opening={opening && !!done} waiting={opening && !done} done={done}>
      <LoginForm boxes={boxes} enter={enter} disabled={opening} initialFactor={factor} enrollment={enrollment}
        pending={pending} setPending={setPending} verifying={verifying}
        clearEnrollment={() => { setEnrollment(undefined); setFactor(undefined); setVerifying(false) }} onStart={() => setError('')}
        header={<>
          <h1>Aeris</h1>
          <p className="login-subtitle">{opening ? '登录成功' : verifying ? '正在验证邮箱…' : siteDomain || '登录你的邮箱'}</p>
        </>}
        footer={<>
          <StepFeedback message={error}/>
          {canGoBack.current && !verifying && <button className="login-cancel" disabled={opening || !!pending} onClick={cancel}>返回邮箱</button>}
        </>}/>
    </LoginFrame>
  )
}
