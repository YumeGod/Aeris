import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Check, ChevronDown, LoaderCircle } from 'lucide-react'
import { PasswordEye } from './PasswordEye'
import type { Mailbox } from './model'
import { preview } from './preview'
import { MailError, request } from './remote'

const fields = [
  ['currentPassword', '当前密码', '输入当前密码'],
  ['newPassword', '新密码', '至少 12 个字符'],
  ['confirm', '确认新密码', '再次输入新密码'],
] as const
type Field = typeof fields[number][0]
type Problem = { field?: Field; message: string }

export function PasswordSettings({ account, disabled, saving, onSaving, onRelogin, beforeChange }: {
  account: Mailbox
  onRelogin: (reason: string) => void
  beforeChange: () => Promise<void>
  disabled: boolean
  saving: boolean
  onSaving: (value: boolean) => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const [open, setOpen] = useState(false)
  const [visible, setVisible] = useState<Field>()
  const [problem, setProblem] = useState<Problem>()
  const [saved, setSaved] = useState(false)
  const mailbox = account.remote?.passwordMode === 'mailbox'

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
      input.focus()
      input.select()
    } else if (problem) {
      form.current.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [problem, saved, open])

  function toggle() {
    form.current?.reset()
    setVisible(undefined)
    setProblem(undefined)
    setSaved(false)
    if (open) trigger.current?.focus()
    setOpen(!open)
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
    const currentPassword = String(data.get('currentPassword'))
    const newPassword = String(data.get('newPassword'))
    if (!currentPassword) return setProblem({ field: 'currentPassword', message: '请填写当前密码。' })
    if (Array.from(newPassword).length < 12 || !newPassword.trim())
      return setProblem({ field: 'newPassword', message: '请设置至少 12 个字符的新密码。' })
    if (currentPassword === newPassword)
      return setProblem({ field: 'newPassword', message: '新密码不能与当前密码相同。' })
    if (data.get('confirm') !== newPassword)
      return setProblem({ field: 'confirm', message: '两次输入的新密码不一致。' })

    setVisible(undefined)
    setProblem(undefined)
    onSaving(true)
    try {
      await beforeChange()
      const result = await request<{ changed: true; relogin?: boolean }>(account, 'account/password', { currentPassword, newPassword })
      form.current?.reset()
      if (result.relogin) return onRelogin('密码已修改，请用新密码重新登录。')
      setOpen(false)
      setSaved(true)
    } catch (error) {
      const code = error instanceof MailError ? error.code : undefined
      if (error instanceof MailError && code === 'DISCONNECTED') return onRelogin(error.message)
      if (code === 'PASSWORD_UNKNOWN') form.current?.reset()
      setProblem({
        field: code === 'CURRENT_PASSWORD' ? 'currentPassword' : code === 'PASSWORD_POLICY' ? 'newPassword' : undefined,
        message: error instanceof Error ? error.message : '修改失败，请稍后重试。',
      })
    } finally {
      onSaving(false)
    }
  }

  return <>
    <button type="button" ref={trigger} className="pref-link pref-edit-connection pref-password-toggle"
      disabled={disabled} aria-expanded={open} aria-controls={id} onClick={toggle} onKeyDown={cancel}>
      修改密码
      <span aria-live="polite">{saved && <><Check aria-hidden/>密码已修改</>}<ChevronDown aria-hidden/></span>
    </button>
    <div id={id} className="pref-password pref-advanced" inert={!open} aria-hidden={!open} onKeyDown={cancel}>
      <div className="pref-advanced-inner">
        {account.remote?.passwordMode === 'unavailable' ? (
          <p className="pref-password-content">管理员尚未启用此邮箱的密码修改功能。</p>
        ) : <form ref={form} method="post" aria-label="修改密码" className="pref-password-content"
          noValidate onSubmit={submit} onInput={() => setProblem(undefined)} aria-busy={saving}>
          <p>{preview && '本地模拟 · '}{mailbox ? '修改此邮箱的登录密码。' : '仅修改 Aeris 密码，原邮箱密码不变。'}其他设备需重新登录。</p>
          <input hidden readOnly name="username" value={account.email} autoComplete="username"/>
          {fields.map(([name, label, placeholder]) => (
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
              <button type="button" onClick={toggle} disabled={disabled}>取消</button>
              <button type="submit" className="panel-primary" disabled={disabled}>
                {saving ? <><LoaderCircle className="login-busy" aria-hidden/>正在保存</> : '保存新密码'}
              </button>
            </div>
          </div>
        </form>}
      </div>
    </div>
  </>
}
