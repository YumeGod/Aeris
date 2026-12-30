import test from 'node:test'
import assert from 'node:assert/strict'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { simpleParser } from 'mailparser'
import { connectMailbox } from '../../server/mail/mailbox.mjs'
import { maxBytes, readLargePreview, summary } from '../../server/mail/mime.mjs'
import { createPreviewMail } from '../../scripts/preview-mail.mjs'
import { matches, newDraft, rowsFor, start } from '../../src/domain/mail.ts'
import { mergeSearch, mergeSnapshot, request } from '../../src/services/remote.ts'

const account = { name: '月', email: 'moon@example.test', password: 'fixture' }
const raw = Buffer.from('Content-Type: text/plain; charset=utf-8\r\n\r\n' + '前言'.repeat(1200) + '深处关键词')
const structure = {
  type: 'multipart/mixed',
  childNodes: [
    { part: '1.1', type: 'text/plain', size: 8192 },
    { part: '2', type: 'application/pdf', disposition: 'attachment', size: maxBytes },
  ],
}
const meta = uid => ({
  uid, size: raw.length, flags: new Set(), bodyStructure: structure,
  envelope: {
    from: [{ address: 'lin@example.test' }], to: [{ address: account.email }],
    cc: [{ address: 'xu@example.test' }, { address: 'a@example.test' }],
    subject: '纪要', date: new Date(uid * 1000),
  },
})

async function mailbox(t, overrides = {}) {
  const queries = []
  const sent = []
  t.mock.method(ImapFlow.prototype, 'connect', async function () {
    Object.assign(this, {
      usable: true,
      async list() {
        return ['INBOX', 'Sent', 'Archive', 'Trash'].map(name => ({ name, path: name, flags: new Set() }))
      },
      async mailboxOpen(path, options) {
        this.path = path
        assert.equal(options.readOnly, true)
        return { exists: 9000, uidValidity: 81n }
      },
      async search(criteria, options) {
        queries.push([this.path, criteria])
        assert.equal(options.uid, true)
        if (this.path === 'INBOX') return Array.from({ length: 43 }, (_, i) => i + 1)
        if (this.path === 'Archive' || this.path === 'Trash') return [57]
        return []
      },
      async fetchAll(uids, query, opts) {
        assert.ok(opts.uid && !query.source && uids.length <= 40)
        if (!query.bodyParts) return uids.map(meta)
        assert.deepEqual(query.bodyParts, [{ key: '1.1', start: 0, maxLength: 2048 }])
        return uids.map(uid => ({ uid, bodyParts: new Map([['1.1', Buffer.from('正文开头')]]) }))
      },
      async fetchOne(uid, query, opts) {
        assert.ok(opts.uid)
        return query.source ? { uid, source: raw } : meta(uid)
      },
      async logout() { this.usable = false },
      ...overrides,
    })
  })
  t.mock.method(nodemailer, 'createTransport', () => ({
    async verify() { return true },
    async sendMail(message) { sent.push(message); return { rejected: [] } },
    close() {},
  }))
  const mail = await connectMailbox({ ...account })
  t.after(() => mail.close())
  return { mail, queries, sent }
}

test('IMAP 搜索不限于最近同步的 500 封，载入简短摘要，跨页保留抄送并可打开正文', async t => {
  const { mail, queries } = await mailbox(t)
  const first = await mail.search('深处关键词', false)
  assert.deepEqual(queries.map(([path]) => path), ['INBOX', 'Sent', 'Archive'])
  assert.deepEqual(queries[0][1], { deleted: false, text: '深处关键词' })
  assert.deepEqual(first.cursor, { inbox: 3 })
  assert.equal(first.messages.length, 41)
  assert.ok(first.messages.every(m => !m.loaded && !m.files.length && m.hasFiles && m.body === '正文开头'))
  const last = await mail.search('深处关键词', false, first.cursor)
  assert.deepEqual(queries[3], ['INBOX', { deleted: false, text: '深处关键词', uid: '1:3' }])
  assert.equal(queries.length, 4)
  assert.equal(last.cursor, undefined)
  assert.deepEqual(last.messages.map(m => m.id), ['inbox:81:3', 'inbox:81:2', 'inbox:81:1'])
  const full = await mail.read(last.messages[2].id)
  assert.equal(full.cc, 'xu@example.test, a@example.test')
  assert.equal(full.to, account.email)
  assert.match(full.body, /深处关键词$/)
  assert.equal(matches(full, 'XU@ 深处'), true)
  const trash = await mail.search('纪要 xu@', true)
  assert.equal(trash.messages[0].id, 'trash:81:57')
  assert.deepEqual(queries.at(-1)[1].not.or, [{ not: { text: '纪要' } }, { not: { text: 'xu@' } }])
})

