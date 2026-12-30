import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { Draft, Folder, Mailbox, Message } from '../domain/model'
import type { Job } from '../features/agenda/planner'
import type { Section, useAgenda } from '../features/agenda/useAgenda'
import { useSecurityAlerts } from '../features/settings/SecurityAlerts'
import { t as tr } from '../locales/i18n'
import { arrivalText } from '../services/incoming'
import { runtime } from '../services/persistence'

export interface Notice {
  job?: Job
  agenda?: Section
  text: string
  undo?: { id: string; folder: Folder; previousFolder?: Message['previousFolder']; reopen: boolean }
  resumeId?: string
  incoming?: string[]
  security?: boolean
}

export type Arrivals = { account: string; ids: string[] }

interface AlertOptions {
  box: Mailbox
  pauseAlerts: boolean
  arriving: boolean
  connected: boolean
  settingsOpen: boolean
  writing?: Draft
  plans: ReturnType<typeof useAgenda>
  arrivals?: Arrivals
  setArrivals: (value?: Arrivals) => void
  notice?: Notice
  setNotice: Dispatch<SetStateAction<Notice | undefined>>
  hoveredToast?: Notice
  focusedToast?: Notice
}

export function useMailboxAlerts({
  box, pauseAlerts, arriving, connected, settingsOpen, writing, plans,
  arrivals, setArrivals, notice, setNotice, hoveredToast, focusedToast,
}: AlertOptions) {
  const { id, prefs } = box
  // Finish the previous action (especially Undo) before showing new mail.
  // Keep only IDs until display so a later privacy change takes effect.
  useEffect(() => {
    if (!arrivals) return
    if (arrivals.account !== id || prefs.notifications === 'off') return setArrivals(undefined)
    if (pauseAlerts) return
    const show = () => {
      if (document.hidden) return
      const pending = new Set(arrivals.ids)
      const rows = box.messages.filter(m => pending.has(m.id) && m.folder === 'inbox' && m.unread)
      const text = arrivalText(prefs, rows)
      if (text) setNotice({ text, incoming: rows.map(m => m.id) })
      setArrivals(undefined)
    }
    if (!document.hidden) return show()
    document.addEventListener('visibilitychange', show)
    return () => document.removeEventListener('visibilitychange', show)
  }, [arrivals, id, pauseAlerts, prefs, box.messages])

  const { alert: securityAlert, announce } = useSecurityAlerts(box, !!runtime.login && connected, settingsOpen)
  useEffect(() => {
    if (!pauseAlerts && !document.hidden && !arriving && !arrivals && !writing) {
      const text = announce()
      if (text) setNotice({ text, security: true })
    }
  }, [pauseAlerts, arriving, arrivals, writing, announce])

  const announced = useRef(new Map<string, number>())
  useEffect(() => {
    if (pauseAlerts || document.hidden || arriving || writing || arrivals) return
    const fresh = plans.due.filter(r => announced.current.get(id + '/' + r.id) !== r.at)
    if (fresh.length) {
      for (const r of fresh) announced.current.set(id + '/' + r.id, r.at)
      setNotice({ text: fresh.length + " " + tr("封邮件到提醒时间了"), agenda: 'reminders' })
    } else if (plans.activity) {
      setNotice(plans.activity)
      plans.clear()
    }
  }, [id, pauseAlerts, arriving, writing, arrivals, plans])

  // Only hold an actionable notice while it is being used. Its replacement
  // (for example "已撤销移动") always starts with a fresh two seconds.
  const holdToast = !!(notice?.agenda || notice?.security || notice?.undo || notice?.resumeId || notice?.incoming) && (hoveredToast === notice || focusedToast === notice)
  useEffect(() => {
    if (!notice || holdToast) return
    const timer = setTimeout(() => setNotice(current => current === notice ? undefined : current), notice.job ? Math.max(0, notice.job.at - Date.now()) : 2000)
    return () => clearTimeout(timer)
  }, [notice, holdToast])
  return securityAlert
}
