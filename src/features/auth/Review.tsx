import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, CircleCheck, CircleX, Clock3, Copy, PauseCircle, RefreshCw } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import { StepAction, StepFeedback, StepHeader } from './LoginStep'
import type { ChangeStep } from '../../motion/loginMotion'
import { PasswordEye } from '../../components/PasswordEye'
import { MailError, request } from '../../services/remote'
import { canRegister, loadReceipt, reviewCode, saveReceipt, type Application, type Receipt } from './registration'

export function useReview(domain: string, active: boolean) {
  const [receipt, setReceipt] = useState(() => loadReceipt(domain))
  const [result, setResult] = useState<Application>()
  const [problem, setProblem] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [checking, setChecking] = useState(false)
  const current = useRef<AbortController | null>(null)
  const code = receipt?.code

  function remember(ticket?: Receipt, status?: Application) {
    current.current?.abort()
    current.current = null
    setChecking(false)
    setInvalid(false)
    setProblem('')
    setResult(status)
    setReceipt(ticket)
    saveReceipt(domain, ticket)
  }

  const refresh = useCallback(async () => {
    if (!code || current.current) return
    const controller = new AbortController()
    current.current = controller
    setChecking(true)
    try {
      const next = await request<Application>(null, 'account/application', { code }, controller.signal)
      if (controller.signal.aborted) return
      setResult(next)
      setInvalid(false)
      saveReceipt(domain, { code, expiresAt: next.expiresAt })
      setProblem('')
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof MailError && error.code === 'INVALID_APPLICATION') {
        setResult(undefined)
        setInvalid(true)
      }
      setProblem((error as Error).message)
    } finally {
      if (current.current === controller) {
        current.current = null
        setChecking(false)
      }
    }
  }, [domain, code])

  const unresolved = !invalid && (!result || result.status === 'pending' || result.status === 'approved')
  useEffect(() => {
    if (!active || !code || !unresolved) return
    const poll = () => { if (!document.hidden && navigator.onLine) void refresh() }
    poll()
    const timer = window.setInterval(poll, 30000)
    document.addEventListener('visibilitychange', poll)
    window.addEventListener('online', poll)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
      window.removeEventListener('online', poll)
      current.current?.abort()
      current.current = null
      setChecking(false)
    }
  }, [active, code, refresh, unresolved])

  return { result, receipt, remember, refresh, checking, problem }
}

type Review = ReturnType<typeof useReview>

export function reviewLabel(application?: Application) {
  if (!application) return tr('申请进度')
  if (application.paused) return tr('审核已暂停')
  switch (application.status) {
    case 'pending': return tr('等待审核')
    case 'approved': return tr('审核通过')
    case 'rejected': return tr('未通过审核')
    case 'revoked': return tr('资格已撤销')
    case 'expired': return tr('申请已过期')
    case 'used': return tr('注册资格已使用')
  }
}

export function Lookup({ review, changeStep, show, back, previous }: {
  review: Review
  changeStep: ChangeStep
  show: () => void
  back: () => void
  previous: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [visible, setVisible] = useState(false)
  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const code = reviewCode(String(new FormData(event.currentTarget).get('code')))
    if (!code) return setProblem(tr('请填写完整的 32 位查询码。'))
    setBusy(true)
    try {
      const data = await request<Application>(null, 'account/application', { code })
      changeStep('return', () => {
        review.remember({ code, expiresAt: data.expiresAt }, data)
        show()
      })
    } catch (err) {
      setProblem((err as Error).message)
      setBusy(false)
    }
  }
  return <form onSubmit={check} method="post" onChange={() => setProblem('')}>
    <StepHeader title={tr('查询申请进度')} back={back} previous={previous} busy={busy} />
    <div className="connect-body">
      <div>
        <label htmlFor="review-code">{tr('私密查询码')}</label>
        <div className="connect-password">
          <input id="review-code" data-track="first" autoComplete="off" spellCheck={false} name="code" dir="ltr"
            placeholder={tr('输入申请时保存的查询码')} type={visible ? 'text' : 'password'} required maxLength={80} readOnly={busy} />
          <PasswordEye tip label={tr('查询码')} visible={visible} disabled={busy} onToggle={() => setVisible(!visible)} />
        </div>
      </div>
      <p>{tr('查询成功后，本标签页会记住进度。使用公共设备时，请在离开前忘记进度。')}</p>
    </div>
    <StepFeedback inline message={problem} />
    <StepAction busy={busy}>{tr('查看进度')}</StepAction>
  </form>
}