test('拒绝非文本搜索、任意目录、跨范围和无效游标，服务器拒绝搜索时不返回空列表', async t => {
  const { mail, queries } = await mailbox(t, { async search() { return false } })
  for (const args of [[{}], [''], ['x\r\n'], ['x'.repeat(257)], ['x', 'yes'],
    ['x', false, { trash: 2 }], ['x', true, { inbox: 2 }], ['x', false, { inbox: '*' }],
    ['x', false, { folder: 17 }], ['x', false, null], ['x', false, { inbox: 0 }]]) {
    await assert.rejects(mail.search(...args), { code: 'SEARCH_QUERY' })
  }
  assert.equal(queries.length, 0)
  await assert.rejects(mail.search('hello', false), { code: 'SEARCH' })
})

test('搜索请求取消后不再请求正文摘要或打开下一目录', async t => {
  const { mail, queries } = await mailbox(t)
  const aborted = await mail.search('旧关键词', false, undefined, () => queries.length > 0)
  assert.equal(queries.length, 1)
  assert.deepEqual(aborted.messages, [])
})

test('大附件来信只取有限正文，保留换行和抄送，标明截断及附件缺失，同步不丢失预览状态', async t => {
  const body = Buffer.from('第一段\r\n\r\n第二段'.repeat(2)).toString('base64')
  const { mail } = await mailbox(t, {
    async fetchOne(uid, query, options) {
      assert.ok(options.uid && !query.source)
      if (!query.bodyParts) return {
        ...meta(uid), size: maxBytes + 1,
        bodyStructure: { ...structure, childNodes: [
          { ...structure.childNodes[0], size: 750000, encoding: 'base64' }, structure.childNodes[1],
        ] },
      }
      assert.deepEqual(query.bodyParts, [{ key: '1.1', start: 0, maxLength: 256 * 1024 }])
      return { uid, bodyParts: new Map([['1.1', Buffer.from(body)]]) }
    },
  })
  const result = await mail.read('inbox:81:3')
  assert.ok(result.loaded && result.hasFiles && !result.files.length)
  assert.match(result.body, /第一段\n\n第二段/)
  assert.match(result.partial, /部分正文.*未下载附件.*原邮箱.*转发/)
  const copy = mergeSnapshot({ messages: [result] }, {
    messages: [{ ...result, partial: undefined, body: '第一段', loaded: false }], hasMore: false,
  }, 1).messages[0]
  assert.equal(copy.partial, result.partial)
  assert.equal(copy.body, result.body)
  assert.ok(copy.hasFiles)
  assert.throws(() => newDraft(account, 'forward', copy), /原邮箱.*转发/)
  assert.equal(newDraft(account, 'reply', copy).to, 'lin@example.test')
})

test('摘要预先标明附件受限，中文多字节截断不产生乱码，完整短正文与部分正文提示区分', async () => {
  const row = summary({ ...meta(2), size: maxBytes + 1 }, 'inbox', 'inbox:81:2', account.email)
  assert.ok(row.partial && row.hasFiles && !row.loaded)
  const long = Buffer.from('云'.repeat(100000))
  const part = { type: 'text/plain', size: long.length }
  const clipped = await readLargePreview(row, part, long.subarray(0, 256 * 1024))
  assert.equal(clipped.body, '云'.repeat(Math.floor(256 * 1024 / 3)))
  assert.match(clipped.partial, /部分正文/)
  const short = Buffer.from('<p>你好，世界</p>')
  const fullText = await readLargePreview(row, { type: 'text/html', size: short.length }, short)
  assert.equal(fullText.body, '你好，世界')
  assert.match(fullText.partial, /仅预览正文.*未下载附件/)
  assert.doesNotMatch(fullText.partial, /部分正文/)
})

