import { t as tr } from '../../locales/i18n.ts'
import { motion } from '../../motion/motion'
import { useLayoutEffect, useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, KeyRound, LoaderCircle, RefreshCw, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react'
import { PasswordEye } from '../../components/PasswordEye'
import { preview } from '../../services/preview'
import '../auth/factor.css'

export type FactorStatus = { enabled: boolean; remaining: number }
export type FactorOperation = 'begin' | 'confirm' | 'rotate' | 'disable'
export type FactorResult = { codes?: string[]; secret?: string; setup?: string; uri?: string; ok?: boolean }

export function FactorInput({
  value,
  onChange,
  disabled,
  autoFocus,
  admin,
  setup,
}: {
  value: string
  onChange: (v: string) => void
  disabled?: boolean
  autoFocus?: boolean
  admin?: boolean
  setup?: boolean
}) {
  const field = useRef<HTMLInputElement>(null)
  return (
    <div
      className={(admin ? 'adm-search' : 'credential') + ' factor-input'}
      data-adm-lens={admin ? 'field' : undefined}
      onClick={() => field.current?.focus()}
      data-track="first"
    >
      <Smartphone aria-hidden size={17} />
      <input
        ref={field}
        name="code"
        autoFocus={autoFocus}
        value={value}
        required
        disabled={disabled}
        dir="ltr"
        onChange={(e) => onChange(e.currentTarget.value)}
        autoComplete="one-time-code"
        autoCapitalize="none"
        spellCheck={false}
        autoCorrect="off"
        inputMode={setup ? 'numeric' : 'text'}
        maxLength={setup ? 8 : 64}
        aria-label={setup ? tr("动态验证码") : tr("动态验证码或备用恢复码")}
        placeholder={setup ? tr("6 位动态验证码") : tr("动态验证码或备用恢复码")}
      />
    </div>
  )
}

function Scan({ uri, secret }: { uri: string; secret: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [manual, setManual] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    import('qrcode')
      .then(async (qr) => {
        if (!active || !canvas.current) return
        const target = canvas.current
        await qr.toCanvas(target, uri, {
          width: 320,
          margin: 4,
          errorCorrectionLevel: 'M',
          color: { dark: '#101e34' },
        })
        // Keep the high-resolution bitmap, but size it with the surrounding layout.
        target.style.removeProperty('height')
        target.style.removeProperty('width')
      })
      .catch(() => {
        if (active) {
          setFailed(true)
          setManual(true)
        }
      })
    return () => {
      active = false
    }
  }, [uri])
  return (
    <div className="factor-scan">
      {!failed && <canvas hidden={manual} ref={canvas} role="img" aria-label={tr("验证器绑定二维码")} />}
      {manual && <code className="factor-secret">{secret.match(/.{1,4}/g)?.join(' ')}</code>}
      <div>
        <strong>{manual ? tr("在验证器中输入密钥") : tr("用验证器扫码")}</strong>
        <p>{manual ? tr("选择基于时间的验证码。") : tr("在验证器中添加账户，再输入它显示的验证码。")}</p>
        {!failed && (
          <button className="pref-expand" type="button" onClick={() => setManual(!manual)}>
            {manual ? tr("显示二维码") : tr("手动输入密钥")}
          </button>
        )}
      </div>
    </div>
  )
}

function BackupList({ codes, done }: { codes: string[]; done: () => void }) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState(false)
  const heading = useRef<HTMLElement>(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(codes.join('\n'))
      setCopied(true)
      setError(false)
    } catch {
      setError(true)
    }
  }
  return (
    <div className="factor-panel factor-backups">
      <strong tabIndex={-1} ref={heading}>
        {tr("保存备用恢复码")}
      </strong>
      <p>
        {tr("完整恢复码仅显示这一次。无法使用验证器时，输入任意一组代替动态验证码。每组只能使用一次，请和密码分开保管。")}
      </p>
      <pre>{codes.join('\n')}</pre>
      {error && <p role="alert">{tr("请选中上方文字手动复制。")}</p>}
      <div className="aeris-panel-actions">
        <button type="button" onClick={copy}>
          {copied ? <Check /> : <Copy />}
          {copied ? tr("已复制") : tr("复制全部")}
        </button>
        <button type="button" className="panel-primary" onClick={done}>
          {tr("我已保存")}
        </button>
      </div>
    </div>
  )
}

