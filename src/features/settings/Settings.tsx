import { t as tr } from '../../locales/i18n.ts'
import { Choice } from '../../components/Choice'
import { useDisclosure } from '../../motion/transitions'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Brush, Settings2, UserRound, X } from 'lucide-react'
import { Icon } from '../../components/Controls'
import { AccountSettings, type AccountConfirmation } from './AccountSettings'
import { AppearanceSettings } from './AppearanceSettings'
import { MailPreferences, type MailTopic } from './MailPreferences'
import type { Controls } from './SettingsRow'
import { AutomationSettings } from './AutomationSettings'
import type { ApplyExistingRule } from '../../services/mailRules'
import { vaultUsage } from '../../services/persistence'
import { useDialog } from '../../components/dialog'
import { GlassDialog } from '../../components/GlassDialog'
import { PanelConfirmation } from '../../components/PanelConfirmation'
import { defaultPreferences, type Mailbox, type Preferences } from '../../domain/model'
import './settings.css'

export type { MailTopic }
export { PanelConfirmation }

interface SettingsProps {
  applyExistingRule: ApplyExistingRule
  openSecurity?: boolean
  account: Mailbox
  managed: boolean
  beforeChange: () => Promise<void>
  onRelogin: (reason: string) => void
  onRename: (name: string) => void
  onRemoved: () => void
  night: boolean
  onChange: (next: Preferences) => void
  onClose: () => void
  canEditConnection: boolean
  onConnect: () => void
  onDisconnect: () => Promise<void>
  hosted: boolean
  onLogout: () => Promise<void>
  onRemove: () => Promise<void>
  connected?: boolean
}

type SettingsPage = 'general' | 'account' | 'appearance'

