const day = 86_400_000
const retention = 30 * day
const maxContent = 128 * 1024 ** 2
const error = (publicMessage, status = 409, code = 'CONFLICT') =>
  Object.assign(new Error(publicMessage), { publicMessage, status, code })
const conflict = () => error('投递状态已变动，请刷新后核对。')
const invalidId = () => error('请检查投递编号。', 400, 'INVALID')
const requestId = value => {
  if (typeof value !== 'string' || !/^[a-z0-9:-]{1,150}$/i.test(value)) throw invalidId()
  return value
}

// Keep the small list projection separate from the immutable draft. Polling
// the outbox never opens attachment data or the one-job domain credential.
export function createOutboxStore(db, { encode, decode, owner }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS outbox (
      account TEXT NOT NULL, request TEXT NOT NULL, owner TEXT NOT NULL,
      due INTEGER NOT NULL, wake INTEGER NOT NULL, expires INTEGER NOT NULL,
      status TEXT NOT NULL, summary BLOB NOT NULL, content BLOB, permit BLOB,
      PRIMARY KEY (account, request)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS outbox_ready ON outbox(status, wake);
    CREATE INDEX IF NOT EXISTS outbox_expires ON outbox(expires);
    CREATE INDEX IF NOT EXISTS outbox_owner ON outbox(owner, status);
  `)
  const columns = 'account, request, owner, due, wake, expires, status, summary'
  const read = db.prepare('SELECT ' + columns + ' FROM outbox WHERE account = ? AND request = ?')
  const full = db.prepare('SELECT content FROM outbox WHERE account = ? AND request = ?')
  const permit = db.prepare('SELECT permit FROM outbox WHERE account = ? AND request = ?')
  const insert = db.prepare('INSERT INTO outbox VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const remove = db.prepare('DELETE FROM outbox WHERE expires <= ?')
  const change = db.prepare(`UPDATE outbox SET status=?, wake=?, expires=?, summary=?,
    permit=CASE WHEN ?='pending' THEN permit ELSE NULL END,
    content=CASE WHEN ? THEN NULL ELSE content END WHERE account=? AND request=? AND status=?`)
  const storage = db.prepare(`SELECT count(*) AS count, sum(length(content)) AS bytes FROM outbox
    WHERE account=? AND content IS NOT NULL`)
  const list = db.prepare(`SELECT ${columns} FROM outbox WHERE account=? AND status!='dismissed'
    ORDER BY CASE WHEN status IN ('pending','sending') THEN due ELSE 9223372036854775807 END, due DESC`)
  const due = db.prepare(`SELECT account, request FROM outbox WHERE status='pending' AND wake<=? ORDER BY wake LIMIT 200`)
  const interrupted = db.prepare(`SELECT ${columns} FROM outbox WHERE status='sending'`)
  const pending = db.prepare(`SELECT ${columns} FROM outbox WHERE status='pending' AND owner=?`)
  const recent = db.prepare(`DELETE FROM outbox WHERE account=? AND status='sent' AND rowid IN (
    SELECT rowid FROM outbox WHERE account=? AND status='sent' ORDER BY expires DESC, rowid DESC LIMIT -1 OFFSET 100
  )`)
  const context = (row, part = 'summary', digest) => Buffer.from(JSON.stringify([
    'aeris/outbox/v1', part, row.account, row.request, row.owner, row.due,
    ...(part === 'summary' ? [row.status, row.wake, row.expires] : [digest]),
  ]))
  function transaction(job) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = job()
      db.exec('COMMIT')
      return result
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw err
    }
  }
  function summary(row) {
    try { return decode(context(row), row.summary) }
    catch { throw conflict() }
  }
  function job(account, request) {
    const row = read.get(account, requestId(request))
    if (!row) throw conflict()
    return { ...row, ...summary(row) }
  }
  function content(row) {
    return decode(context(row, 'content', row.digest), full.get(row.account, row.request).content)
  }
  function transition(row, status, patch = {}, wake = row.wake) {
    const { account, request, digest, schedule, email } = row
    const expires = status === 'pending' || status === 'sending' ? row.expires : Date.now() + retention
    const item = { ...row.item, ...patch, status }
    const next = { ...row, status, wake, expires }
    const value = status === 'dismissed' ? {} : { item, digest, schedule, email }
    const drop = ['sent', 'unknown', 'dismissed'].includes(status)
    const result = change.run(status, wake, expires, encode(context(next), value), status, Number(drop),
      account, request, row.status)
    if (result.changes !== 1) throw conflict()
    if (status === 'sent') recent.run(account, account)
    return item
  }

  function enqueue(account, email, draft, digest, schedule, auth) {
    const request = requestId(draft.requestId)
    return transaction(() => {
      const createdAt = Date.now()
      remove.run(createdAt)
      const previous = read.get(account, request)
      if (previous) {
        const old = summary(previous)
        if (old.digest !== digest || old.schedule !== schedule || old.email !== email ||
            previous.status === 'cancelled' || previous.status === 'dismissed') throw conflict()
        return old.item
      }
      const at = schedule < 0 ? createdAt - schedule * 1000 : schedule
      if (at <= createdAt || at > createdAt + 366 * day)
        throw error('请选择未来 366 天内的发送时间。', 400, 'INVALID')
      // The immediate delivery path acquires this same database lock before
      // writing its reservation. A request cannot also join this queue.
      if (db.prepare('SELECT 1 FROM deliveries WHERE account=? AND request=? AND expires>?')
        .get(account, request, createdAt)) throw conflict()
      const usage = storage.get(account)
      if (usage.count >= 100 || usage.bytes + Buffer.byteLength(JSON.stringify(draft)) > maxContent)
        throw error('发件箱最多保留 100 封待处理邮件，共 128 MiB。请先清理。', 413, 'TOO_LARGE')
      const item = { id: request, at, createdAt, subject: draft.subject, to: draft.to, status: 'pending' }
      const row = { account, request, owner: owner(email), due: at, wake: at, expires: at + retention, status: item.status }
      insert.run(account, request, row.owner, at, at, row.expires, row.status,
        encode(context(row), { item, digest, schedule, email }),
        encode(context(row, 'content', digest), draft), auth ? encode(context(row, 'permit', digest), auth) : null)
      return item
    })
  }

  function cancel(account, request) {
    return transaction(() => {
      const row = job(account, request)
      if (!['pending', 'failed', 'cancelled'].includes(row.status)) throw conflict()
      const draft = content(row)
      // Preserve the envelope groups, especially blind copies, on a partial
      // SMTP rejection. Never include accepted addressees in a retry draft.
      if (row.item.rejected?.length) {
        const failed = new Set(row.item.rejected.map(a => a.toLowerCase()))
        for (const key of ['to', 'cc', 'bcc']) {
          if (draft[key]) draft[key] = draft[key].filter(a => failed.has(a.toLowerCase()))
        }
      }
      // A lost HTTP response must not lose the only copy. Retain until the
      // client confirms its new draft was saved or the recovery window ends.
      if (row.status !== 'cancelled') transition(row, 'cancelled')
      return { draft }
    })
  }
  function dismiss(account, request) {
    const row = job(account, request)
    if (row.status === 'sending' || row.status === 'pending') throw conflict()
    if (row.status !== 'dismissed') transition(row, 'dismissed')
    return { ok: true }
  }
  return {
    enqueue, cancel, dismiss, content,
    list(account) {
      return list.all(account).map(row => summary(row).item)
    },
    revoke(email) {
      for (const row of pending.all(owner(email))) {
        transition({ ...row, ...summary(row) }, 'failed', { error: '账户授权已变更，邮件未发送。请取回后重新确认。' })
      }
    },
    prune() { remove.run(Date.now()) },
    due() { return due.all(Date.now()) },
    interrupted() { return interrupted.all().map(row => ({ ...row, ...summary(row) })) },
    pending(account, request) {
      const row = job(account, request)
      if (row.status !== 'pending' || row.wake > Date.now()) return
      const data = permit.get(account, request).permit
      const auth = data && decode(context(row, 'permit', row.digest), data)
      return { row, auth }
    },
    defer(row, until) { transition(row, 'pending', {}, until) },
    claim(row) {
      const draft = content(row)
      transition(row, 'sending')
      return draft
    },
    finish(row, changes) { transition(row, changes.status, changes) },
    checkSubmission(account, request, digest, queued) {
      const row = read.get(account, request)
      if (queued) {
        if (row?.status !== 'sending' || summary(row).digest !== digest) throw conflict()
      } else if (row) throw error('此邮件已有排队记录，请在发件箱核对。')
    },
  }
}
