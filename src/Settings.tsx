import { t as tr } from './i18n.ts'
import { Choice } from './Choice'
import { useDisclosure } from './transitions'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  Check,
  Bell,
  Brush,
  Cloud,
  MailOpen,
  Settings2,
  Signature,
  Undo2,
  ChevronDown,
  Image as ImageIcon,
  Monitor,
  Moon,
  RotateCcw,
  Sun,
  UserRound,
  Trash2,
  X,
} from 'lucide-react'
import { Icon } from './Controls'
import { desktopAvailable } from './incoming'
import { AccountSettings, Row, type Controls, type AccountConfirmation } from './AccountSettings'
import { AutomationSettings } from './AutomationSettings'
import type { ApplyExistingRule } from './mailRules'
import { runtime, vaultUsage } from './persistence'
import { dismissDialog, useDialog } from './dialog'
import { defaultPreferences, type Mailbox, type Preferences } from './model'
import './settings.css'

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

/** Keep the editor mounted underneath and the destructive action out of initial focus. */
export function PanelConfirmation({
  className,
  title,
  children,
  action,
  onConfirm,
  onDismiss,
}: {
  className: string
  title: ReactNode
  children: ReactNode
  action: string
  onConfirm: () => void
  onDismiss: () => void
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const description = useId()
  useDialog(panel)

  function dismiss(confirmed = false) {
    dismissDialog(panel.current, () => {
      panel.current?.close()
      if (confirmed) onConfirm()
      onDismiss()
    })
  }

  return (
    <dialog
      ref={panel}
      className={'aeris-panel liquid-surface panel-confirm ' + className}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={heading}
      aria-describedby={description}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss()
      }}
    >
      <div className="panel-warning">
        <h2 id={heading}>{title}</h2>
        <p id={description}>{children}</p>
        <div className="aeris-panel-actions">
          <button type="button" onClick={() => dismiss()}>
            {tr("取消")}
          </button>
          <button type="button" className="panel-danger" onClick={() => dismiss(true)}>
            {action}
          </button>
        </div>
      </div>
    </dialog>
  )
}

type SettingsPage = 'general' | 'account' | 'appearance'
export type MailTopic = 'signature' | 'alerts' | 'reading' | 'drafts' | 'undo' | 'rules' | 'vacation'
type Alerts = NonNullable<Preferences['notifications']>
const alertNames = { get off() { return tr("未开启") }, get inbox() { return tr("站内") }, get desktop() { return tr("桌面") } }

