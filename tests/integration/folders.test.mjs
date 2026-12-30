import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { connectMailbox, validMessageId } from '../../server/mail/mailbox.mjs'
import { folderId } from '../../server/mail/folders.mjs'

const account = { email: 'moon@example.test', name: '月', password: 'fixture' }
const idFor = path => folderId(account.email, path)
const row = uid => ({ uid, flags: new Set(), envelope: { date: new Date(uid * 1000), subject: '来信' } })

async function fixture(t, folders, overrides = {}) {
  const paths = new Map(Object.entries(folders))
  const commands = []
  const moves = []
  const opened = []
  const submissions = []
  let client
  t.mock.method(ImapFlow.prototype, 'connect', async function () {
    client = this
    Object.assign(this, {
      usable: true, capabilities: new Set(['MOVE']),
      async list() {
        return [...paths].map(([path, flags]) => ({ path, delimiter: this.namespace?.delimiter || '/', flags: new Set(flags) }))
      },
      async mailboxOpen(path, options) {
        opened.push(path)
        this.mailbox = { path, readOnly: options.readOnly, exists: 1, uidValidity: 31n }
        return this.mailbox
      },
      async fetchAll(ids) { return Array.isArray(ids) ? ids.map(row) : [row(1)] },
      async fetchOne(uid) { return row(uid) },
      async messageMove(uid, path, options) {
        moves.push([this.mailbox.path, uid, path, options])
        return { uidMap: new Map([[uid, 63]]), uidValidity: 58n }
      },
      async status(path, options) {
        commands.push(['status', path, options])
        return { messages: 0 }
      },
      async mailboxRename(path, newPath) {
        commands.push(['rename', path, newPath])
        paths.set(newPath, paths.get(path))
        paths.delete(path)
        return { path, newPath }
      },
      async mailboxCreate(path) {
        commands.push(['create', path])
        paths.set(path, [])
        return { path, created: true }
      },
      async mailboxDelete(path) {
        commands.push(['delete', path])
        paths.delete(path)
        return { path }
      },
      async logout() { this.usable = false },
      ...overrides,
    })
  })
  t.mock.method(nodemailer, 'createTransport', () => ({
    async verify() { return true },
    async sendMail(message) { submissions.push(message); return { rejected: [] } },
    close() {},
  }))
  const mail = await connectMailbox({ ...account })
  t.after(() => mail.close())
  return { mail, client, paths, commands, opened, moves, submissions }
}

test('匹配本地化垃圾邮件箱，跳过系统文件夹、订阅残留、不可选目录，移动前核对账户、可写性与 UIDVALIDITY', async t => {
  const { mail, paths, commands, moves } = await fixture(t, {
    INBOX: [], '[Gmail]': ['\\Noselect'], '[Gmail]/广告': ['\\Junk'], 归档邮件: ['\\Archive'],
    废纸篓: ['\\Trash'], 全部邮件: ['\\All'], 草稿: ['\\Drafts'], 标记: ['\\Flagged'],
    订阅残留: ['\\NonExistent'], 家庭: [], '家庭/旅行': [], 公告: ['\\ReadOnly'],
  })
  const { folders, messages } = await mail.sync(10)
  const parent = idFor('家庭'), child = idFor('家庭/旅行'), notices = idFor('公告')
  assert.deepEqual(folders, [
    { id: parent, name: '家庭', hasChildren: true },
    { id: child, name: '家庭 / 旅行', leaf: '旅行' },
    { id: notices, name: '公告', readOnly: true },
  ])
  assert.deepEqual(new Set(messages.map(m => m.folder)), new Set(['inbox', 'junk', 'archive', 'trash', parent, child, notices]))
  assert.ok(messages.every(m => validMessageId(m.id)))
  assert.equal(validMessageId('家庭/旅行:31:1'), false)
  const incoming = 'inbox:31:1'
  await assert.rejects(mail.mutate(child + ':32:1', { folder: 'junk' }), { code: 'STALE' })
  await assert.rejects(mail.mutate(incoming, { folder: '家庭/旅行' }), { code: 'STALE' })
  await assert.rejects(mail.mutate(incoming, { folder: folderId('other@example.test', '家庭') }), { code: 'STALE' })
  await assert.rejects(mail.mutate(incoming, { folder: notices }), { code: 'READ_ONLY' })
  assert.deepEqual(await mail.mutate(child + ':31:1', { folder: 'junk' }), { id: 'junk:58:63' })
  assert.deepEqual(await mail.mutate('junk:31:1', { folder: parent }), { id: parent + ':58:63' })
  paths.set('家庭', ['\\Drafts'])
  await assert.rejects(mail.mutate(incoming, { folder: parent }), { code: 'STALE' })
  assert.deepEqual(moves, [
    ['家庭/旅行', 1, '[Gmail]/广告', { uid: true }],
    ['[Gmail]/广告', 1, '家庭', { uid: true }],
  ])
  assert.deepEqual(commands, [])
})

