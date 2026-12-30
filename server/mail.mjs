import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import {
  MailError, composeMime, describeParts, maxBytes, preview, readLargePreview, readMime, summary,
} from './mime.mjs'
import { searchCriteria, searchPage, searchScope } from './search.mjs'
import {
  customFolder, folderIndex, manageFolders, syncFolders, systemFolders, validFolder,
} from './folders.mjs'

export { validFolder }

const details = {
  uid: true, envelope: true, flags: true, internalDate: true, size: true,
  bodyStructure: true, threadId: true, headers: ['References'],
}
const byUid = { uid: true }
const stale = () => new MailError('STALE', '这封邮件已变动，请同步邮箱后重试。')
const disconnected = () => new MailError('DISCONNECTED', '邮箱已断开，请重新连接。')
const oauthExpired = () => new MailError('DISCONNECTED', '邮箱授权已失效，请重新授权。')
const oauthUnavailable = () => new MailError('UNAVAILABLE', '邮箱授权服务暂时不可用，请稍后重试。')
const validNumber = value => /^[1-9]\d{0,9}$/.test(String(value)) && Number(value) <= 4294967295
const messageId = (folder, validity, uid) => `${folder}:${validity}:${uid}`

export function validMessageId(id) {
  if (typeof id !== 'string' || id.length > 80) return false
  const [folder, validity, uid, extra] = id.split(':')
  return extra === undefined && validFolder(folder) && validNumber(validity) && validNumber(uid)
}

function parseId(id) {
  if (!validMessageId(id)) throw stale()
  const [folder, validity, uid] = id.split(':')
  return { id, folder, validity, uid: Number(uid) }
}

function safeError(err, service) {
  if (err instanceof MailError) return err
  if (err?.authenticationFailed || err?.code === 'EAUTH') {
    return new MailError('AUTH', `${service} 登录失败，请检查授权码及邮箱服务是否已开启。`)
  }
  if (err?.code === 'LiteralTooLarge' || err?.code === 'ResponseTooLarge') {
    return new MailError('TOO_LARGE', '邮件超过 30 MiB 的读取限制。')
  }
  return new MailError('UNAVAILABLE', `${service} 连接或操作失败，请检查服务器设置和网络。`)
}

async function destination(client, paths, folder) {
  if (!validFolder(folder)) throw stale()
  if (!paths[folder]) {
    if (customFolder(folder)) throw stale()
    // CREATE only in response to an explicit move or a successfully sent mail.
    const created = await client.mailboxCreate(systemFolders[folder])
    // ALREADYEXISTS does not mean the folder is a usable destination. It
    // may be a hidden, non-selectable folder or have another special role.
    if (!created?.path || created.created === false) throw new MailError('FOLDER', '无法创建目标邮件夹。')
    paths[folder] = created.path
  }
  return paths[folder]
}

async function openMessage(client, paths, key, writing, query = details) {
  const path = paths[key.folder]
  if (!path) throw stale()
  const box = await client.mailboxOpen(path, { readOnly: !writing })
  if (!box || String(box.uidValidity) !== key.validity) throw stale()
  if (writing && box.readOnly) throw new MailError('READ_ONLY', '这个邮件夹是只读的。')
  const meta = await client.fetchOne(key.uid, writing ? { uid: true, flags: true } : query, byUid)
  if (meta?.uid !== key.uid || meta.flags?.has('\\Deleted')) throw stale()
  return meta
}

// Keep export byte-for-byte. Do not recompose decoded MIME or write a Seen
// flag when someone views the source. Limit even a misreported RFC822.SIZE.
async function rawMessage(client, key, size) {
  const tooLarge = () => new MailError('TOO_LARGE', '邮件超过 30 MiB，请在原邮箱下载原始邮件。')
  if (size > maxBytes) throw tooLarge()
  const row = await client.fetchOne(key.uid, { uid: true, source: { start: 0, maxLength: maxBytes + 1 } }, byUid)
  if (row?.uid !== key.uid || !row.source) throw stale()
  if (row.source.length > maxBytes) throw tooLarge()
  if (row.source.length < size) throw new MailError('INCOMPLETE', '正文下载不完整，请重新打开邮件。')
  return row.source
}

