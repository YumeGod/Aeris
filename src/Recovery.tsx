import { useState, type FormEvent } from 'react'
import { StepAction, StepFeedback, StepHeader } from './LoginStep'
import { PasswordEye } from './PasswordEye'
import { runtime } from './persistence'
import { request } from './remote'

function SecretField({ confirm, busy }: { confirm?: boolean; busy: boolean }) {
  const [visible, setVisible] = useState(false)
  const label = confirm ? '确认新密码' : '新密码'
  const id = confirm ? 'recover-confirm' : 'recover-password'
  return <div>
    <label htmlFor={id}>{label}</label>
    <div className="connect-password">
      <input id={id} name={confirm ? 'confirm' : 'password'} type={visible ? 'text' : 'password'}
        required maxLength={256} autoComplete="new-password" readOnly={busy}
        placeholder={confirm ? '再次输入新密码' : '至少 12 个字符'} />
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
  const providers = runtime.providers.map(p => p === 'google' ? 'Google' : 'Microsoft').join(' 或 ')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || disabled) return
    const data = new FormData(event.currentTarget)
    const newPassword = String(data.get('password'))
    if (Array.from(newPassword).length < 12) return setProblem('新密码至少需要 12 个字符。')
    if (data.get('confirm') !== newPassword) return setProblem('两次输入的密码不一致。')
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
    <StepHeader title="找回密码" back={back} busy={false}>
      请联系 @{domain} 的邮箱管理员重设密码。重设后，请在所有邮件客户端更新登录密码。
    </StepHeader>
    <button type="button" className="flow-submit liquid-control primary" data-track="submit" onClick={back}>返回登录</button>
  </>
  return <form method="post" aria-label="找回密码" onSubmit={submit} onChange={() => setProblem('')}>
    <StepHeader title="找回密码" back={back} busy={busy}>
      {disabled ? '暂时无法自助找回密码，请联系邮箱管理员重设。' :
        own ? '重设邮箱密码后，其他邮件客户端也需更新密码。' :
          domain && !email.includes('@') ? '输入完整邮箱地址和预先保存的恢复密钥。' : '仅重设 Aeris 登录密码，原邮箱密码不变。'}
    </StepHeader>
    <div className="connect-body connect-second">
      <label>邮箱地址<input type="email" name="username" data-track="first" placeholder="完整邮箱地址"
        autoComplete="username" autoCapitalize="none" dir="ltr" spellCheck={false} value={email}
        onChange={e => setEmail(e.currentTarget.value)} required maxLength={254} readOnly={busy}/></label>
      <div className="recovery-fields" inert={disabled}>
        <div>
          <label>恢复密钥<input type="password" data-track="second" name="key" placeholder="在账户设置中保存的一次性密钥"
            autoComplete="off" spellCheck={false} required maxLength={128} disabled={disabled} readOnly={busy}/></label>
          <SecretField busy={busy}/><SecretField busy={busy} confirm/>
        </div>
      </div>
      {!own && providers && <p>用 {providers} 绑定的邮箱，也可返回登录页重新授权，登录后 5 分钟内在账户设置中重设密码。</p>}
    </div>
    <StepFeedback inline message={problem}/>
    {disabled ? <button type="button" className="flow-submit liquid-control primary" data-track="submit" onClick={back}>返回登录</button> :
      <StepAction busy={busy}>重设密码</StepAction>}
  </form>
}