test('创建与重命名始终限定在原命名空间，只能操作叶目录，删除前切走并查询服务器计数', async t => {
  const { mail, client, commands, opened } = await fixture(t, {
    INBOX: [], 'INBOX.工作': [], 'INBOX.工作.资料': [], 'INBOX.空': [], 'INBOX.空.子.更深层': ['\\Noselect'],
  }, { namespace: { prefix: 'INBOX.', delimiter: '.' } })
  const { folders } = await mail.folders('list')
  assert.equal(folders[1].name, '工作 / 资料')
  for (const name of ['a.b', 'a/b', '*', '%', 'A\nB', 'a\\b', 'Junk', 'INBOX', '已发送', '', 'a'.repeat(81)])
    await assert.rejects(mail.folders('create', undefined, name), { code: 'FOLDER' })
  await assert.rejects(mail.folders('create', undefined, ' 工作 '), { code: 'FOLDER_EXISTS' })
  await assert.rejects(mail.folders('delete', folders[2].id), { code: 'FOLDER_CHILDREN' })
  await assert.rejects(mail.folders('rename', folders[0].id, '新名'), { code: 'FOLDER_CHILDREN' })
  await assert.rejects(mail.folders('delete', 'inbox'), { code: 'FOLDER' })
  await assert.rejects(mail.folders('delete', idFor('INBOX.缺失')), { code: 'FOLDER_STALE' })
  const renamed = await mail.folders('rename', folders[1].id, '票据')
  assert.equal(renamed.id, idFor('INBOX.工作.票据'))
  const created = await mail.folders('create', undefined, ' 旅途 ')
  assert.equal(created.id, idFor('INBOX.旅途'))
  client.mailbox = { path: 'INBOX.旅途' }
  const removed = await mail.folders('delete', created.id)
  assert.equal(removed.folders.some(f => f.id === created.id), false)
  assert.deepEqual(opened, ['INBOX'])
  assert.deepEqual(commands, [
    ['rename', 'INBOX.工作.资料', 'INBOX.工作.票据'], ['create', 'INBOX.旅途'],
    ['status', 'INBOX.旅途', { messages: true }], ['delete', 'INBOX.旅途'],
  ])
})

test('邮件数未知或非空不能删除，删除后连接中断不会重发', async t => {
  let count, attempts = 0
  const { mail } = await fixture(t, { 记录: [] }, {
    async status() { return { messages: count } },
    async mailboxDelete() {
      attempts++
      throw Object.assign(new Error('private IMAP details'), { code: 'ECONNRESET' })
    },
  })
  const remove = () => mail.folders('delete', idFor('记录'))
  await assert.rejects(remove(), { code: 'FOLDER_STALE' })
  count = 1
  await assert.rejects(remove(), { code: 'FOLDER_NOT_EMPTY' })
  assert.equal(attempts, 0)
  count = 0
  await assert.rejects(remove(), { code: 'FOLDER_UNKNOWN' })
  assert.equal(attempts, 1)
})

