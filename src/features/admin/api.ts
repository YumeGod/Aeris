import { t as tr, language, serverText } from '../../locales/i18n.ts'
import type { Application } from '../auth/registration'
import { useEffect, useState } from 'react'
import type { FactorOperation, FactorResult, FactorStatus } from '../settings/FactorPanel'

export const sources = { get domain() { return tr("自有域名") }, google: 'Google', microsoft: 'Microsoft', get imap() { return tr("其他邮箱") } }
export type Source = keyof typeof sources
export type Mode = 'configured' | 'invite' | 'review' | 'closed'
export type User = {
  id: string
  email: string
  name: string
  provider: Source
  lastLogin: number | null
  suspended: boolean
  sessions: number
  bytes: number
}
export type Entry = {
  id: number
  kind: 'login' | 'admin' | 'alert'
  action: string
  target: string
  at: number
  failed: boolean
}
export type Day = { day: string; logins: number; failures: number }
export type Summary = {
  users: number
  active: number
  online: number
  suspended: number
  sessions: number
  pending: number
  bytes: number
  healthy: boolean
  providers: Record<Source, number>
  days: Day[]
  events: Entry[]
}
export type DomainBox = { email: string; name: string; active: boolean; quotaMiB: number; usedBytes: number }
export type Invite = {
  id: string
  kind: 'invite' | 'review'
  hint: string
  createdAt: number
  expiresAt: number
  maxUses: number
  uses: number
  revoked: boolean
  email?: string
}
export type Registration = {
  enabled: boolean
  domain: string | null
  mode: Mode
  configuredInvite: boolean
  invites: Invite[]
  applications: { id: string; email: string; name: string; createdAt: number }[]
  reviews: (Application & { id: string; inviteId?: string })[]
}
export type Session = { enabled: boolean; authenticated: boolean; challenge?: string }
export type Data = {
  overview: Summary
  users: { items: User[]; total: number }
  events: { items: Entry[]; total: number }
  registration: Registration
  mailboxes: {
    domain: string | null
    enabled: boolean
    canReset: boolean
    quotaMiB: number
    mailboxes: DomainBox[]
  }
  system: {
    healthy: boolean
    uptime: number
    rss: number
    databaseBytes: number
    walBytes: number
    snapshotBytes: number
    snapshots: number
    diskFree: number | null
    diskTotal: number | null
    backupAt: number | null
    hosted: boolean
    sessions: number
    version: string
  }
  config: {
    rateLimits: { registration: number; login: number; send: number }
    domain: string | null
    google: boolean
    microsoft: boolean
    imap: boolean
    custom: boolean
    presets: string[]
    registration: boolean
    recovery: boolean
    passwordChange: boolean
    management: boolean
    imapHost: string | null
    smtpHost: string | null
    imapPort: number | null
    smtpPort: number | null
    quotaMiB: number | null
  }
}
export type Section = keyof Data
export const userStates = { get all() { return tr("全部") }, get recent() { return tr("近 7 天活跃") }, get online() { return tr("在线") }, get suspended() { return tr("已停用") } }
export type UserFilter = keyof typeof userStates
export type Operation =
  | 'user-state'
  | 'revoke'
  | 'registration-mode'
  | 'registration-review'
  | 'invite-create'
  | 'invite-revoke'
  | 'mailbox-create'
  | 'mailbox-reset'
  | 'mailbox-quota'
type FactorAction = `factor-${FactorOperation}`
type Result<T> = T extends Section
  ? Data[T]
  : T extends Operation
    ? { ok: true; code?: string }
    : T extends 'factor-status'
      ? FactorStatus
      : T extends FactorAction
        ? FactorResult
        : Session

export async function adminCall<
  T extends Section | Operation | FactorAction | 'factor-status' | 'session' | 'login' | 'logout',
>(op: T, body: object = {}, signal?: AbortSignal): Promise<Result<T>> {
  let response: Response, result
  try {
    const timer = AbortSignal.timeout(35000)
    response = await fetch('/api/admin/' + op, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'X-Aeris': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal && AbortSignal.any ? AbortSignal.any([timer, signal]) : timer,
    })
    result = await response.json()
  } catch {
    throw new Error(tr("未收到服务器响应，请刷新核对状态后再试。"))
  }
  if (!response.ok) {
    if (response.status === 401 && op !== 'login') window.dispatchEvent(new Event('admin-expired'))
    throw Object.assign(new Error(serverText(result.error) || tr("操作未完成，请稍后重试。")), { code: result.code })
  }
  return result
}

// Retain the last layout on refresh. Never let an earlier search, a different
// filter or an unmounted section replace the active result.
export function useResource<T extends Section>(section: T, revision: number, args: object = {}, delay = 0) {
  const query = JSON.stringify(args)
  const [state, setState] = useState<{ data?: Data[T]; problem?: string; loading: boolean }>({ loading: true })
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setState((s) => ({ data: s.data, loading: true }))
    const timer = window.setTimeout(() => {
      adminCall(section, JSON.parse(query), signal)
        .then((data) => {
          if (!signal.aborted) setState({ data: data as Data[T], loading: false })
        })
        .catch((err) => {
          if (!signal.aborted) setState({ problem: err.message, loading: false })
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, revision, section, delay])
  return state
}

export function size(bytes: number) {
  const unit = Math.min(4, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)))
  return [Number((bytes / 1024 ** unit).toFixed(unit ? 1 : 0)), ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]] as const
}
export const fileSize = (bytes: number) => size(bytes).join(' ')
export const dateTime = (time?: number | null) =>
  time
    ? new Date(time).toLocaleString(language(), {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : tr("暂无记录")
export const clock = (time: number) =>
  new Date(time).toLocaleTimeString(language(), {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  })
export const today = (time: number) => new Date(time).toDateString() === new Date().toDateString()
