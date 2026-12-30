import { t as tr, language, deviceText } from './i18n.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, KeyRound, MailCheck, ShieldAlert, Smartphone } from 'lucide-react'
import { request } from './remote'
import type { Mailbox } from './model'

export type SecurityAlert = {
  id: string
  at: number
  read: boolean
  label?: string
  kind: 'device' | 'failures' | 'backup' | 'migration'
}
const getEvents = () => ({
  device: [tr("新浏览器登录"), Smartphone],
  failures: [tr("短时间内多次登录失败"), ShieldAlert],
  backup: [tr("使用了备用恢复码"), KeyRound],
  migration: [tr("已切换到 OAuth 登录"), MailCheck],
} as const)

// Watch only the active inbox. This read does not extend the mail session,
// expose messages, or depend on notification permission for incoming mail.
export function useSecurityAlerts({ id, email }: Mailbox, enabled: boolean, paused: boolean) {
  const [latest, setLatest] = useState<{ account: string; alert: SecurityAlert }>()
  const notified = useRef(new Map<string, string>())
  useEffect(() => {
    if (!enabled || paused) {
      setLatest(undefined)
      return
    }
    let controller: AbortController | undefined
    function read() {
      if (document.hidden || controller) return
      const { signal } = (controller = new AbortController())
      request<{ alerts: SecurityAlert[] }>({ id, email }, 'account/alerts', {}, signal)
        .then(({ alerts }) => {
          if (signal.aborted) return
          const alert = alerts.find((row) => !row.read)
          setLatest(alert ? { account: id, alert } : undefined)
        })
        .catch(() => {})
        .finally(() => {
          controller = undefined
        })
    }
    read()
    const timer = window.setInterval(read, 60_000)
    document.addEventListener('visibilitychange', read)
    return () => {
      controller?.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [id, email, enabled, paused])
  const alert = latest?.account === id && enabled ? latest.alert : undefined
  const announce = useCallback(() => {
    if (!alert || notified.current.get(id) === alert.id) return
    notified.current.set(id, alert.id)
    return getEvents()[alert.kind][0]
  }, [alert, id])
  return { alert, announce }
}

export function SecurityFeed({
  alerts,
  disabled,
  seen,
}: {
  alerts: SecurityAlert[]
  disabled: boolean
  seen: () => void
}) {
  return (
    <>
      {!alerts.length ? (
        <p>{tr("暂无安全提醒。新浏览器登录或连续验证失败时，会在这里提醒你。")}</p>
      ) : (
        <>
          <p>{tr("如果不是本人操作，请检查登录设备、下线陌生设备并修改密码。")}</p>
          <ul className="pref-alert-feed">
            {alerts.map((alert) => {
              const [title, Glyph] = getEvents()[alert.kind]
              const date = new Date(alert.at)
              return (
                <li key={alert.id} data-read={alert.read}>
                  <Glyph size={16} aria-hidden />
                  <div>
                    {title}
                    {alert.read ? '' : " " + tr("· 未读")}
                    <small>
                      {alert.label && deviceText(alert.label) + ' · '}
                      <time dateTime={date.toISOString()}>{date.toLocaleString(language(), { hour12: false })}</time>
                    </small>
                  </div>
                </li>
              )
            })}
          </ul>
          {alerts.some((a) => !a.read) && (
            <div className="aeris-panel-actions">
              <button type="button" disabled={disabled} onClick={seen}>
                <Check />
                {tr("全部标为已读")}
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}