test('普通同步和临时搜索互不覆盖，标签、阅读状态和跨目录范围正确，UIDVALIDITY 变动丢弃旧信', async () => {
  const hit = { ...meta(2).envelope, id: 'inbox:81:2', date: 2, folder: 'inbox', files: [], tags: [], unread: true,
    email: 'lin@example.test', from: '林', to: account.email, loaded: false, body: '开头', hasFiles: true }
  const known = { ...hit, id: 'inbox:81:600', loaded: true, body: '本地关键词', date: 600, tags: ['team'], unread: false }
  const box = { messages: [known], drafts: [], syncLimit: 1 }
  const synced = { ...known, body: '摘要', loaded: false, tags: [] }
  const found = mergeSearch(box, { messages: [hit, hit, { ...synced, unread: true }] })
  assert.equal(found.messages.length, 2)
  assert.equal(found.messages[0], known)
  assert.deepEqual(rowsFor(found, start), [known])
  const session = { ...start, query: '关键词' }
  const ids = new Set([hit.id])
  const next = mergeSnapshot(found, { messages: [synced], hasMore: true }, 1)
  assert.deepEqual(rowsFor(next, session, ids).map(m => m.id), [known.id, hit.id])
  assert.deepEqual(rowsFor(next, { ...session, unread: true }, ids).map(m => m.id), [hit.id])
  assert.deepEqual(rowsFor(next, { ...session, view: 'trash' }, ids), [])
  assert.deepEqual(rowsFor(next, { ...session, view: 'drafts' }, ids), [])
  assert.deepEqual(rowsFor(next, start).map(m => m.id), [known.id])
  const changed = mergeSnapshot(next, { messages: [{ ...synced, id: 'inbox:82:601' }], hasMore: true }, 1)
  assert.deepEqual(changed.messages.map(m => m.id), ['inbox:82:601'])
})

test('更改显示名即时用于 SMTP 发信，预览搜索同样支持抄送和正文', async t => {
  const { mail, sent } = await mailbox(t, { async search() { return [1] } })
  const draft = { to: ['one@example.test'], subject: '回信', body: '前言'.repeat(250) + '最后一段', files: [] }
  mail.setName('盈月')
  await mail.send(draft)
  assert.equal((await simpleParser(sent[0].raw)).from.value[0].name, '盈月')
  const demo = await createPreviewMail()(account)
  t.after(() => demo.close())
  const copies = await demo.search('xu@ 开场', false)
  assert.match(copies.messages[0].cc, /xu@/)
  demo.setName('盈月')
  await demo.send(draft)
  const [row] = (await demo.search('盈月 最后一段', false)).messages
  assert.equal(row.from, '盈月')
  assert.ok(!row.body.includes('最后一段'))
  assert.equal((await demo.read(row.id)).body, draft.body)
})

test('重设密码和移除账户操作仅接受明确确认，网络中断或空响应不自动重试', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('socket closed') })
  for (const op of ['account/recover', 'account/remove']) {
    const code = op === 'account/recover' ? 'PASSWORD_UNKNOWN' : 'REMOVE_UNKNOWN'
    await assert.rejects(request(null, op), { code })
    mock.mock.mockImplementationOnce(async () => Response.json({}))
    await assert.rejects(request(null, op), { code })
    mock.mock.mockImplementationOnce(async () => Response.json({ error: '已过期', code: 'EXPIRED' }, { status: 403 }))
    await assert.rejects(request(null, op), { code: 'EXPIRED' })
  }
  assert.equal(mock.mock.callCount(), 6)
})
