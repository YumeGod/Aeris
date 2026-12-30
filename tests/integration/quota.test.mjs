import assert from 'node:assert/strict'
import test from 'node:test'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { connectMailbox } from '../../server/mail/mailbox.mjs'
import { createPreviewMail } from '../../scripts/preview-mail.mjs'

const account = { email: 'luna@example.test', name: 'Luna', password: 'fixture' }

async function connect(t, methods) {
  t.mock.method(ImapFlow.prototype, 'connect', async function () {
    Object.assign(this, {
      usable: true,
      state: this.states.AUTHENTICATED,
      socket: {},
      async logout() { this.usable = false },
      async list() { assert.fail('读取容量不需要列出文件夹') },
      ...methods,
    })
  })
  t.mock.method(nodemailer, 'createTransport', () => ({ async verify() {}, close() {} }))
  const mail = await connectMailbox(account)
  t.after(() => mail.close())
  return mail
}

test('邮箱配额从 IMAP 的 INBOX 查询，仅返回字节用量与上限，避免重复换算', async t => {
  const commands = []
  const mail = await connect(t, {
    capabilities: new Map([['QUOTA=RES-STORAGE', true]]),
    // Exercise the installed ImapFlow command, stopping at its wire interface.
    async exec(command, args, { untagged }) {
      commands.push([command, args[0].value])
      const root = { value: 'private-root' }
      await untagged.QUOTAROOT({ attributes: [{ value: 'INBOX' }, root] })
      const resources = ['STORAGE', '256', '4096', 'MESSAGE', '133', '600'].map(value => ({ value }))
      await untagged.QUOTA({ attributes: [root, resources] })
      return { next() {} }
    },
  })
  assert.deepEqual(await mail.quota(), { usedBytes: 256 * 1024, limitBytes: 4096 * 1024 })
  assert.deepEqual(commands, [['GETQUOTAROOT', 'INBOX']])
})

test('服务商不支持配额、仅提供邮件数量或数据不完整时不编造容量', async t => {
  const inputs = [false, undefined, { message: { usage: 5, limit: 8 } }, { storage: { limit: 6 } }]
  for (const [usage, limit] of [[1, 0], [2, -1], [-1, 2], [4, 6.1], ['3', 10], [1, 2 ** 53]]) {
    inputs.push({ storage: { usage, limit } })
  }
  const mail = await connect(t, { async getQuota() { return inputs.shift() } })
  while (inputs.length) assert.deepEqual(await mail.quota(), { unavailable: true })
  await mail.close()
  await assert.rejects(mail.quota(), { code: 'DISCONNECTED' })
})

test('已用空间为零或超过上限都按实返回，读取失败不暴露上游错误详情', async t => {
  let usage = 0
  const mail = await connect(t, {
    async getQuota() {
      if (usage === null) throw new Error('upstream-private-info')
      return { storage: { usage, limit: 1024 } }
    },
  })
  assert.deepEqual(await mail.quota(), { usedBytes: 0, limitBytes: 1024 })
  usage = 1500
  assert.deepEqual(await mail.quota(), { usedBytes: 1500, limitBytes: 1024 })
  usage = null
  await assert.rejects(mail.quota(), error => error.code === 'UNAVAILABLE' && !error.message.includes('private'))
})

test('查询遇到空闲连接断开时只重连一次，不反复重试', async t => {
  let attempts = 0
  const mail = await connect(t, {
    close() { this.usable = false },
    async getQuota() {
      if (++attempts !== 2) throw Object.assign(new Error(), { code: 'ECONNRESET' })
      return { storage: { usage: 18, limit: 2048 } }
    },
  })
  assert.deepEqual(await mail.quota(), { usedBytes: 18, limitBytes: 2048 })
  assert.equal(attempts, 2)
  await assert.rejects(mail.quota(), { code: 'UNAVAILABLE' })
  assert.equal(attempts, 4)
})

test('模拟邮箱刷新时读取该地址最新配额，断开后无法继续查看', async () => {
  const row = { usedBytes: 78, quotaMiB: 80 }
  const preview = createPreviewMail(email => email === account.email ? row : undefined)
  const mail = await preview(account)
  assert.deepEqual(await mail.quota(), { usedBytes: 78, limitBytes: 80 * 1024 ** 2 })
  row.quotaMiB = 128
  assert.deepEqual(await mail.quota(), { usedBytes: 78, limitBytes: 128 * 1024 ** 2 })
  row.quotaMiB = 0
  assert.deepEqual(await mail.quota(), { unavailable: true })
  const other = await preview({ ...account, email: 'other@example.test' })
  assert.notEqual((await other.quota()).usedBytes, row.usedBytes)
  await mail.close()
  await other.close()
  await assert.rejects(mail.quota(), { code: 'DISCONNECTED' })
})
