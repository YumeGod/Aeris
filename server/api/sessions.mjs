import { randomBytes } from 'node:crypto'
import { error, expired, mailCookies } from './http.mjs'
import { createSecurity } from '../auth/security.mjs'

const idle = 30 * 60 * 1000
const sessionLife = 12 * 60 * 60 * 1000

export const closed = async entry => {
  entry.closing = true
  await entry.queue
  try { await entry.mail.close() } catch { /* the server may already have closed the stream */ }
}

// All connections and revocations are scoped to one API instance. Pending
// requests may outlive their original entry while a new connection takes over.
export function createSessions({ hosted, managed, outbox, allowRequest }) {
  const sessions = new Map()
  const secure = !!hosted?.origin
  const directory = hosted?.policy && hosted.vault.admin
  const opening = new Set()
  const pendingTasks = new Map()
  const security = directory && createSecurity({ managed, audit: userEvent, limit: allowRequest,
    invalidate, revokeOthers: disconnectOthers })

  // Capture the session before parsing a request. A logout or a rotated
  // cookie while awaiting the body must never select a replacement session.
  function bind(req, res) {
    const cookies = mailCookies(req, res, secure, managed)
    let session = sessions.get(cookies.key)
    const current = () => sessions.get(cookies.key) === session

    function expire() {
      security?.endSession(session)
      sessions.delete(cookies.key)
      cookies.expireSession()
    }

    function rotate(key) {
      sessions.delete(cookies.key)
      sessions.set(key, session)
      cookies.setSession(key)
    }

    function beginLogin(op, id) {
      if (opening.size >= 4) throw error('正在连接其他邮箱，请稍后再试。', 429)
      if (session && session.boxes.size >= 10 && !session.boxes.has(id) &&
          !['account/update', 'oauth/finish', 'account/verify'].includes(op))
        throw error('同时连接的邮箱过多，请先断开不使用的邮箱。', 429)
      const blocked = new Set()
      opening.add(blocked)
      if (session) session.pending++
      return {
        blocked,
        establish() {
          const key = randomBytes(32).toString('hex')
          session = { created: Date.now(), boxes: new Map(), receipts: new Map(), pending: 1 }
          sessions.set(key, session)
          cookies.setSession(key)
          return session
        },
        finish() {
          opening.delete(blocked)
          if (session) session.pending--
        },
      }
    }

    // Keep pending tasks visible to revocation until the response is checked.
    // Never block the next request on a rejection in the previous one.
    function enqueue(id, entry, run) {
      function ensureActive() {
        if (res.destroyed || entry.closing || !current() || session.boxes.get(id) !== entry) throw expired()
      }
      const task = entry.queue.then(() => {
        if (entry.closing) throw expired()
        return run(ensureActive)
      })
      entry.queue = task.then(() => {}, () => {})
      if (directory) pendingTasks.set(task, entry)
      return { task, release: () => pendingTasks.delete(task) }
    }

    return { get session() { return session }, cookies, current, expire, rotate, beginLogin, enqueue }
  }

  function* mailboxes(id) {
    for (const session of sessions.values()) {
      const box = session.boxes.get(id)
      if (box) yield box
    }
  }

  function clearReceipts(id, email) {
    for (const session of sessions.values()) session.receipts.delete(id + '/' + email)
  }

  function liveUsers() {
    const users = new Map()
    for (const session of sessions.values()) {
      for (const [id, box] of session.boxes) {
        if (!box.closing) users.set(id, (users.get(id) ?? 0) + 1)
      }
    }
    return users
  }

  function invalidate(email) {
    // An OAuth response may be in flight before we know the final address.
    // Mark every concurrent opening, including attempts with no cookie yet.
    const address = email.toLowerCase()
    for (const blocked of opening) blocked.add(address)
    managed.invalidateOpening(address)
    security?.cancel(address)
  }

  function disconnect(email) {
    outbox?.revoke(email)
    invalidate(email)
    const address = email.toLowerCase()
    // A replaced connection can still be draining its previous request.
    for (const entry of pendingTasks.values()) {
      if (entry.email === address) entry.revoked = true
    }
    for (const session of sessions.values()) {
      for (const [id, entry] of session.boxes) {
        if (entry.email !== address) continue
        session.boxes.delete(id)
        void closed(entry)
      }
    }
  }

  // Never invite a retry of a completed credential change or replace its
  // original upstream error just because recording the event failed.
  function userEvent(action, target, failed = false) {
    try { directory?.audit(action, { target, failed, kind: failed ? 'alert' : 'admin', mailbox: false }) }
    catch { /* the mailbox operation has already completed */ }
  }

  function disconnectOthers(session, id, device = 'others') {
    for (const active of sessions.values()) {
      const prior = active.boxes.get(id)
      if (active !== session && prior && (device === 'others' || device === prior.device)) {
        security?.endSession(active, prior.email)
        active.boxes.delete(id)
        void closed(prior)
      }
    }
  }

  function prune(now) {
    for (const [key, session] of sessions) {
      for (const [id, entry] of session.boxes) {
        if (now - entry.last > idle || now - session.created > sessionLife) {
          security?.endSession(session, entry.email)
          session.boxes.delete(id)
          void closed(entry)
        }
      }
      // Receipts survive re-authentication, without retaining a connection,
      // credentials, draft text or files. Drop them at the session deadline.
      const receipts = !hosted && [...session.receipts.values()].some(sent => sent.size)
      if (!session.boxes.size && !session.pending && (!receipts || now - session.created > sessionLife)) {
        security?.endSession(session)
        sessions.delete(key)
      }
    }
  }

  async function close() {
    const entries = [...sessions.values()].flatMap(s => [...s.boxes.values()])
    sessions.clear()
    await Promise.all(entries.map(closed))
  }

  return {
    bind, mailboxes, clearReceipts, security, liveUsers, userEvent,
    invalidate, disconnect, disconnectOthers, prune, close,
  }
}
