import { language } from '../../locales/i18n.ts'
import type { Draft, LetterTemplate, Message, Reminder } from '../../domain/model.ts'
import { decodeFile, type encodeDraft } from '../../services/remote.ts'
import { localId } from '../../domain/mail.ts'
import { plainMarkup } from '../composer/richText.ts'

export type Schedule = { at: number } | { delay: number }
export type Job = {
  id: string
  createdAt: number
  at: number
  subject: string
  to: string[]
  status: 'pending' | 'sending' | 'sent' | 'cancelled' | 'unknown' | 'failed'
  error?: string
  warning?: string
  rejected?: string[]
}
export function needsReview(job: Job, simulated = false) {
  return job.status === 'failed' || job.status === 'unknown' || (!simulated && !!job.warning)
}

export type Payload = Awaited<ReturnType<typeof encodeDraft>>
export function restoreQueued(raw: Payload, id = localId()): Draft {
  return {
    id,
    date: Date.now(),
    mode: raw.inReplyTo ? 'reply' : 'new',
    inReplyTo: raw.inReplyTo,
    to: raw.to.join(', '),
    cc: raw.cc?.join(', '),
    bcc: raw.bcc?.join(', '),
    subject: raw.subject,
    body: raw.body,
    html: raw.html,
    files: raw.files.map(decodeFile),
  }
}
export function reminderMessage(item: Reminder, messages: Message[]) {
  return (
    messages.find((m) => m.id === item.messageId) ||
    (item.internetId ? messages.find((m) => m.internetId === item.internetId) : undefined)
  )
}
export function scheduleTime(preset: 'hour' | 'morning', now = Date.now()) {
  const date = new Date(now)
  if (preset === 'hour') return Math.ceil((now + 3600000) / 60000) * 60000
  date.setDate(date.getDate() + 1)
  return date.setHours(9, 0, 0, 0)
}
export function localInput(at: number) {
  const date = new Date(at)
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export function parseTime(value: string) {
  const at = new Date(value).getTime()
  return Number.isFinite(at) && localInput(at) === value ? at : undefined
}
export function validTime(at: number | undefined, now = Date.now()) {
  return at !== undefined && at > now && at <= now + 366 * 86400000
}
export const showTime = (at: number) =>
  new Date(at).toLocaleString(language(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

export function insertTemplate(draft: Draft, item: LetterTemplate): Draft {
  const join = draft.body && item.body ? '\n\n' : ''
  const rich = !!(draft.html || item.html)
  return {
    ...draft,
    date: Date.now(),
    subject: draft.subject.trim() ? draft.subject : item.subject,
    body: item.body + join + draft.body,
    html: rich
      ? (item.html || plainMarkup(item.body)) + (join ? '<br><br>' : '') + (draft.html || plainMarkup(draft.body))
      : undefined,
  }
}
