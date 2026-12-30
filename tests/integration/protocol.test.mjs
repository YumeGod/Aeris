import test from 'node:test'
import assert from 'node:assert/strict'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { simpleParser } from 'mailparser'
import { connectMailbox } from '../../server/mail/mailbox.mjs'
import { historyUids } from '../../server/mail/history.mjs'
import { describeParts, maxBytes, preview, readMime } from '../../server/mail/mime.mjs'

const config = {
  name: '林澈', email: 'lin@example.test', password: 'fixture-secret',
  imapHost: '192.0.2.1', imapPort: 993, imapServername: 'in.example.test',
  smtpHost: '192.0.2.2', smtpPort: 587, smtpServername: 'out.example.test',
}
const draft = {
  to: ['one@example.test', 'two@example.test'], subject: '茶会', body: '周末见。',
  files: [{ name: '路线.pdf', type: 'application/pdf', base64: 'AAECAw==' }],
  inReplyTo: '<first@example.test>', requestId: 'test-01',
}
const meta = {
  uid: 17, flags: new Set(['\\Flagged']),
  envelope: {
    from: [{ name: '安', address: 'an@example.test' }],
    to: [{ address: config.email }], replyTo: [{ address: 'replies@example.test' }],
    messageId: '<third@example.test>', inReplyTo: '<second@example.test>',
    subject: '周末', date: new Date('2026-05-01T10:00:00Z'),
  },
  headers: Buffer.from('References: <first@example.test> <second@example.test>\r\n'),
  bodyStructure: {
    type: 'multipart/mixed',
    childNodes: [
      { type: 'text/plain', part: '1', encoding: 'base64' },
      { type: 'application/pdf', part: '2', disposition: 'attachment' },
    ],
  },
}
const id = 'inbox:23:17'

// Only the network boundary is mocked. MIME creation and parsing use the
// installed libraries, with no DNS lookups, sockets or external deliveries.
function fixture(t) {
  const state = { connections: [], opened: [], created: [], moved: [], flags: [], sent: [], copies: [] }
  state.imap = {
    async list() {
      return [
        { path: 'INBOX', name: 'INBOX', flags: new Set() },
        { path: '已发送', name: '已发送', specialUse: '\\Sent', flags: new Set() },
        { path: '所有邮件', name: '所有邮件', specialUse: '\\All', flags: new Set() },
        { path: 'Trash', name: 'Trash', flags: new Set(['\\Noselect']) },
      ]
    },
    async mailboxOpen(path, options) {
      state.opened.push({ path, options })
      this.path = path
      return { exists: 0, uidValidity: 23n }
    },
    async mailboxCreate(path) {
      state.created.push(path)
      return { path, created: true }
    },
    async fetchOne() { return meta },
    async messageMove(...args) {
      state.moved.push(args)
      return { uidMap: new Map([[17, 501]]), uidValidity: 29n }
    },
    async messageFlagsAdd(...args) { state.flags.push(['add', ...args]); return true },
    async messageFlagsRemove(...args) { state.flags.push(['remove', ...args]); return true },
    async search() { return [] },
    async append(...args) { state.copies.push(args); return { uid: 42 } },
    close() { this.usable = false },
    async logout() { this.close() },
  }
  state.smtp = {
    async verify() { state.verified = true; return true },
    async sendMail(mail) { state.sent.push(mail); return { rejected: [draft.to[1]] } },
    close() { state.smtpClosed = true },
  }
  t.mock.method(ImapFlow.prototype, 'connect', async function () {
    Object.assign(this, state.imap)
    this.usable = true
    this.capabilities.set('MOVE', true)
    state.connections.push(this)
    if (state.authenticate) await state.authenticate(this.options.auth)
  })
  t.mock.method(nodemailer, 'createTransport', options => {
    state.smtpOptions = options
    return state.smtp
  })
  state.open = async (overrides = {}) => {
    const mail = await connectMailbox({ ...config, ...overrides })
    t.after(() => mail.close())
    return mail
  }
  return state
}

