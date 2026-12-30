import { statSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { address } from '../mail/delivery.mjs'

const dayMs = 86_400_000
const dayOf = ms => new Date(ms).toISOString().slice(0, 10)
const userTypes = new Set(['domain', 'google', 'microsoft', 'imap'])

// A separately sealed, deliberately small projection. Management queries never
// read a message, attachment, snapshot contents, or upstream login credentials.
export function createAdminStore(db, directory, { encode, decode, digest }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_directory (
      account TEXT PRIMARY KEY, lookup BLOB NOT NULL UNIQUE,
      provider TEXT NOT NULL, last_login INTEGER, suspended INTEGER NOT NULL CHECK (suspended IN (0,1)),
      sealed BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS admin_login ON admin_directory(last_login DESC, account);
    CREATE TABLE IF NOT EXISTS admin_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL,
      kind TEXT NOT NULL, target TEXT NOT NULL, action TEXT NOT NULL, failed INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS admin_event_at ON admin_events(at);
    CREATE TABLE IF NOT EXISTS admin_days (
      day TEXT PRIMARY KEY, logins INTEGER NOT NULL, failures INTEGER NOT NULL
    ) STRICT;
  `)
  const byEmail = db.prepare('SELECT * FROM admin_directory WHERE lookup = ?')
  const publicId = db.prepare('SELECT account FROM admin_directory WHERE lookup = ?')
  const byAccount = db.prepare('SELECT * FROM admin_directory WHERE account = ?')
  const save = db.prepare(`
    INSERT INTO admin_directory (account, lookup, provider, last_login, suspended, sealed)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(lookup) DO UPDATE SET account = excluded.account,
      provider = excluded.provider, last_login = excluded.last_login,
      suspended = excluded.suspended, sealed = excluded.sealed
  `)
  const addEvent = db.prepare('INSERT INTO admin_events(at, kind, target, action, failed) VALUES (?, ?, ?, ?, ?)')
  const countDay = db.prepare(`
    INSERT INTO admin_days VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET
      logins = logins + excluded.logins, failures = failures + excluded.failures
  `)
  const cutEvents = db.prepare('DELETE FROM admin_events WHERE id <= ?')
  const cutDates = db.prepare('DELETE FROM admin_events WHERE at < ?')
  const cutDays = db.prepare('DELETE FROM admin_days WHERE day < ?')
  const tag = email => digest('directory/' + email.toLowerCase())
  // The public-to-SQL fields support aggregate counts without decrypting any
  // address. Authenticate them with the row before acting on an account.
  const context = (id, index, provider, lastLogin, suspended) => Buffer.concat([
    Buffer.from(JSON.stringify(['aeris/directory/v1', id, provider, lastLogin, suspended])), index,
  ])
  function open(row) {
    if (!row) return
    const { email, name } = decode(context(row.account, row.lookup, row.provider, row.last_login, row.suspended), row.sealed)
    return { id: row.account, email, name, suspended: !!row.suspended, provider: row.provider, lastLogin: row.last_login }
  }
  function put({ id, email, name, provider, lastLogin, suspended }) {
    const lookup = tag(email)
    const metadata = [id, lookup, provider, lastLogin, Number(suspended)]
    save.run(...metadata, encode(context(...metadata), { email, name }))
  }
  function user({ id, email, name, provider, lastLogin }) {
    if (!address(email) || !userTypes.has(provider) || !/^mail-[a-f0-9-]{32,36}$/i.test(id))
      throw Error('无效的用户标识。')
    const prev = open(byEmail.get(tag(email)))
    put({ id, email: email.toLowerCase(), provider, name: name || prev?.name || email.split('@')[0],
      lastLogin: lastLogin ?? prev?.lastLogin ?? null, suspended: prev?.suspended ?? false })
  }
  function audit(action, { kind = 'admin', target = '', failed = false, at = Date.now(),
    mailbox = kind === 'login' || kind === 'alert' } = {}) {
    // Only server-defined action labels and short anonymous references belong
    // in this table. Never use free-form exceptions, request fields or IPs.
    const alias = target.includes('@') ? publicId.get(tag(target))?.account ?? target : target
    const ref = alias ? digest('audit/' + alias).toString('hex').slice(0, 10) : ''
    const { lastInsertRowid } = addEvent.run(Math.trunc(at), kind, ref, action, Number(failed))
    if (mailbox) countDay.run(dayOf(at), Number(!failed), Number(failed))
    if (lastInsertRowid > 2000) cutEvents.run(lastInsertRowid - 2000)
  }
  function prune() {
    const limit = Date.now() - 30 * dayMs
    cutDates.run(limit)
    cutDays.run(dayOf(limit))
  }
  prune()
  function events({ kind = 'all', page = 1, limit = 25 } = {}) {
    const query = kind === 'all' ? '' : ' WHERE kind = ?'
    const args = kind === 'all' ? [] : [kind]
    const { total } = db.prepare('SELECT COUNT(*) AS total FROM admin_events' + query).get(...args)
    const rows = db.prepare('SELECT * FROM admin_events' + query +
      ' ORDER BY at DESC, id DESC LIMIT ? OFFSET ?').all(...args, limit, (page - 1) * limit)
    return { items: rows.map(row => ({ ...row, failed: !!row.failed })), total }
  }
  function users({ query, state, provider, page, limit }, live) {
    const items = []
    const needle = query.toLowerCase().trim()
    const skip = (page - 1) * limit
    let total = 0
    const where = [], args = []
    if (provider !== 'all') {
      where.push('u.provider = ?')
      args.push(provider)
    }
    if (state === 'active' || state === 'suspended') {
      where.push('u.suspended = ?')
      args.push(Number(state === 'suspended'))
    }
    if (state === 'recent') {
      where.push('u.last_login >= ?')
      args.push(Date.now() - 7 * dayMs)
    }
    const condition = where.length ? ' WHERE ' + where.join(' AND ') : ''
    const select = `
      SELECT u.*, COALESCE(length(s.sealed), 0) AS bytes FROM admin_directory u
      LEFT JOIN snapshots s ON s.account = u.account` + condition + ' ORDER BY u.last_login DESC, u.account'
    const item = row => ({ ...open(row), sessions: live.get(row.account) ?? 0, bytes: row.bytes })
    // Most views decrypt at most one page. A free-text search must inspect
    // matching rows in-process, since we never maintain an unsealed name index.
    if (!needle && state !== 'online') {
      const { total } = db.prepare('SELECT COUNT(*) AS total FROM admin_directory u' + condition).get(...args)
      const rows = db.prepare(select + ' LIMIT ? OFFSET ?').all(...args, limit, skip)
      return { items: rows.map(item), total }
    }
    for (const row of db.prepare(select).iterate(...args)) {
      const sessions = live.get(row.account) ?? 0
      if (state === 'online' && !sessions) continue
      if (!needle && (total < skip || items.length >= limit)) {
        total++
        continue
      }
      const value = item(row)
      if (needle && !value.email.includes(needle) && !value.name.toLowerCase().includes(needle)) continue
      if (total++ >= skip && items.length < limit) items.push(value)
    }
    return { items, total }
  }
  function days() {
    const now = Date.now()
    const query = db.prepare('SELECT day,logins,failures FROM admin_days WHERE day = ?')
    return Array.from({ length: 7 }, (_, i) => {
      const day = dayOf(now - (6 - i) * dayMs)
      return query.get(day) ?? { day, logins: 0, failures: 0 }
    })
  }
  function volume() {
    return db.prepare('SELECT COUNT(*) AS snapshots, COALESCE(SUM(length(sealed)), 0) AS snapshotBytes FROM snapshots').get()
  }
  function system() {
    const bytes = file => statSync(join(directory, file), { throwIfNoEntry: false })?.size ?? 0
    let diskFree = null, diskTotal = null
    try {
      const disk = statfsSync(directory)
      diskFree = disk.bavail * disk.bsize
      diskTotal = disk.blocks * disk.bsize
    } catch { /* Filesystem metrics are optional on restricted volumes. */ }
    return { ...volume(), diskFree, diskTotal, databaseBytes: bytes('aeris.sqlite'), walBytes: bytes('aeris.sqlite-wal') }
  }
  function overview() {
    const providers = { domain: 0, imap: 0, google: 0, microsoft: 0 }
    let users = 0, active = 0, suspended = 0
    const counts = db.prepare(`
      SELECT provider, COUNT(*) AS users, COUNT(*) FILTER (WHERE last_login >= ?) AS active,
        SUM(suspended) AS suspended FROM admin_directory GROUP BY provider
    `)
    for (const row of counts.all(Date.now() - 7 * dayMs)) {
      users += row.users
      providers[row.provider] = row.users
      active += row.active
      suspended += row.suspended
    }
    return { users, active, suspended, providers, bytes: volume().snapshotBytes,
      days: days(), events: events({ limit: 6 }).items }
  }
  function state(item, suspended) {
    db.exec('BEGIN IMMEDIATE')
    try {
      put({ ...item, suspended })
      audit(suspended ? '停用账户' : '恢复账户', { target: item.id })
      db.exec('COMMIT')
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw err
    }
  }
  return {
    user, audit, users, events, overview, system, prune, state,
    account: id => open(byAccount.get(id)),
    suspended: email => !!open(byEmail.get(tag(email)))?.suspended,
  }
}
