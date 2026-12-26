import { useDisclosure } from './transitions'
import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type FormEvent, type KeyboardEvent, type ReactNode,
} from 'react'
import {
  Check, ChevronDown, Copy, Download, LoaderCircle, Monitor, RefreshCw, Smartphone,
} from 'lucide-react'
import type { Mailbox } from './model'
import { PasswordEye } from './PasswordEye'
import { PasswordSettings } from './PasswordSettings'
import { vaultUsage } from './persistence'
import { MailError, request } from './remote'
import './accountSettings.css'

type Session = { label: string; createdAt: number }
type Device = Session & { id: string; current: boolean; lastActiveAt: number }
type Access = {
  devices: Device[]
  history: Session[]
  recovery: boolean
  hasRecovery: boolean
  oauthVerified: boolean
}
type Section = 'name' | 'password' | 'devices' | 'recovery' | 'data'
type Action = 'rename' | 'password' | 'recover' | 'revoke' | 'export' | 'remove'
export type AccountConfirmation = { title: string; detail: ReactNode; action: string; run: () => void }

type Props = {
  account: Mailbox
  active: boolean
  disabled: boolean
  beforeChange: () => Promise<void>
  onBusy: (value: boolean) => void
  onRelogin: (reason: string) => void
  onRemoved: () => void
  onRename: (name: string) => void
  confirm: (prompt: AccountConfirmation) => void
}

const dateTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
function displayTime(value: number) { return dateTime.format(new Date(value)) }
function describe(error: unknown) { return error instanceof Error ? error.message : '操作失败，请稍后重试。' }

async function exportAccount(account: Mailbox) {
  const { version, data } = await request<{ version: number; data: object | null }>(account, 'vault/read')
  // Export only the user snapshot, never credentials, device IDs, or the mail profile.
  const exportedAt = new Date().toISOString()
  const json = JSON.stringify({ exportedAt, email: account.email, name: account.name, version, data }, null, 2)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  link.download = 'Aeris-' + exportedAt.slice(0, 10) + '.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
}

type Controls<T extends string = Section> = { section?: T; disabled: boolean; toggle: (section: T) => void }
export function Row<T extends string>({ controls, name, label, detail, children }: {
  controls: Controls<T>; name: T; label: string; detail?: ReactNode; children: ReactNode
}) {
  const id = useId()
  const open = controls.section === name
  const disclosure = useDisclosure(open)
  const trigger = useRef<HTMLButtonElement>(null)
  const previous = useRef(open)
  useLayoutEffect(() => {
    if (previous.current && !controls.section) trigger.current?.focus({ preventScroll: true })
    previous.current = open
  }, [open, controls.section])
  function cancel(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    if (!controls.disabled) {
      controls.toggle(name)
      trigger.current?.focus()
    }
  }
  return <>
    <button type="button" className="pref-link pref-edit-connection pref-password-toggle" ref={trigger}
      aria-expanded={open} aria-controls={id} aria-label={label} aria-describedby={id + 'detail'} disabled={controls.disabled}
      onClick={() => controls.toggle(name)} onKeyDown={cancel}>
      {label}
      <span aria-live="polite"><bdi id={id + 'detail'}>{detail}</bdi><ChevronDown aria-hidden/></span>
    </button>
    <div ref={disclosure} id={id} className="pref-password pref-advanced" inert={!open} aria-hidden={!open} onKeyDown={cancel}>
      <div className="pref-advanced-inner">
        <div className="pref-password-content">{children}</div>
      </div>
    </div>
  </>
}

function Verify({ account, disabled, onSubmit, button, destructive, busy, onCancel, onInput }: {
  account: Mailbox; disabled: boolean; onSubmit: (password: string) => void
  button: string; destructive?: boolean; busy: boolean; onCancel: () => void; onInput: () => void
}) {
  const id = useId()
  const [visible, setVisible] = useState(false)
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (disabled) return
    const password = String(new FormData(e.currentTarget).get('currentPassword') ?? '')
    if (!password) return
    setVisible(false)
    onSubmit(password)
  }
  return <form className="pref-auth-form" onSubmit={submit} method="post" aria-label={button} onInput={onInput}>
    <input type="hidden" name="username" value={account.email} autoComplete="username"/>
    <div className="credential">
      <label htmlFor={id}>{account.remote?.passwordMode ? '邮箱密码' : 'Aeris 密码'}</label>
      <input type={visible ? 'text' : 'password'} id={id} name="currentPassword" autoFocus={destructive}
        autoComplete="current-password" spellCheck={false} required maxLength={1024}
        disabled={disabled} autoCapitalize="none" autoCorrect="off" placeholder="输入当前密码"/>
      <PasswordEye label="当前密码" visible={visible} disabled={disabled} onToggle={() => setVisible(!visible)} />
    </div>
    <div className="aeris-panel-actions">
      <button type="button" disabled={disabled} onClick={onCancel}>取消</button>
      <button type="submit" className={destructive ? 'panel-danger' : 'panel-primary'} disabled={disabled}>
        {busy && <LoaderCircle aria-hidden className="login-busy"/>}{button}
      </button>
    </div>
  </form>
}

