import { useEffect, useState } from 'react'
import { ChevronLeft, CircleAlert, CloudCheck, LoaderCircle, Trash2 } from 'lucide-react'
import { Owner } from './Controls'
import type { Mailbox } from './model'

interface ComposeHeaderProps {
  title: string
  account: Mailbox
  busy: boolean
  status: string
  onDiscard: () => void
  onBack: () => void
}

export function ComposeHeader({ title, account, busy, status, onBack, onDiscard }: ComposeHeaderProps) {
  return (
    <header className="am-head">
      <button
        type="button"
        className="am-back liquid-control"
        onClick={onBack}
        aria-label="返回并收起"
        data-tip="收起草稿"
        disabled={busy}
      >
        <ChevronLeft aria-hidden />
      </button>
      <div className="am-sender" title={account.email}>
        <Owner box={account} />
        <div>
          <h1>{title}</h1>
          <span className="am-sr">发件人</span>
          <bdi dir="ltr">{account.email}</bdi>
        </div>
      </div>
      <DraftStatus status={status} />
      <button
        type="button"
        className="am-discard liquid-control"
        data-tip="丢弃草稿"
        aria-label="丢弃草稿"
        aria-haspopup="dialog"
        disabled={busy}
        onClick={onDiscard}
      >
        <Trash2 aria-hidden />
      </button>
    </header>
  )
}

function DraftStatus({ status }: { status: string }) {
  // Avoid flashing a spinner for autosaves that finish before the next keystroke.
  const [shown, setShown] = useState(status)
  useEffect(() => {
    if (!status.includes('正在')) {
      setShown(status)
      return
    }
    const delay = window.setTimeout(() => setShown(status), 450)
    return () => window.clearTimeout(delay)
  }, [status])
  const failed = /未保存|失败/.test(shown)
  const saving = shown.includes('正在')
  return (
    <span role="status" className="am-status" aria-atomic="true" data-failed={failed} title={shown || undefined}>
      {failed ? (
        <CircleAlert />
      ) : saving ? (
        <LoaderCircle className="am-saving" />
      ) : (
        shown.includes('已保存') && <CloudCheck />
      )}
      <span key={shown}>{shown}</span>
    </span>
  )
}
