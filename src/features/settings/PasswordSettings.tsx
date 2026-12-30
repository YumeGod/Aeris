import { t as tr } from '../../locales/i18n.ts'
import { useDisclosure } from '../../motion/transitions'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Check, ChevronDown, KeySquare, LoaderCircle } from 'lucide-react'
import { PasswordEye } from '../../components/PasswordEye'
import type { Mailbox } from '../../domain/model'
import { preview } from '../../services/preview'
import { MailError, request } from '../../services/remote'

const getFields = () => [
  ['currentPassword', tr("当前密码"), tr("输入当前密码")],
  ['newPassword', tr("新密码"), tr("至少 12 个字符")],
  ['confirm', tr("确认新密码"), tr("再次输入新密码")],
] as const
type Field = ReturnType<typeof getFields>[number][0]
type Problem = { field?: Field; message: string }

export function PasswordSettings({ account, disabled, saving, onSaving, onRelogin, beforeChange,
  open, onToggle, oauthVerified, onExpired, onChanged }: {
  account: Mailbox
  onRelogin: (reason: string) => void
  beforeChange: () => Promise<void>
  disabled: boolean
  saving: boolean
  onSaving: (value: boolean) => void
  open: boolean
  onToggle: () => void
  oauthVerified: boolean
  onExpired: () => void
  onChanged: () => void
}) {
  const id = useId()
  const disclosure = useDisclosure(open)
  const trigger = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const [visible, setVisible] = useState<Field>()
  const [problem, setProblem] = useState<Problem>()
  const [saved, setSaved] = useState(false)
  const mailbox = account.remote?.passwordMode === 'mailbox'
  const provider = account.remote?.provider === 'google' ? 'Google' : 'Microsoft'
  const verified = oauthVerified && !!account.remote?.provider

  useLayoutEffect(() => {
    if (open) return
    form.current?.reset()
    setVisible(undefined)
    setProblem(undefined)
  }, [open])

  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(false), 3600)
    return () => window.clearTimeout(timer)
  }, [saved])

  useLayoutEffect(() => {
    if (saved) trigger.current?.focus()
    if (!open || !form.current) return
    if (problem?.field) {
      const input = form.current.elements.namedItem(problem.field) as HTMLInputElement
      input?.focus()
      input?.select()
    } else if (problem) {
      form.current.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [problem, saved, open])

  function toggle() {
    setSaved(false)
    if (open) trigger.current?.focus()
    onToggle()
  }

  function cancel(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    if (!disabled) toggle()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || !open) return
    const data = new FormData(event.currentTarget)
    const currentPassword = String(data.get('currentPassword') ?? '')
    const newPassword = String(data.get('newPassword'))
    if (!verified && !currentPassword) return setProblem({ field: 'currentPassword', message: tr("请填写当前密码。") })
    if (Array.from(newPassword).length < 12 || !newPassword.trim())
      return setProblem({ field: 'newPassword', message: tr("请设置至少 12 个字符的新密码。") })
    if (currentPassword === newPassword)
      return setProblem({ field: 'newPassword', message: tr("新密码不能与当前密码相同。") })
    if (data.get('confirm') !== newPassword)
      return setProblem({ field: 'confirm', message: tr("两次输入的新密码不一致。") })

    setVisible(undefined)
    setProblem(undefined)
    onSaving(true)
    try {
      await beforeChange()
      const result = await request<{ changed: true; relogin?: boolean }>(account, 'account/password',
        verified ? { newPassword, oauthVerified: true } : { currentPassword, newPassword })
      form.current?.reset()
      if (result.relogin) return onRelogin(tr("密码已修改，请用新密码重新登录。"))
      onChanged()
      setSaved(true)
    } catch (error) {
      const code = error instanceof MailError ? error.code : undefined
      if (error instanceof MailError && code === 'DISCONNECTED') return onRelogin(error.message)
      if (code === 'OAUTH_EXPIRED') {
        onExpired()
        return setProblem({ field: 'currentPassword', message: provider + " " + tr("验证已过期。请输入当前 Aeris 密码，或重新授权后再试。") })
      }
      if (code === 'PASSWORD_UNKNOWN') form.current?.reset()
      setProblem({
        field: code === 'CURRENT_PASSWORD' ? 'currentPassword' : code === 'PASSWORD_POLICY' ? 'newPassword' : undefined,
        message: error instanceof Error ? error.message : tr("修改失败，请稍后重试。"),
      })
    } finally {
      onSaving(false)
    }
  }

  return <>
    <button type="button" ref={trigger} aria-label={tr("修改密码")} className="pref-link pref-edit-connection pref-password-toggle"
      disabled={disabled} aria-expanded={open} aria-controls={id} onClick={toggle} onKeyDown={cancel}>
      <KeySquare aria-hidden />{tr("修改密码")}
      <span aria-live="polite">
        {saved ? <><Check aria-hidden/>{tr("密码已修改")}</> : verified ? provider + " " + tr("已验证") : mailbox ? tr("邮箱密码") : account.remote?.passwordMode !== 'unavailable' && tr("Aeris 密码")}
        <ChevronDown aria-hidden/>
      </span>
    </button>
    <div ref={disclosure} id={id} className="pref-password pref-advanced" inert={!open} aria-hidden={!open} onKeyDown={cancel}>
      <div className="pref-advanced-inner">
        {account.remote?.passwordMode === 'unavailable' ? (
          <p className="pref-password-content">{tr("管理员尚未启用此邮箱的密码修改功能。")}</p>
        ) : <form ref={form} method="post" aria-label={tr("修改密码")} className="pref-password-content"
          noValidate onSubmit={submit} onInput={() => setProblem(undefined)} aria-busy={saving}>
          <p>{preview && tr("本地模拟 ·") + " "}{verified && tr('已通过 {provider} 验证，可直接设置新密码。', { provider })}
            {mailbox ? tr("修改此邮箱的登录密码。") : tr("仅修改 Aeris 密码，原邮箱密码不变。")}{tr("其他设备需重新登录，已有恢复密钥将失效。")}</p>
          <input hidden readOnly name="username" value={account.email} autoComplete="username"/>
          {getFields().map(([name, label, placeholder]) => verified && name === 'currentPassword' ? null : (
            <div className="credential" key={name}>
              <label htmlFor={id + name}>{label}</label>
              <input id={id + name} name={name} placeholder={placeholder} type={visible === name ? 'text' : 'password'}
                disabled={!open} readOnly={disabled} required spellCheck={false} autoCapitalize="none" autoCorrect="off"
                maxLength={name === 'currentPassword' ? 1024 : 256}
                autoComplete={name === 'currentPassword' ? 'current-password' : 'new-password'}
                aria-invalid={problem?.field === name} aria-describedby={problem?.field === name ? id + 'error' : undefined}/>
              <PasswordEye label={label} visible={visible === name} disabled={disabled}
                onToggle={() => setVisible(visible === name ? undefined : name)} />
            </div>
          ))}
          <div className="pref-password-footer">
            <p className="pref-error" role="alert" id={id + 'error'}>{problem?.message}</p>
            <div className="aeris-panel-actions">
              <button type="button" onClick={toggle} disabled={disabled}>{tr("取消")}</button>
              <button type="submit" className="panel-primary" disabled={disabled}>
                {saving ? <><LoaderCircle className="login-busy" aria-hidden/>{tr("正在保存")}</> : tr("保存新密码")}
              </button>
            </div>
          </div>
        </form>}
      </div>
    </div>
  </>
}