async function loadFolder(client, path, folder, owner, limit, optional) {
  let box
  try {
    box = await client.mailboxOpen(path, { readOnly: true })
  } catch (err) {
    // A shared folder can appear in LIST even if EXAMINE is denied. Keep its
    // cached rows during a background sync, but report an explicit open error.
    if (optional && err?.responseStatus === 'NO' && err.code !== 'ETHROTTLE') return
    throw err
  }
  if (!box || !validNumber(box.uidValidity)) throw stale()
  const cursor = validNumber(box.uidNext) ? String(box.uidValidity) + ':' + box.uidNext : undefined
  if (!box.exists) return { messages: [], hasMore: false, cursor }
  const start = Math.max(1, box.exists - limit + 1)
  const rows = await client.fetchAll(`${start}:${box.exists}`, details)
  return { messages: await summaries(client, box, folder, owner, rows), hasMore: start > 1, cursor }
}

async function summaries(client, box, folder, owner, rows, cancelled) {
  const messages = new Map()
  const groups = new Map()
  for (const row of rows) {
    if (!row.envelope || !validNumber(row.uid) || row.flags?.has('\\Deleted')) continue
    const id = messageId(folder, box.uidValidity, row.uid)
    const message = summary(row, folder, id, owner)
    messages.set(row.uid, message)
    // Group identical MIME part numbers to fetch one short BODY.PEEK range
    // for many UIDs at once. Never download attachment bytes for list rows.
    const { part } = describeParts(row.bodyStructure)
    if (!part) continue
    const key = part.part || '1'
    if (!/^\d+(?:\.\d+)*$/.test(key)) continue
    if (!groups.has(key)) groups.set(key, new Map())
    groups.get(key).set(row.uid, part)
  }
  // Bound round trips even for a folder with hundreds of unusual MIME trees.
  const groupsByUse = [...groups].sort((a, b) => b[1].size - a[1].size)
  for (const [key, parts] of groupsByUse.slice(0, 6)) {
    if (cancelled?.()) break
    const query = { uid: true, bodyParts: [{ key, start: 0, maxLength: 2048 }] }
    const snippets = await client.fetchAll([...parts.keys()], query, byUid)
    for (const item of snippets) {
      if (parts.has(item.uid)) {
        messages.get(item.uid).body = await preview(parts.get(item.uid), item.bodyParts?.get(key))
      }
    }
  }
  return [...messages.values()]
}

// A large attachment must not make a short text part unreadable. Request an
// explicit range of that part only, never the raw message or a file part.
async function largePreview(client, meta, message) {
  const { part } = describeParts(meta.bodyStructure)
  const key = part?.part || '1'
  if (!Number.isSafeInteger(part?.size) || part.size <= 0 || !/^\d+(?:\.\d+)*$/.test(key))
    throw new MailError('TOO_LARGE', '邮件超过 30 MiB，无法预览正文，请在原邮箱查看。')
  const maxLength = Math.min(part.size, 256 * 1024)
  const row = await client.fetchOne(meta.uid, { uid: true, bodyParts: [{ key, start: 0, maxLength }] }, byUid)
  if (row?.uid !== meta.uid) throw stale()
  const bytes = row.bodyParts?.get(key)?.subarray(0, maxLength)
  return readLargePreview(message, part, bytes)
}

// Match ImapFlow's UID EXPUNGE capability check. MOVE alone is insufficient:
// otherwise messageDelete can fall back to expunging every marked message.
function canExpungeUid(client) {
  const caps = client.capabilities
  return caps.has('UIDPLUS') || client.enabled.has('IMAP4REV2') ||
    (caps.has('IMAP4rev2') && !caps.has('IMAP4rev1'))
}

async function purgeTrash(client, paths, key, owner) {
  // Recheck the current Trash mapping before opening the requested generation.
  if (!paths.trash || paths.trash !== (await folderIndex(client, owner)).paths.trash) throw stale()
  await openMessage(client, paths, key, true)
  if (!canExpungeUid(client)) {
    throw new MailError('DELETE_UNSUPPORTED', '邮件服务器不支持安全地单独删除这封邮件，请在原邮箱操作。')
  }
  try {
    if (await client.messageDelete(key.uid, byUid)) {
      // A successful command alone cannot prove that the UID disappeared.
      const remaining = await client.search({ uid: key.uid }, byUid)
      if (Array.isArray(remaining) && remaining.length === 0) return { id: null, purged: true }
    }
  } catch {
    // Once STORE has started, a lost acknowledgement must not trigger a retry.
  }
  throw new MailError('DELETE_UNKNOWN', '无法确认永久删除结果，请先同步邮箱并核对回收站。')
}

