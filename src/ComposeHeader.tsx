import { useEffect, useState } from 'react'
import { Check, ChevronLeft, CircleAlert, LoaderCircle, Send } from 'lucide-react'

interface ComposeHeaderProps {
  title: string
  sender: string
  busy: boolean
  sending: boolean
  onBack: () => void
}

export function ComposeHeader({ title, sender, busy, sending, onBack }: ComposeHeaderProps) {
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
      <div className="am-identity">
        <h1>{title}</h1>
        <span title={sender} aria-label={'发件人 ' + sender}>
          {sender}
        </span>
      </div>
      <button
        type="submit"
        aria-keyshortcuts="Meta+Enter Control+Enter"
        aria-haspopup="dialog"
        data-tip="核对后发送"
        data-remote="true"
        disabled={busy}
        className="primary am-send"
        data-sending={busy && sending}
      >
        <Send aria-hidden />
        {busy && sending ? '发送中…' : '发送'}
      </button>
    </header>
  )
}

export function DraftStatus({ status }: { status: string }) {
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
    <span role="status" className="am-status" data-failed={failed}>
      {failed ? (
        <CircleAlert />
      ) : saving ? (
        <LoaderCircle className="am-saving" />
      ) : (
        shown.includes('已保存') && <Check />
      )}
      <span>{shown}</span>
    </span>
  )
}