test('both services verify credentials over TLS using the pinned IP and original DNS identity', async t => {
  const state = fixture(t)
  const mail = await state.open()
  const incoming = state.connections[0].options
  const outgoing = state.smtpOptions
  assert.ok(state.verified)
  for (const [opts, service] of [[incoming, 'imap'], [outgoing, 'smtp']]) {
    assert.equal(opts.host, config[service + 'Host'])
    assert.equal(opts.tls.servername, config[service + 'Servername'])
    assert.equal(opts.tls.rejectUnauthorized, true)
    assert.equal(opts.auth.user, config.email)
    assert.equal(opts.logger, false)
    assert.ok(opts.socketTimeout > 0)
  }
  assert.ok(incoming.secure)
  assert.equal(outgoing.secure, false)
  assert.ok(outgoing.requireTLS && outgoing.forceAuth)
  assert.ok(outgoing.disableFileAccess && outgoing.disableUrlAccess)
  await mail.close()
  await assert.rejects(mail.sync(10), { code: 'DISCONNECTED' })
  await state.open({ smtpPort: 465 })
  assert.ok(state.smtpOptions.secure)
})

test('failure to authenticate SMTP closes IMAP and redacts server responses', async t => {
  const state = fixture(t)
  state.smtp.verify = async () => { throw Object.assign(new Error(config.password), { code: 'EAUTH' }) }
  await assert.rejects(state.open(), err => {
    assert.equal(err.code, 'AUTH')
    assert.ok(!(err.stack + JSON.stringify(err)).includes(config.password))
    return true
  })
  assert.equal(state.connections[0].usable, false)
  assert.ok(state.smtpClosed)
})

function tokenProvider() {
  const calls = []
  const getAccessToken = async force => {
    calls.push(force)
    return 'fixture-token-' + calls.length
  }
  return { calls, getAccessToken }
}

const authDenied = () => Object.assign(new Error('fixture-token-redacted'), {
  code: 'EAUTH', command: 'AUTH XOAUTH2', responseCode: 535,
})

test('OAuth supplies a fresh credential to IMAP connect/reconnect, SMTP verify and send', async t => {
  const state = fixture(t)
  const { calls, getAccessToken } = tokenProvider()
  const mail = await state.open({ password: undefined, getAccessToken })
  assert.deepEqual(state.connections[0].options.auth, { user: config.email, accessToken: 'fixture-token-1' })
  assert.equal(state.smtpOptions.auth.type, 'OAuth2')
  assert.equal(state.smtpOptions.auth.user, config.email)
  assert.equal(state.smtpOptions.auth.accessToken, 'fixture-token-2')
  assert.ok(!('pass' in state.smtpOptions.auth))
  state.connections[0].close()
  await mail.sync(1)
  assert.equal(state.connections[1].options.auth.accessToken, 'fixture-token-3')
  await mail.send(draft)
  assert.equal(state.smtpOptions.auth.accessToken, 'fixture-token-4')
  assert.deepEqual(calls, [false, false, false, false])
})

test('OAuth refreshes once per refused login and stops after a permanent failure', async t => {
  const state = fixture(t)
  const { calls, getAccessToken } = tokenProvider()
  state.authenticate = async auth => {
    if (auth.accessToken === 'fixture-token-1') throw Object.assign(new Error('expired'), { authenticationFailed: true })
  }
  state.smtp.verify = async () => {
    if (state.smtpOptions.auth.accessToken === 'fixture-token-3') throw authDenied()
    return true
  }
  const mail = await state.open({ getAccessToken })
  assert.deepEqual(calls, [false, true, false, true])
  assert.equal(state.connections[0].usable, false)
  assert.ok(!('pass' in state.connections[1].options.auth))
  state.connections[1].close()
  state.authenticate = async () => { throw Object.assign(new Error('refused'), { authenticationFailed: true }) }
  await assert.rejects(mail.sync(1), { code: 'DISCONNECTED' })
  assert.deepEqual(calls.slice(4), [false, true])
})