test('特殊目录被重映射时拒绝原 UID，重名但不可选的目标不触发 MOVE', async t => {
  const { mail, paths, moves } = await fixture(t, { 广告: ['\\Junk'], Archive: ['\\Noselect'] }, {
    async mailboxCreate(path) { return { path, created: false } },
  })
  await mail.sync(10)
  paths.delete('广告')
  paths.set('垃圾邮件', [])
  await assert.rejects(mail.mutate('junk:31:1', { folder: 'inbox' }), { code: 'STALE' })
  await assert.rejects(mail.mutate('inbox:31:1', { folder: 'archive' }), { code: 'FOLDER' })
  assert.deepEqual(moves, [])
})

const allMail = '[Gmail]/所有邮件'
const emailId = '18446744073709551614'
const labelOptions = { uid: true, useLabels: true }

async function gmailFixture(t) {
  const changes = [], lookups = []
  const state = await fixture(t, {
    INBOX: [], [allMail]: ['\\All'], 已发送: ['\\Sent'], 废纸篓: ['\\Trash'], 垃圾邮件: ['\\Junk'], 旅行: [],
  }, {
    // Label operations must also work on a connection without UID MOVE.
    capabilities: new Set(['X-GM-EXT-1']),
    async mailboxOpen(path, { readOnly }) {
      this.mailbox = { path, readOnly, exists: 1, uidValidity: path === allMail ? 91n : 31n }
      return this.mailbox
    },
    async fetchOne(uid, query, options) {
      assert.equal(options.uid, true)
      assert.equal(query.labels, true)
      const labels = { INBOX: ['\\Inbox'], 已发送: ['\\Sent'], 废纸篓: ['\\Trash'], 垃圾邮件: ['\\Spam'], 旅行: ['旅行', '\\Inbox'] }
      return { ...row(uid), emailId, labels: new Set(labels[this.mailbox.path]) }
    },
    async messageFlagsAdd(...args) {
      changes.push(['add', this.mailbox.path, ...args])
      return true
    },
    async messageFlagsRemove(...args) {
      changes.push(['remove', this.mailbox.path, ...args])
      return true
    },
    async search(query, options) {
      lookups.push([this.mailbox.path, this.mailbox.readOnly, query, options])
      return [this.mailbox.path === allMail ? 612 : 88]
    },
  })
  return { ...state, changes, lookups }
}

test('Gmail 归档、恢复和移动使用原 UID 修改标签，再按 X-GM-MSGID 解析目标目录的新 UID', async t => {
  const { mail, client, changes, lookups, moves, commands } = await gmailFixture(t)
  const travel = idFor('旅行')
  const archived = { id: 'archive:91:612' }
  assert.deepEqual(await mail.mutate('inbox:31:7', { folder: 'archive' }), archived)
  assert.deepEqual(await mail.mutate(archived.id, { folder: 'inbox' }), { id: 'inbox:31:88' })
  assert.deepEqual(await mail.mutate(travel + ':31:9', { folder: 'archive' }), archived)
  assert.deepEqual(await mail.mutate(archived.id, { folder: travel }), { id: travel + ':31:88' })
  assert.deepEqual(await mail.mutate('trash:31:5', { folder: 'archive' }), archived)
  assert.deepEqual(await mail.mutate('junk:31:13', { folder: 'archive' }), archived)
  assert.deepEqual(changes, [
    ['remove', 'INBOX', 7, ['\\Inbox'], labelOptions],
    ['add', allMail, 612, ['\\Inbox'], labelOptions],
    ['remove', '旅行', 9, ['旅行', '\\Inbox'], labelOptions],
    ['add', allMail, 612, ['旅行'], labelOptions],
    ['remove', '废纸篓', 5, ['\\Trash'], labelOptions],
    ['remove', '垃圾邮件', 13, ['\\Spam'], labelOptions],
  ])
  assert.deepEqual(lookups.map(call => call[0]), [allMail, 'INBOX', allMail, '旅行', allMail, allMail])
  for (const [path, readOnly, query, options] of lookups) {
    assert.equal(readOnly, true)
    assert.equal(options.uid, true)
    assert.equal(options.strict, true)
    assert.deepEqual(query, { emailId, deleted: false,
      ...(path === allMail && { gmailraw: '-in:inbox -in:sent -in:drafts -in:spam -in:trash' }) })
  }
  assert.deepEqual(commands, [])
  assert.deepEqual(moves, [])
  // Destructive transitions still use a real MOVE and its COPYUID.
  client.capabilities.add('MOVE')
  assert.deepEqual(await mail.mutate(archived.id, { folder: 'trash' }), { id: 'trash:58:63' })
  assert.deepEqual(moves, [[allMail, 612, '废纸篓', { uid: true }]])
  assert.equal(changes.length, 6)
})

