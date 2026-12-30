import { t as tr } from '../../locales/i18n.ts'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { ArrowUpRight, LoaderCircle } from 'lucide-react'
import { FactorInput } from './FactorPanel'
import { ProviderIcon } from '../auth/Login'
import { PasswordEye } from '../../components/PasswordEye'
import { hasProtectedDrafts, runtime } from '../../services/persistence'
import { preview } from '../../services/preview'
import { MailError, request } from '../../services/remote'
import type { Mailbox, Provider } from '../../domain/model'
import './migration.css'

type Props = {
  account: Mailbox
  factor: boolean
  disabled: boolean
  beforeChange: () => Promise<void>
  onBusy: (busy: boolean) => void
  onRelogin: (reason: string) => void
  onCancel: () => void
}

const labels = { google: 'Google', microsoft: 'Microsoft' }
const origins = { google: 'https://accounts.google.com', microsoft: 'https://login.microsoftonline.com' }

export function Migration({ account, factor, disabled, beforeChange, onBusy, onRelogin, onCancel }: Props) {
  const { providers } = runtime
  const id = useId()
  const [provider, select] = useState<Provider>(() => {
    const preferred = /@(outlook|hotmail|live|msn)\./i.test(account.email) ? 'microsoft' : 'google'
    return providers.includes(preferred) ? preferred : providers[0]
  })
  const [shown, show] = useState(false)
  const [pending, busy] = useState(false)
  const [code, enter] = useState('')
  const [problem, setProblem] = useState('')
  const alert = useRef<HTMLParagraphElement>(null)
  const locked = disabled || pending
  useLayoutEffect(() => {
    if (problem) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [problem])

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (locked) return
    const form = e.currentTarget
    const data = new FormData(form)
    show(false)
    setProblem('')
    busy(true)
    onBusy(true)
    try {
      await beforeChange()
      if (hasProtectedDrafts()) throw new Error(tr("请先恢复尚未保存的草稿，再切换登录方式。"))
      const { url } = await request<{ url: string }>(account, 'account/migrate', {
        provider,
        currentPassword: data.get('currentPassword'),
        ...(factor && { code }),
      })
      const target = new URL(url)
      const allowed = preview
        ? target.origin === location.origin && target.pathname === '/api/mail/oauth/' + provider + '/callback'
        : target.origin === origins[provider]
      if (!allowed) throw new Error(tr("无法打开授权页，请检查站点配置。"))
      form.reset()
      enter('')
      window.location.assign(target.href)
    } catch (error) {
      busy(false)
      onBusy(false)
      if (error instanceof MailError && error.code === 'DISCONNECTED') return onRelogin(error.message)
      setProblem(error instanceof Error ? error.message : tr("暂时无法切换登录方式。"))
    }
  }

  if (!providers.length || !account.remote || account.remote.provider || account.remote.passwordMode) return null
  return (
    <form
      method="post"
      className="pref-auth-form pref-migration"
      aria-label={tr("切换登录方式")}
      onSubmit={submit}
      onInput={() => setProblem('')}
    >
      {providers.length > 1 && (
        <div
          className="pref-choices"
          role="radiogroup"
          aria-label={tr("选择授权服务")}
          style={{ '--pref-count': providers.length, '--pref-index': providers.indexOf(provider) } as CSSProperties}
        >
          <i className="pref-selection" aria-hidden />
          {providers.map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="provider"
                value={value}
                checked={provider === value}
                disabled={locked}
                onChange={() => select(value)}
              />
              <span>
                <ProviderIcon provider={value} />
                {labels[value]}
              </span>
            </label>
          ))}
        </div>
      )}
      <p>
        {tr("请在")} {labels[provider]} {tr("授权同一邮箱")} <bdi>{account.email}</bdi>{tr("。成功后会替换原连接、退出其他设备，保留 Aeris 密码和全部站内资料。")}
      </p>
      <input name="username" type="hidden" autoComplete="username" value={account.email} />
      <div className="credential">
        <label htmlFor={id}>{tr("Aeris 密码")}</label>
        <input
          id={id}
          name="currentPassword"
          type={shown ? 'text' : 'password'}
          placeholder={tr("输入当前密码")}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          required
          autoComplete="current-password"
          disabled={locked}
          maxLength={1024}
        />
        <PasswordEye visible={shown} label={tr("当前密码")} onToggle={() => show(!shown)} disabled={locked} />
      </div>
      {factor && <FactorInput value={code} onChange={enter} disabled={locked} />}
      {problem && (
        <p className="pref-error" ref={alert} role="alert">
          {problem}
        </p>
      )}
      <div className="aeris-panel-actions">
        <button type="button" onClick={onCancel} disabled={locked}>
          {tr("取消")}
        </button>
        <button type="submit" className="panel-primary" disabled={locked}>
          {pending ? <LoaderCircle className="login-busy" aria-hidden /> : <ArrowUpRight aria-hidden />}
          {tr("前往")} {labels[provider]}
        </button>
      </div>
    </form>
  )
}
