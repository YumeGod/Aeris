import { useEffect, useId, useRef, useState } from 'react'
import { Bell, Cloud, MailOpen, Signature, Undo2 } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import { Choice } from '../../components/Choice'
import type { Preferences } from '../../domain/model'
import { desktopAvailable } from '../../services/incoming'
import { runtime } from '../../services/persistence'
import { Row, type Controls } from './SettingsRow'

export type MailTopic = 'signature' | 'alerts' | 'reading' | 'drafts' | 'undo' | 'rules' | 'vacation'
type Alerts = NonNullable<Preferences['notifications']>
const alertNames = { get off() { return tr("未开启") }, get inbox() { return tr("站内") }, get desktop() { return tr("桌面") } }

export function MailPreferences({ prefs, controls, apply }: {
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
