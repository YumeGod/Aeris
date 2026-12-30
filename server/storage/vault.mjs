import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { createAdminStore } from './admin-store.mjs'
import { createOutboxStore } from './outbox-store.mjs'
import { address } from '../mail/delivery.mjs'

const limit = 36 * 1024 ** 2
const retention = 30 * 24 * 60 * 60 * 1000
const ivBytes = 12
const tagBytes = 16
const loginLimit = 128 * 1024
const keyCheck = Buffer.from('aeris/vault/key-check/v1')
const context = (account, version) =>
  Buffer.from(JSON.stringify(['aeris/vault/snapshot/v1', account, version]))
const failure = (status, code, publicMessage) =>
  Object.assign(new Error(publicMessage), { status, code, publicMessage })

// Keep the nonce and full authentication tag with each ciphertext. A row
// cannot be interpreted under another account, version or the key check.
function seal(key, aad, text) {
  const iv = randomBytes(ivBytes)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: tagBytes })
  cipher.setAAD(aad)
  const ciphertext = cipher.update(text, 'utf8')
  const end = cipher.final()
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext, end])
}

function unseal(key, aad, sealed) {
  const iv = sealed.subarray(0, ivBytes)
  const tag = sealed.subarray(ivBytes, ivBytes + tagBytes)
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: tagBytes })
  decipher.setAAD(aad)
  decipher.setAuthTag(tag)
  const text = decipher.update(sealed.subarray(ivBytes + tagBytes))
  return Buffer.concat([text, decipher.final()]).toString('utf8')
}

function openDatabase(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const dir = lstatSync(directory)
  if (!dir.isDirectory() || (process.platform !== 'win32' && dir.mode & 0o077)) {
    throw new Error('请使用仅当前用户可访问的独立账户库目录。')
  }
  const path = join(directory, 'aeris.sqlite')
  // Create the database privately before SQLite opens it or creates WAL files.
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try {
    fchmodSync(fd, 0o600)
  } finally {
    closeSync(fd)
  }
  return new DatabaseSync(path, { timeout: 5000 })
}