export function Settings({
  applyExistingRule,
  openSecurity,
  account,
  managed,
  beforeChange,
  onRelogin,
  onRename,
  onRemoved,
  night,
  onChange,
  onClose,
  canEditConnection,
  onConnect,
  onDisconnect,
  onRemove,
  hosted,
  onLogout,
  connected,
}: SettingsProps) {
  const prefs = account.prefs
  const provider = account.remote && 'provider' in account.remote ? account.remote.provider : undefined
  const service = provider === 'google' ? 'Google' : provider === 'microsoft' ? 'Microsoft' : undefined
  const panel = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const imageButton = useRef<HTMLButtonElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const [section, setSection] = useState<SettingsPage>(openSecurity ? 'account' : 'general')
  const [topic, setTopic] = useState<MailTopic>()
  const [accountConfirmation, setAccountConfirmation] = useState<AccountConfirmation>()
  const [expanded, setExpanded] = useState(false)
  const advanced = useDisclosure(expanded)
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState<'disconnect' | 'remove' | 'account'>()
  const [failure, setFailure] = useState<{ action: 'disconnect' | 'remove'; message: string }>()
  const [restored, setRestored] = useState(false)
  const [wallError, setWallError] = useState('')
  const [thumbnail, setThumbnail] = useState('')
  const request = useRef(0)
  const latest = useRef(prefs)
  useDialog(panel)

  useLayoutEffect(() => {
    latest.current = prefs
  }, [prefs])
  useLayoutEffect(() => {
    if (failure) panel.current?.querySelector('.pref-account-error')?.scrollIntoView({ block: 'nearest' })
  }, [failure])
  useLayoutEffect(() => {
    return () => {
      request.current++
    }
  }, [account.id])

  useLayoutEffect(() => {
    const url = prefs.wallpaper ? URL.createObjectURL(prefs.wallpaper) : ''
    setThumbnail(url)
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [prefs.wallpaper])

  useEffect(() => {
    if (!restored) return
    const timer = window.setTimeout(() => setRestored(false), 1800)
    return () => window.clearTimeout(timer)
  }, [restored])

  useLayoutEffect(() => {
    if (expanded && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      advanced.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [expanded])

  function apply(patch: Partial<Preferences>) {
    setRestored(false)
    if ('background' in patch) {
      request.current++
      setWallError('')
    }
    onChange({ ...latest.current, ...patch })
  }

  async function changeAccount(action: 'disconnect' | 'remove') {
    const run = action === 'disconnect' ? onDisconnect : hosted ? onLogout : onRemove
    if (pending) return
    if (action === 'remove') request.current++
    setPending(action)
    setFailure(undefined)
    try {
      await run()
    } catch (error) {
      setFailure({ action, message: (error instanceof Error && error.message) || tr("操作失败，请稍后重试。") })
    } finally {
      setPending(undefined)
    }
  }

  function revealDisclosure(element: HTMLElement) {
    if (!scroll.current || !element.matches('.pref-password') || element.closest('[inert]') || element.contains(document.activeElement)) return
    const trigger = element.previousElementSibling
    if (!trigger || trigger.getAttribute('aria-expanded') !== 'true') return
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    if (element.clientHeight + trigger.clientHeight >= scroll.current.clientHeight) {
      trigger.scrollIntoView({ block: 'start', behavior })
    } else {
      element.scrollIntoView({ block: 'nearest', behavior })
    }
  }

  async function chooseImage(file: File) {
    const id = ++request.current
    const url = URL.createObjectURL(file)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      if (id !== request.current) return
      if (hosted) {
        const { bytes, limit } = vaultUsage({ ...account, prefs: { ...latest.current, background: 'wallpaper', wallpaper: file } })
        if (bytes > limit - 32 * 1024) {
          setWallError(tr("本站资料空间不足，请换一张较小的壁纸或清理草稿附件。"))
          return
        }
      }
      apply({ wallpaper: file, background: 'wallpaper' })
    } catch {
      if (id === request.current) setWallError(tr("无法打开这张图片，请换一张 JPG、PNG 或 WebP 图片。"))
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  function restoreAppearance() {
    request.current++
    setWallError('')
    setRestored(true)
    onChange({ ...prefs, ...defaultPreferences, wallpaper: undefined })
  }

  const mailControls: Controls<MailTopic> = {
    section: topic,
    disabled: !!pending,
    toggle: key => setTopic(current => current === key ? undefined : key),
  }

  const loginManagement = (
    <section className="pref-data" aria-label={tr("账户数据")}>
      <h3>{hosted ? tr("当前浏览器") : tr("本地数据")}</h3>
      <button type="button" className="sign-out" disabled={!!pending} onClick={() => setConfirming(true)}>
        {pending === 'remove' ? tr("正在处理…") : hosted ? tr("退出所有账户") : tr("移除本机账户")}
      </button>
      <p>{hosted ? tr("仅退出此浏览器中登录的邮箱，保留已绑定的账户和已保存的资料。") : tr("断开连接会清除本次会话的登录凭据。已缓存的邮件、附件和草稿会保留在本机。")}</p>
      {failure?.action === 'remove' && (
        <p role="alert" className="pref-error pref-account-error">
          {failure.message}
        </p>
      )}
    </section>
  )

  return (
    <GlassDialog
      className="aeris-settings"
      ref={panel}
      aria-labelledby="pref-title"
      aria-describedby="pref-account"
      locked={!!pending} onRequestClose={onClose}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="pref-body" data-locked={!!pending}>
        <header className="aeris-panel-head">
          <div>
            <h2 id="pref-title">{tr("设置")}</h2>
            <p id="pref-account">
              {account.label} · {account.email}
            </p>
          </div>
          <Icon label={tr("关闭设置")} icon={X} onClick={onClose} disabled={!!pending} />
        </header>
        <Choice<SettingsPage> navigation label={tr("设置分类")} value={section}
          disabled={!!pending} choices={[
            ['general', tr("常规"), <Settings2 aria-hidden/>],
            ['account', tr("账户与安全"), <UserRound aria-hidden/>],
            ['appearance', tr("外观"), <Brush aria-hidden/>],
          ]} onSelect={value => {
            scroll.current?.scrollTo({ top: 0, behavior: 'instant' })
            setExpanded(false)
            setTopic(undefined)
            setSection(value)
          }}/>
        <div className="pref-scroll" ref={scroll}
            onTransitionEnd={event => {
              if (event.propertyName === 'grid-template-rows' && event.target instanceof HTMLElement)
                revealDisclosure(event.target)
            }}
            onClick={event => {
              if (event.target instanceof Element && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                const element = event.target.closest('button[aria-controls]')?.nextElementSibling
                if (element instanceof HTMLElement) requestAnimationFrame(() => revealDisclosure(element))
              }
            }}>
          <div className="pref-pages">
            <div className="pref-general-page" inert={section !== 'general'}>
              <section className="pref-connection" aria-label={tr("常规")}>
                <MailPreferences prefs={prefs} controls={mailControls} apply={apply} />
                <div className="pref-rule" />
                <AutomationSettings account={account} apply={apply} controls={mailControls}
                  disabled={!!pending} connected={!!connected} applyExistingRule={applyExistingRule}
                  onBusy={value => setPending(value ? 'account' : undefined)}/>
              </section>
            </div>
            <div className="pref-account-page" inert={section !== 'account'}>
              <section className="pref-connection" aria-label={tr("账户与安全")}>
                <span role="status" data-online={connected}>
                  {connected === undefined ? tr("正在检查连接…") : connected ? tr("已连接") : tr("已断开")}
                  {service && <span>{service}</span>}
                </span>
                {connected && (
                  <button type="button" className="sign-out" disabled={!!pending} onClick={() => void changeAccount('disconnect')}>
                    {pending === 'disconnect' ? tr("正在断开…") : hosted ? tr("退出此账户") : tr("断开连接")}
                  </button>
                )}
                {canEditConnection && <button type="button" className="pref-link pref-edit-connection" disabled={!!pending} onClick={onConnect}>
                  {tr("修改邮箱连接")} <span>IMAP / SMTP</span>
                </button>}
                {managed && (connected || pending === 'account') && <AccountSettings openSecurity={openSecurity}
                  account={account} active={section === 'account'} disabled={!!pending}
                  onRelogin={onRelogin} beforeChange={beforeChange}
                  onRename={onRename} onRemoved={onRemoved} confirm={setAccountConfirmation}
                  onBusy={value => setPending(value ? 'account' : undefined)}
                />}
                {!canEditConnection && connected === false && (
                  <button type="button" className="pref-link" disabled={!!pending} onClick={onConnect}>
                    {tr("重新连接")}
                  </button>
                )}
                {failure?.action === 'disconnect' && (
                  <p role="alert" className="pref-error pref-account-error">
                    {failure.message}
                  </p>
                )}
              </section>
              {loginManagement}
            </div>
            <div className="pref-appearance-page" inert={section !== 'appearance'}>
              <AppearanceSettings
                prefs={prefs}
                night={night}
                apply={apply}
                expanded={expanded}
                advanced={advanced}
                onToggle={() => setExpanded(!expanded)}
                wallpaper={{ input, imageButton, thumbnail, wallError, chooseImage }}
                restored={restored}
                onRestore={restoreAppearance}
              />
            </div>
          </div>
        </div>
      </div>
      {accountConfirmation && <PanelConfirmation
        className="pref-confirm" title={accountConfirmation.title} action={accountConfirmation.action}
        onDismiss={() => setAccountConfirmation(undefined)} onConfirm={accountConfirmation.run}>
        {accountConfirmation.detail}
      </PanelConfirmation>}
      {confirming && (
        <PanelConfirmation
          className="pref-confirm"
          title={hosted ? tr("退出所有邮箱？") : tr("从本机移除此账户？")}
          action={hosted ? tr("确认退出") : tr("确认移除")}
          onDismiss={() => setConfirming(false)}
          onConfirm={() => void changeAccount('remove')}
        >
          {hosted ? tr("此浏览器中的所有邮箱都将退出。再次使用时需要重新登录。") : <>{tr("将清除")} <bdi>{account.email}</bdi>{' '}
          {tr("在本机的邮件缓存、草稿、附件、标签和设置。未发送的草稿无法恢复，服务器上的邮件不会受到影响。")}</>}
        </PanelConfirmation>
      )}
    </GlassDialog>
  )
}