async function change(client, index, key, patch, owner) {
  const { paths, entries } = index
  if (Object.hasOwn(patch, 'purge')) {
    if (patch.purge !== true || Object.keys(patch).length !== 1 || key.folder !== 'trash') throw stale()
    return purgeTrash(client, paths, key, owner)
  }
  if (patch.folder !== undefined && (!validFolder(patch.folder) || (customFolder(patch.folder) && !paths[patch.folder])))
    throw stale()
  if (entries.get(key.folder)?.readOnly || entries.get(patch.folder)?.readOnly)
    throw new MailError('READ_ONLY', '这个邮件夹是只读的。')
  await openMessage(client, paths, key, true)
  const moving = patch.folder !== undefined && patch.folder !== key.folder
  if (moving) {
    // ImapFlow emulates MOVE using COPY + STORE + EXPUNGE. Without UIDPLUS
    // that last command could expunge unrelated mail marked by another client.
    if (!client.capabilities.has('MOVE') && !canExpungeUid(client)) {
      throw new MailError('MOVE_UNSUPPORTED', '邮件服务器不支持安全移动，请在原邮箱操作。')
    }
  }
  for (const [flag, enabled] of [['\\Seen', patch.unread === undefined ? undefined : !patch.unread], ['\\Flagged', patch.starred]]) {
    if (enabled === undefined) continue
    const update = enabled ? 'messageFlagsAdd' : 'messageFlagsRemove'
    if (!await client[update](key.uid, [flag], byUid)) throw new MailError('FLAGS', '邮件状态未能保存，请重新同步。')
  }
  if (!moving) return { id: key.id }
  const path = await destination(client, paths, patch.folder)
  if (path === paths[key.folder]) throw stale()
  const result = await client.messageMove(key.uid, path, byUid)
  if (!result) throw new MailError('MOVE', '无法确认移动结果，请重新同步邮箱。')
  const uid = result.uidMap?.get(key.uid)
  return { id: validNumber(uid) && validNumber(result.uidValidity) ? messageId(patch.folder, result.uidValidity, uid) : null }
}

async function saveSent(client, paths, mail) {
  // Gmail automatically files messages submitted over its SMTP service.
  if (client.capabilities.has('X-GM-EXT-1')) return
  const path = await destination(client, paths, 'sent')
  if (!await client.mailboxOpen(path, { readOnly: true })) throw stale()
  const existing = await client.search({ header: { 'Message-ID': mail.internetId } }, byUid)
  if (existing?.length) return
  if (!await client.append(path, mail.sentRaw ?? mail.raw, ['\\Seen'])) throw stale()
}

