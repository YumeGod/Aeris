import { t as tr } from '../../locales/i18n.ts'
import { ArrowRight, ChevronLeft, LoaderCircle } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

export function StepHeader({ title, back, busy, previous, children }: {
  title: string; back: () => void; busy: boolean; previous?: boolean; children?: ReactNode
}) {
  return <header className="flow-heading">
    <button type="button" className="flow-back liquid-control" data-track="back" disabled={busy}
      aria-label={previous ? tr("上一步") : tr("返回登录")} onClick={back}>
      <ChevronLeft aria-hidden size={20}/>
    </button>
    <h2 tabIndex={-1}>{title}</h2>
    {children && <p>{children}</p>}
  </header>
}

export function StepAction({ busy, children }: { busy: boolean; children: ReactNode }) {
  return <button className="flow-submit liquid-control primary" data-track="submit" type="submit" disabled={busy} aria-busy={busy} aria-live="polite">
    {busy ? <><LoaderCircle size={17} className="login-busy" aria-hidden/>{tr("正在连接…")}</>
      : <>{children}<ArrowRight size={17} aria-hidden/></>}
  </button>
}

// Keep the previous line breaks until collapse finishes. Removing the text
// immediately would reset the grid's intrinsic height before it could move.
export function StepFeedback({ message, inline, repair }: {
  message?: string; inline?: boolean; repair?: () => void
}) {
  const canRepair = !!repair
  const [last, setLast] = useState({ message, canRepair })
  useEffect(() => {
    if (message) setLast({ message, canRepair })
  }, [message, canRepair])
  return <div className="flow-feedback" inert={!message}>
    <div>
      <p className={inline ? 'flow-warning' : 'login-error'} role={message ? 'alert' : undefined}
        id={inline && message ? 'connect-error' : undefined} tabIndex={inline && message ? -1 : undefined}>
        {message || last.message}
      </p>
      {(message ? canRepair : last.canRepair) &&
        <button type="button" className="login-cancel" onClick={repair}>{tr("更新邮箱连接")}</button>}
    </div>
  </div>
}
