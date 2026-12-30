import { Trash2 } from 'lucide-react'
import { t as tr } from '../../locales/i18n.ts'
import { dismissDialog } from '../../components/dialog'
import { deliveryGroups, recipientFields, recipientLabels } from '../../domain/delivery'
import type { Draft, Mailbox } from '../../domain/model'
import { runtime } from '../../services/persistence'
import { preview } from '../../services/preview'
import { DeliveryTime, type Timing } from '../agenda/TimePicker'
import { validTime } from '../agenda/planner'
import { MailDialog } from '../attachments/Attachments'

export function PaperPlane() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinejoin="round" aria-hidden>
      <path d="M2 10 21.5 3 16 21l-5-6-3 3v-5.5Z" fill="currentColor" fillOpacity=".09" />
      <path d="M8 12.5 21.5 3 11 15l-3 3Z" fill="currentColor" fillOpacity=".25" />
    </svg>
  )
}

function DeliverySummary({ draft, sender }: { draft: Draft; sender: string }) {
  const groups = deliveryGroups(draft)
  return (
    <dl className="am-delivery-summary">
      <div>
        <dt>{tr("发件人")}</dt>
        <dd dir="ltr">{sender}</dd>
      </div>
      {recipientFields.map((field) => groups[field].length > 0 && (
        <div key={field}>
          <dt>{recipientLabels[field]}</dt>
          <dd>
            {groups[field].map((address) => (
              <bdi key={address} dir="ltr">{address}</bdi>
            ))}
            {field === 'bcc' && <small>{tr("其他收件人看不到这些地址。")}</small>}
          </dd>
        </div>
      ))}
      <div>
        <dt>{tr("主题")}</dt>
        <dd dir="auto">{draft.subject.trim() || tr("（无主题）")}</dd>
      </div>
      {draft.files.length > 0 && (
        <div>
          <dt>{tr("附件")}</dt>
          <dd>{draft.files.length === 1 ? tr("1 个") : tr("{count} 个", { count: draft.files.length })}</dd>
        </div>
      )}
    </dl>
  )
}

interface ComposeConfirmationProps {
  draft: Draft
  account: Mailbox
  discard: boolean
  linked?: boolean
  busy: boolean
  descriptionId: string
  timing?: Timing
  onTimingChange: (timing?: Timing) => void
  onCancel: () => void
  onConfirm: () => void
}

export function ComposeConfirmation({
  draft,
  account,
  discard,
  linked,
  busy,
  descriptionId,
  timing,
  onTimingChange,
  onCancel,
  onConfirm,
}: ComposeConfirmationProps) {
  return (
    <MailDialog
      small
      title={discard ? tr("丢弃草稿") : tr("确认发送邮件")}
      descriptionId={descriptionId}
      close={onCancel}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.repeat || e.ctrlKey || e.metaKey)) e.preventDefault()
      }}
    >
      <h2 className="am-confirm-heading">
        {discard ? <Trash2 aria-hidden /> : <PaperPlane />}
        {discard ? tr("丢弃这封草稿？") : tr("确认发送这封邮件？")}
      </h2>
      <p id={descriptionId}>
        {discard ? linked ? tr("这封草稿及附件也将从原邮箱删除，无法恢复。") : tr("草稿和附件将一并删除，无法恢复。") : preview ? tr("本地模拟只会保存一份已发送副本，不会投递给收件人。") : tr("确认后，邮件将通过你的邮箱发送给以下收件人。")}
      </p>
      {!discard && <DeliverySummary draft={draft} sender={account.email} />}
      {!discard && runtime.outbox && <DeliveryTime value={timing} onChange={onTimingChange}
        delay={account.prefs.undoSeconds} hostedPassword={!!account.remote?.passwordMode} />}
      <div className="am-confirm-choices">
        <button
          type="button"
          onClick={(e) => dismissDialog(e.currentTarget.closest('dialog'), onCancel)}
        >
          {discard ? tr("取消") : tr("返回编辑")}
        </button>
        <button
          type="button"
          className={discard ? 'am-destructive' : 'panel-primary'}
          disabled={busy || (!discard && !!timing && !validTime(timing.at))}
          onClick={(e) => dismissDialog(e.currentTarget.closest('dialog'), onConfirm)}
        >
          {discard ? tr("确认丢弃") : timing ? tr("确认定时发送") : tr("确认发送")}
        </button>
      </div>
    </MailDialog>
  )
}