function RecoveryKey({ value, onDone }: { value: string; onDone: () => void }) {
  const shown = useRef<HTMLElement>(null)
  const [copied, setCopied] = useState<'done' | 'manual'>()
  useLayoutEffect(() => { shown.current?.focus() }, [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied('done')
    } catch {
      if (shown.current) {
        const range = document.createRange()
        range.selectNodeContents(shown.current)
        window.getSelection()?.removeAllRanges()
        window.getSelection()?.addRange(range)
        setCopied('manual')
      }
    }
  }
  return <>
    <p>恢复密钥仅显示一次，请保存在安全的地方。有效期一年，使用或修改密码后失效。</p>
    <code ref={shown} className="pref-recovery-key" dir="ltr" tabIndex={-1}>{value}</code>
    {copied === 'manual' && <p role="alert">请手动复制上方密钥。</p>}
    <div className="aeris-panel-actions">
      <button type="button" onClick={copy} aria-live="polite">
        {copied === 'done' ? <><Check aria-hidden/>已复制</> : <><Copy aria-hidden/>复制密钥</>}
      </button>
      <button type="button" className="panel-primary" onClick={onDone}>我已保存</button>
    </div>
  </>
}

function Devices({ access, disabled, loading, refresh, revoke }: {
  access?: Access; disabled: boolean; loading: boolean; refresh: () => void; revoke: (device?: Device) => void
}) {
  const id = useId()
  const [history, setHistory] = useState(false)
  const logins = useDisclosure(history)
  const others = access?.devices.filter(device => !device.current) ?? []
  return <>
    {access && <ul className="pref-device-list">
      {access.devices.map(device => {
        const DeviceIcon = /android|iphone|手机|ipad/i.test(device.label) ? Smartphone : Monitor
        return <li key={device.id}>
          <DeviceIcon aria-hidden/>
          <div>
            <bdi>{device.label}</bdi>
            <small title={'登录于 ' + displayTime(device.createdAt)}>最近活动 {displayTime(device.lastActiveAt)}</small>
          </div>
          {device.current ? <span>当前设备</span> : <div className="aeris-panel-actions">
            <button type="button" disabled={disabled || loading} onClick={() => revoke(device)}
              aria-label={'下线 ' + device.label + ' · ' + displayTime(device.createdAt)}>下线</button>
          </div>}
        </li>
      })}
    </ul>}
    <div className="aeris-panel-actions">
      <button type="button" onClick={refresh} disabled={disabled || loading}>
        <RefreshCw className={loading ? 'login-busy' : ''} aria-hidden/>{loading ? '正在刷新' : '刷新'}
      </button>
      {others.length > 0 && <button type="button" onClick={() => revoke()} disabled={disabled || loading}>下线其他设备</button>}
    </div>
    {!!access?.history?.length && <div>
      <button type="button" className="pref-expand" aria-expanded={history} aria-controls={id}
        onClick={() => setHistory(!history)}>最近登录记录<ChevronDown aria-hidden/></button>
      <div ref={logins} className="pref-advanced" id={id} inert={!history} aria-hidden={!history}>
        <div className="pref-advanced-inner">
          <ul className="pref-device-list pref-logins">
            {access.history.map((item, index) => <li key={index}>
              <bdi>{item.label}</bdi><time dateTime={new Date(item.createdAt).toISOString()}>{displayTime(item.createdAt)}</time>
            </li>)}
          </ul>
        </div>
      </div>
    </div>}
  </>
}

