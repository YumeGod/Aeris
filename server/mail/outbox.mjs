import { createHash } from 'node:crypto'

const maxLate = 24 * 60 * 60 * 1000
const uncertain = { status: 'unknown', error: '无法确认投递结果，请先核对已发送邮件，避免重复发送。' }
const fail = error => ({ status: 'failed', error })
const unavailable = fail('邮箱授权或连接不可用，邮件未发送。请检查邮箱设置后取回。')
const beforeData = new Set(['REJECTED', 'DISCONNECTED', 'AUTH', 'TOO_LARGE', 'INVALID_DRAFT', 'UNAVAILABLE'])
const invalid = () => Object.assign(new Error('Invalid outbox schedule'), {
  status: 400, code: 'INVALID', publicMessage: '请选择发送日期与时间，或设置 5 至 30 秒的撤销时间。',
})

function schedule({ at, delay }) {
  if (at !== undefined && delay === undefined && Number.isSafeInteger(at) && at > 0) return at
  if (delay !== undefined && at === undefined && Number.isInteger(delay) && delay >= 5 && delay <= 30) return -delay
  throw invalid()
}
function accepted(result, draft) {
  if (!result) return uncertain
  const warning = result.warning ? { warning: result.warning } : {}
  if (result.rejected?.length) {
    const rejected = new Set(result.rejected.map(a => a.trim().toLowerCase()))
    const recipients = [...draft.to, ...(draft.cc ?? []), ...(draft.bcc ?? [])]
    const retry = recipients.filter(a => rejected.has(a.toLowerCase()))
    if (new Set(retry.map(a => a.toLowerCase())).size !== rejected.size) return uncertain
    return { ...fail('有 ' + retry.length + ' 个地址未送达，取回后仅包含这些收件人。'), rejected: retry, ...warning }
  }
  return { status: 'sent', ...warning }
}

// One writer owns the queue on the single hosted instance. A task stays
// cancellable during network setup. The synchronous claim right before
// deliver() is the boundary after which cancellation is no longer safe.
export function createOutbox({ vault, managed, guard, deliver, limit, interval = 500 }) {
  const store = vault.outbox
  const running = new Map()
  const receipts = {
    beginDelivery: (account, request, digest) => vault.beginDelivery(account, request, digest, true),
    finishDelivery: vault.finishDelivery,
    rejectDelivery: vault.rejectDelivery,
  }
  let closed = false
  let nextPrune = 0
  function queue(account, entry, draft, timing = {}) {
    const when = schedule(timing)
    const permit = managed.deliveryPermit(account, entry)
    const digest = createHash('sha256').update(JSON.stringify(draft)).digest('hex')
    return store.enqueue(account, entry.email, draft, digest, when, permit)
  }

  // SMTP may have accepted DATA before the previous process stopped. An
  // accepted receipt is definitive. A missing one is never permission to send.
  for (const row of store.interrupted()) {
    let result = uncertain
    try {
      const receipt = vault.deliveryResult(row.account, row.request, row.digest)
      result = accepted(receipt, receipt?.rejected?.length ? store.content(row) : undefined)
    } catch { /* A corrupt receipt cannot prove acceptance. */ }
    store.finish(row, result)
  }

  async function run(account, request) {
    const task = store.pending(account, request)
    if (!task) return
    const { row, auth } = task
    if (Date.now() - row.due > maxLate)
      return store.finish(row, fail('已错过发送时间超过一天，请取回后重新确认。'))
    try {
      guard(row.email)
      // Share the actual SMTP budget with interactive sends. Throttling only
      // moves the next check and never modifies the user's requested time.
      limit(account)
      await managed.scheduledDelivery(account, row.email, auth, async mail => {
        if (closed) return
        const current = store.pending(account, request)
        if (!current) return
        guard(row.email)
        const draft = store.claim(row)
        row.status = 'sending'
        let result
        try {
          const delivery = await deliver({ mail, sent: new Map() }, draft, receipts, account)
          result = accepted(delivery, draft)
        } catch (err) {
          result = beforeData.has(err.code) ? fail('邮件未提交。请检查收件人、邮件内容与连接后取回。') : uncertain
        }
        store.finish(row, result)
      })
    } catch (err) {
      if (row.status === 'sending') throw err
      if (!store.pending(account, request)) return
      if (err.code === 'RATE_LIMIT' || err.code === 'CONFLICT') {
        const seconds = Math.min(60, Math.max(1, Number(err.retry) || 5))
        store.defer(row, Date.now() + seconds * 1000)
      } else store.finish(row, unavailable)
    }
  }
  async function runDue() {
    if (closed || running.size >= 2) return
    if (Date.now() >= nextPrune) {
      store.prune()
      nextPrune = Date.now() + 60_000
    }
    const tasks = []
    for (const { account, request } of store.due()) {
      if (running.has(account)) continue
      const task = run(account, request).finally(() => running.delete(account))
      running.set(account, task)
      tasks.push(task)
      if (running.size >= 2) break
    }
    await Promise.all(tasks)
  }
  const timer = interval > 0 && setInterval(() => {
    runDue().catch(() => console.error('Aeris 发件箱任务状态异常，请检查账户库存储。'))
  }, interval).unref()
  return {
    queue, list: store.list, cancel: store.cancel, dismiss: store.dismiss, revoke: store.revoke, runDue,
    busy: account => running.has(account),
    async close() {
      closed = true
      if (timer) clearInterval(timer)
      await Promise.allSettled(running.values())
    },
  }
}