function MailPreferences({ prefs, controls, apply }: {
  prefs: Preferences; controls: Controls<MailTopic>; apply: (patch: Partial<Preferences>) => void
}) {
  const { disabled } = controls
  const format = prefs.readingFormat ?? 'html'
  const imageHint = useId()
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const mode = prefs.notifications ?? 'inbox'
  const current = mode === 'desktop' && !desktopAvailable() ? 'inbox' : mode
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  async function select(value: Alerts) {
    setError('')
    if (value === 'desktop' && !desktopAvailable()) {
      if (typeof Notification === 'undefined' || !window.isSecureContext)
        return setError(tr("当前浏览器或连接不支持桌面通知。"))
      setWaiting(true)
      try {
        const permission = await Notification.requestPermission()
        if (!active.current) return
        if (permission !== 'granted') return setError(permission === 'denied'
          ? tr("请在浏览器的网站权限中允许通知，再选择桌面。") : tr("未获得通知权限，已保留原设置。"))
      } catch { return setError(tr("此设备暂时无法开启桌面通知。")) }
      finally { setWaiting(false) }
    }
    apply({ notifications: value })
  }
  return <>
    <Row controls={controls} icon={MailOpen} name="reading" label={tr("邮件阅读")} detail={format === 'plain' ? tr("纯文本") : 'HTML'}>
      <Choice<'html' | 'plain'> label={tr("正文格式")} value={format} disabled={disabled}
        choices={[['html', 'HTML'], ['plain', tr("纯文本")]]} onSelect={readingFormat => apply({ readingFormat })} />
      <button type="button" className="pref-line pref-weather" role="switch" aria-describedby={imageHint}
        aria-checked={format === 'html' && prefs.externalImages !== false}
        disabled={disabled || format === 'plain'} onClick={() => apply({ externalImages: prefs.externalImages === false })}>
        <span>{tr("自动显示外部图片")}</span><span className="pref-toggle" aria-hidden />
      </button>
      <p id={imageHint} className="pref-reading-hint">
        <span aria-hidden={format === 'plain'}>{tr("开启后，图片来源可能获知你的 IP 地址和打开时间。垃圾邮件不加载外部图片。")}</span>
        <span aria-hidden={format !== 'plain'}>{tr("纯文本模式不加载图片，仍可查看邮件附件。")}</span>
      </p>
    </Row>
    <Row controls={controls} icon={Bell} name="alerts" label={tr("新邮件通知")} detail={alertNames[current]}>
      <Choice<Alerts> label={tr("提醒方式")} value={current} onSelect={select} disabled={disabled || waiting}
        choices={[['off', alertNames.off], ['inbox', alertNames.inbox], ['desktop', alertNames.desktop]]} />
      <p>{waiting ? tr("请在浏览器中确认通知权限。") : current === 'off' ? tr("关闭提醒后仍会定期同步邮件。")
        : current === 'desktop' ? tr("页面在后台时发送桌面通知。关闭页面后停止提醒。")
        : mode === 'desktop' ? tr("本机尚未允许桌面通知，暂用站内提醒。") : tr("浏览当前邮箱时，新邮件提醒会出现在页面底部。")}</p>
      {error && <p role="alert" className="pref-error">{error}</p>}
      <button type="button" className="pref-line pref-weather" role="switch" aria-checked={!!prefs.notificationPreview}
        disabled={disabled || current === 'off'} onClick={() => apply({ notificationPreview: !prefs.notificationPreview })}>
        <span>{tr("显示发件人和主题")}</span><span className="pref-toggle" aria-hidden />
      </button>
    </Row>
    <div className="pref-rule" />
    <Row controls={controls} icon={Signature} name="signature" label={tr("邮件签名")} detail={prefs.signature?.trim() ? tr("已启用") : tr("未设置")}>
      <label className="credential pref-signature-field">
        <textarea aria-label={tr("签名内容")} placeholder={tr("姓名、职务或联系方式")} rows={3} maxLength={2000}
          disabled={disabled} value={prefs.signature ?? ''} dir="auto"
          onChange={event => apply({ signature: event.target.value })} />
      </label>
      <button type="button" className="pref-line pref-weather" role="switch" aria-checked={!!prefs.signatureReplies}
        disabled={disabled} onClick={() => apply({ signatureReplies: !prefs.signatureReplies })}>
        <span>{tr("回复和转发也添加签名")}</span><span className="pref-toggle" aria-hidden />
      </button>
      <p>{tr("自动添加到新邮件末尾。清空签名即可停用，已有草稿保持原样。")}</p>
    </Row>
    <Row controls={controls} icon={Cloud} name="drafts" label={tr("草稿同步")}
      detail={prefs.syncDrafts === false ? tr("仅 Aeris") : tr("同步至原邮箱")}>
      <Choice navigation label={tr("草稿保存位置")} disabled={disabled} value={prefs.syncDrafts === false ? 'local' : 'imap'}
        choices={[['local', tr("仅 Aeris")], ['imap', tr("同步至原邮箱")]]}
        onSelect={value => apply({ syncDrafts: value === 'imap' })} />
      <p>{prefs.syncDrafts === false ? tr("新编辑的草稿仅保存在 Aeris。原邮箱中已有的草稿会保留。")
        : tr("新建或修改的草稿和附件也会保存到原邮箱，方便在其他客户端续写。不支持同步时仅保存在 Aeris。")}</p>
    </Row>
    {runtime.outbox && <Row controls={controls} icon={Undo2} name="undo" label={tr("撤销发送")}
      detail={prefs.undoSeconds ? prefs.undoSeconds + " " + tr("秒") : tr("未开启")}>
      <Choice navigation label={tr("等待时间")} disabled={disabled} value={String(prefs.undoSeconds || 0)}
        choices={[['0',tr("未开启")],['5',tr("5 秒")],['10',tr("10 秒")],['20',tr("20 秒")],['30',tr("30 秒")]]}
        onSelect={value => apply({ undoSeconds: Number(value) })}/>
      <p>{tr("普通邮件在等待结束后投递。期间可以撤销，邮件会回到草稿箱。定时邮件可在指定时间前取消。")}</p>
    </Row>}
  </>
}