// The HTTP layer serializes commands per account and pins both hosts to
// approved IPs. Keep the original DNS names for SNI and certificate checks.
export async function connectMailbox(config) {
  const { email, password, getAccessToken, imapHost, smtpHost, imapPort, smtpPort, imapServername, smtpServername } = config
  const options = (host, port, servername) => ({
    host, port, servername,
    tls: { servername, minVersion: 'TLSv1.2', rejectUnauthorized: true },
    logger: false, debug: false,
    connectionTimeout: 15_000, greetingTimeout: 12_000, socketTimeout: 45_000,
  })
  let imap, directory, closed = false

  // Only the account service holds refresh credentials. A failed provider
  // request can contain its entire response, so expose only a known status.
  async function accessToken(forceRefresh) {
    let token
    try {
      token = await getAccessToken(forceRefresh)
    } catch (err) {
      throw err?.code === 'DISCONNECTED' ? oauthExpired() : oauthUnavailable()
    }
    if (typeof token !== 'string' || !token || /[\s\x00-\x1f\x7f]/.test(token)) throw oauthExpired()
    return token
  }

  async function connect(forceRefresh = false) {
    if (closed) throw disconnected()
    if (imap?.usable) return imap
    imap?.close()
    const client = new ImapFlow({
      ...options(imapHost, imapPort, imapServername),
      auth: getAccessToken ? { user: email, accessToken: await accessToken(forceRefresh) } : { user: email, pass: password },
      secure: true, disableCompression: true, logRaw: false,
      maxLiteralSize: maxBytes + 1, maxResponseSize: maxBytes + 1024 * 1024,
      maxLineLength: 1024 * 1024,
    })
    client.on('error', () => client.close())
    imap = client
    directory = undefined
    try {
      await client.connect()
    } catch (err) {
      client.close()
      if (!getAccessToken || !err?.authenticationFailed) throw err
      if (['UNAVAILABLE', 'SERVERBUG', 'LIMIT'].includes(err.serverResponseCode)) throw oauthUnavailable()
      if (forceRefresh) throw oauthExpired()
      return connect(true)
    }
    return client
  }

  // The non-pooled transport opens a new connection per verify/send. Supply
  // its current token each time, without retaining an expired token on it.
  async function smtpRequest(mail, forceRefresh = false) {
    if (closed) throw disconnected()
    let refreshed = forceRefresh
    let tokenFailure
    const auth = getAccessToken ? {
      user: email, type: 'OAuth2', accessToken: await accessToken(forceRefresh),
      // A 334 challenge lets Nodemailer renew inside AUTH, before MAIL FROM.
      provisionCallback(_user, renew, done) {
        if (!renew) return done(null, auth.accessToken)
        if (refreshed) return done(oauthExpired())
        refreshed = true
        accessToken(true).then(token => done(null, token), err => {
          tokenFailure = err
          done(new Error('OAuth2'))
        })
      },
    } : { user: email, pass: password }
    const smtp = nodemailer.createTransport({
      ...options(smtpHost, smtpPort, smtpServername), auth,
      secure: smtpPort !== 587, requireTLS: smtpPort === 587, forceAuth: true,
      disableFileAccess: true, disableUrlAccess: true,
    })
    try {
      return mail ? await smtp.sendMail(mail) : await smtp.verify()
    } catch (err) {
      if (tokenFailure) throw tokenFailure
      if (!getAccessToken || err?.code !== 'EAUTH') throw err
      if (err.responseCode >= 400 && err.responseCode < 500) throw oauthUnavailable()
      // Some servers return 535 directly. Retry only a confirmed login
      // refusal, never an envelope/DATA failure or a lost delivery response.
      if (!refreshed && (!mail || err.command === 'AUTH XOAUTH2')) return smtpRequest(mail, true)
      throw oauthExpired()
    } finally {
      smtp.close()
    }
  }

  async function close() {
    if (closed) return
    closed = true
    // LOGOUT, never IMAP CLOSE: CLOSE can expunge other clients' deleted mail.
    if (imap?.usable) await imap.logout().catch(() => imap.close())
    else imap?.close()
  }

  let service = 'IMAP'
  try {
    await connect()
    service = 'SMTP'
    await smtpRequest()
  } catch (err) {
    await close()
    throw safeError(err, service)
  }

  async function withConnection(operation, retry = false) {
    try {
      return await operation(await connect())
    } catch (err) {
      // A half-open idle socket may only fail on its next command. Only reads
      // are safe to replay. Never retry an ambiguous MOVE, APPEND or SMTP DATA.
      if (retry && !closed && !(err instanceof MailError) &&
          ['NoConnection', 'EConnectionClosed', 'ECONNRESET', 'EPIPE', 'StateLogout'].includes(err?.code)) {
        imap?.close()
        return withConnection(operation)
      }
      throw safeError(err, 'IMAP')
    }
  }

  function run(operation, retry) {
    return withConnection(async client => {
      directory ??= await folderIndex(client, email)
      return operation(client, directory)
    }, retry)
  }

  return {
    setName(name) { config.name = name },
    async quota() {
      // Ask for the storage root that applies to INBOX. Do not list folders,
      // count downloaded messages or reveal any other quota resources.
      return withConnection(async client => {
        const result = await client.getQuota('INBOX')
        // ImapFlow has already converted both STORAGE values to bytes.
        const { usage: usedBytes, limit: limitBytes } = result?.storage ?? {}
        if (!Number.isSafeInteger(usedBytes) || usedBytes < 0 ||
            !Number.isSafeInteger(limitBytes) || limitBytes <= 0) return { unavailable: true }
        return { usedBytes, limitBytes }
      }, true)
    },
    async folders(action, id, name) {
      directory = undefined
      try {
        return await run((client, index) => manageFolders(client, index, email, action, id, name), action === 'list')
      } finally {
        if (action !== 'list') directory = undefined
      }
    },
    async inboxStatus() {
      return run(async (client, index) => {
        const status = await client.status(index.paths.inbox, { uidValidity: true, uidNext: true })
        if (!validNumber(status.uidValidity) || !validNumber(status.uidNext)) return {}
        return { inboxCursor: String(status.uidValidity) + ':' + status.uidNext }
      }, true)
    },
    async sync(limit, focus) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new MailError('LIMIT', '同步数量无效。')
      directory = undefined
      return run(async (client, index) => {
        const { chosen, skipped } = syncFolders(index, focus)
        const messages = []
        let hasMore = false, inboxCursor
        for (const [folder, path] of Object.entries(index.paths)) {
          if (customFolder(folder) && !chosen.has(folder)) continue
          const result = await loadFolder(client, path, folder, email, limit, customFolder(folder) && folder !== focus)
          if (!result) {
            skipped.push(folder)
            continue
          }
          if (folder === 'inbox') inboxCursor = result.cursor
          messages.push(...result.messages)
          hasMore ||= result.hasMore
        }
        return { messages: messages.sort((a, b) => b.date - a.date), hasMore,
          ...(inboxCursor && { inboxCursor }), ...(index.folders.length && { folders: index.folders }), ...(skipped.length && { skippedFolders: skipped }) }
      }, true)
    },
    async search(query, trash, cursor, cancelled, filter) {
      if (cancelled?.()) return { messages: [] }
      return run(async (client, { paths, entries }) => {
        const scope = searchScope(query, trash, cursor, filter, [...entries.keys()])
        const next = scope.next
        const messages = []
        for (const folder of scope.folders) {
          if (cancelled?.()) break
          if (!paths[folder]) continue
          const box = await client.mailboxOpen(paths[folder], { readOnly: true })
          if (cancelled?.()) break
          if (!box || !validNumber(box.uidValidity)) throw stale()
          if (!box.exists) continue
          let limited = false
          const matches = await client.search(searchCriteria(scope.terms, cursor?.[folder]), {
            uid: true, strict: true, onMessageLimit: () => { limited = true },
          })
          if (cancelled?.()) break
          if (limited) throw new MailError('SEARCH', '服务器限制了搜索范围，请尝试更具体的关键词。')
          const uids = searchPage(matches, folder, cursor, next)
          if (!uids.length) continue
          const rows = await client.fetchAll(uids, details, byUid)
          messages.push(...await summaries(client, box, folder, email, rows, cancelled))
        }
        return { messages: messages.sort((a, b) => b.date - a.date), cursor: Object.keys(next).length ? next : undefined }
      }, true)
    },
    async read(id) {
      const key = parseId(id)
      return run(async (client, { paths }) => {
        const meta = await openMessage(client, paths, key, false)
        const message = summary(meta, key.folder, id, email)
        if (meta.size > maxBytes) return largePreview(client, meta, message)
        return readMime(message, await rawMessage(client, key, meta.size))
      }, true)
    },
    async source(id) {
      const key = parseId(id)
      return run(async (client, { paths }) => {
        // Malformed MIME can still be exported without parsing its structure.
        const meta = await openMessage(client, paths, key, false, { uid: true, flags: true, size: true })
        const source = await rawMessage(client, key, meta.size)
        return { base64: source.toString('base64') }
      }, true)
    },
    async mutate(id, patch) {
      // Refresh before moving. Another client may have renamed a folder or
      // assigned the same special role to a new path with overlapping UIDs.
      const key = parseId(id)
      const prior = directory?.paths[key.folder]
      if (patch.folder !== undefined || customFolder(key.folder)) directory = undefined
      return run((client, index) => {
        if (prior && prior !== index.paths[key.folder]) throw stale()
        return change(client, index, key, patch, email)
      })
    },
    async send(draft) {
      if (closed) throw disconnected()
      const mail = await composeMime(config, draft).catch(err => { throw safeError(err, 'MIME') })
      let info
      try {
        info = await smtpRequest({ raw: mail.raw, envelope: mail.envelope, messageId: mail.internetId })
      } catch (err) {
        if (err instanceof MailError) throw err
        if (err?.code === 'EAUTH') throw safeError(err, 'SMTP')
        // Connection setup failures are known to precede DATA. A socket
        // timeout after setup may mean the delivery acknowledgement was lost.
        if (['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'].includes(err?.timeoutType) ||
            ['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(err?.originalCode ?? err?.code) ||
            err?.code === 'ETLS' || (err?.responseCode >= 400 && err.responseCode < 500)) {
          throw safeError(err, 'SMTP')
        }
        if (err?.code === 'EENVELOPE' || err?.responseCode >= 400) {
          throw new MailError('REJECTED', '发件服务器拒绝了这封邮件，请检查收件人或发送限制。')
        }
        throw new MailError('SEND_UNKNOWN', '无法确认邮件是否送达，请先核对已发送，避免重复发送。')
      }
      const result = { internetId: mail.internetId, rejected: info.rejected ?? [] }
      try {
        // Resolve the current Sent destination before storing private headers.
        if (mail.sentRaw) directory = undefined
        await run((client, { paths }) => saveSent(client, paths, mail))
      } catch {
        result.warning = '邮件已提交给发件服务器，未能确认已发送副本，请勿重复发送。'
      }
      return result
    },
    close,
  }
}
