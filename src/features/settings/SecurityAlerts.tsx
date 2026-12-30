import { t as tr, language, deviceText } from '../../locales/i18n.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { KeyRound, MailCheck, ShieldAlert } from 'lucide-react'
import { request } from '../../services/remote'
import type { Mailbox } from '../../domain/model'

export type SecurityAlert = {
  id: string
  at: number
  read: boolean
  label?: string
  kind: 'failures' | 'backup' | 'migration'
}
const getEvents = () => ({
  failures: [tr("短时间内多次登录失败"), ShieldAlert],
  backup: [tr("使用了备用恢复码"), KeyRound],
  migration: [tr("已切换到 OAuth 登录"), MailCheck],
} as const)

// During an upgrade an older server can still include routine sign-ins.
export function securityEvents(alerts: SecurityAlert[]) {
  const events = getEvents()
  return alerts.filter(row => Object.hasOwn(events, row.kind))
}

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
          const alert = securityEvents(alerts).find((row) => !row.read)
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

export function SecurityFeed({ alerts, open, onSeen }: {
  alerts: SecurityAlert[]
  open: boolean
  onSeen: (ids: string[]) => void
}) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (!open || !list.current || !alerts.some(row => !row.read)) return
    // The settings dialog mounts closed sections too. Only acknowledge
    // entries the user actually saw, never a background refresh or a new ID.
    const visible = new Set<string>()
    let timer: number | undefined
    function schedule() {
      window.clearTimeout(timer)
      if (document.hidden || !visible.size) return
      timer = window.setTimeout(() => {
        if (!document.hidden) onSeen([...visible])
        visible.clear()
      }, 400)
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.eventId!
        if (entry.intersectionRatio >= .6) visible.add(id)
        else visible.delete(id)
      }
      schedule()
    }, { threshold: .6 })
    list.current.querySelectorAll('[data-read=false]').forEach(row => observer.observe(row))
    document.addEventListener('visibilitychange', schedule)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [open, alerts, onSeen])

  const events = getEvents()
  return (
    <div className="pref-device-events">
      <h3>{tr("安全提醒")}</h3>
      <ul className="pref-alert-feed" ref={list}>
        {alerts.map(alert => {
          const [title, Glyph] = events[alert.kind]
          const date = new Date(alert.at)
          return (
            <li key={alert.id} data-event-id={alert.id} data-read={alert.read}>
              <Glyph size={16} aria-hidden />
              <div>
                {title}
                <small>
                  {alert.label && deviceText(alert.label) + ' · '}
                  <time dateTime={date.toISOString()}>{date.toLocaleString(language(), { hour12: false })}</time>
                </small>
              </div>
            </li>
          )
        })}
      </ul>
      <p>{tr("如果不是本人操作，请检查登录设备、下线陌生设备并修改密码。")}</p>
    </div>
  )
}