test('SMTP can refresh after a direct 535 or a challenge but never resubmits DATA', async t => {
  const state = fixture(t)
  const { calls, getAccessToken } = tokenProvider()
  const mail = await state.open({ getAccessToken })
  state.smtp.sendMail = async data => {
    if (state.smtpOptions.auth.accessToken === 'fixture-token-3') throw authDenied()
    state.sent.push(data)
    return { rejected: [] }
  }
  await mail.send(draft)
  assert.deepEqual(calls, [false, false, false, true])
  assert.equal(state.sent.length, 1)

  const challenge = () => new Promise((resolve, reject) =>
    state.smtpOptions.auth.provisionCallback(config.email, true, (err, token) => err ? reject(err) : resolve(token)))
  state.smtp.sendMail = async data => {
    await challenge()
    state.sent.push(data)
    throw Object.assign(new Error('response lost'), { code: 'ETIMEDOUT', command: 'DATA' })
  }
  await assert.rejects(mail.send(draft), { code: 'SEND_UNKNOWN' })
  assert.deepEqual(calls.slice(4), [false, true])
  assert.equal(state.sent.length, 2)
  assert.equal(state.copies.length, 1)

  state.smtp.sendMail = async () => { await challenge(); throw authDenied() }
  await assert.rejects(mail.send(draft), { code: 'DISCONNECTED' })
  assert.deepEqual(calls.slice(6), [false, true])
})