const getGlassSettings = () => [
  ['transparency', tr("玻璃透明度"), 0.2],
  ['blur', tr("模糊程度"), 0.2],
  ['waveStrength', tr("点击水波"), 1],
  ['highlightStrength', tr("动态高光"), 1],
] as const

function Slider({
  label,
  value,
  defaultValue,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  unit = '%',
}: {
  label: string
  value: number
  defaultValue: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  unit?: string
}) {
  const id = useId()
  const progress = (n: number) => ((n - min) / (max - min)) * 100 + '%'
  const current = Math.round(value * 10) / 10
  const isDefault = current === defaultValue
  const spokenUnit = unit === ' px' ? " " + tr("像素") : unit
  return (
    <div className="pref-line">
      <label htmlFor={id}>{label}</label>
      <span className="pref-range">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={current}
          aria-label={label}
          aria-valuetext={current + spokenUnit}
          onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
          style={{
            '--pref-progress': progress(current),
            '--pref-tick': progress(defaultValue),
          } as CSSProperties}
        />
        <button
          type="button"
          className="pref-value"
          aria-label={tr('将{label}恢复为默认值 {value}{unit}', { label, value: defaultValue, unit: spokenUnit })}
          title={tr('默认值 {value}{unit}', { value: defaultValue, unit }) + (isDefault ? '' : tr('，轻点恢复'))}
          aria-disabled={isDefault}
          tabIndex={isDefault ? -1 : 0}
          onClick={() => !isDefault && onChange(defaultValue)}
        >
          <RotateCcw aria-hidden />
          {current}{unit}
        </button>
      </span>
    </div>
  )
}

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

  const backgrounds: [Preferences['background'], string][] = [
    ['glow', tr("雨霁")],
    ['aurora', tr("水光")],
    ['mist', tr("烟雨")],
    ['dusk', tr("晚汐")],
    ['plain', tr("纯色")],
  ]
  if (prefs.wallpaper) backgrounds.push(['wallpaper', tr("自定")])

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
    <dialog
      className="aeris-panel liquid-surface aeris-settings"
      ref={panel}
      aria-labelledby="pref-title"
      aria-describedby="pref-account"
      onCancel={(e) => {
        e.preventDefault()
        if (!pending) onClose()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (!pending && e.target === e.currentTarget) onClose()
      }}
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
              <div className="pref-swatches" role="radiogroup" aria-label={tr("背景")}>
                {backgrounds.map(([background, name]) => (
                  <label key={background}>
                    <input
                      type="radio"
                      name="background"
                      value={background}
                      checked={prefs.background === background}
                      onChange={() => apply({ background })}
                    />
                    <span className="pref-swatch" data-background={background} data-night={night}>
                      {background === 'wallpaper' && thumbnail && <img src={thumbnail} alt="" />}
                    </span>
                    <span className="pref-caption">
                      {name}
                      <Check aria-hidden />
                    </span>
                  </label>
                ))}
              </div>
              <Choice<Preferences['theme']>
                label={tr('外观主题')}
                value={prefs.theme}
                choices={[
                  ['light', tr("浅色"), <Sun />],
                  ['dark', tr("深色"), <Moon />],
                  ['system', tr("跟随系统"), <Monitor />],
                ]}
                onSelect={(theme) => apply({ theme })}
              />
              <button
                type="button"
                role="switch"
                aria-checked={prefs.rain}
                className="pref-line pref-weather"
                aria-label={tr("微雨")}
                aria-describedby="pref-rain-description"
                onClick={() => apply({ rain: !prefs.rain })}
              >
                <span>
                  {tr("微雨")}<small id="pref-rain-description">{tr("读信和写信时自动停雨")}</small>
                </span>
                <span className="pref-toggle" aria-hidden />
              </button>
              <div className="pref-rule" />
              <Slider
                label={tr("正文字号")}
                min={14}
                max={22}
                unit=" px"
                defaultValue={defaultPreferences.fontSize}
                value={prefs.fontSize}
                onChange={(fontSize) => apply({ fontSize })}
              />
              <Choice<Preferences['density']>
                label={tr("列表密度")}
                value={prefs.density}
                choices={[
                  ['comfortable', tr("舒适")],
                  ['compact', tr("紧凑")],
                ]}
                onSelect={(density) => apply({ density })}
              />
              <div className="pref-rule" />
              <button
                type="button"
                className="pref-expand"
                aria-expanded={expanded}
                aria-controls="pref-advanced"
                onClick={() => setExpanded(!expanded)}
              >
                {tr("高级外观")} <ChevronDown />
              </button>
              <div
                id="pref-advanced"
                className="pref-advanced"
                ref={advanced}
                inert={!expanded}
                onTransitionEnd={(event) => {
                  if (
                    expanded &&
                    event.target === event.currentTarget &&
                    event.propertyName === 'grid-template-rows' &&
                    !event.currentTarget.contains(document.activeElement) &&
                    !event.currentTarget.matches(':active')
                  ) {
                    event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
                  }
                }}
              >
                <div className="pref-advanced-inner">
                  <div className="pref-line pref-wallpaper">
                    <span>{tr("自定义壁纸")}</span>
                    <div className="pref-image-actions">
                      <input
                        type="file"
                        aria-label={tr("选择壁纸")}
                        accept="image/*"
                        hidden
                        ref={input}
                        onChange={(e) => {
                          const file = e.currentTarget.files?.[0]
                          e.currentTarget.value = ''
                          if (file) void chooseImage(file)
                        }}
                      />
                      <button
                        type="button"
                        ref={imageButton}
                        className="pref-image"
                        onClick={() => input.current?.click()}
                      >
                        {thumbnail ? <img src={thumbnail} alt="" /> : <ImageIcon />}
                        {prefs.wallpaper ? tr("更换图片") : tr("选择图片")}
                      </button>
                      {prefs.wallpaper && (
                        <Icon
                          icon={Trash2}
                          className="trash-action"
                          label={tr("移除壁纸")}
                          onClick={() => {
                            apply({
                              wallpaper: undefined,
                              background: prefs.background === 'wallpaper' ? defaultPreferences.background : prefs.background,
                            })
                            imageButton.current?.focus()
                          }}
                        />
                      )}
                    </div>
                  </div>
                  {wallError && (
                    <p className="pref-error" role="alert">
                      {wallError}
                    </p>
                  )}
                  {getGlassSettings().map(([key, label, step]) => (
                    <Slider
                      key={key}
                      label={label}
                      value={prefs[key]}
                      step={step}
                      defaultValue={defaultPreferences[key]}
                      onChange={(value) => apply({ [key]: value })}
                    />
                  ))}
                  <button
                    type="button"
                    className="pref-default"
                    aria-live="polite"
                    onClick={() => {
                      request.current++
                      setWallError('')
                      setRestored(true)
                      onChange({ ...prefs, ...defaultPreferences, wallpaper: undefined })
                    }}
                  >
                    {restored ? (
                      <>
                        <Check /> {tr("已恢复默认外观")}
                      </>
                    ) : (
                      <>
                        <RotateCcw /> {tr("恢复默认外观")}
                      </>
                    )}
                  </button>
                </div>
              </div>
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
    </dialog>
  )
}
