import { useRef, useState, type RefObject } from 'react'
import { t as tr } from '../locales/i18n'
import { dismissDialog } from '../components/dialog'
import type { Message, Preferences, Reminder } from '../domain/model'
import { localId, saveDraft, type Session } from '../domain/mail'
import { useAgenda, type Section } from '../features/agenda/useAgenda'
import { reminderMessage, restoreQueued, type Payload, type Job } from '../features/agenda/planner'
import { runtime } from '../services/persistence'
import { request } from '../services/remote'
import type { useMailbox } from './useMailbox'
import type { Notice } from './useMailboxAlerts'
import { errorText, type useWebmail } from './useWebmail'

interface AgendaOptions {
  store: Pick<ReturnType<typeof useMailbox>, 'box' | 'get' | 'edit' | 'expired' | 'settle'>
  web: Pick<ReturnType<typeof useWebmail>, 'drafts' | 'sync' | 'connected'>
  activeId: RefObject<string>
  root: RefObject<HTMLElement | null>
  message?: Message
  writing?: Session['writing']
  busy: boolean
  agenda?: Section
  setAgenda: (section?: Section) => void
  setReminding: (item: Reminder) => void
  closeMenu: () => void
  setNotice: (notice: Notice) => void
  navigate: (changes: Partial<Session>) => void
}

export function useMailboxAgenda({
  store, web, activeId, root, message, writing, busy, agenda,
  setAgenda, setReminding, closeMenu, setNotice, navigate,
}: AgendaOptions) {
  const { box, edit } = store
  const { id, prefs } = box
  const [handling, setHandling] = useState(false)
  const claiming = useRef(false)
  const plans = useAgenda(box, !!runtime.outbox && !!web.connected && !store.expired, !!agenda, () => void web.sync(false, true))
  const agendaLabel = runtime.outbox ? tr("发送与提醒") : tr("稍后提醒")
  const alarm = message && prefs.reminders?.find(r => reminderMessage(r, [message]))

  function editPrefs(patch: Partial<Preferences>) {
    const current = store.get(id)
    if (current) edit({ ...current, prefs: { ...current.prefs, ...patch } })
  }
  function openAgenda(section?: Section) {
    closeMenu()
    setAgenda(!runtime.outbox ? 'reminders' : section ?? (plans.due.length || (prefs.reminders?.length && !plans.jobs.length) ? 'reminders' : 'jobs'))
  }
  function setReminder(old: Reminder, item?: Reminder) {
    const rows = (store.get(id)?.prefs.reminders || []).filter(row => row.id !== old.id)
    editPrefs({ reminders: item ? [item, ...rows] : rows })
    if (!agenda) setNotice({ text: item ? tr("提醒已保存") : tr("已取消提醒"), agenda: 'reminders' })
  }
  function remind(item: Message) {
    closeMenu()
    if (!alarm && (prefs.reminders?.length || 0) >= 200)
      return setNotice({ text: tr("已有 200 条提醒，请先完成部分提醒"), agenda: 'reminders' })
    setReminding(alarm || {
      id: localId(), messageId: item.id, internetId: item.internetId?.slice(0, 1000),
      subject: item.subject.slice(0, 256), from: (item.from || item.email).slice(0, 128), at: 0,
    })
  }
  async function handleJob(job: Job, clear = false) {
    if (claiming.current) return
    claiming.current = true
    setHandling(true)
    try {
      const payload = { id: job.id }
      if (!clear) {
        const { draft } = await request<{ draft: Payload }>(box, 'outbox/cancel', payload)
        const current = store.get(id)
        if (!current) return
        // A cancelled letter remains recoverable until the draft has actually been saved.
        const key = 'restored-' + job.id.slice(-110)
        const restored = current.drafts.find(d => d.id === key) || web.drafts.stage(current, restoreQueued(draft, key))
        edit(saveDraft(current, restored))
        await store.settle()
        if (activeId.current === id) {
          if (!writing && !busy) navigate({ writing: restored, selected: undefined })
          if (agenda) dismissDialog(root.current?.querySelector<HTMLDialogElement>('.plan-panel[open]') ?? null, () => setAgenda(undefined))
          setNotice({ text: job.status === 'pending' ? tr("已撤销发送，已存入草稿箱") : tr("已取回草稿") })
        }
      }
      await request(box, 'outbox/dismiss', payload)
      if (activeId.current === id) plans.change(job.id)
    } catch (e) {
      if (activeId.current === id) {
        plans.refresh()
        if (agenda) throw e
        setNotice({ text: errorText(e), agenda: 'jobs' })
      }
    } finally {
      claiming.current = false
      setHandling(false)
    }
  }

  return { plans, agendaLabel, alarm, handling, openAgenda, setReminder, remind, handleJob, editPrefs }
}