export function AccountSettings({
  account, active, disabled, beforeChange, onBusy, onRelogin, onRemoved, onRename, confirm,
}: Props) {
  const id = useId()
  const [section, setSection] = useState<Section>()
  const [access, setAccess] = useState<Access>()
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [pending, setPending] = useState<Action>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<Action>()
  const [name, setName] = useState(account.name)
  const [key, setKey] = useState('')
  const [removing, setRemoving] = useState(false)
  const seq = useRef(0)
  const alert = useRef<HTMLParagraphElement>(null)
  const startRemoval = useRef<HTMLButtonElement>(null)
  const wasRemoving = useRef(false)
  const usage = useMemo(() => vaultUsage(account), [account])
  const domain = !!account.remote?.passwordMode
  const removal = domain ? '移除本站资料' : '解除绑定'

  async function refresh() {
    const n = ++seq.current
    setLoading(true)
    setLoadError('')
    try {
      const result = await request<Access>(account, 'account/devices')
      if (n === seq.current) setAccess(result)
    } catch (err) {
      if (n !== seq.current) return
      if (err instanceof MailError && err.code === 'DISCONNECTED') return onRelogin(err.message)
      setLoadError(describe(err))
    } finally {
      if (n === seq.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (active) void refresh()
    return () => { seq.current++ }
  }, [active, account.id])
  useLayoutEffect(() => {
    if (!active) close()
  }, [active])
  useLayoutEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [error])
  useLayoutEffect(() => {
    if (wasRemoving.current && !removing && section === 'data') startRemoval.current?.focus()
    wasRemoving.current = removing
  }, [section, removing])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(undefined), 2000)
    return () => window.clearTimeout(timer)
  }, [notice])

  function close() {
    setSection(undefined)
    setRemoving(false)
    setError('')
    setNotice(undefined)
  }
  const controls: Controls = {
    section, disabled,
    toggle(next) {
      if (disabled) return
      close()
      if (section === next) return
      setName(account.name)
      setSection(next)
      if ((next === 'devices' || next === 'recovery') && !loading) void refresh()
    },
  }
  async function run(action: Action, job: () => Promise<void>) {
    if (disabled || pending) return
    setPending(action)
    onBusy(true)
    setError('')
    setNotice(undefined)
    let showingKey = false
    try {
      await job()
      showingKey = action === 'recover'
      if (action === 'rename' || action === 'export' || action === 'revoke') setNotice(action)
    } catch (err) {
      if (err instanceof MailError && err.code === 'DISCONNECTED') return onRelogin(err.message)
      setError(describe(err))
    } finally {
      setPending(undefined)
      // Keep the dialog open until the user acknowledges their one-time backup.
      if (!showingKey) onBusy(false)
    }
  }

  function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!name.trim() || name.trim() === account.name || section !== 'name') return
    void run('rename', async () => {
      const result = await request<{ name: string }>(account, 'account/rename', { name: name.trim() })
      onRename(result.name)
      close()
    })
  }
  function revoke(device?: Device) {
    const target = device ? device.label + ' · 登录于 ' + displayTime(device.createdAt) : '所有其他设备'
    confirm({
      title: device ? '下线此设备？' : '下线其他设备？',
      detail: <><bdi>{target}</bdi> 将退出 <bdi>{account.email}</bdi>。当前设备和其他邮箱不受影响。</>,
      action: '确认下线',
      run: () => void run('revoke', async () => {
        const result = await request<Access>(account, 'account/revoke', { device: device?.id ?? 'others' })
        setAccess(result)
      }),
    })
  }
  function recover(currentPassword: string) {
    if (section !== 'recovery' || !access?.recovery || loading) return
    const create = () => void run('recover', async () => {
      const result = await request<{ key: string }>(account, 'account/recovery-key', { currentPassword })
      if (!result.key) throw new Error('未收到恢复密钥，请重新生成。')
      setAccess({ ...access, hasRecovery: true })
      setKey(result.key)
    })
    if (!access.hasRecovery) create()
    else confirm({
      title: '更换恢复密钥？',
      detail: '生成新密钥后，旧密钥将立即失效。请及时保存新密钥。',
      action: '确认更换', run: create,
    })
  }
  function remove(currentPassword: string) {
    if (section !== 'data' || !removing) return
    confirm({
      title: removal + '？',
      detail: <>将从所有设备退出 <bdi>{account.email}</bdi>，永久删除此账户在 Aeris 的草稿、附件、通讯录、标签、设置和登录资料。原邮箱和其中的邮件将保留。</>,
      action: '确认移除',
      run: () => void run('remove', async () => {
        await beforeChange()
        const result = await request<{ removed: true }>(account, 'account/remove', { currentPassword })
        if (!result.removed) throw new Error('未能确认移除结果，请重新登录检查。')
        onRemoved()
      }),
    })
  }

  const errorMessage = error && <p ref={alert} className="pref-error" role="alert">{error}</p>
  const status = loadError && <p className="pref-error" role="alert">{loadError}</p>
  const size = usage.bytes < 1024 ** 2 ? Math.ceil(usage.bytes / 1024) + ' KiB' : (usage.bytes / 1024 ** 2).toFixed(1) + ' MiB'
  const quota = size + ' / ' + (usage.limit / 1024 ** 2) + ' MiB'
  const recoveryState = !access ? loading ? '正在检查' : '待检查' :
    access.recovery ? access.hasRecovery ? '已设置密钥' : '未设置密钥' : '联系管理员'

  return <>
    <Row controls={controls} name="name" label="发件人名称" detail={notice === 'rename' ? '名称已保存' : account.name}>
      <form className="pref-auth-form" onSubmit={rename}>
        <p>通过此账户发送邮件时，收件人会看到这个名称。</p>
        <div className="credential">
          <label htmlFor={id}>显示名称</label>
          <input type="text" id={id} name="name" dir="auto" maxLength={80} autoComplete="name" placeholder="输入发件人名称"
            required disabled={section !== 'name'} readOnly={disabled} value={name}
            onChange={e => { setName(e.target.value); setError('') }}/>
        </div>
        {section === 'name' && errorMessage}
        <div className="aeris-panel-actions">
          <button type="button" disabled={disabled} onClick={close}>取消</button>
          <button type="submit" className="panel-primary" disabled={disabled || !name.trim() || name.trim() === account.name}>
            {pending === 'rename' && <LoaderCircle aria-hidden className="login-busy"/>}保存名称
          </button>
        </div>
      </form>
    </Row>
    <PasswordSettings account={account} disabled={disabled || (!!account.remote?.provider && !access && loading)}
      saving={pending === 'password'} beforeChange={beforeChange}
      open={section === 'password'} onToggle={() => controls.toggle('password')} onRelogin={onRelogin}
      onSaving={value => { onBusy(value); setPending(value ? 'password' : undefined) }}
      oauthVerified={!!access?.oauthVerified}
      onExpired={() => setAccess(previous => previous && { ...previous, oauthVerified: false })}
      onChanged={() => {
        close()
        setAccess(previous => previous && { ...previous, oauthVerified: false, hasRecovery: false })
        void refresh()
      }}/>
    <Row controls={controls} name="recovery" label="账户恢复" detail={recoveryState}>
      {key ? <RecoveryKey value={key} onDone={() => { setKey(''); onBusy(false); close() }}/> :
        loadError ? <>
          {status}
          <div className="aeris-panel-actions"><button type="button" onClick={refresh}>重试</button></div>
        </> : !access ? <p>正在检查恢复方式…</p> :
          !access.recovery ? <p>暂时无法自助找回密码，请联系邮箱管理员重设。</p> : <>
            <p>忘记{domain ? '邮箱' : ' Aeris '}密码时，可用恢复密钥重设密码。密钥一年内可使用一次，修改密码后失效。</p>
            <Verify key={String(section === 'recovery')} account={account} disabled={disabled || loading || section !== 'recovery'}
              onSubmit={recover} onCancel={close} onInput={() => setError('')}
              button={access.hasRecovery ? '更换恢复密钥' : '生成恢复密钥'} busy={pending === 'recover'}/>
            {section === 'recovery' && errorMessage}
          </>}
    </Row>
    <Row controls={controls} name="devices" label="登录设备" detail={notice === 'revoke' ? '已下线' : access && access.devices.length + ' 台'}>
      {status}
      <Devices access={access} disabled={disabled} loading={loading} refresh={refresh} revoke={revoke}/>
      {section === 'devices' && errorMessage}
    </Row>
    <Row controls={controls} name="data" label="账户资料" detail={quota}>
      <div className="pref-storage" role="meter" aria-label="本站资料用量" aria-valuenow={Math.min(usage.limit, usage.bytes)}
        aria-valuemin={0} aria-valuemax={usage.limit} aria-valuetext={quota}>
        <span style={{ width: Math.min(100, 100 * usage.bytes / usage.limit) + '%' }}/>
      </div>
      {removing ? <>
        <p>移除后将永久删除此账户的本站资料。原邮箱和其中的邮件会保留。请输入当前密码以继续。</p>
        <Verify account={account} disabled={disabled} onSubmit={remove} onCancel={() => { setRemoving(false); setError('') }}
          onInput={() => setError('')} button={removal} destructive busy={pending === 'remove'}/>
      </> : <>
        <p>导出的 JSON 包含本站保存的草稿、附件、通讯录、标签和个人设置，不含邮箱密码。文件未加密，请妥善保管。</p>
        <div className="aeris-panel-actions" aria-live="polite">
          <button type="button" ref={startRemoval} disabled={disabled} className="panel-danger" onClick={() => { setRemoving(true); setError('') }}>{removal}</button>
          <button type="button" disabled={disabled} className="panel-primary" onClick={() => void run('export', async () => {
            await beforeChange()
            await exportAccount(account)
          })}>
            {pending === 'export' ? <LoaderCircle aria-hidden className="login-busy"/> : <Download aria-hidden/>}
            {notice === 'export' ? '已开始下载' : '导出资料'}
          </button>
        </div>
      </>}
      {section === 'data' && errorMessage}
    </Row>
  </>
}
