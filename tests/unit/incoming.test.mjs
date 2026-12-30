import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newDraft } from '../../src/domain/mail.ts'
import { arrivalText, incomingMail, showDesktop } from '../../src/services/incoming.ts'

const row = (uid, fields) => ({ id: 'inbox:73:' + uid, unread: true, from: 'Lin', subject: 'Private', ...fields })
const inbox = { prefs: {}, messages: [row(4), row(1, { id: 'trash:99:1', internetId: 'known', folder: 'trash' })] }
const snapshot = { inboxCursor: '73:10', messages: [row(9), row(8, { unread: false }), row(7, { internetId: 'known' }),
  row(6, { id: 'junk:73:6' }), row(4), row(1)] }

test('只提醒同一代收件箱真正新增的未读，不把翻页、回复标志、恢复、切换和首次同步当新邮件', () => {
  assert.deepEqual(incomingMail('73:4', inbox, snapshot), [row(9)])
  for (const cursor of [undefined, '73:10', '72:1', '73:19', 'bad']) assert.deepEqual(incomingMail(cursor, inbox, snapshot), [])
  assert.deepEqual(incomingMail('73:4', { ...inbox, prefs: { notifications: 'off' } }, snapshot), [])
  assert.deepEqual(incomingMail('73:4', inbox, { ...snapshot, inboxCursor: undefined }), [])
})

test('通知默认只有数量，可选显示发件人和主题，聚合多封邮件，未授权或不支持时不申请权限', t => {
  const preview = { notificationPreview: true }
  assert.equal(arrivalText({}, [row(9)]), '收到 1 封新邮件')
  assert.equal(arrivalText(preview, [row(9)]), 'Lin · Private')
  assert.equal(arrivalText(preview, [row(9), row(10)]), '收到 2 封新邮件')
  assert.equal(arrivalText(preview, []), undefined)
  assert.equal(showDesktop('测试', 'id', '73:10'), undefined)
  const previous = globalThis.Notification
  t.after(() => { if (previous) globalThis.Notification = previous; else delete globalThis.Notification })
  globalThis.Notification = class {
    static permission = 'denied'
    constructor(title, options) { this.title = title; this.options = options }
  }
  assert.equal(showDesktop('测试', 'id', '73:10'), undefined)
  globalThis.Notification.permission = 'granted'
  assert.deepEqual(showDesktop('测试', 'id', '73:10').options, { body: '测试', tag: 'id/73:10' })
})

test('签名按账户使用，默认不加到回复或转发，启用后位于引文前', () => {
  const box = { prefs: { signature: '  Lin\nStudio ' }, email: 'me@example.org' }
  const original = { email: 'a@example.org', subject: '测试', date: 1, body: '引文', files: [] }
  assert.equal(newDraft(box, 'new').body, '\n\nLin\nStudio')
  assert.equal(newDraft(box, 'reply', original).body, '')
  assert.ok(!newDraft(box, 'forward', original).body.includes('Studio'))
  box.prefs.signatureReplies = true
  assert.equal(newDraft(box, 'reply', original).body, '\n\nLin\nStudio')
  assert.match(newDraft(box, 'forward', original).body, /^\n\nLin\nStudio\n\n—— 转发邮件 ——[\s\S]*引文$/)
  assert.equal(newDraft({ ...box, prefs: {} }, 'new').body, '')
})