test('token errors retain actionable codes without exposing provider or server details', async t => {
  const state = fixture(t)
  let failure
  const getAccessToken = async force => {
    if (failure && (failure !== 'UNAVAILABLE' || force)) {
      throw Object.assign(new Error('secret-response'), { code: failure, publicMessage: 'secret-response' })
    }
    return 'fixture-token'
  }
  const mail = await state.open({ getAccessToken })
  const check = code => err => {
    assert.equal(err.code, code)
    assert.doesNotMatch(err.stack + JSON.stringify(err), /secret-response|fixture-token/)
    return true
  }
  state.smtp.sendMail = async () => { throw Object.assign(authDenied(), { responseCode: 454 }) }
  await assert.rejects(mail.send(draft), check('UNAVAILABLE'))
  state.smtp.sendMail = async () => {
    throw Object.assign(new Error('secret-response'), { code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT' })
  }
  await assert.rejects(mail.send(draft), check('UNAVAILABLE'))
  state.smtp.sendMail = async () => { throw authDenied() }
  await assert.rejects(mail.send(draft), check('DISCONNECTED'))
  failure = 'UNAVAILABLE'
  state.smtp.sendMail = () => new Promise((_, reject) =>
    state.smtpOptions.auth.provisionCallback(config.email, true, () => reject(authDenied())))
  await assert.rejects(mail.send(draft), check('UNAVAILABLE'))
  failure = 'DISCONNECTED'
  await assert.rejects(mail.send(draft), check('DISCONNECTED'))
  state.connections[0].close()
  await assert.rejects(mail.sync(1), check('DISCONNECTED'))
})

test('sync fetches a bounded sequence range per selectable folder, then previews by UID', async t => {
  const state = fixture(t)
  const calls = []
  state.imap.mailboxOpen = async function (path, opts) {
    this.path = path
    state.opened.push({ path, opts })
    return path === 'INBOX' ? { exists: 120, uidValidity: 23n } : { exists: 1, uidValidity: 31n }
  }
  state.imap.fetchAll = async function (range, query, opts) {
    calls.push({ range, query, opts })
    if (query.bodyParts) return [{ uid: 17, bodyParts: new Map([['1', Buffer.from('5L2g5aW9')]]) }]
    if (this.path === 'INBOX') return [meta]
    return [{
      ...meta, uid: 10, flags: new Set(['\\Seen']), bodyStructure: undefined,
      envelope: { ...meta.envelope, date: new Date('2026-05-02T10:00:00Z') },
    }]
  }
  const mail = await state.open()
  const { messages, hasMore } = await mail.sync(1)
  assert.ok(hasMore)
  assert.deepEqual(state.opened.map(item => item.path), ['INBOX', '已发送'])
  assert.ok(state.opened.every(item => item.opts.readOnly))
  assert.deepEqual(state.created, [])
  assert.deepEqual(calls.map(item => item.range), ['120:120', [17], '1:1'])
  assert.ok(calls.every(item => !item.query.source))
  assert.deepEqual(calls[1].query.bodyParts, [{ key: '1', start: 0, maxLength: 2048 }])
  assert.equal(calls[1].opts.uid, true)
  assert.deepEqual(messages.map(m => m.id), ['sent:31:10', id])
  const item = messages[1]
  assert.equal(item.threadId, draft.inReplyTo)
  assert.equal(item.replyTo, 'replies@example.test')
  assert.equal(item.body, '你好')
  assert.ok(!item.loaded && item.hasFiles && item.unread && item.starred)
  assert.deepEqual(item.files, [])
})

test('read checks UID and size before fetching full MIME with a bounded range', async t => {
  const state = fixture(t)
  const source = Buffer.from('Content-Type: text/html; charset=utf-8\r\n\r\n<p>你好</p><script>alert(1)</script>')
  const calls = []
  let size = source.length
  state.imap.fetchOne = async (uid, query, opts) => {
    calls.push({ uid, query, opts })
    return query.source ? { uid: 17, source } : { ...meta, size }
  }
  const mail = await state.open()
  const message = await mail.read(id)
  assert.equal(message.body, '你好')
  assert.equal(message.loaded, true)
  assert.equal(message.unread, true)
  assert.ok(calls.every(item => item.uid === 17 && item.opts.uid))
  assert.equal(calls[1].query.source.maxLength, maxBytes + 1)
  size = maxBytes + 1
  await assert.rejects(mail.read(id), { code: 'TOO_LARGE' })
  assert.equal(calls.length, 3)
  assert.deepEqual(state.flags, [])
})

test('text alternatives, HTML and transfer encodings produce plain previews without opening attached mail', async () => {
  const body = { type: 'text/plain', parameters: { charset: 'gb2312' }, encoding: 'quoted-printable' }
  const html = { type: 'text/html' }
  const structure = { type: 'multipart/mixed', childNodes: [
    { type: 'message/rfc822', childNodes: [{ type: 'text/plain' }] },
    { type: 'multipart/alternative', childNodes: [html, body] },
  ] }
  assert.deepEqual(describeParts(structure), { part: body, hasFiles: true })
  assert.equal(await preview(body, Buffer.from('=C4=E3=BA=C3')), '你好')
  assert.equal(await preview(html, Buffer.from('<p>茶会</p>')), '茶会')
})

test('a stale folder generation, missing UID or unsupported MOVE never changes mail', async t => {
  const state = fixture(t)
  const mail = await state.open()
  const client = state.connections[0]
  await assert.rejects(mail.mutate('inbox:24:17', { unread: false }), { code: 'STALE' })
  await assert.rejects(mail.mutate('inbox:23:18', { folder: 'trash' }), { code: 'STALE' })
  await assert.rejects(mail.read('inbox:23:1:*'), { code: 'STALE' })
  client.capabilities.clear()
  await assert.rejects(mail.mutate(id, { folder: 'archive' }), { code: 'MOVE_UNSUPPORTED' })
  assert.deepEqual([state.moved, state.flags, state.created], [[], [], []])
})

const trashId = 'trash:23:17'
const purge = { purge: true }
function trashFixture(t) {
  const state = fixture(t)
  state.trash = '已删除邮件'
  state.imap.list = async () => [
    { path: state.trash, name: state.trash, specialUse: '\\Trash', flags: new Set() },
  ]
  state.imap.search = t.mock.fn(async () => [])
  return state
}

test('permanent deletion uses UID EXPUNGE for exactly one message and verifies absence', async t => {
  const state = trashFixture(t)
  // Exercise the installed ImapFlow deletion handler down to command emission.
  // A plain EXPUNGE would also erase other clients' pending deletions.
  const commands = []
  state.imap.run = function (command, ...args) {
    return this.commands.get(command)(this, ...args)
  }
  state.imap.exec = async (command, args) => {
    commands.push([command, args])
    return { response: {}, next() {} }
  }
  const mail = await state.open()
  const client = state.connections[0]
  client.state = client.states.SELECTED
  client.mailbox = { path: state.trash }
  client.capabilities.set('UIDPLUS', true)
  assert.deepEqual(await mail.mutate(trashId, purge), { id: null, purged: true })
  assert.deepEqual(state.opened, [{ path: state.trash, options: { readOnly: false } }])
  assert.deepEqual(state.flags, [['add', '17', ['\\Deleted'], { uid: true }]])
  assert.deepEqual(commands, [['UID EXPUNGE', [{ type: 'SEQUENCE', value: '17' }]]])
  assert.deepEqual(state.imap.search.mock.calls[0].arguments, [{ uid: 17 }, { uid: true }])
})

test('no purge outside Trash, on stale UID or after folder remapping, even with MOVE enabled', async t => {
  const state = trashFixture(t)
  state.imap.messageDelete = t.mock.fn(async () => true)
  const mail = await state.open()
  const client = state.connections[0]
  await assert.rejects(mail.mutate(id, purge), { code: 'STALE' })
  await assert.rejects(mail.mutate(trashId, { ...purge, folder: 'inbox' }), { code: 'STALE' })
  await assert.rejects(mail.mutate(trashId, purge), { code: 'DELETE_UNSUPPORTED' })
  client.capabilities.set('IMAP4rev1', true)
  client.capabilities.set('IMAP4rev2', true)
  await assert.rejects(mail.mutate(trashId, purge), { code: 'DELETE_UNSUPPORTED' })
  client.capabilities.set('UIDPLUS', true)
  await assert.rejects(mail.mutate('trash:24:17', purge), { code: 'STALE' })
  await assert.rejects(mail.mutate('trash:23:18', purge), { code: 'STALE' })
  client.fetchOne = async () => ({ ...meta, flags: new Set(['\\Deleted']) })
  await assert.rejects(mail.mutate(trashId, purge), { code: 'STALE' })
  client.mailboxOpen = async () => ({ readOnly: true, uidValidity: 23n })
  await assert.rejects(mail.mutate(trashId, purge), { code: 'READ_ONLY' })
  state.trash = '新回收站'
  await assert.rejects(mail.mutate(trashId, purge), { code: 'STALE' })
  assert.equal(state.imap.messageDelete.mock.callCount(), 0)
  assert.deepEqual([state.moved, state.flags, state.created], [[], [], []])
})

test('a failed or ambiguous purge is never replayed or reported as successful', async t => {
  const state = trashFixture(t)
  state.imap.messageDelete = t.mock.fn(async () => true)
  const mail = await state.open()
  const client = state.connections[0]
  client.capabilities.set('IMAP4rev2', true)
  const broken = async () => { throw Object.assign(new Error('server details'), { code: 'ECONNRESET' }) }
  client.messageDelete.mock.mockImplementationOnce(broken, 0)
  client.messageDelete.mock.mockImplementationOnce(async () => false, 1)
  client.search.mock.mockImplementationOnce(async () => [17], 0)
  client.search.mock.mockImplementationOnce(async () => false, 1)
  client.search.mock.mockImplementationOnce(broken, 2)
  for (let attempt = 1; attempt <= 5; attempt++) {
    await assert.rejects(mail.mutate(trashId, purge), { code: 'DELETE_UNKNOWN' })
    assert.equal(client.messageDelete.mock.callCount(), attempt)
  }
  assert.equal(state.connections.length, 1)
  assert.equal(client.search.mock.callCount(), 3)
})

test('flag changes preserve other flags and MOVE uses COPYUID, never a guessed UID', async t => {
  const state = fixture(t)
  const mail = await state.open()
  await mail.mutate(id, { unread: false, starred: false })
  assert.deepEqual(state.flags, [
    ['add', 17, ['\\Seen'], { uid: true }], ['remove', 17, ['\\Flagged'], { uid: true }],
  ])
  assert.deepEqual(await mail.mutate(id, { folder: 'archive' }), { id: 'archive:29:501' })
  assert.deepEqual(state.created, ['Archive'])
  assert.deepEqual(state.moved, [[17, 'Archive', { uid: true }]])
  state.connections[0].messageMove = async () => ({})
  assert.deepEqual(await mail.mutate(id, { folder: 'sent' }), { id: null })
})

test('a broken idle connection reconnects for sync, an ambiguous MOVE is never retried', async t => {
  const state = fixture(t)
  const mail = await state.open()
  const broken = async () => { throw Object.assign(new Error('disconnected'), { code: 'ECONNRESET' }) }
  state.connections[0].list = broken
  assert.deepEqual(await mail.sync(1), {
    messages: [], hasMore: false, history: {},
    generations: { inbox: '23', sent: '23' }, unreadCounts: { inbox: 0, sent: 0 },
  })
  assert.equal(state.connections.length, 2)
  state.connections[1].messageMove = broken
  await assert.rejects(mail.mutate(id, { folder: 'sent' }), { code: 'UNAVAILABLE' })
  assert.equal(state.connections.length, 2)
})

test('partial SMTP acceptance preserves exact sent MIME, safe attachments and reply headers', async t => {
  const state = fixture(t)
  const mail = await state.open()
  const result = await mail.send({
    ...draft, files: [{ ...draft.files[0], path: '/ignored', href: 'https://example.invalid/ignored' }],
  })
  assert.deepEqual(result.rejected, [draft.to[1]])
  assert.equal(result.warning, undefined)
  const sent = state.sent[0]
  assert.deepEqual(sent.envelope, { from: config.email, to: draft.to })
  assert.deepEqual(state.copies, [['已发送', sent.raw, ['\\Seen']]])
  const parsed = await simpleParser(sent.raw)
  assert.equal(parsed.messageId, result.internetId)
  assert.equal(parsed.inReplyTo, draft.inReplyTo)
  assert.equal(parsed.subject, draft.subject)
  const decoded = await readMime({}, sent.raw)
  assert.equal(decoded.body.trim(), draft.body)
  assert.deepEqual(decoded.files, draft.files)
  await assert.rejects(mail.send({ ...draft, files: [{ path: '/ignored' }] }), { code: 'INVALID_DRAFT' })
  assert.equal(state.sent.length, 1)
})

test('duplicate Sent copies are skipped, failed APPEND warns and SMTP timeouts remain uncertain', async t => {
  const state = fixture(t)
  const mail = await state.open()
  const client = state.connections[0]
  client.search = async () => [81]
  await mail.send(draft)
  assert.equal(state.copies.length, 0)
  client.search = async () => []
  client.append = async () => false
  const result = await mail.send(draft)
  assert.match(result.warning, /请勿重复发送/)
  assert.equal(state.sent.length, 2)
  const fail = code => async () => { throw Object.assign(new Error(config.password), { code }) }
  state.smtp.sendMail = fail('ETIMEDOUT')
  await assert.rejects(mail.send(draft), { code: 'SEND_UNKNOWN' })
  state.smtp.sendMail = fail('EENVELOPE')
  await assert.rejects(mail.send(draft), { code: 'REJECTED' })
})

test('空收件箱可建立提醒基线，后续 STATUS 不下载邮件、切换文件夹或改动标记', async t => {
  const state = fixture(t)
  state.imap.mailboxOpen = async path => ({ exists: 0, uidValidity: path === 'INBOX' ? 23n : 31n, uidNext: 8 })
  state.imap.status = async (path, fields) => {
    assert.equal(path, 'INBOX')
    assert.deepEqual(fields, { uidValidity: true, uidNext: true })
    return { uidValidity: 23n, uidNext: 9 }
  }
  const mail = await state.open()
  assert.equal((await mail.sync(50)).inboxCursor, '23:8')
  state.connections[0].mailboxOpen = () => assert.fail('unexpected SELECT')
  assert.deepEqual(await mail.inboxStatus(), { inboxCursor: '23:9' })
  assert.deepEqual(state.flags, [])
})

const metadata = (uid, unread = true) => ({
  uid, flags: new Set(unread ? [] : ['\\Seen']),
  envelope: { date: new Date(uid * 1000), subject: String(uid) },
})

test('按 UID 连续翻页至第 500 封以外，插入新信、移除游标信件不会重读历史或漏信', async t => {
  const state = fixture(t)
  const uids = Array.from({ length: 553 }, (_, i) => 2 * i + 1)
  const fetched = []
  let validity = 23n
  state.imap.mailboxOpen = async path => {
    state.opened.push(path)
    return path === 'INBOX' ? { exists: uids.length, uidValidity: validity, uidNext: uids.at(-1) + 1, unseen: 3 }
      : { exists: 0, uidValidity: 31n }
  }
  state.imap.fetchAll = async (ids, query, opts) => {
    assert.ok(!query.source && !query.bodyParts)
    if (typeof ids === 'string') {
      const [first, last] = ids.split(':').map(Number)
      ids = uids.slice(first - 1, last)
    } else assert.ok(opts.uid)
    fetched.push(ids.length)
    return ids.map(uid => metadata(uid, uid <= 101))
  }
  state.imap.search = async (query, options) => {
    assert.ok(options.uid && options.strict)
    assert.equal(query.deleted, false)
    const [min, max] = query.uid.split(':').map(Number)
    return uids.filter(uid => uid >= min && uid <= max)
  }
  state.imap.status = async path => {
    assert.equal(path, 'INBOX')
    return { uidValidity: validity, unseen: 51 }
  }
  const mail = await state.open()
  let page = await mail.sync(50)
  assert.deepEqual(page.history, { inbox: 'inbox:23:1007' })
  assert.equal(page.unreadCounts.inbox, 51)
  assert.equal(page.inboxCursor, '23:1106')
  const seen = page.messages.map(m => Number(m.subject))
  const expected = [...uids].reverse()
  uids.splice(-50, 1)
  uids.push(1109, 1111)
  while (page.hasMore && seen.length < 600) {
    page = await mail.sync(50, undefined, page.history)
    assert.equal(page.inboxCursor, undefined)
    assert.equal(page.unreadCounts.inbox, 51)
    seen.push(...page.messages.map(m => Number(m.subject)))
  }
  assert.deepEqual(page.history, {})
  assert.deepEqual(seen, expected)
  assert.equal(state.opened.filter(path => path !== 'INBOX').length, 1)
  assert.deepEqual(fetched, [...Array(11).fill(50), 3])
  const fresh = await mail.sync(50)
  assert.equal(fetched.at(-1), 50)
  assert.equal(fresh.messages[0].id, 'inbox:23:1111')
  validity = 24n
  uids.length = 0
  await assert.rejects(mail.sync(50, undefined, fresh.history), { code: 'HISTORY_STALE', status: 409 })
  await assert.rejects(mail.sync(50, undefined, { archive: 'archive:23:2' }), { code: 'HISTORY_STALE' })
})

test('密集 UID 只查近期，稀疏大目录中游标被删除后仍以有界序号块读取', async () => {
  const dense = {
    async search(query) {
      assert.equal(query.uid, '19872:19999')
      return Array.from({ length: 128 }, (_, i) => 19872 + i)
    },
  }
  const page = await historyUids(dense, 20000, 50, 20000)
  assert.equal(page.hasMore, true)
  assert.deepEqual(page.uids, Array.from({ length: 50 }, (_, i) => 19999 - i))

  const uidAt = seq => (seq < 15500 ? seq : seq + 1) * 10000
  let probes = 0
  const sparse = {
    async fetchOne(id, fields, options) {
      probes++
      assert.deepEqual(fields, { uid: true })
      if (options?.uid) return false
      return { uid: uidAt(id) }
    },
    async search(query) {
      if (!query.seq) return []
      const [low, high] = query.seq.split(':').map(Number)
      assert.equal(high, 15499)
      assert.ok(high - low < 8192)
      return Array.from({ length: high - low + 1 }, (_, i) => uidAt(low + i))
    },
  }
  const older = await historyUids(sparse, 20000, 3, 155000000)
  assert.deepEqual(older, { uids: [154990000, 154980000, 154970000], hasMore: true })
  assert.ok(probes > 1 && probes <= 17)
})

test('已删除的首屏、已清空的历史页、缺失未读总数与不完整的 SEARCH 响应', async t => {
  const state = fixture(t)
  state.imap.list = async () => []
  state.imap.mailboxOpen = async () => ({ exists: 8, uidValidity: 3n, unseen: 1 })
  state.imap.status = async () => { throw new Error('STATUS unsupported') }
  state.imap.fetchAll = async ids => typeof ids === 'string'
    ? [{ ...metadata(8), flags: new Set(['\\Deleted']) }]
    : ids.map(uid => metadata(uid))
  state.imap.search = async () => [4, 1, 3, 3]
  const mail = await state.open()
  const first = await mail.sync(2)
  assert.deepEqual(first.messages.map(m => m.id), ['inbox:3:4', 'inbox:3:3'])
  assert.deepEqual(first.unreadCounts, {})
  assert.deepEqual(first.history, { inbox: 'inbox:3:3' })
  state.connections[0].search = async (_, options) => { options.onMessageLimit(); return [1] }
  await assert.rejects(mail.sync(2, undefined, first.history), { code: 'HISTORY' })
  state.connections[0].search = async () => []
  const empty = await mail.sync(2, undefined, first.history)
  assert.equal(empty.hasMore, false)
  assert.deepEqual(empty.messages, [])
  assert.deepEqual(empty.history, {})
})

test('LIST-STATUS 一次取得未加载目录的完整未读数，数字缺失或代次过期时不猜测', async t => {
  const state = fixture(t)
  const calls = []
  state.imap.list = async options => {
    calls.push(options)
    return ['INBOX', ...Array.from({ length: 16 }, (_, i) => '目录' + i)].map((path, i) => ({
      path, flags: new Set(), status: { unseen: 48 + i, messages: 100, uidValidity: i === 2 ? 12n : 6n },
    }))
  }
  state.imap.status = async path => ({ uidValidity: 99n, unseen: 42 })
  state.imap.mailboxOpen = async path => {
    state.opened.push(path)
    return { exists: 100, uidValidity: 6n, unseen: 2 }
  }
  state.imap.fetchAll = async () => [metadata(100, false)]
  const mail = await state.open()
  state.connections[0].capabilities.set('LIST-STATUS', true)
  const page = await mail.sync(1)
  assert.deepEqual(calls, [{ statusQuery: { unseen: true, uidValidity: true, messages: true } }])
  assert.equal(page.unreadCounts.inbox, 48)
  assert.equal(page.unreadCounts[page.folders[1].id], undefined)
  assert.equal(page.unreadCounts[page.folders.at(-1).id], 64)
  assert.equal(page.generations[page.folders.at(-1).id], '6')
  assert.equal(page.skippedFolders.length, 8)
  assert.equal(state.opened.length, 9)
})

test('Gmail All Mail 仅显示归档邮件，翻页、未读总数与历史搜索使用相同筛选范围', async t => {
  const state = fixture(t)
  const searches = []
  state.imap.mailboxOpen = async path => ({ exists: path === '所有邮件' ? 2000 : 0, uidValidity: 41n })
  state.imap.search = async (criteria, options) => {
    searches.push({ criteria, options })
    if (criteria.seen === false) return { count: 7 }
    if (criteria.text) return [23]
    if (criteria.uid) return [23, 17]
    return [90, 402, 23, 17]
  }
  state.imap.fetchAll = async ids => {
    assert.ok(Array.isArray(ids))
    return ids.map(uid => metadata(uid))
  }
  const mail = await state.open()
  state.connections[0].capabilities.set('X-GM-EXT-1', true)
  const first = await mail.sync(2)
  assert.deepEqual(first.messages.map(m => m.id), ['archive:41:402', 'archive:41:90'])
  assert.equal(first.unreadCounts.archive, 7)
  assert.deepEqual(first.history, { archive: 'archive:41:90' })
  const last = await mail.sync(2, undefined, first.history)
  assert.deepEqual(last.messages.map(m => m.id), ['archive:41:23', 'archive:41:17'])
  assert.equal(last.hasMore, false)
  const found = await mail.search('周刊', false, undefined, undefined, 'archive')
  assert.equal(found.messages[0].id, 'archive:41:23')
  assert.equal(searches.length, 5)
  assert.equal(searches.at(-1).criteria.text, '周刊')
  for (const { criteria, options } of searches) {
    assert.equal(criteria.deleted, false)
    assert.equal(criteria.gmailraw, '-in:inbox -in:sent -in:drafts -in:spam -in:trash')
    if (criteria.seen === false) assert.deepEqual(options.returnOptions, ['COUNT'])
  }
})
