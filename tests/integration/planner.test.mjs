import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeVault } from '../../server/api/hosted.mjs'
import { defaultPreferences } from '../../src/domain/model.ts'
import { mergeData } from '../../src/services/draftProtection.ts'
import {
  insertTemplate,
  needsReview,
  reminderMessage,
  restoreQueued,
  localInput,
  parseTime,
  validTime,
  scheduleTime,
} from '../../src/features/agenda/planner.ts'

const item = { id: 'template', name: '回访', subject: '回访邮件', body: '你好', html: '<b>你好</b>' }
const reminder = {
  id: 'reminder',
  messageId: 'inbox:1:1',
  internetId: '<message@example.test>',
  from: '林',
  subject: '开场',
  at: 1800000000000,
}
const rule = { id: 'rule', field: 'from', contains: '林', folder: 'archive', enabled: true, cursor: '1:1' }
const data = (prefs) => ({ prefs: { ...defaultPreferences, ...prefs }, drafts: [], tags: [], labels: [] })

test('计划时间以浏览器本地日期往返，明早跨年，拒绝无效日期、已过去的时间和过远时间', () => {
  const now = new Date(2026, 11, 31, 23, 30, 0).getTime()
  const morning = scheduleTime('morning', now)
  assert.equal(localInput(morning), '2027-01-01T09:00')
  assert.equal(parseTime(localInput(morning)), morning)
  assert.equal(localInput(scheduleTime('hour', now)), '2027-01-01T00:30')
  assert.equal(parseTime('2027-02-29T09:30'), undefined)
  assert.equal(parseTime('T00:00'), undefined)
  assert.equal(validTime(undefined, now), false)
  assert.equal(validTime(now, now), false)
  assert.equal(validTime(morning, now), true)
  assert.equal(validTime(now + 366 * 86400000, now), true)
  assert.equal(validTime(now + 366 * 86400000 + 1, now), false)
})

test('撤销后重建草稿，对抄送和密送分组，完整还原附件与回复信息', async () => {
  const original = {
    requestId: 'x:10',
    to: ['a@example.test', 'b@example.test'],
    cc: ['copy@example.test'],
    bcc: ['hidden@example.test'],
    subject: '回复',
    body: '你好',
    html: '<b>你好</b>',
    inReplyTo: '<thread@example.test>',
    files: [{ name: '记录.txt', type: 'text/plain', base64: 'YWVyaXM=' }],
  }
  const restored = restoreQueued(original)
  assert.notEqual(restored.id + ':' + restored.date, original.requestId)
  assert.equal(restored.mode, 'reply')
  assert.equal(restored.inReplyTo, original.inReplyTo)
  assert.equal(restored.to, 'a@example.test, b@example.test')
  assert.equal(restored.cc, original.cc[0])
  assert.equal(restored.bcc, original.bcc[0])
  assert.equal(restored.html, original.html)
  assert.equal(await restored.files[0].text(), 'aeris')
  assert.equal(restored.files[0].name, '记录.txt')
})

test('套用模板保留草稿收件人与附件，支持富文本和纯文本混用，已有主题优先', () => {
  const draft = {
    subject: '回复：会议',
    body: '<注意> & 你好',
    files: [],
    to: 'x@example.test',
    bcc: 'h@example.test',
  }
  const next = insertTemplate(draft, item)
  assert.equal(next.subject, draft.subject)
  assert.equal(next.files, draft.files)
  assert.equal(next.to, draft.to)
  assert.equal(next.bcc, draft.bcc)
  assert.equal(next.body, '你好\n\n<注意> & 你好')
  assert.equal(next.html, '<b>你好</b><br><br>&lt;注意&gt; &amp; 你好')
  const empty = insertTemplate({ ...draft, subject: '', body: '' }, { ...item, html: undefined })
  assert.equal(empty.subject, item.subject)
  assert.equal(empty.body, item.body)
  assert.equal(empty.html, undefined)
})

test('提醒优先使用原邮件编号，移动后回退到 Message-ID，绝不按主题猜测', () => {
  const sameSubject = { id: '3', subject: reminder.subject }
  const moved = { id: 'archive:1:1', internetId: reminder.internetId }
  const original = { ...moved, id: reminder.messageId }
  assert.equal(reminderMessage(reminder, [moved, original]), original)
  assert.equal(reminderMessage(reminder, [sameSubject, moved]), moved)
  assert.equal(reminderMessage(reminder, [sameSubject]), undefined)
})

test('多个窗口并发更新保留各自新增的规则与模板，不复活另一窗口完成的提醒', () => {
  const base = data({ templates: [item], rules: [rule], reminders: [reminder] })
  const mine = structuredClone(base),
    remote = structuredClone(base)
  remote.prefs.reminders = []
  remote.prefs.templates[0].name = '改名'
  remote.prefs.rules.push({ ...rule, id: 'other' })
  mine.prefs.templates.unshift({ ...item, id: 'new' })
  mine.prefs.rules[0].enabled = false
  const merged = mergeData(base, mine, remote).data.prefs
  assert.deepEqual(
    merged.templates.map((t) => t.name),
    [item.name, '改名'],
  )
  assert.deepEqual(
    merged.rules.map((t) => t.enabled),
    [false, true],
  )
  assert.deepEqual(merged.reminders, [])
})

test('托管快照保留全部进阶偏好，拒绝非法撤销时间、重复模板、超限提醒和注入附加字段', () => {
  const save = (prefs) =>
    writeVault({ save: (_id, _version, value) => value }, 'test', { version: 0, data: data(prefs) })
  const prefs = { undoSeconds: 10, templates: [item], reminders: [reminder], rules: [rule] }
  assert.deepEqual(save(prefs), data(prefs))
  for (const invalid of [
    { undoSeconds: 4 },
    { undoSeconds: 31 },
    { templates: [item, item] },
    { templates: [{ ...item, to: 'private@example.test' }] },
    { reminders: [{ ...reminder, at: -1 }] },
    { reminders: Array.from({ length: 201 }, (_, i) => ({ ...reminder, id: String(i) })) },
  ]) {
    assert.throws(() => save(invalid))
  }
})

test('模拟投递说明不增加待处理计数，真实警告与未确认结果仍需核对', () => {
  const sent = { status: 'sent', warning: '模拟投递' }
  assert.equal(needsReview(sent, true), false)
  assert.equal(needsReview(sent), true)
  assert.equal(needsReview({ status: 'sent' }), false)
  assert.equal(needsReview({ status: 'unknown' }, true), true)
  assert.equal(needsReview({ status: 'failed' }, false), true)
})
