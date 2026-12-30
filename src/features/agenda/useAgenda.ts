import { t as tr } from '../../locales/i18n.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Mailbox } from '../../domain/model'
import { request } from '../../services/remote'
import { needsReview, type Job } from './planner'
import { preview } from '../../services/preview'

const review = (job: Job) => needsReview(job, !!preview)
const waiting = (job: Job) => job.status === 'pending' || job.status === 'sending'
export type Section = 'jobs' | 'reminders'
export type Activity = { text: string; agenda?: Section }

export function useAgenda(box: Mailbox, online: boolean, shown: boolean, sync: () => void) {
  const { id, email } = box
  const [state, update] = useState<{ id: string; jobs: Job[]; error?: string }>()
  const [activity, setActivity] = useState<(Activity & { account: string })>()
  const latest = useRef<Job[]>([])
  const refresh = useRef<() => void>(() => {})
  const revision = useRef(0)
  const synchronize = useRef(sync)
  synchronize.current = sync
  const jobs = state?.id === id ? state.jobs : []
  const change = useCallback(
    (jobId: string, job?: Job) => {
      revision.current++
      const rest = latest.current.filter((j) => j.id !== jobId)
      latest.current = job ? [job, ...rest] : rest
      update({ id, jobs: latest.current })
      refresh.current()
    },
    [id],
  )
  useEffect(() => {
    latest.current = []
    update(undefined)
    setActivity(undefined)
  }, [id])
  useEffect(() => {
    if (!online) return
    let timer = 0
    let running = false,
      again = false
    const controller = new AbortController()
    const { signal } = controller
    async function poll() {
      clearTimeout(timer)
      if (signal.aborted || document.hidden) return
      if (running) {
        again = true
        return
      }
      running = true
      const before = revision.current
      let delay = shown ? 15000 : 60000
      try {
        const result = await request<{ jobs: Job[] }>({ id, email }, 'outbox/list', {}, signal)
        if (signal.aborted || before !== revision.current) return
        const pending = new Set(latest.current.filter(waiting).map((job) => job.id))
        const done = result.jobs.filter((j) => pending.has(j.id) && !waiting(j) && j.status !== 'cancelled')
        latest.current = result.jobs
        update({ id, jobs: result.jobs })
        if (done.some((job) => job.status !== 'failed' || job.rejected?.length)) synchronize.current()
        if (done.some(review))
          setActivity({ account: id, text: tr("有邮件需要核对投递结果"), agenda: 'jobs' })
        else if (done.length) setActivity({ account: id, text: preview ? tr("已模拟发送，未实际投递") : tr("已提交给发件服务器") })
        for (const job of result.jobs)
          if (waiting(job)) delay = Math.min(delay, Math.max(1800, job.at - Date.now() + 750))
      } catch (e) {
        if (!signal.aborted && before === revision.current)
          update({ id, jobs: latest.current, error: e instanceof Error ? e.message : tr("无法获取发送记录") })
      } finally {
        running = false
        if (!signal.aborted) timer = window.setTimeout(poll, again ? 0 : delay)
        again = false
      }
    }
    refresh.current = poll
    void poll()
    document.addEventListener('visibilitychange', poll)
    window.addEventListener('focus', poll)
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
      window.removeEventListener('focus', poll)
      refresh.current = () => {}
    }
  }, [id, email, online, shown])
  const reminders = box.prefs.reminders
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    let timer = 0
    function check() {
      clearTimeout(timer)
      const current = Date.now()
      tick(current)
      const next = reminders?.filter((item) => item.at > current).map((item) => item.at - current)
      if (next?.length) timer = window.setTimeout(check, Math.min(60000, ...next))
    }
    check()
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [reminders])
  const due = reminders?.filter((r) => r.at <= now) || []
  const count = (reminders?.length || 0) + jobs.filter((j) => j.status !== 'sent' || review(j)).length
  const attention = due.length > 0 || jobs.some(review)
  return {
    jobs,
    activity: activity?.account === id ? activity : undefined,
    clear: () => setActivity(undefined),
    count,
    attention,
    due,
    change,
    refresh: () => refresh.current(),
    error: state?.id === id ? state.error : undefined,
  }
}
