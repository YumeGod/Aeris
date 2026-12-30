import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import { createPreviewMail } from '../../scripts/preview-mail.mjs'
import { connectMailbox } from '../../server/mail/mailbox.mjs'
import { maxBytes, summary } from '../../server/mail/mime.mjs'
import { conversation, conversationCounts } from '../../src/features/reader/conversations.ts'
import { sourceDocument, sourceName } from '../../src/features/reader/sourceView.ts'

test('folded References + immediate reply link native and RFC threads across missing parents', () => {
  const original = summary({ envelope: { messageId: '<a@x>' }, threadId: 'vendor-id' }, 'sent', 'sent:1:1', 'me@x')
  const reply = summary({
    envelope: { messageId: '<d@x>', inReplyTo: '<c@x>' },
    headers: Buffer.from('References: <a@x>\r\n\t<b@x> <a@x>\r\nSubject: <not-a-reference>\r\n'),
  }, 'inbox', 'inbox:1:4', 'me@x')
  assert.deepEqual(reply.references, ['<a@x>', '<b@x>', '<c@x>'])
  assert.equal(reply.threadId, '<a@x>')
  const sibling = { ...reply, id: 'sibling', references: ['<c@x>'], threadId: 'alt', internetId: '<e@x>', date: 3 }
  const providerOnly = { ...original, id: 'provider', internetId: undefined, date: 4 }
  const items = [{ ...original, date: 1 }, { ...reply, date: 2 }, sibling, providerOnly]
  const ids = conversation(items, items[2]).map(row => row.id)
  assert.deepEqual(ids, [original.id, reply.id, 'sibling', 'provider'])
})

test('thread metadata is bounded and preserves root and latest parent', () => {
  const chain = Array.from({ length: 210 }, (_, i) => '<' + 'a'.repeat(210) + i + '@x>')
  const item = summary({
    envelope: { messageId: '<me@x>', inReplyTo: '<parent@x>' },
    headers: Buffer.from('References: ' + chain.join('\n ') + '\n'),
  }, 'archive', 'archive:1:42', 'me@x')
  assert.ok(item.references.join('').length <= 4096)
  assert.ok(item.references.length <= 32)
  assert.equal(item.references[0], chain[0])
  assert.deepEqual(item.references.slice(-2), [chain.at(-1), '<parent@x>'])
})

test('no subject guesses, duplicate copies, junk or deleted messages in a regular thread', () => {
  const row = { folder: 'inbox', id: 'open', date: 1, internetId: '<root@x>', threadId: 'a', subject: 'Hello' }
  const other = { ...row, id: 'other', date: 2, internetId: '<other@x>', threadId: 'b' }
  const junk = { ...row, id: 'junk', internetId: '<junk@x>', folder: 'junk', references: ['<other@x>'] }
  const deleted = { ...row, id: 'deleted', internetId: '<trash@x>', folder: 'trash' }
  const copy = { ...row, folder: 'archive', id: 'copy', threadId: 'alternate' }
  const linked = { ...copy, id: 'linked', date: 3, internetId: '<linked@x>', loaded: false }
  const items = [junk, deleted, other, copy, linked, row]
  assert.deepEqual(conversation(items, row), [row, linked])
  assert.deepEqual(conversation(items, deleted), [deleted])
  assert.deepEqual(conversation(items, other), [other])
  assert.deepEqual(conversation(items, junk), [junk])
})

test('list counts match the reader before bodies load, across labels, search results and separate spam threads', () => {
  const base = { folder: 'inbox', subject: 'Same subject', loaded: false, threadId: 'provider' }
  const rows = [
    { ...base, id: '1', folder: 'sent', internetId: '<initial@x>' },
    { ...base, id: '2', internetId: '<reply@x>' },
    { ...base, id: '3', internetId: '<reply@x>', threadId: 'alternative', folder: 'archive' },
    { ...base, id: '4', internetId: '<other@x>', threadId: 'alternative', searchOnly: true },
    { ...base, id: '5', references: ['<other@x>'], threadId: 'last' },
    { ...base, id: '6', threadId: 'unrelated' },
    { ...base, id: '7', folder: 'junk', internetId: '<junk@x>' },
    { ...base, id: '8', folder: 'junk' },
    { ...base, id: '9', folder: 'trash' },
  ]
  const counts = conversationCounts(rows)
  assert.deepEqual(rows.map(row => counts.get(row.id) ?? 1), [4, 4, 4, 4, 4, 1, 2, 2, 1])
  for (const row of rows) assert.equal(counts.get(row.id) ?? 1, conversation(rows, row).length)
})

test('a long thread traverses its shared references once instead of rebuilding the mailbox per result', () => {
  let reads = 0
  const rows = Array.from({ length: 1500 }, (_, i) => ({
    id: String(i), folder: 'inbox', internetId: '<' + i + '@x>',
    get references() { reads++; return ['<root@x>'] },
  }))
  const counts = conversationCounts(rows)
  assert.equal(counts.size, rows.length)
  assert.equal(counts.get('1300'), rows.length)
  assert.ok(reads <= rows.length * 3)
})

