import { t as tr, serverText } from '../../locales/i18n.ts'
import { useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BellRing,
  CalendarClock,
  Check,
  ChevronRight,
  FileText,
  LayoutTemplate,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react'
import type { Draft, LetterTemplate, Mailbox, Message, Reminder } from '../../domain/model'
import { runtime } from '../../services/persistence'
import { Icon } from '../../components/Controls'
import { Choice } from '../../components/Choice'
import { dismissDialog, useDialog } from '../../components/dialog'
import { GlassDialog } from '../../components/GlassDialog'
import { localId } from '../../domain/mail'
import { encodeLetter } from '../composer/richText'
import { TimePicker } from './TimePicker'
import { reminderMessage, scheduleTime, showTime, validTime, type Job } from './planner'
import type { Section, useAgenda } from './useAgenda'
import { PanelConfirmation } from '../../components/PanelConfirmation'

function Sheet({
  title,
  subtitle,
  close,
  children,
  locked = false,
}: {
  title: string
  subtitle: string
  close: () => void
  locked?: boolean
  children: (dismiss: (action?: () => void) => void) => ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useDialog(ref)
  const dismiss = (action?: () => void) =>
    dismissDialog(ref.current, () => {
      close()
      action?.()
    })
  return (
    <GlassDialog
      ref={ref}
      className="plan-panel"
      aria-labelledby={heading}
      locked={locked} containCancel onRequestClose={dismiss}
      onKeyDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
    >
      <div className="label-content">
        <header className="aeris-panel-head">
          <div>
            <h2 id={heading}>{title}</h2>
            <p dir="auto">{subtitle}</p>
          </div>
          <Icon icon={X} label={tr("关闭")} disabled={locked} onClick={() => dismiss()} />
        </header>
        <div className="plan-content">{children(dismiss)}</div>
      </div>
    </GlassDialog>
  )
}

function templateText(draft: Draft, signature = '') {
  let { body, html } = draft
  if (html) {
    const root = document.createElement('template')
    root.innerHTML = html
    ;({ body, html } = encodeLetter(root.content, new Map()))
  }
  const sign = signature.trim()
  if (sign && ('\n' + body.trimEnd()).endsWith('\n' + sign)) {
    body = body.trimEnd().slice(0, -sign.length).trimEnd()
    html = undefined
  }
  return { body, html, subject: draft.subject.trim() }
}

export function Templates({
  box,
  draft,
  close,
  save,
  insert,
}: {
  box: Mailbox
  draft: Draft
  close: () => void
  save: (rows: LetterTemplate[]) => void
  insert: (item: LetterTemplate) => void
}) {
  const items = box.prefs.templates || []
  const [name, setName] = useState(draft.subject.trim().slice(0, 60))
  const [removing, remove] = useState<LetterTemplate>()
  const content = useMemo(() => templateText(draft, box.prefs.signature), [draft, box.prefs.signature])
  const problem =
    items.length >= 60
      ? tr("已保存 60 个模板，请先移除不再使用的模板。")
      : !content.subject && !content.body.trim()
        ? tr("写好主题或正文后，就可以在这里存为模板。")
        : content.subject.length > 998 || content.body.length > 50000 || (content.html?.length || 0) > 150000
          ? tr("内容过长，请缩短后再保存。")
          : items.some((t) => t.name === name.trim())
            ? tr("已有同名模板，请换个名字。")
            : ''
  return (
    <>
      <Sheet title={tr("邮件模板")} subtitle={tr("选取模板插入正文开头，保留现有主题和收件人。")} close={close}>
        {(dismiss) => (
          <>
            {!!items.length && (
              <div className="plan-list">
                {items.map((item) => (
                  <div key={item.id} className="plan-row">
                    <button type="button" className="plan-entry" onClick={() => dismiss(() => insert(item))}>
                      <LayoutTemplate />
                      <span>
                        <strong>{item.name}</strong>
                        <small>{item.body.trim() || item.subject}</small>
                      </span>
                      <ChevronRight />
                    </button>
                    <Icon icon={Trash2} label={tr("删除模板") + " " + item.name} onClick={() => remove(item)} />
                  </div>
                ))}
              </div>
            )}
            <div className="plan-save">
              <label className="credential">
                <FileText />
                <input
                  aria-label={tr("模板名称")}
                  placeholder={tr("模板名称")}
                  value={name}
                  maxLength={60}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <div className="plan-hint">{problem || tr("仅保存当前主题与正文，不含附件、内嵌图片和末尾签名。")}</div>
            </div>
            <footer className="aeris-panel-actions">
              <button type="button" onClick={() => dismiss()}>
                {tr("返回写信")}
              </button>
              <button
                type="button"
                className="panel-primary"
                disabled={!name.trim() || !!problem}
                onClick={() => {
                  save([{ id: localId(), name: name.trim(), ...content }, ...items])
                  setName('')
                }}
              >
                {tr("存为模板")}
              </button>
            </footer>
          </>
        )}
      </Sheet>
      {removing && (
        <PanelConfirmation
          className="plan-delete"
          title={tr("删除这个模板？")}
          action={tr("删除模板")}
          onDismiss={() => remove(undefined)}
          onConfirm={() => {
            save(items.filter((t) => t.id !== removing.id))
            remove(undefined)
          }}
        >
          {tr("将删除「")}{removing.name}{tr("」，已插入的内容会保留。")}
        </PanelConfirmation>
      )}
    </>
  )
}

type ReminderProps = { item: Reminder; close: () => void; save: (item?: Reminder) => void }
function ReminderEditor({ item, close, save }: ReminderProps) {
  const existing = !!item.at
  const initial = existing && validTime(item.at) ? item.at : undefined
  const [at, change] = useState<number | undefined>(initial ?? scheduleTime('morning'))
  return (
    <div className="plan-editor">
      <TimePicker initial={initial} onChange={change} />
      <p className="plan-note">{tr("到时在此邮箱内提醒。离线时，下次打开邮箱会补上提醒。")}</p>
      <footer className="aeris-panel-actions">
        {existing && (
          <button type="button" className="plan-remove" onClick={() => save()}>
            {tr("取消提醒")}
          </button>
        )}
        <button type="button" onClick={close}>
          {tr("返回")}
        </button>
        <button
          type="button"
          className="panel-primary"
          disabled={!validTime(at)}
          onClick={() => {
            if (at && validTime(at)) save({ ...item, at })
          }}
        >
          {tr("保存提醒")}
        </button>
      </footer>
    </div>
  )
}

export function Remind({ item, close, save }: ReminderProps) {
  return (
    <Sheet title={item.at ? tr("调整提醒") : tr("稍后提醒")} subtitle={item.subject || tr("无主题")} close={close}>
      {(dismiss) => (
        <ReminderEditor item={item} close={() => dismiss()} save={(value) => dismiss(() => save(value))} />
      )}
    </Sheet>
  )
}

const status = {
  get pending() { return tr("待发送") },
  get sending() { return tr("发送中") },
  get cancelled() { return tr("已撤销") },
  get sent() { return tr("已提交") },
  get failed() { return tr("发送失败") },
  get unknown() { return tr("结果待核对") },
}
export function Agenda({
  box,
  section,
  select,
  close,
  agenda,
  act,
  busy,
  updateReminder,
  open,
}: {
  box: Mailbox
  section: Section
  select: (tab: Section) => void
  close: () => void
  agenda: ReturnType<typeof useAgenda>
  act: (job: Job, clear: boolean) => Promise<void>
  busy: boolean
  updateReminder: (item: Reminder, next?: Reminder) => void
  open: (message: Message) => void
}) {
  const [error, setError] = useState('')
  const [editing, reschedule] = useState<Reminder>()
  const [clearing, setClearing] = useState<Job>()
  const reminders = [...(box.prefs.reminders || [])].sort((a, b) => a.at - b.at)
  const jobs = [...agenda.jobs].sort(
    (a, b) =>
      Number(a.status === 'sent') - Number(b.status === 'sent') ||
      (a.status === 'sent' ? b.at - a.at : a.at - b.at),
  )
  async function run(item: Job, clear = false) {
    setError('')
    try {
      await act(item, clear)
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("操作失败，请重试。"))
      agenda.refresh()
    }
  }
  return (
    <>
      <Sheet
        title={editing ? tr("调整提醒") : runtime.outbox ? tr("发送与提醒") : tr("稍后提醒")}
        subtitle={editing ? editing.subject || tr("无主题") : box.email}
        close={close}
        locked={busy}
      >
        {(dismiss) =>
          editing ? (
            <ReminderEditor
              item={editing}
              close={() => reschedule(undefined)}
              save={(value) => {
                updateReminder(editing, value)
                reschedule(undefined)
              }}
            />
          ) : (
            <>
              {runtime.outbox && (
                <Choice
                  navigation
                  label={tr("发送与提醒")}
                  disabled={busy}
                  choices={[
                    ['jobs', tr("发送记录"), <CalendarClock />],
                    ['reminders', tr("稍后提醒"), <BellRing />],
                  ]}
                  value={section}
                  onSelect={(key) => {
                    setError('')
                    select(key)
                  }}
                />
              )}
              {(error || (section === 'jobs' && agenda.error)) && (
                <div className="plan-hint" data-error="true" role="alert">
                  {error || agenda.error}
                </div>
              )}
              <div className="plan-list" key={section}>
                {section === 'reminders' ? (
                  reminders.length ? (
                    reminders.map((item) => {
                      const message = reminderMessage(item, box.messages)
                      return (
                        <div key={item.id} className="plan-row">
                          <button
                            type="button"
                            className="plan-entry"
                            disabled={!message}
                            onClick={() => message && dismiss(() => open(message))}
                          >
                            <span>
                              <small data-due={item.at <= Date.now()}>
                                {item.at <= Date.now() ? tr("已到期 ·") + " " : ''}
                                {showTime(item.at)}
                              </small>
                              <strong>{item.subject || tr("无主题")}</strong>
                              <small>{message ? item.from : tr("此邮件不在同步范围内")}</small>
                            </span>
                          </button>
                          <Icon icon={Pencil} label={tr("调整提醒")} onClick={() => reschedule(item)} />
                          <Icon icon={Check} label={tr("完成提醒")} onClick={() => updateReminder(item)} />
                        </div>
                      )
                    })
                  ) : (
                    <p className="plan-empty">
                      <BellRing />
                      {tr("打开邮件，在更多操作中设置提醒")}
                    </p>
                  )
                ) : jobs.length ? (
                  jobs.map((job) => {
                    const recover = job.status !== 'sent' && job.status !== 'unknown'
                    return (
                      <div key={job.id} className="plan-row">
                        <span>
                          <small data-due={job.status !== 'sent'}>
                            {job.rejected?.length ? tr("部分未送达") : status[job.status]} · {showTime(job.at)}
                          </small>
                          <strong>{job.subject || tr("无主题")}</strong>
                          <small>{job.to.join('、') || tr("未列出收件人")}</small>
                          {(job.error || job.warning) && <em>{serverText(job.error || job.warning || '')}</em>}
                        </span>
                        {job.status !== 'sending' && (
                          <button
                            type="button"
                            className="plan-action"
                            disabled={busy}
                            onClick={() =>
                              recover
                                ? void run(job)
                                : job.status === 'unknown'
                                  ? setClearing(job)
                                  : void run(job, true)
                            }
                          >
                            {job.status === 'pending' ? tr("撤销发送") : recover ? tr("取回草稿") : tr("清除记录")}
                          </button>
                        )}
                      </div>
                    )
                  })
                ) : (
                  <p className="plan-empty">
                    <CalendarClock />
                    {tr("定时发送和等待撤销的邮件会显示在这里")}
                  </p>
                )}
              </div>
              <footer className="aeris-panel-actions">
                {section === 'jobs' && (
                  <Icon
                    label={tr("刷新记录")}
                    icon={RefreshCw}
                    disabled={busy}
                    onClick={() => {
                      setError('')
                      agenda.refresh()
                    }}
                  />
                )}
                <button type="button" className="panel-primary" disabled={busy} onClick={() => dismiss()}>
                  {tr("完成")}
                </button>
              </footer>
            </>
          )
        }
      </Sheet>
      {clearing && (
        <PanelConfirmation
          className="plan-delete"
          title={tr("清除这条记录？")}
          action={tr("清除记录")}
          onDismiss={() => setClearing(undefined)}
          onConfirm={() => {
            void run(clearing, true)
            setClearing(undefined)
          }}
        >
          {tr("投递结果仍未确认，请先核对已发送邮件，避免重复发送。")}
        </PanelConfirmation>
      )}
    </>
  )
}
