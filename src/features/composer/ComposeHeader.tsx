import { t as tr } from '../../locales/i18n.ts'
import { useEffect, useState } from 'react'
import { ChevronLeft, CircleAlert, CloudCheck, CloudUpload, LoaderCircle, Trash2 } from 'lucide-react'
import { Owner } from '../../components/Controls'
import type { Mailbox } from '../../domain/model'

export type DraftRetry = { label: string; hint: string; run: () => void }

interface ComposeHeaderProps {
  retry?: DraftRetry
  title: string
  account: Mailbox
  busy: boolean
  status: DraftProgress
  onDiscard: () => void
  onBack: () => void
}

export function ComposeHeader({ title, account, busy, status, retry, onBack, onDiscard }: ComposeHeaderProps) {
  return (
    <header className="am-head">
      <button
        type="button"
        className="am-back liquid-control"
        onClick={onBack}
        aria-label={tr("返回并收起")}
        data-tip={tr("收起草稿")}
        disabled={busy}
      >
        <ChevronLeft aria-hidden />
      </button>
      <div className="am-sender" title={account.email}>
        <Owner box={account} />
        <div>
          <h1>{title}</h1>
          <span className="am-sr">{tr("发件人")}</span>
          <bdi dir="ltr">{account.email}</bdi>
        </div>
      </div>
      <DraftStatus status={status} />
      {retry && <button type="button" className="am-retry liquid-control" onClick={retry.run}
        disabled={busy} title={retry.hint} aria-label={retry.label + '，' + retry.hint}>
        <CloudUpload aria-hidden /><span>{retry.label}</span>
      </button>}
      <button
        type="button"
        className="am-discard liquid-control"
        data-tip={tr("丢弃草稿")}
        aria-label={tr("丢弃草稿")}
        aria-haspopup="dialog"
        disabled={busy}
        onClick={onDiscard}
      >
        <Trash2 aria-hidden />
      </button>
    </header>
  )
}

// Visual state must not depend on a translated label or on the user's locale.
const progress = {
  empty: () => '',
  sending: () => tr('正在发送…'),
  saving: () => tr('正在保存…'),
  syncing: () => tr('正在同步…'),
  unsaved: () => tr('更改未保存'),
  saved: () => tr('草稿已保存'),
  copy: () => tr('草稿副本已保存'),
  synced: () => tr('已同步至原邮箱'),
  address: () => tr('已保存，待补全地址'),
  failed: () => tr('已保存，同步失败'),
  offline: () => tr('已保存，等待连接'),
  queued: () => tr('已保存，待同步'),
  conflict: () => tr('原稿已变更，已保存副本'),
  uncertain: () => tr('已保存，请核对原邮箱'),
}
export type DraftProgress = keyof typeof progress

function savingDraft(status: DraftProgress) {
  return status === 'saving' || status === 'sending' || status === 'syncing'
}

function DraftStatus({ status }: { status: DraftProgress }) {
  // Avoid flashing a spinner for autosaves that finish before the next keystroke.
  const [shown, setShown] = useState(status)
  useEffect(() => {
    if (!savingDraft(status)) {
      setShown(status)
      return
    }
    const delay = window.setTimeout(() => setShown(status), 450)
    return () => window.clearTimeout(delay)
  }, [status])
  const failed = ['unsaved', 'failed', 'conflict', 'uncertain'].includes(shown)
  const label = progress[shown]()
  const saving = savingDraft(shown)
  return (
    <span role="status" className="am-status" aria-atomic="true" data-failed={failed} title={label || undefined}>
      {failed ? (
        <CircleAlert />
      ) : saving ? (
        <LoaderCircle className="am-saving" />
      ) : (
        !!label && <CloudCheck />
      )}
      <span key={shown}>{label}</span>
    </span>
  )
}