function PrivateCode({ code }: { code: string }) {
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timeout)
  }, [copied])
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setManual(false)
    } catch {
      setVisible(true)
      setManual(true)
    }
  }
  return <div>
    <div className="review-tools">
      <span>{tr('私密查询码')}</span>
      <button type="button" className="login-cancel" onClick={copy} aria-live="polite">
        {copied ? <Check size={15} /> : <Copy size={15} />}{copied ? tr('已复制') : tr('复制查询码')}
      </button>
    </div>
    <div className="register-address review-code" data-track="first">
      <code dir="ltr">{visible ? code : '••••-••••-••••-' + code.slice(-4)}</code>
      <PasswordEye label={tr('查询码')} visible={visible} onToggle={() => setVisible(!visible)} />
    </div>
    <p role={manual ? 'alert' : undefined}>{manual ? tr('请选中上方查询码手动复制。') :
      tr('请在关闭标签页前保存。持码人可在审核通过后设置密码，请勿分享。')}</p>
  </div>
}

export function ReviewStatus({ review, back, finish, lookup, forget }: {
  review: Review
  back: () => void
  finish: () => void
  lookup: () => void
  forget: () => void
}) {
  const { result, receipt, refresh, checking, problem } = review
  const ready = canRegister(result)
  const pending = result?.status === 'pending'
  const valid = pending || result?.status === 'approved'
  const Icon = result?.paused ? PauseCircle : !result || pending ? Clock3 : ready || result.status === 'used' ? CircleCheck : CircleX
  const when = result && new Date(result.expiresAt).toLocaleString(document.documentElement.lang, {
    dateStyle: 'medium', timeStyle: 'short',
  })
  return <>
    <StepHeader title={tr('申请进度')} back={back} busy={false}>{result?.email}</StepHeader>
    <div className="connect-body">
      <div role="status" className="review-state">
        <div className="review-tools">
          <strong data-current={ready} key={result?.paused ? 'paused' : result?.status}>
            <Icon size={18} aria-hidden />{result ? reviewLabel(result) : checking ? tr('正在查询…') : tr('暂未获取进度')}
          </strong>
          <button type="button" className="login-cancel" onClick={refresh} disabled={checking}
            aria-busy={checking} aria-label={tr('刷新申请进度')}>
            <RefreshCw size={15} className={checking ? 'login-busy' : undefined} />{tr('刷新')}
          </button>
        </div>
        {result?.paused ? <p>{tr('站点已暂停此注册方式，请保管查询码，稍后再查看。')}</p>
          : ready ? <p>{tr('请在 {date} 前设置密码，完成注册。', { date: when! })}</p>
          : pending ? <p>{tr('本页会自动刷新，申请有效至 {date}。', { date: when! })}</p>
          : result?.status === 'used' ? <p>{tr('请用刚设置的密码登录。若未能登录，请联系站长核对。')}</p>
          : result && <p>{tr('如需重新申请，可先忘记本标签页的进度。')}</p>}
        <div className="flow-feedback" inert={!result?.message}>
          <div><div className="review-message">
            {tr('站长留言')}<p dir="auto">{result?.message}</p>
          </div></div>
        </div>
      </div>
      {receipt && (!result || valid) && <PrivateCode key={receipt.code} code={receipt.code} />}
    </div>
    <StepFeedback inline message={problem} />
    <button type="button" className="flow-submit liquid-control primary" data-track="submit" onClick={ready ? finish : back}>
      {ready ? tr('设置邮箱密码') : tr('返回登录')}
    </button>
    <div className="account-links review-links">
      <button type="button" onClick={lookup}>{tr('查询其他申请')}</button>
      <button type="button" onClick={forget}>{tr('忘记进度')}</button>
    </div>
  </>
}
