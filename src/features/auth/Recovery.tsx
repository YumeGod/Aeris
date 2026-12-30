import { t as tr } from '../../locales/i18n.ts'
import { useState, type FormEvent } from 'react'
import { StepAction, StepFeedback, StepHeader } from './LoginStep'
import { PasswordEye } from '../../components/PasswordEye'
import { runtime } from '../../services/persistence'
import { request } from '../../services/remote'

function SecretField({ confirm, busy }: { confirm?: boolean; busy: boolean }) {
  const [visible, setVisible] = useState(false)
  const label = confirm ? tr("确认新密码") : tr("新密码")
  const id = confirm ? 'recover-confirm' : 'recover-password'
  return <div>
    <label htmlFor={id}>{label}</label>
    <div className="connect-password">
      <input id={id} name={confirm ? 'confirm' : 'password'} type={visible ? 'text' : 'password'}
        required maxLength={256} autoComplete="new-password" readOnly={busy}
        placeholder={confirm ? tr("再次输入新密码") : tr("至少 12 个字符")} />
      <PasswordEye tip label={label} visible={visible} disabled={busy} onToggle={() => setVisible(!visible)}/>
    </div>
  </div>
}

export function Recovery({ address, back, done }: { address: string; back: () => void; done: (email: string) => void }) {
  const [email, setEmail] = useState(address)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const { domain, domainRecovery, allowImap } = runtime.login!
  const domainOnly = !!domain && !allowImap && !runtime.providers.length
  const own = domainOnly || !!domain && email.trim().toLowerCase().endsWith('@' + domain)
  const disabled = own && !domainRecovery
  const providers = runtime.providers.map(p => p === 'google' ? 'Google' : 'Microsoft').join(" " + tr("或") + " ")
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || disabled) return
    const data = new FormData(event.currentTarget)
    const newPassword = String(data.get('password'))
    if (Array.from(newPassword).length < 12) return setProblem(tr("新密码至少需要 12 个字符。"))
    if (data.get('confirm') !== newPassword) return setProblem(tr("两次输入的密码不一致。"))
    setBusy(true)
    try {
      await request(null, 'account/recover', { email: email.trim(), key: String(data.get('key')).trim(), newPassword })
      done(email.trim())
    } catch (err) {
      setProblem((err as Error).message)
      setBusy(false)
    }
  }
  if (domainOnly && disabled) return <>
    <StepHeader title={tr("找回密码")} back={back} busy={false}>
      {tr("请联系 @")}{domain} {tr("的邮箱管理员重设密码。重设后，请在所有邮件客户端更新登录密码。")}
    </StepHeader>
    <button type="button" className="flow-submit liquid-control primary" data-track="submit" onClick={back}>{tr("返回登录")}</button>
  </>
  return <form method="post" aria-label={tr("找回密码")} onSubmit={submit} onChange={() => setProblem('')}>
    <StepHeader title={tr("找回密码")} back={back} busy={busy}>
      {disabled ? tr("暂时无法自助找回密码，请联系邮箱管理员重设。") :
        own ? tr("重设邮箱密码后，其他邮件客户端也需更新密码。") :
          domain && !email.includes('@') ? tr("输入完整邮箱地址和预先保存的恢复密钥。") : tr("仅重设 Aeris 登录密码，原邮箱密码不变。")}
    </StepHeader>
    <div className="connect-body connect-second">
      <label>{tr("邮箱地址")}<input type="email" name="username" data-track="first" placeholder={tr("完整邮箱地址")}
        autoComplete="username" autoCapitalize="none" dir="ltr" spellCheck={false} value={email}
        onChange={e => setEmail(e.currentTarget.value)} required maxLength={254} readOnly={busy}/></label>
      <div className="recovery-fields" inert={disabled}>
        <div>
          <label>{tr("恢复密钥")}<input type="password" data-track="second" name="key" placeholder={tr("在账户设置中保存的一次性密钥")}
            autoComplete="off" spellCheck={false} required maxLength={128} disabled={disabled} readOnly={busy}/></label>
          <SecretField busy={busy}/><SecretField busy={busy} confirm/>
        </div>
      </div>
      {!own && providers && <p>{tr("用")} {providers} {tr("绑定的邮箱，也可返回登录页重新授权，登录后 5 分钟内在账户设置中重设密码。")}</p>}
    </div>
    <StepFeedback inline message={problem}/>
    {disabled ? <button type="button" className="flow-submit liquid-control primary" data-track="submit" onClick={back}>{tr("返回登录")}</button> :
      <StepAction busy={busy}>{tr("重设密码")}</StepAction>}
  </form>
}
