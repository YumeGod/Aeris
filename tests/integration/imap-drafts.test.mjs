import assert from 'node:assert/strict'
import test from 'node:test'
import { simpleParser } from 'mailparser'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { connectMailbox, validMessageId } from '../../server/mail/mailbox.mjs'
import { validDraftId } from '../../server/mail/drafts.mjs'
import { maxBytes } from '../../server/mail/mime.mjs'

const account = { email: 'owner@example.test', name: '南风', password: 'fixture' }
const input = { id: 'd-a', date: 1700000000234, to: '', subject: '', body: 'First line\nLast line', files: [] }
const draftFlags = ['\\Draft', '\\Seen']

// Mock the two transports rather than starting an SMTP listener. Populate the
// IMAP envelope from the actual bytes appended by the production composer.
async function mailbox(t) {
  const state = {
    path: 'INBOX/草稿', flags: ['\\Drafts'], validity: 72n, caps: new Set(['UIDPLUS']),
    next: 1, rows: new Map(), deletes: [], appends: [], downloads: 0,
  }
  async function add(source, flags = draftFlags) {
    const parsed = await simpleParser(source)
    const uid = state.next++
    const { subject, date, messageId, from, to, cc, bcc } = parsed
    const meta = { uid, flags: new Set(flags), size: source.length,
      headers: Buffer.from(source.toString().split('\r\n\r\n')[0] + '\r\n'),
      envelope: { subject, date, messageId, from: from?.value, to: to?.value, cc: cc?.value, bcc: bcc?.value },
      bodyStructure: { type: parsed.attachments.length ? 'application/pdf' : 'text/plain' },
    }
    state.rows.set(uid, { meta, source })
    return meta
  }
  t.mock.method(ImapFlow.prototype, 'connect', async function () {
    Object.assign(this, {
      usable: true, capabilities: state.caps,
      async list() {
        return [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' },
          { path: state.path, flags: new Set(state.flags) }, ...(state.more ?? [])]
      },
      async mailboxOpen(path, { readOnly }) {
        assert.equal(path, state.path)
        if (state.denySelect && !readOnly) throw Object.assign(new Error(), { responseStatus: 'NO' })
        return { path, uidValidity: state.validity, readOnly: state.protected || readOnly,
          permanentFlags: state.permanent, exists: state.exists ?? state.rows.size }
      },
      async fetchAll(ids, query) {
        assert.equal(query.source, undefined)
        state.range = ids
        return state.results ?? Array.from(state.rows.values(), row => row.meta)
      },
      async fetchOne(uid, query, options) {
        assert.equal(options.uid, true)
        const row = state.rows.get(uid)
        if (!query.source) return row?.meta
        state.downloads++
        assert.deepEqual(query.source, { start: 0, maxLength: maxBytes + 1 })
        return { uid, source: row.source }
      },
      async append(path, raw, flags) {
        assert.equal(path, state.path)
        assert.deepEqual(new Set(flags), new Set(draftFlags))
        const meta = await add(raw, flags)
        state.appends.push(meta.uid)
        if (state.afterAppend) return state.afterAppend(meta)
        return { uid: meta.uid, uidValidity: state.validity }
      },
      async messageDelete(uid, options) {
        assert.equal(options.uid, true)
        state.deletes.push(uid)
        if (state.deleteError) throw new Error('sensitive server error')
        if (!state.retain) state.rows.delete(uid)
        return true
      },
      async search({ uid }, options) {
        assert.equal(options.uid, true)
        return state.rows.has(uid) ? [uid] : []
      },
      async logout() { this.usable = false },
    })
  })
  t.mock.method(nodemailer, 'createTransport', () => ({
    verify: async () => true, sendMail: () => assert.fail('drafts must not submit SMTP'), close() {},
  }))
  async function connect(extra = {}) {
    const mail = await connectMailbox({ ...account, ...extra })
    t.after(() => mail.close())
    return mail
  }
  return { mail: await connect(), connect, add, state }
}

const sample = Buffer.from([
  'From: owner@example.test', 'To: One <one@example.test>', 'Cc: cc@example.test', 'Bcc: hidden@example.test',
  'Message-ID: <external@example.test>', 'In-Reply-To: <intro@example.test>', 'Subject: Demo',
  'Date: Thu, 01 Jan 2026 10:00:00 +0000', 'MIME-Version: 1.0',
  'Content-Type: multipart/related; boundary=c1', '', '--c1', 'Content-Type: text/html; charset=utf-8', '',
  '<div><b>Hi</b><script>bad()</script><img src="cid:abc"><img src="https://unsafe.test"><a href="https://example.test">page</a></div>',
  '--c1', 'Content-Type: image/png', 'Content-ID: <abc>', 'Content-Disposition: inline; filename="test.png"',
  'Content-Transfer-Encoding: base64', '', 'MTIz', '--c1--', '',
].join('\r\n'))