test('source preview keeps UTF-8 scalars intact, escapes bidi controls and never alters exported bytes', () => {
  const prefix = 'a'.repeat(64 * 1024 - 2)
  const text = prefix + '🌊潮汐\r\n<script>sample</script>\u202e\u0000'
  const bytes = Buffer.from(text)
  const data = sourceDocument(bytes.toString('base64'))
  assert.equal(data.pages, 2)
  assert.equal(data.page(0), prefix)
  assert.equal(data.page(1), '🌊潮汐\r\n<script>sample</script>\\u202e\\u0000')
  assert.deepEqual(Buffer.from(data.bytes), bytes)
  assert.equal(sourceName('...'), '原始邮件.eml')
  assert.equal(sourceName('../a\u202e.html'), '_a_.html.eml')
  assert.equal(Buffer.byteLength(sourceName('🌊'.repeat(200))), 244)
})

test('IMAP source export is read-only and byte-exact, including non-UTF8 and malformed messages', async t => {
  const raw = Buffer.concat([Buffer.from('Subject: Test\r\n\r\n'), Buffer.from([0, 255, 250])])
  const reads = []
  const flags = new Set()
  let size = raw.length
  t.mock.method(ImapFlow.prototype, 'connect', async function () {
    Object.assign(this, {
      usable: true,
      async list() { return [{ path: 'INBOX', name: 'INBOX', flags: new Set() }] },
      async mailboxOpen(path, options) {
        reads.push({ path, ...options })
        return { exists: 1, uidValidity: 23n }
      },
      async fetchOne(uid, query, options) {
        reads.push({ uid, query, options })
        return query.source ? { uid, source: raw } : { uid, size, flags }
      },
      close() { this.usable = false },
      async logout() { this.close() },
    })
  })
  t.mock.method(nodemailer, 'createTransport', () => ({ verify: async () => true, close() {} }))
  const mail = await connectMailbox({
    name: 'Reader', email: 'reader@example.test', password: 'fixture',
    imapHost: '192.0.2.1', imapPort: 993, imapServername: 'in.example.test',
    smtpHost: '192.0.2.2', smtpPort: 587, smtpServername: 'out.example.test',
  })
  t.after(() => mail.close())
  const id = 'inbox:23:17'
  assert.deepEqual(await mail.source(id), { base64: raw.toString('base64') })
  assert.deepEqual(reads[0], { path: 'INBOX', readOnly: true })
  assert.deepEqual(reads[1].query, { uid: true, size: true, flags: true })
  assert.deepEqual(reads[2], { uid: 17, options: { uid: true }, query: { uid: true, source: { start: 0, maxLength: maxBytes + 1 } } })
  await assert.rejects(mail.source('inbox:24:17'), { code: 'STALE' })
  flags.add('\\Deleted')
  await assert.rejects(mail.source(id), { code: 'STALE' })
  flags.clear()
  size = maxBytes + 1
  await assert.rejects(mail.source(id), { code: 'TOO_LARGE' })
  assert.equal(reads.filter(read => read.query?.source).length, 1)
  size = raw.length + 1
  await assert.rejects(mail.source(id), { code: 'INCOMPLETE' })
})

test('preview exports reproducible MIME and preserves sent copies on reconnect without sharing Bcc', async () => {
  const profile = { email: 'reader@example.test', name: '测试' }
  const open = createPreviewMail()
  const mail = await open(profile)
  const { messages } = await mail.sync(50)
  const item = messages.find(m => m.hasFiles)
  const counts = conversationCounts(messages)
  assert.ok(messages.some(m => m.folder === 'inbox' && !m.loaded && counts.get(m.id) > 1))
  const source = await mail.source(item.id)
  const parsed = await simpleParser(Buffer.from(source.base64, 'base64'))
  assert.equal(parsed.messageId, item.internetId)
  assert.equal(parsed.subject, item.subject)
  assert.equal(parsed.attachments[0].content.toString('base64'), (await mail.read(item.id)).files[0].base64)
  const { internetId } = await mail.send({
    to: [profile.email], bcc: ['blind@example.test'], subject: '回复', body: '意见',
    inReplyTo: item.internetId,
  })
  await mail.close()
  await assert.rejects(mail.source(item.id), { code: 'DISCONNECTED' })
  const reopened = await open(profile)
  assert.deepEqual(await reopened.source(item.id), source)
  const rows = (await reopened.sync(50)).messages
  const sent = rows.find(m => m.folder === 'sent' && m.internetId === internetId)
  const self = rows.find(m => m.folder === 'inbox' && m.subject === '回复')
  assert.equal(self.internetId, internetId)
  const readSource = async row => simpleParser(Buffer.from((await reopened.source(row.id)).base64, 'base64'))
  const copy = await readSource(sent)
  assert.equal(copy.bcc.value[0].address, 'blind@example.test')
  assert.equal(copy.inReplyTo, item.internetId)
  assert.equal((await readSource(self)).bcc, undefined)
  const thread = conversation(rows, sent)
  assert.ok(thread.some(m => m.id === item.id))
  assert.equal(thread.filter(m => m.internetId === internetId).length, 1)
  const other = await open({ email: 'other@example.test' })
  await assert.rejects(other.source(item.id), { code: 'STALE' })
})
