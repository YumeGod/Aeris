import { t as tr } from '../../locales/i18n.ts'
import { useState, type FormEvent } from 'react'
import type { Mailbox } from '../../domain/model'
import { MailError } from '../../services/remote'
import { type FactorRequired } from '../../services/persistence'
import { FactorInput } from '../settings/FactorPanel'
import { StepAction, StepFeedback, StepHeader } from './LoginStep'

type Props = {
  challenge: FactorRequired
  enter: (box: Mailbox) => void | Promise<void>
  back: () => void
  onBusy?: (busy: boolean) => void
}
export function FactorChallenge({ challenge, enter, back, onBusy }: Props) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [expired, setExpired] = useState(false)
  function leave() {
    if (busy) return
    challenge.cancel()
    back()
  }
  async function verify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    if (expired) return leave()
    const form = e.currentTarget
    setBusy(true)
    onBusy?.(true)
    setProblem('')
    try {
      const next = await challenge.verify(code.trim())
      setCode('')
      await enter(next)
    } catch (err) {
      setCode('')
      setProblem((err as Error).message)
      const retry = err instanceof MailError && ['FACTOR_INVALID', 'RATE_LIMIT'].includes(err.code)
      setExpired(!retry)
      if (retry) requestAnimationFrame(() => form.querySelector('input')?.focus({ preventScroll: true }))
      setBusy(false)
      onBusy?.(false)
    }
  }
  return (
    <form className="factor-challenge" onSubmit={verify} method="post" aria-label={tr("双重验证")}>
      <StepHeader title={tr("双重验证")} busy={busy} back={leave}>
        <bdi>{challenge.email}</bdi>
      </StepHeader>
      {!expired && (
        <>
          <FactorInput
            autoFocus
            value={code}
            disabled={busy}
            onChange={(v) => {
              setCode(v)
              setProblem('')
            }}
          />
          <p className="factor-notes">{tr("输入 6 位动态验证码，也可使用备用恢复码。")}</p>
        </>
      )}
      <StepFeedback message={problem} />
      <StepAction busy={busy}>{expired ? tr("返回登录") : tr("验证并继续")}</StepAction>
    </form>
  )
}
