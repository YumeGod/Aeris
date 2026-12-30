import { t as tr } from '../../locales/i18n.ts'
import { useEffect, useId, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Mailbox } from '../../domain/model'
import { request } from '../../services/remote'
import './quota.css'

type Usage = { usedBytes: number; limitBytes: number }
type Reply = Usage | { unavailable: true }

function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let index = 0
  while (bytes >= 1024 && index < units.length - 1) {
    index++
    bytes /= 1024
  }
  return Number(bytes.toFixed(2)) + ' ' + units[index]
}

type Props = { box: Mailbox; active?: boolean; disabled?: boolean }

export function Quota({ box, active = true, disabled = false }: Props) {
  const { id, email } = box
  const description = useId()
  const [revision, refresh] = useState(0)
  const [state, setState] = useState<{ account: string; loading: boolean; result?: Reply }>()

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    // Keep the last reading during a refresh, but never show another inbox's
    // figures, even if a connection outlives a switch to a different account.
    setState(last => ({ account: id, loading: true, result: last?.account === id ? last.result : undefined }))
    request<Reply>({ id, email }, 'quota', {}, signal).then(result => {
      if (!signal.aborted) setState({ account: id, loading: false, result })
    }).catch(() => {
      if (!signal.aborted) setState({ account: id, loading: false })
    })
    return () => controller.abort()
  }, [active, id, email, revision])

  const reading = state?.account === id ? state : undefined
  const waiting = !reading || reading.loading
  const result = reading?.result
  const data = result && !('unavailable' in result) ? result : undefined
  const available = data ? Math.max(0, data.limitBytes - data.usedBytes) : 0
  const ratio = data ? Math.min(1, data.usedBytes / data.limitBytes) : 0
  const status = data ? tr("已用") + " " + size(data.usedBytes) + ' / ' + size(data.limitBytes)
    : waiting ? tr("正在读取…") : result ? tr("服务器未返回容量") : tr("读取失败，点按重试")

  return (
    <button type="button" className="pref-link pref-edit-connection pref-quota"
      aria-label={tr("刷新邮箱容量")} aria-describedby={description} aria-busy={waiting}
      aria-disabled={waiting || disabled} disabled={disabled || !active}
      onClick={() => { if (!waiting) refresh(value => value + 1) }}>
      <span className="pref-quota-info" id={description} aria-live="polite">
        <span className="pref-quota-title">{tr("邮箱容量")}</span>
        <span key={status} className="pref-quota-reading">{status}</span>
        {data && <span className="pref-quota-capacity" data-full={!available}>
          <span className="pref-quota-track" aria-hidden>
            <span style={{ transform: 'scaleX(' + ratio + ')' }}/>
          </span>
          {available ? tr("剩余") + " " + size(available) : tr("容量已满")}
        </span>}
      </span>
      <RefreshCw aria-hidden style={{ rotate: revision + 'turn' }}/>
    </button>
  )
}
