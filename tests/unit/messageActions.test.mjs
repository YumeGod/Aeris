import { test } from 'node:test'
import assert from 'node:assert/strict'
import { messageActions } from '../../src/app/messageActions.ts'
import { start } from '../../src/domain/mail.ts'

const mail = { id: 'inbox/4', folder: 'inbox', loaded: false, unread: true }
const archived = { ...mail, id: 'archive/7', folder: 'archive' }

function actions(message, session, web, extra = {}) {
  const changes = [], notices = [], moving = []
  const returnIndex = { current: undefined }
  const commands = messageActions({
    box: { messages: [message] },
    session: { ...start, ...session },
    message: session.selected === message.id ? message : undefined,
    model: { rows: [message], directory: new Map() },
    offline: false,
    busy: false,
    returnIndex,
    web,
    closeMenu() {},
    setMoving: value => moving.push(value),
    navigate: patch => changes.push(patch),
    setNotice: notice => notices.push(notice),
    ...extra,
  })
  return { commands, changes, notices, moving, returnIndex }
}

test('归档再撤销使用服务器返回的新标识，回到原邮件并按需载入正文', async () => {
  const calls = []
  const web = {
    move: async (item, to) => {
      calls.push([item.id, to])
      return to === 'archive' ? archived.id : 'inbox/9'
    },
    read: item => calls.push(['read', item.id]),
  }
  const before = actions(mail, { selected: mail.id }, web)
  await before.commands.moveRow(mail, 'archive')
  assert.deepEqual(before.moving, [true, false])
  assert.equal(before.returnIndex.current, 0)
  assert.deepEqual(before.changes, [{ selected: undefined, writing: undefined }])

  const after = actions(archived, {}, web)
  await after.commands.undo(before.notices[0].undo)
  assert.deepEqual(calls, [[mail.id, 'archive'], [archived.id, 'inbox'], ['read', 'inbox/9']])
  assert.deepEqual(after.changes, [{ selected: 'inbox/9' }])
})

test('撤销移动时保留正在编辑的回复，只更新原邮件标识', async () => {
  const writing = { mode: 'reply', id: 'draft', originalId: archived.id, body: '段落一\n段落二' }
  const state = actions(archived, { writing }, { move: async () => 'inbox/11' })
  await state.commands.undo({ id: archived.id, folder: 'inbox', reopen: true })
  assert.deepEqual(state.changes, [{ writing: { ...writing, originalId: 'inbox/11' } }])
  assert.equal(writing.originalId, archived.id)
})

test('移动失败解除忙碌状态，保留选中邮件且没有可撤销的操作', async () => {
  const error = new Error('offline')
  const errors = []
  const state = actions(mail, { selected: mail.id }, {
    move: async () => { throw error },
    report: problem => errors.push(problem),
  })
  await state.commands.moveRow(mail, 'trash')
  assert.deepEqual(errors, [error])
  assert.deepEqual(state.moving, [true, false])
  assert.deepEqual(state.notices, [])
  assert.deepEqual(state.changes, [])
  assert.equal(state.returnIndex.current, undefined)
})

test('打开邮件按需读取或标为已读，离线时仅显示缓存', () => {
  const calls = []
  const web = {
    read: item => calls.push(['read', item.id]),
    flag: (item, key, value) => calls.push([item.id, key, value]),
  }
  const { commands } = actions(mail, {}, web)
  commands.readMessage(mail)
  commands.readMessage({ ...mail, loaded: true })
  commands.readMessage({ ...mail, loaded: true, unread: false })
  const offline = actions(mail, {}, web, { offline: true })
  offline.commands.readMessage(mail)
  offline.commands.readMessage({ ...mail, loaded: true })
  assert.deepEqual(calls, [['read', mail.id], [mail.id, 'unread', false]])
})
