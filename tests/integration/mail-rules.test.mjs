import test from 'node:test'
import assert from 'node:assert/strict'
import { rulesSchema } from '../../server/mail/mail-rules.mjs'
import { applyMailRules, ruleMatches, ruleAvailable, validCursor } from '../../src/services/mailRules.ts'
import { changedFolders } from '../../src/domain/folderChanges.ts'
import { MailError } from '../../src/services/remote.ts'

const custom = 'custom-' + 'c'.repeat(24)
const base = { id: 'a', enabled: true, field: 'from', contains: '林乔', folder: 'archive', cursor: '20:5' }
const row = (uid, other = {}) => ({
  id: 'inbox:20:' + uid,
  email: 'Lin@example.test',
  from: '林乔',
  to: 'studio@example.test',
  cc: 'Guest@example.test',
  folder: 'inbox',
  subject: 'Studio Ａ',
  unread: false,
  tags: ['old'],
  ...other,
})
function fixture(messages, rules = [base], props = {}) {
  const operations = []
  const retired = []
  let box = {
    id: 'abc',
    tags: [{ id: 'work' }, { id: 'old' }, { id: 'new' }],
    folders: [{ id: custom }],
    drafts: [],
    messages,
    prefs: { notifications: 'off', rules, ...props },
  }
  function run({ inboxCursor = '20:9', manual, ids, previous, mutate, input, progress } = {}) {
    return applyMailRules(
      { messages: input ?? box.messages, inboxCursor, previous },
      () => box,
      (value) => {
        box = value
      },
      (...args) => retired.push(args),
      manual,
      ids,
      async (current, id, folder) => {
        assert.equal(current.id, 'abc')
        operations.push([id, folder])
        if (mutate) return mutate(id, folder)
        return { id: folder + ':33:' + operations.length }
      },
      progress,
    )
  }
  return {
    run,
    operations,
    retired,
    get box() {
      return box
    },
    set box(value) {
      box = value
    },
  }
}

test('规则存储限制关键词、动作、数量、ID 和邮件范围', () => {
  const parse = (x) => rulesSchema.safeParse(x).success
  assert.equal(parse([base, { ...base, id: 'c', folder: custom, tag: 'work' }]), true)
  assert.equal(parse([base, base]), false)
  assert.equal(parse(Array.from({ length: 51 }, (_, i) => ({ ...base, id: String(i) }))), false)
  for (const patch of [
    { id: '' },
    { field: 'body' },
    { contains: '  ' },
    { contains: 'a\nb' },
    { contains: 'a'.repeat(121) },
    { tag: '' },
    { folder: undefined },
    { folder: 'trash' },
    { folder: 'custom-any' },
    { purge: true },
    { enabled: 1 },
    { cursor: '0:13' },
    { cursor: '3:' },
  ])
    assert.equal(parse([{ ...base, ...patch }]), false, JSON.stringify(patch))
  assert.equal(validCursor('0:999'), false)
  assert.equal(validCursor('23:3'), true)
})

test('匹配支持名称、邮箱、抄送和主题，忽略大小写和全半角，不扫描搜索结果或其他文件夹', () => {
  const item = row(5)
  assert.equal(ruleMatches(base, item), true)
  for (const [field, contains] of [
    ['from', 'LIN@'],
    ['to', ' STUDIO@'],
    ['to', 'guest@'],
    ['subject', 'studio a'],
  ])
    assert.equal(ruleMatches({ ...base, field, contains }, item), true)
  for (const patch of [{ searchOnly: true }, { folder: 'trash' }, { folder: custom }]) {
    assert.equal(ruleMatches(base, { ...item, ...patch }), false)
  }
  assert.equal(ruleMatches({ ...base, contains: ' ' }, item), false)
  assert.equal(ruleMatches({ ...base, contains: '.*' }, item), false)
})

test('仅处理新邮件，按顺序移动，合并标签，迁移原信和提醒，重复同步不会重跑', async () => {
  const f = fixture(
    [row(4), row(5), row(5), row(6, { from: 'A' }), row(7, { searchOnly: true }), row(9)],
    [
      { ...base, folder: custom, tag: 'work' },
      { ...base, id: 'b', tag: 'new' },
      { ...base, id: 'c', enabled: false },
    ],
    { reminders: [{ messageId: 'inbox:20:5' }] },
  )
  f.box.drafts.push({ originalId: 'inbox:20:5' })
  const result = await f.run()
  assert.deepEqual(f.operations, [['inbox:20:5', custom]])
  assert.deepEqual(f.retired, [['abc', 'inbox:20:5']])
  assert.equal(result.problem, '')
  assert.equal(result.matched, 1)
  assert.deepEqual([...result.moved], ['inbox:20:5'])
  const moved = f.box.messages[1]
  assert.equal(moved.id, custom + ':33:1')
  assert.equal(moved.folder, custom)
  assert.deepEqual(moved.tags, ['old', 'work', 'new'])
  assert.equal(f.box.drafts[0].originalId, moved.id)
  assert.equal(f.box.prefs.reminders[0].messageId, moved.id)
  assert.deepEqual(
    f.box.prefs.rules.map((r) => r.cursor),
    ['20:9', '20:9', '20:5'],
  )
  assert.equal((await f.run()).matched, 0)
  assert.equal((await f.run({ inboxCursor: '20:2' })).matched, 0)
  assert.equal(f.box.prefs.rules[0].cursor, '20:9')
})