// Bound memory across all connections in the process, including unknown logins.
// Each operation uses about 32 MiB. Transfer a released slot to the next waiter.
const derive = promisify(scrypt)
const waiting = []
let running = 0
async function passwordHash(password, salt) {
  if (running < 2) running++
  else {
    if (waiting.length >= 8) throw failure(429, 'RATE_LIMIT', '登录请求较多，请稍后重试。')
    await new Promise((resolve) => waiting.push(resolve))
  }
  try {
    return await derive(password, salt, 32, { N: 2 ** 15, r: 8, p: 3, maxmem: 48 * 1024 ** 2 })
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}

function logins(db, key, credentials, initialDirectory) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS logins (
      login BLOB PRIMARY KEY CHECK (length(login) = 32),
      salt BLOB NOT NULL CHECK (length(salt) = 16),
      verifier BLOB NOT NULL CHECK (length(verifier) = 32),
      sealed BLOB NOT NULL CHECK (length(sealed) BETWEEN ${ivBytes + tagBytes} AND ${loginLimit + ivBytes + tagBytes})
    ) STRICT
  `)
  const find = db.prepare('SELECT salt FROM logins WHERE login = ?')
  // Independent of the frequently written mail snapshot. Credentials, audit
  // history and recovery proofs are never accepted from the snapshot API.
  db.exec('CREATE TABLE IF NOT EXISTS identities (login BLOB PRIMARY KEY, sealed BLOB NOT NULL) STRICT')
  const identity = db.prepare('SELECT sealed FROM identities WHERE login = ?')
  const writeIdentity = db.prepare('INSERT OR REPLACE INTO identities VALUES (?, ?)')
  const get = db.prepare('SELECT salt, verifier, sealed FROM logins WHERE login = ?')
  const insert = db.prepare('INSERT INTO logins VALUES (?, ?, ?, ?) ON CONFLICT(login) DO NOTHING')
  const update = db.prepare('UPDATE logins SET sealed = ? WHERE login = ? AND sealed = ?')
  const change = db.prepare(`
    UPDATE logins SET salt = ?, verifier = ?, sealed = ?
    WHERE login = ? AND salt = ? AND verifier = ? AND sealed = ?
  `)
  const invalid = () => failure(400, 'INVALID', '请检查账号和登录信息。')
  const denied = () => failure(401, 'BAD_LOGIN', '账号或密码不正确。')
  const conflict = () => failure(409, 'CONFLICT', '账号信息已更新，请重新登录。')
  const valid = (value) =>
    typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.isWellFormed()
  const lookup = (login) => createHmac('sha256', credentials.subarray(0, 32)).update(login).digest()
  const aad = (id, row) =>
    Buffer.concat([Buffer.from('aeris/vault/login-record/v1'), id, row.salt, row.verifier])

  function serialize(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw invalid()
    let text
    try {
      text = JSON.stringify(record)
    } catch {
      throw invalid()
    }
    if (!text?.startsWith('{') || Buffer.byteLength(text) > loginLimit) throw invalid()
    return text
  }
  function decode(id, row) {
    try {
      return JSON.parse(unseal(key, aad(id, row), row.sealed))
    } catch {
      throw denied()
    }
  }

  // The server key protects the opaque index and password verifier separately.
  // Only the encrypted upstream record needs to change when OAuth rotates a token.
  async function verifyBytes(id, password, salt) {
    const derived = await passwordHash(password, salt)
    try {
      if (!db.isOpen) throw new Error('账户库已关闭。')
      return createHmac('sha256', credentials.subarray(32)).update(id).update(derived).digest()
    } finally {
      derived.fill(0)
    }
  }
  async function authenticate(login, password) {
    if (!valid(login) || !valid(password)) throw denied()
    const id = lookup(login)
    const salt = find.get(id)?.salt ?? randomBytes(16)
    const verifier = await verifyBytes(id, password, salt)
    // Re-read after scrypt so a concurrent token rotation is visible to this login.
    const row = get.get(id)
    if (!timingSafeEqual(verifier, row?.verifier ?? Buffer.alloc(32)) || !row) throw denied()
    return { id, row, record: decode(id, row) }
  }
  function replace(id, row, text) {
    const sealed = seal(key, aad(id, row), text)
    return update.run(sealed, id, row.sealed).changes === 1
  }

  function updateToken(login, token, matches) {
    if (!valid(login) || typeof token !== 'string' || !token) return false
    const id = lookup(login)
    const row = get.get(id)
    if (!row) return false
    const record = decode(id, row)
    if (typeof record.refreshToken !== 'string' || !record.refreshToken || !matches(record)) return false
    return replace(id, row, serialize({ ...record, refreshToken: token }))
  }

  // A migrated account retains its original snapshot key. Bind subsequent
  // grants to the provider subject separately, even when the email matches.
  function reauthorizeAccount(login, subject, refreshToken, provider) {
    let account
    const saved = updateToken(login, refreshToken, record => {
      if (!valid(subject) || (record.oauthId ?? record.id) !== subject ||
          !['google', 'microsoft'].includes(record.profile?.provider) ||
          (provider && record.profile.provider !== provider)) return false
      account = record.id
      return valid(account)
    })
    return saved ? account : undefined
  }

  // Hold only a version marker during the redirect. A password change,
  // repair, removal or second migration invalidates the original proof.
  const versionOf = row => createHash('sha256').update(row.sealed).digest('hex')
  const manual = (record, account, email) => record.id === account &&
    record.profile?.email === email && !record.profile.provider && !record.refreshToken && !!record.password

  function identityData(login, changes) {
    const id = lookup(login)
    const context = Buffer.concat([Buffer.from('aeris/vault/identity/v1'), id])
    const row = identity.get(id)
    const value = row ? JSON.parse(unseal(key, context, row.sealed)) : {}
    if (changes) {
      Object.assign(value, changes)
      writeIdentity.run(id, seal(key, context, JSON.stringify(value)))
    }
    return value
  }
  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE')
    try {
      operation()
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  async function setPassword(login, id, verified, next, validate) {
    const salt = randomBytes(16)
    const verifier = await verifyBytes(id, next, salt)
    // Re-read after hashing, preserving any rotated OAuth token.
    const row = get.get(id)
    if (!row || !timingSafeEqual(verified.verifier, row.verifier)) throw conflict()
    const record = decode(id, row)
    const text = serialize(record)
    validate?.(record)
    const sealed = seal(key, aad(id, { salt, verifier }), text)
    transaction(() => {
      if (change.run(salt, verifier, sealed, id, row.salt, row.verifier, row.sealed).changes !== 1)
        throw conflict()
      if (identity.get(id)) identityData(login, { recovery: undefined })
    })
  }

  // One-time upgrade. Older domain identities contain no reversible address
  // and will join the directory on their next successful sign-in.
  if (initialDirectory) {
    for (const row of db.prepare('SELECT * FROM logins').iterate()) {
      let record
      try { record = decode(row.login, row) } catch { continue }
      const { id, profile } = record
      if (!address(profile?.email) || !/^mail-[a-f0-9-]{32,36}$/i.test(id)) continue
      const login = 'external/' + profile.email.toLowerCase()
      if (!timingSafeEqual(lookup(login), row.login)) continue
      const { history, name } = identityData(login)
      initialDirectory.user({ id, email: profile.email, name: name ?? profile.name,
        provider: profile.provider || 'imap', lastLogin: history?.[0]?.createdAt })
    }
  }

  return {
    identityData,
    removeIdentity(login, account, external) {
      const id = lookup(login)
      transaction(() => {
        if (external) {
          const row = get.get(id)
          if (!row || decode(id, row).id !== account) throw conflict()
          db.prepare('DELETE FROM logins WHERE login = ?').run(id)
        }
        db.prepare('DELETE FROM identities WHERE login = ?').run(id)
        db.prepare('DELETE FROM snapshots WHERE account = ?').run(account)
        db.prepare('DELETE FROM deliveries WHERE account = ?').run(account)
        db.prepare('DELETE FROM outbox WHERE account = ?').run(account)
        db.prepare('DELETE FROM admin_directory WHERE account = ?').run(account)
      })
    },
    // Only after the account layer verified an independent recovery proof.
    async resetLogin(login, next, validate) {
      if (!valid(next) || typeof validate !== 'function') throw invalid()
      const id = lookup(login)
      const row = get.get(id)
      if (!row) throw denied()
      await setPassword(login, id, row, next, validate)
    },
    hasLogin(login) {
      return valid(login) && !!find.get(lookup(login))
    },
    async registerLogin(login, password, record) {
      if (!valid(login) || !valid(password)) throw invalid()
      const text = serialize(record)
      const id = lookup(login)
      const salt = randomBytes(16)
      const verifier = await verifyBytes(id, password, salt)
      const sealed = seal(key, aad(id, { salt, verifier }), text)
      if (insert.run(id, salt, verifier, sealed).changes !== 1)
        throw failure(409, 'ACCOUNT_EXISTS', '此账号已注册。')
    },
    async loginWithPassword(login, password) {
      return (await authenticate(login, password)).record
    },
    // Called only by the worker with the identity sealed at enqueue time.
    // Never return the verifier, expose an arbitrary identity record, or
    // reuse the account that subsequently registered a released address.
    deliveryLogin(login, account) {
      if (!valid(login) || !login.startsWith('external/')) throw denied()
      const id = lookup(login)
      const row = get.get(id)
      if (!row) throw denied()
      const record = decode(id, row)
      if (record.id !== account || 'external/' + record.profile?.email !== login) throw denied()
      return record
    },
    async changePassword(login, currentPassword, newPassword, validate) {
      if (!valid(newPassword) || currentPassword === newPassword) throw invalid()
      const { id, row: verified } = await authenticate(login, currentPassword)
      await setPassword(login, id, verified, newPassword, validate)
    },
    async replaceLogin(login, password, record, validate) {
      const text = serialize(record)
      const { id, row } = await authenticate(login, password)
      validate?.()
      if (!replace(id, row, text)) throw conflict()
    },
    async migrationVersion(login, password, account, email) {
      const { row, record } = await authenticate(login, password)
      if (!manual(record, account, email)) throw conflict()
      return versionOf(row)
    },
    migrateLogin(login, version, { id: account, profile, oauthId, refreshToken }) {
      const id = lookup(login)
      const row = get.get(id)
      if (!row || versionOf(row) !== version || !manual(decode(id, row), account, profile.email))
        throw conflict()
      if (!['google', 'microsoft'].includes(profile.provider) || !valid(oauthId) ||
          typeof refreshToken !== 'string' || !refreshToken) throw invalid()
      const text = serialize({ id: account, profile, oauthId, refreshToken })
      if (!replace(id, row, text)) throw conflict()
    },
    rotateToken(login, oldToken, newToken) {
      return updateToken(login, newToken, (record) => record.refreshToken === oldToken)
    },
    reauthorizeAccount,
    reauthorize(login, id, refreshToken) {
      return !!reauthorizeAccount(login, id, refreshToken)
    },
  }
}

function deliveries(db, key, outbox) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deliveries (
      account TEXT NOT NULL,
      request TEXT NOT NULL,
      expires INTEGER NOT NULL,
      sealed BLOB NOT NULL,
      PRIMARY KEY (account, request)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS deliveries_expiry ON deliveries(expires);
  `)
  const purge = db.prepare('DELETE FROM deliveries WHERE expires <= ?')
  purge.run(Date.now())
  const get = db.prepare('SELECT expires, sealed FROM deliveries WHERE account = ? AND request = ?')
  const put = db.prepare(`
    INSERT INTO deliveries (account, request, expires, sealed) VALUES (?, ?, ?, ?)
    ON CONFLICT(account, request) DO UPDATE SET expires = excluded.expires, sealed = excluded.sealed
  `)
  const remove = db.prepare('DELETE FROM deliveries WHERE account = ? AND request = ?')
  const conflict = () => failure(409, 'CONFLICT', '无法确认这次投递记录，请先核对已发送邮件。')

  // A committed, authenticated empty string marks an attempt with no known
  // outcome. A process exit after SMTP acceptance must not permit a retry.
  function change(account, request, digest, operation) {
    const aad = (expires) =>
      Buffer.from(JSON.stringify(['aeris/vault/delivery/v1', account, request, digest, expires]))
    db.exec('BEGIN IMMEDIATE')
    try {
      const now = Date.now()
      purge.run(now)
      const row = get.get(account, request)
      let previous
      if (row) {
        try {
          previous = unseal(key, aad(row.expires), row.sealed)
        } catch {
          // A different digest or a damaged record must never look like a new send.
          throw conflict()
        }
      }
      const write = (text) => {
        const expires = now + retention
        put.run(account, request, expires, seal(key, aad(expires), text))
      }
      const result = operation(previous, write)
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    deliveryResult(account, request, digest) {
      return change(account, request, digest, previous => previous ? JSON.parse(previous) : undefined)
    },
    beginDelivery(account, request, digest, queued = false) {
      return change(account, request, digest, (previous, write) => {
        if (previous === '') return { fresh: false }
        if (previous !== undefined) return { fresh: false, result: JSON.parse(previous) }
        outbox.checkSubmission(account, request, digest, queued)
        write('')
        return { fresh: true }
      })
    },
    finishDelivery(account, request, digest, result) {
      change(account, request, digest, (previous, write) => {
        if (previous !== '') throw conflict()
        write(JSON.stringify(result))
      })
    },
    rejectDelivery(account, request, digest) {
      change(account, request, digest, (previous) => {
        if (previous === '') remove.run(account, request)
      })
    },
  }
}