test('Gmail 拒绝已离开归档的 UID、过期目录和已发送邮件，隐藏所有邮件时不创建同名目录', async t => {
  const { mail, client, paths, changes, moves, commands } = await gmailFixture(t)
  await assert.rejects(mail.mutate('sent:31:9', { folder: 'archive' }), { code: 'MOVE_UNSUPPORTED' })
  await assert.rejects(mail.mutate('archive:92:8', { folder: 'inbox' }), { code: 'STALE' })
  for (const meta of [ {}, { labels: [] }, { flags: new Set(['\\Draft']), labels: new Set() },
    ...['\\Sent', '\\Draft', '\\Drafts'].map(label => ({ labels: new Set([label]) })) ]) {
    client.fetchOne = async uid => ({ ...row(uid), emailId, ...meta })
    await assert.rejects(mail.mutate('archive:91:8', { folder: 'inbox', starred: true }), { code: 'STALE' })
    await assert.rejects(mail.mutate(idFor('旅行') + ':31:8', { folder: 'archive', unread: false }), { code: 'MOVE_UNSUPPORTED' })
  }
  for (const label of ['\\Inbox', '\\Spam', '\\Trash']) {
    client.fetchOne = async uid => ({ ...row(uid), emailId, labels: new Set([label]) })
    await assert.rejects(mail.mutate('archive:91:8', { folder: 'trash', starred: true }), { code: 'STALE' })
  }
  paths.delete(allMail)
  await assert.rejects(mail.mutate('inbox:31:8', { folder: 'archive' }), { code: 'FOLDER' })
  assert.deepEqual(changes, [])
  assert.deepEqual(commands, [])
  assert.deepEqual(moves, [])
})

test('Gmail 标签变动后未找到唯一目标 UID 时等待同步，查询失败与 STORE 结果不明时不重放操作', async t => {
  const { mail, client, changes, moves } = await gmailFixture(t)
  const archive = () => mail.mutate('inbox:31:4', { folder: 'archive' })
  for (const ids of [[], [21, 22], [0], [4294967296]]) {
    client.search = async () => ids
    assert.deepEqual(await archive(), { id: null })
  }
  const reset = () => Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
  client.search = async () => { throw reset() }
  assert.deepEqual(await archive(), { id: null })
  client.fetchOne = async uid => ({ ...row(uid), labels: new Set(['\\Inbox']) })
  let queries = 0
  client.search = async () => { queries++; return [123] }
  assert.deepEqual(await archive(), { id: null })
  assert.equal(queries, 0)
  assert.equal(changes.length, 6)
  let attempts = 0
  client.messageFlagsRemove = async () => { attempts++; return false }
  await assert.rejects(archive(), { code: 'MOVE' })
  client.messageFlagsRemove = async () => { attempts++; throw reset() }
  await assert.rejects(archive(), { code: 'UNAVAILABLE' })
  assert.equal(attempts, 2)
  assert.deepEqual(moves, [])
})