type Props = {
  status: FactorStatus
  admin?: boolean
  domain?: boolean
  run: (op: FactorOperation, data: Record<string, string>) => Promise<FactorResult>
  onChange: (status: FactorStatus) => void
  onBusy: (busy: boolean) => void
  onProtect?: (value: boolean) => void
  onClose: () => void
}
export function FactorPanel({ admin, domain, status, run, onBusy, onChange, onProtect, onClose }: Props) {
  const [view, setView] = useState<FactorOperation | 'summary'>(status.enabled ? 'summary' : 'begin')
  const [pair, setPair] = useState<FactorResult>()
  const [codes, setCodes] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [show, toggle] = useState(false)
  const [code, enter] = useState('')
  const label = admin ? tr("管理密钥") : domain ? tr("邮箱密码") : tr("Aeris 密码")
  const inlineLabel = label.startsWith('Aeris') ? ' ' + label : label
  const root = useRef<HTMLDivElement>(null)
  const previous = useRef(view)
  const height = useRef(0)
  const flight = useRef<Animation | undefined>(undefined)
  useLayoutEffect(() => {
    const shell = root.current
    if (!shell) return
    const last = flight.current
    const from = last?.playState === 'running' ? shell.offsetHeight : height.current
    last?.cancel()
    const next = (height.current = shell.offsetHeight)
    if (!from || from === next || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const transition = (flight.current = shell.animate(
      { height: [from + 'px', next + 'px'] },
      {
        duration: motion.smooth,
        easing: motion.spring,
      },
    ))
    transition.onfinish = () => {
      if (shell.isConnected && !shell.closest('[inert]')) shell.scrollIntoView({ block: 'nearest' })
    }
  }, [view, codes, error])
  useEffect(() => {
    if ((previous.current !== view || codes || error) && flight.current?.playState !== 'running')
      root.current?.scrollIntoView({ block: 'nearest' })
    previous.current = view
  }, [view, codes, error])
  function switchView(next: typeof view) {
    setView(next)
    enter('')
    toggle(false)
    setError('')
  }
  function close() {
    if (busy) return
    if (!codes && (view === 'rotate' || view === 'disable')) return switchView('summary')
    onProtect?.(false)
    onClose()
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || view === 'summary') return
    const payload: Record<string, string> = {}
    if (view === 'confirm') payload.setup = pair!.setup!
    else payload.currentPassword = String(new FormData(e.currentTarget).get('currentPassword') || '')
    if (view !== 'begin') payload.code = code.trim()
    setBusy(true)
    onBusy(true)
    setError('')
    try {
      const result = await run(view, payload)
      if (view === 'begin' && result.secret && result.setup && result.uri) {
        setPair(result)
        switchView('confirm')
      } else if (view === 'disable' && result.ok) {
        onChange({ enabled: false, remaining: 0 })
        onClose()
      } else if (result.codes?.length) {
        setPair(undefined)
        setCodes(result.codes)
        onProtect?.(true)
        onChange({ enabled: true, remaining: result.codes.length })
      } else throw Error(tr("无法确认操作结果，请刷新后核对。"))
    } catch (err) {
      const problem = err as Error & { code?: string }
      if (problem.code === 'FACTOR_EXPIRED' || problem.code === 'CHALLENGE_EXPIRED') {
        setPair(undefined)
        switchView('begin')
      }
      setError(problem.message)
    } finally {
      setBusy(false)
      onBusy(false)
    }
  }
  const scan = view === 'confirm'
  return (
    <div ref={root} className="factor-shell">
      {codes ? (
        <BackupList codes={codes} done={close} />
      ) : view === 'summary' ? (
        <div className="factor-panel">
          <strong>
            <ShieldCheck size={18} />
            {tr("双重验证已开启")}
          </strong>
          <p>{status.remaining > 1
              ? tr("还剩") + " " + status.remaining + " " + tr("组备用恢复码。每次登录需要验证器或一组未使用的备用恢复码。")
              : tr("仅剩") + " " + status.remaining + " " + tr("组备用恢复码，请在仍可使用验证器时及时换发。")}</p>
          <div className="aeris-panel-actions">
            <button type="button" className="panel-danger" onClick={() => switchView('disable')}>
              <ShieldOff />
              {tr("关闭验证")}
            </button>
            <button type="button" className="panel-primary" onClick={() => switchView('rotate')}>
              <RefreshCw />
              {tr("换发备用码")}
            </button>
          </div>
        </div>
      ) : (
        <form
          key={view}
          className="factor-panel"
          aria-label={tr("设置双重验证")}
          method="post"
          onSubmit={submit}
          onChange={() => setError('')}
        >
          {scan ? (
            <Scan uri={pair!.uri!} secret={pair!.secret!} />
          ) : (
            <>
              <p>
                {view === 'begin'
                  ? tr("先验证") +
                    inlineLabel +
                    tr("，再绑定验证器。开启后，其他设备将退出") +
                    (admin ? tr("管理后台。") : tr("此邮箱。"))
                  : view === 'disable'
                    ? tr("关闭后，所有备用恢复码都会失效，下次登录将不再需要验证器。")
                    : tr("换发后，所有旧备用恢复码都会失效。")}
              </p>
              <div className="credential">
                <KeyRound size={17} aria-hidden />
                <input
                  name="currentPassword"
                  type={show ? 'text' : 'password'}
                  required
                  maxLength={1024}
                  aria-label={label}
                  autoComplete="current-password"
                  disabled={busy}
                  autoCapitalize="none"
                  autoFocus={view !== 'begin'}
                  placeholder={tr("当前") + inlineLabel}
                  spellCheck={false}
                  defaultValue={admin ? preview?.adminKey : undefined}
                />
                <PasswordEye label={inlineLabel} visible={show} onToggle={() => toggle(!show)} disabled={busy} />
              </div>
            </>
          )}
          {view !== 'begin' && <FactorInput value={code} onChange={enter} disabled={busy} setup={scan} />}
          {error && (
            <p className="pref-error" role="alert">
              {error}
            </p>
          )}
          <div className="aeris-panel-actions">
            <button type="button" disabled={busy} onClick={close}>
              {view === 'begin' || scan ? tr("取消") : tr("返回")}
            </button>
            <button type="submit" disabled={busy} className={view === 'disable' ? 'panel-danger' : 'panel-primary'}>
              {busy && <LoaderCircle className="login-busy" />}
              {view === 'begin'
                ? tr("绑定验证器")
                : scan
                  ? tr("验证并开启")
                  : view === 'disable'
                    ? tr("确认关闭")
                    : tr("换发备用码")}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