export function createVault({ directory, masterKey }) {
  const key = Buffer.from(typeof masterKey === 'string' ? masterKey : '', 'base64')
  if (key.length !== 32 || key.toString('base64') !== masterKey)
    throw new Error('账户库主密钥须为 32 字节的 Base64 编码。')
  const db = openDatabase(directory)
  const credentials = Buffer.from(hkdfSync('sha256', key, '', 'aeris/vault/logins/v1', 64))

  function close() {
    if (db.isOpen) db.close()
    key.fill(0)
    credentials.fill(0)
  }

  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; BEGIN IMMEDIATE')
    // Only initialize a new database. Missing verification metadata in an
    // existing vault must never be replaced by a proof for the supplied key.
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get()) {
      db.exec(`
        CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK (id = 1), proof BLOB NOT NULL) STRICT;
        CREATE TABLE snapshots (
          account TEXT PRIMARY KEY,
          version INTEGER NOT NULL CHECK (version > 0),
          sealed BLOB NOT NULL CHECK (length(sealed) BETWEEN ${ivBytes + tagBytes} AND ${limit + ivBytes + tagBytes})
        ) STRICT;
      `)
      db.prepare('INSERT INTO metadata VALUES (1, ?)').run(seal(key, keyCheck, ''))
    }
    const proof = db.prepare('SELECT proof FROM metadata WHERE id = 1')
    function healthy() {
      try {
        const row = db.isOpen && proof.get()
        return !!row && unseal(key, keyCheck, row.proof) === ''
      } catch {
        return false
      }
    }
    if (!healthy()) throw new Error('账户库主密钥不匹配或验证信息已损坏。')
    const existing = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='admin_directory'").get()
    const admin = createAdminStore(db, directory, {
      encode: (aad, data) => seal(key, aad, JSON.stringify(data)),
      decode: (aad, value) => JSON.parse(unseal(key, aad, value)),
      digest: value => createHmac('sha256', credentials.subarray(0, 32)).update('aeris/admin/v1/' + value).digest(),
    })
    const accounts = logins(db, key, credentials, !existing && admin)
    const outbox = createOutboxStore(db, {
      encode: (aad, data) => seal(key, aad, JSON.stringify(data)),
      decode: (aad, value) => JSON.parse(unseal(key, aad, value)),
      owner: email => createHmac('sha256', credentials.subarray(0, 32))
        .update('aeris/outbox/v1/' + email.toLowerCase()).digest('hex'),
    })
    const receipts = deliveries(db, key, outbox)
    const get = db.prepare('SELECT version, sealed FROM snapshots WHERE account = ?')
    const insert = db.prepare('INSERT INTO snapshots VALUES (?, 1, ?) ON CONFLICT(account) DO NOTHING')
    const update = db.prepare(
      'UPDATE snapshots SET version = ?, sealed = ? WHERE account = ? AND version = ?',
    )
    db.exec('COMMIT')

    function read(account) {
      const row = get.get(account)
      if (!row) return { version: 0, data: null }
      const { version, sealed } = row
      const data = JSON.parse(unseal(key, context(account, version), sealed))
      return { version, data }
    }

    function save(account, version, data) {
      if (!db.isOpen) throw new Error('账户库已关闭。')
      if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) {
        throw failure(400, 'INVALID', '无效的账户版本。')
      }
      const text = JSON.stringify(data)
      if (Buffer.byteLength(text) > limit) throw failure(413, 'TOO_LARGE', '账户数据超过 36 MiB。')
      const next = version + 1
      const sealed = seal(key, context(account, next), text)
      // Both the initial insert and every update compare and write atomically.
      const result = version === 0 ? insert.run(account, sealed) : update.run(next, sealed, account, version)
      if (result.changes !== 1) throw failure(409, 'CONFLICT', '账户内容已更新，请刷新后重试。')
      return { version: next }
    }

    return { read, save, ...receipts, ...accounts, admin, outbox, healthy, close }
  } catch (error) {
    close()
    throw error
  }
}