test('同步优先当前目录，跨目录全文搜索按页覆盖自定义文件夹，隔离垃圾邮件和回收站', async t => {
  const extra = Array.from({ length: 24 }, (_, i) => '计划' + i)
  const { mail, opened } = await fixture(t, {
    INBOX: [], Sent: [], Archive: [], Spam: [], Trash: [], ...Object.fromEntries(extra.map(path => [path, []])),
  }, {
    async search() { return this.mailbox.path === '计划0' ? Array.from({ length: 42 }, (_, i) => i + 1) : [1] },
  })
  const last = idFor(extra.at(-1))
  const page = await mail.sync(10, last)
  assert.equal(page.folders.length, 24)
  assert.equal(page.skippedFolders.length, 16)
  assert.ok(!page.skippedFolders.includes(last))
  assert.ok(page.messages.some(m => m.folder === last))
  assert.equal(opened.length, 13)
  const all = []
  let cursor
  do {
    opened.length = 0
    const result = await mail.search('来信', false, cursor)
    assert.ok(opened.length <= 12)
    all.push(...result.messages)
    cursor = result.cursor
    assert.ok(all.length <= 68)
  } while (cursor)
  assert.equal(all.length, 68)
  assert.equal(new Set(all.map(m => m.id)).size, all.length)
  assert.deepEqual(new Set(all.map(m => m.folder)), new Set(['inbox', 'sent', 'archive', ...extra.map(idFor)]))
  for (const folder of ['junk', 'trash', last]) {
    const result = await mail.search('来信', false, undefined, undefined, folder)
    assert.deepEqual(result.messages.map(m => m.folder), [folder])
  }
  for (const invalid of [{ $next: 999 }, { $next: -1 }, { $next: 2, [last]: 4 }, { junk: 1 }])
    await assert.rejects(mail.search('来信', false, invalid), { code: 'SEARCH_QUERY' })
  await assert.rejects(mail.search('来信', false, undefined, undefined, idFor('未创建')), { code: 'SEARCH_QUERY' })
})

test('共享目录无权限时保留其他同步结果，单独打开时报告错误', async t => {
  const { mail } = await fixture(t, { 共享: [] }, {
    async mailboxOpen(path) {
      if (path === '共享') throw Object.assign(new Error('NO'), { responseStatus: 'NO' })
      return { exists: 1, uidValidity: 31n }
    },
  })
  const result = await mail.sync(10)
  assert.deepEqual(result.messages.map(m => m.folder), ['inbox'])
  assert.deepEqual(result.skippedFolders, [idFor('共享')])
  await assert.rejects(mail.sync(10, idFor('共享')), { code: 'UNAVAILABLE' })
})

test('密送地址只出现在 SMTP 信封和 IMAP 保存的发件副本，投递的 MIME 不包含密送', async t => {
  let copy
  const { mail, paths, submissions } = await fixture(t, { 旧目录: ['\\Sent'] }, {
    async search() { return [] },
    async append(path, raw) { copy = { path, raw }; return true },
  })
  await mail.sync(10)
  paths.set('旧目录', [])
  paths.set('Sent', ['\\Sent'])
  const to = ['desk@example.test'], cc = ['cc@example.test'], bcc = ['private@example.test']
  const sent = await mail.send({ to, cc, bcc, subject: '确认', body: '你好', files: [] })
  assert.equal(sent.warning, undefined)
  assert.deepEqual(submissions[0].envelope.to, [...to, ...cc, ...bcc])
  assert.doesNotMatch(submissions[0].raw.toString(), /private@example\.test|^Bcc:/im)
  assert.match(submissions[0].raw.toString(), /^Cc: cc@example\.test/im)
  assert.equal(copy.path, 'Sent')
  assert.match(copy.raw.toString(), /^Bcc: private@example\.test/im)
})
