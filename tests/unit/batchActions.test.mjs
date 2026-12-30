import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLocalBatch, destinations, runRemoteBatch, selectRow } from '../../src/features/mailbox/batchActions.ts'
import { rowsFor, start } from '../../src/domain/mail.ts'

function mailbox(id = 'me') {
  const email = id + '@example.test'
  const base = { email: 'friend@example.test', subject: '', body: '', to: email, files: [], folder: 'inbox', starred: false, unread: true }
  return {
    id, email, folders: [{ id: 'custom-a', name: '项目' }, { id: 'custom-b', name: '只读', readOnly: true }],
    drafts: [{ id: 'draft', mode: 'new', body: '不要更改' }],
    messages: [
      { ...base, id: 'a' }, { ...base, id: 'b', unread: false },
      { ...base, id: 'c', starred: true, email, bcc: 'private@example.test', folder: 'sent' },
      { ...base, id: 'd', folder: 'custom-a' },
      { ...base, id: 'e', folder: 'trash', previousFolder: 'custom-gone' },
    ],
  }
}

test('Shift 按当前显示顺序扩展选择，新增邮件与消失的锚点不会造成错选', () => {
  const { messages } = mailbox()
  const selection = selectRow({ ids: new Set() }, messages, 'c', false)
  const rows = [{ id: 'new' }, ...messages]
  const extended = selectRow(selection, rows, 'a', true)
  assert.deepEqual(extended.ids, new Set(['a', 'b', 'c']))
  assert.deepEqual(selection.ids, new Set(['c']))
  assert.deepEqual(selectRow(extended, rows, 'b', false).ids, new Set(['a', 'c']))
  assert.deepEqual(selectRow(selection, messages.slice(0, 2), 'a', true).ids, new Set(['c', 'a']))
  assert.equal(selectRow(extended, rows, 'gone', false), extended)
})

test('本地批量操作只更改当前账户筛选结果，保留其他状态、草稿与附件', () => {
  const box = mailbox()
  const other = mailbox('another')
  const rows = rowsFor(box, { ...start, unread: true })
  const ids = new Set(rows.map(m => m.id))
  assert.deepEqual(ids, new Set(['a']))
  const read = applyLocalBatch(box, ids, { flag: 'unread', value: false })
  const marked = applyLocalBatch(read, ids, { flag: 'starred', value: true })
  assert.equal(marked.messages[0].unread, false)
  assert.equal(marked.messages[0].starred, true)
  assert.equal(marked.messages[0].files, box.messages[0].files)
  assert.equal(marked.messages[1], box.messages[1])
  assert.equal(marked.drafts, box.drafts)
  assert.equal(other.messages[0].unread, true)
  assert.equal(box.messages[0].starred, false)
})

test('批量移动保留原文件夹，恢复时逐封判断来源且不泄露密送地址', () => {
  const box = mailbox()
  const ids = new Set(['a', 'c', 'd'])
  const removed = applyLocalBatch(box, ids, { folder: 'trash' })
  assert.equal(removed.messages.length, box.messages.length)
  assert.equal(removed.messages[2].bcc, undefined)
  const restored = applyLocalBatch(removed, new Set([...ids, 'e']), { folder: 'restore' })
  assert.deepEqual(restored.messages.map(m => m.folder), ['inbox', 'inbox', 'sent', 'custom-a', 'inbox'])
  assert.ok(restored.messages.every(m => !m.previousFolder))
  assert.equal(box.messages[2].bcc, 'private@example.test')
})

test('批量目的地排除只读目录、全部已在的目录和不适用的已发送目录', () => {
  const box = mailbox()
  const [a, b, c, d] = box.messages
  assert.deepEqual(destinations(box, [a, b]), ['archive', 'custom-a'])
  assert.deepEqual(destinations(box, [d]), ['inbox', 'archive'])
  assert.deepEqual(destinations(box, [a, c]), ['inbox', 'archive', 'custom-a'])
  assert.deepEqual(destinations(box, [{ ...c, folder: 'archive' }]), ['inbox', 'sent', 'custom-a'])
  assert.throws(() => applyLocalBatch(box, new Set(['a']), { folder: 'custom-b' }), /文件夹/)
})

test('远端逐封执行，只重试失败的邮件，已满足条件的标记不重复请求', async () => {
  const box = mailbox()
  const calls = []
  const progress = []
  const result = await runRemoteBatch(box, box.messages.slice(0, 4), { flag: 'unread', value: false }, {
    async flag(item, key, value, silent) {
      calls.push([item.id, key, value, silent])
      if (item.id === 'c') throw new Error('该邮件已移动')
    },
  }, new AbortController().signal, count => progress.push(count))
  assert.deepEqual(calls, ['a', 'c', 'd'].map(id => [id, 'unread', false, true]))
  assert.deepEqual(progress, [1, 2, 3, 4])
  assert.deepEqual(result.remaining, new Set(['c']))
  assert.equal(result.failures, 1)
})

test('停止时等待正在进行的移动，不发起剩余请求，不会调用永久删除', async () => {
  const box = mailbox()
  const controller = new AbortController()
  const calls = []
  const result = await runRemoteBatch(box, box.messages.slice(0, 3), { folder: 'trash' }, {
    async move(item, folder) {
      calls.push([item.id, folder])
      controller.abort()
      return 'new-uid'
    },
  }, controller.signal, () => {})
  assert.deepEqual(calls, [['a', 'trash']])
  assert.deepEqual(result.remaining, new Set(['b', 'c']))
  assert.equal(result.failures, 0)
})

test('断开连接时停止请求并保留待处理集合，包括失败的当前邮件', async () => {
  const box = mailbox()
  let calls = 0
  const result = await runRemoteBatch(box, box.messages.slice(0, 3), { folder: 'archive' }, {
    async move() {
      if (++calls === 2) throw Object.assign(new Error('连接已断开'), { code: 'DISCONNECTED' })
      return null
    },
  }, new AbortController().signal, () => {})
  assert.equal(calls, 2)
  assert.deepEqual(result.remaining, new Set(['b', 'c']))
  assert.equal(result.failures, 1)
  assert.equal(result.error.code, 'DISCONNECTED')
})