test('缺少游标、UIDVALIDITY 变化或用户已手动移回收件箱时不重新归档', async () => {
  const f = fixture([row(5), row(6, { internetId: 'known' }), row(7, { internetId: 'self' })])
  assert.equal((await f.run({ inboxCursor: '' })).matched, 0)
  assert.equal(
    (
      await f.run({
        previous: [
          row(5),
          row(2, { internetId: 'known', folder: 'archive' }),
          row(3, { folder: 'sent', internetId: 'self' }),
        ],
      })
    ).matched,
    1,
  )
  assert.deepEqual(f.operations, [['inbox:20:7', 'archive']])
  assert.equal((await f.run({ inboxCursor: '23:66' })).matched, 0)
  assert.equal(f.box.prefs.rules[0].cursor, '23:66')
})

test('手动执行暂停的规则只作用于确认时的邮件，不消耗新邮件进度，不修改其他收件箱', async () => {
  const f = fixture(
    [row(1), row(2), row(4), row(5, { from: '非匹配' })],
    [{ ...base, enabled: false, folder: undefined, tag: 'new' }],
  )
  assert.equal((await f.run()).matched, 0)
  assert.equal((await f.run({ manual: 'a' })).matched, 0)
  assert.equal((await f.run({ manual: 'a', ids: ['inbox:20:1', 'inbox:20:5'] })).matched, 1)
  assert.deepEqual(
    f.box.messages.map((item) => item.tags),
    [['old', 'new'], ['old'], ['old'], ['old']],
  )
  assert.equal(f.operations.length, 0)
  assert.equal(f.box.prefs.rules[0].cursor, '20:5')
  assert.ok((await f.run({ manual: 'stale', ids: ['inbox:20:1'] })).problem)
})

test('同步前在搜索结果中见过的新邮件仍然可以命中规则', async () => {
  const f = fixture([row(6, { internetId: 'fresh' })])
  const previous = [row(6, { internetId: 'fresh', searchOnly: true })]
  assert.equal((await f.run({ previous })).matched, 1)
})

test('文件夹改名同步迁移规则和提醒，目标失效或只读时整条规则暂停', async () => {
  const renamed = 'custom-' + 'd'.repeat(24)
  const f = fixture([row(5)], [{ ...base, tag: 'new', folder: custom }], {
    reminders: [{ messageId: custom + ':11:22' }],
  })
  f.box = changedFolders(f.box, { folders: [{ id: renamed }] }, { from: custom, to: renamed })
  const rule = f.box.prefs.rules[0]
  assert.equal(rule.folder, renamed)
  assert.equal(f.box.prefs.reminders[0].messageId, renamed + ':11:22')
  assert.equal(ruleAvailable(f.box, rule), true)
  assert.equal(ruleAvailable(f.box, { ...rule, tag: 'gone' }), false)
  f.box.folders[0].readOnly = true
  assert.equal(ruleAvailable(f.box, rule), false)
  f.box = changedFolders(f.box, { folders: [] }, { from: renamed })
  assert.equal((await f.run()).matched, 0)
  assert.ok((await f.run({ manual: 'a', ids: [row(5).id] })).problem)
  assert.deepEqual(f.box.messages[0].tags, ['old'])
})

test('远端移动结果未知时停止操作，不误标或自动重试，断开和跨账户场景不提交错位状态', async () => {
  for (const mutate of [
    async () => {
      throw Error('timeout')
    },
    async () => ({ id: 'archive:0:0' }),
    async () => ({ id: 'junk:2:4' }),
  ]) {
    const f = fixture([row(5), row(6)])
    assert.ok((await f.run({ mutate })).problem)
    assert.deepEqual(f.box.messages, [row(5), row(6)])
    assert.equal((await f.run()).matched, 0)
    assert.equal(f.operations.length, 1)
  }
  const f = fixture([row(5)])
  await assert.rejects(
    f.run({
      mutate: async () => {
        throw new MailError('disconnected', 'DISCONNECTED')
      },
    }),
    { code: 'DISCONNECTED' },
  )
  await f.run({
    mutate: async () => {
      f.box = { ...f.box, id: 'other' }
      return { id: 'archive:1:1' }
    },
  })
  assert.deepEqual(f.box.messages, [row(5)])
  assert.equal(f.box.prefs.rules[0].cursor, '20:5')
})

test('服务器确认已移动但没有提供新 UID 时不猜测标签归属', async () => {
  const f = fixture([row(5)], [{ ...base, tag: 'work' }])
  const result = await f.run({ mutate: async () => ({ id: null }) })
  assert.ok(result.problem)
  assert.equal(result.matched, 1)
  assert.equal(f.box.messages.length, 0)
  assert.deepEqual(f.retired, [['abc', 'inbox:20:5']])
})

test('手动整理可在排队时或移动中停止，完成当前邮件并保留未处理项', async () => {
  const messages = [row(1), row(2), row(3)]
  const f = fixture(messages)
  const manual = { manual: 'a', ids: messages.map((m) => m.id) }
  assert.equal((await f.run({ ...manual, progress: () => false })).matched, 0)
  assert.equal(f.operations.length, 0)
  const events = []
  let stop = false
  const result = await f.run({
    ...manual,
    progress: (count) => {
      events.push(count)
      return !stop
    },
    mutate: async () => {
      stop = true
      return { id: 'archive:2:1' }
    },
  })
  assert.deepEqual(events, [0, 1])
  assert.equal(result.matched, 1)
  assert.deepEqual(
    f.box.messages.map((m) => m.id),
    ['archive:2:1', row(2).id, row(3).id],
  )
  assert.equal(f.box.prefs.rules[0].cursor, base.cursor)
})