test('草稿目录仅读取摘要，检查与导入保留抄密送、回复关系及安全的内联图片', async t => {
  const { mail, add, state } = await mailbox(t)
  const meta = await add(sample)
  await add(sample, ['\\Seen'])
  await add(sample, ['\\Draft', '\\Deleted'])
  await add(Buffer.from(sample.toString().replace('owner@example.test', 'another@example.test')))
  const list = await mail.listDrafts()
  assert.equal(list.supported, true)
  assert.equal(list.drafts.length, 1)
  const [row] = list.drafts
  assert.equal(row.hasFiles, true)
  assert.equal(row.date, Date.UTC(2026, 0, 1, 10))
  assert.equal(row.to, 'one@example.test')
  assert.equal(row.bcc, 'hidden@example.test')
  assert.equal(row.id, undefined)
  assert.equal(row.body, undefined)
  assert(validDraftId(row.remoteId))
  assert(!validMessageId(row.remoteId))
  assert.deepEqual(await mail.checkDraft(row.remoteId), { current: true })
  assert.equal(state.downloads, 0)
  // A full MIME download can expose Bcc even if IMAP ENVELOPE omitted it.
  delete meta.envelope.bcc
  const { draft } = await mail.readDraft(row.remoteId)
  assert.equal(state.downloads, 1)
  assert.equal(draft.cc, 'cc@example.test')
  assert.equal(draft.bcc, 'hidden@example.test')
  assert.equal(draft.inReplyTo, '<intro@example.test>')
  assert.match(draft.body, /Hi/)
  assert.match(draft.html, /cid:aeris-0@inline/)
  assert.match(draft.html, /href="https:\/\/example.test\//)
  assert.doesNotMatch(draft.html, /script|unsafe|bad\(/)
  assert.deepEqual(draft.files, [{ name: 'test.png', type: 'image/png', base64: 'MTIz' }])
})

test('空收件人草稿可跨设备续写，更新先确认新副本，再精确清除旧 UID', async t => {
  const { mail, state, connect } = await mailbox(t)
  const original = await mail.saveDraft(input)
  const other = await connect()
  const list = await other.listDrafts()
  assert.match(list.scope, /^[a-f0-9]{24}$/)
  assert.equal(list.scope, original.scope)
  const [row] = list.drafts
  assert.equal(row.remoteId, original.remoteId)
  assert.equal(row.id, input.id)
  assert.equal(row.date, input.date)
  const { draft } = await other.readDraft(row.remoteId)
  assert.equal(draft.body, input.body)
  assert.equal(draft.to, '')
  const replacement = await other.saveDraft({ ...input,
    date: input.date + 1, to: 'one@example.test, two@example.test', cc: 'cc@example.test', bcc: 'blind@example.test',
    html: '<strong>你好</strong>', subject: '你好', body: '你好', inReplyTo: '<hello@example.test>',
    files: [{ name: '文件.txt', type: 'text/plain', base64: 'MTIz' }],
  }, row.remoteId)
  assert.notEqual(row.remoteId, replacement.remoteId)
  assert.equal(replacement.scope, original.scope)
  assert.deepEqual(state.deletes, [1])
  assert.deepEqual(state.appends, [1, 2])
  await assert.rejects(mail.saveDraft(input, row.remoteId), { code: 'DRAFT_STALE' })
  await assert.rejects(mail.checkDraft(row.remoteId), { code: 'DRAFT_STALE' })
  const current = (await mail.readDraft(replacement.remoteId)).draft
  assert.equal(current.id, input.id)
  assert.equal(current.to, 'one@example.test, two@example.test')
  assert.equal(current.cc, 'cc@example.test')
  assert.equal(current.bcc, 'blind@example.test')
  assert.equal(current.subject, '你好')
  assert.equal(current.html, '<strong>你好</strong>')
  assert.equal(current.inReplyTo, '<hello@example.test>')
  assert.equal(current.files[0].base64, 'MTIz')
  assert.deepEqual(await mail.deleteDraft(replacement.remoteId), { deleted: true })
  assert.deepEqual(state.deletes, [1, 2])
  assert.deepEqual(await mail.listDrafts(), { supported: true, scope: original.scope, drafts: [] })
})

test('账户、地址、目录映射、UIDVALIDITY 或草稿标志变化均不能触发覆盖或删除', async t => {
  const { mail, state, connect, add } = await mailbox(t)
  const { remoteId, scope } = await mail.saveDraft(input)
  const second = await connect({ email: 'other@example.test' })
  const migrated = await connect({ imapServername: 'other.example.test' })
  assert.notEqual((await second.listDrafts()).scope, scope)
  assert.notEqual((await migrated.listDrafts()).scope, scope)
  await assert.rejects(second.deleteDraft(remoteId), { code: 'DRAFT_STALE' })
  await assert.rejects(migrated.saveDraft(input, remoteId), { code: 'DRAFT_STALE' })
  state.validity++
  assert.notEqual((await mail.listDrafts()).scope, scope)
  await assert.rejects(mail.saveDraft(input, remoteId), { code: 'DRAFT_STALE' })
  state.validity--
  const { path } = state
  state.path = 'Drafts'
  assert.notEqual((await mail.listDrafts()).scope, scope)
  await assert.rejects(mail.deleteDraft(remoteId), { code: 'DRAFT_STALE' })
  state.path = path
  assert.equal((await mail.listDrafts()).scope, scope)
  const forged = Buffer.from('X-Aeris-Draft: ' + input.id + '.' + input.date + '\r\n' + sample)
  await add(forged)
  state.rows.get(1).meta.flags.delete('\\Draft')
  await assert.rejects(mail.deleteDraft(remoteId), { code: 'DRAFT_STALE' })
  await assert.rejects(mail.deleteDraft(remoteId.slice(0, -1) + '2'), { code: 'DRAFT_STALE' })
  assert.deepEqual(state.appends, [1])
  assert.deepEqual(state.deletes, [])
})

test('无草稿箱、目录冲突或无法精确删除时不写入，保留只读导入', async t => {
  const { mail, state, add } = await mailbox(t)
  await add(sample)
  state.flags = ['\\Noselect', '\\Drafts']
  assert.deepEqual(await mail.listDrafts(), { supported: false, drafts: [] })
  await assert.rejects(mail.saveDraft(input), { code: 'DRAFT_UNSUPPORTED' })
  state.flags = ['\\Drafts']
  state.more = [{ path: 'Other', specialUse: '\\Drafts' }]
  assert.equal((await mail.listDrafts()).supported, false)
  state.more = []
  state.path = 'Drafts'
  state.flags = []
  state.caps.clear()
  state.caps.add('MOVE')
  const list = await mail.listDrafts()
  assert.equal(list.readOnly, true)
  assert.match(list.scope, /^[a-f0-9]{24}$/)
  const { remoteId } = list.drafts[0]
  assert.equal((await mail.readDraft(remoteId)).draft.subject, 'Demo')
  await assert.rejects(mail.deleteDraft(remoteId), { code: 'DRAFT_UNSUPPORTED' })
  state.caps.add('UIDPLUS')
  state.protected = true
  assert.equal((await mail.listDrafts()).readOnly, true)
  await assert.rejects(mail.saveDraft(input), { code: 'DRAFT_UNSUPPORTED' })
  state.protected = false
  state.denySelect = true
  assert.equal((await mail.listDrafts()).readOnly, true)
  state.denySelect = false
  state.permanent = new Set(['\\Seen'])
  assert.equal((await mail.listDrafts()).readOnly, true)
  await assert.rejects(mail.saveDraft(input), { code: 'DRAFT_UNSUPPORTED' })
  assert.deepEqual(state.deletes, [])
  assert.deepEqual(state.appends, [])
})

test('草稿列表限制摘要数量，缺失行不能当作删除，附件过大或正文不完整不导入', async t => {
  const { mail, state, add } = await mailbox(t)
  const row = await add(sample)
  state.exists = 8000
  row.size = maxBytes + 1
  await assert.rejects(mail.listDrafts(), { code: 'INCOMPLETE' })
  state.results = [row, ...Array.from({ length: 499 }, (_, i) => ({ ...row, uid: i + 2, flags: new Set() }))]
  const list = await mail.listDrafts()
  assert.equal(list.truncated, true)
  assert.equal(state.range, '7501:8000')
  await assert.rejects(mail.readDraft(list.drafts[0].remoteId), { code: 'TOO_LARGE' })
  assert.equal(state.downloads, 0)
  row.size = sample.length + 1
  await assert.rejects(mail.readDraft((await mail.listDrafts()).drafts[0].remoteId), { code: 'INCOMPLETE' })
  assert.equal(state.downloads, 1)
})

test('APPEND 回执丢失或标识错误时不重试、不删除旧草稿和外部草稿', async t => {
  const { mail, state, add } = await mailbox(t)
  await add(sample)
  const original = (await mail.listDrafts()).drafts[0].remoteId
  for (const afterAppend of [
    () => { throw Object.assign(new Error('secret'), { code: 'EPIPE' }) },
    () => ({}),
    () => ({ uid: 1, uidValidity: state.validity }),
    meta => ({ uid: meta.uid, uidValidity: 1n }),
    meta => { state.rows.get(1).meta.flags.clear(); return { uid: meta.uid, uidValidity: state.validity } },
  ]) {
    state.afterAppend = afterAppend
    await assert.rejects(mail.saveDraft(input, original), { code: 'DRAFT_UNKNOWN' })
  }
  assert.equal(state.appends.length, 5)
  assert.equal(state.deletes.length, 0)
  assert(state.rows.has(1))
})

test('删除前后均确认准确的草稿 UID，失败时不自动重试', async t => {
  const { mail, state, add } = await mailbox(t)
  await add(sample)
  const { remoteId } = (await mail.listDrafts()).drafts[0]
  state.retain = true
  await assert.rejects(mail.deleteDraft(remoteId), { code: 'DRAFT_UNKNOWN' })
  state.deleteError = true
  await assert.rejects(mail.deleteDraft(remoteId), { code: 'DRAFT_UNKNOWN' })
  assert.deepEqual(state.deletes, [1, 1])
})
