import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  belongs,
  changeQuery,
  matches,
  moveTo,
  newDraft,
  patchMessage,
  rowsFor,
  saveDraft,
  sendDraft,
  start,
  timeLabel,
  withoutTag,
  withoutMessage,
} from '../../src/domain/mail.ts'
import { defaultPreferences } from '../../src/domain/model.ts'

function mailbox(id = 'personal') {
  const email = id + '@example.test'
  const invite = {
    id: 'invite',
    threadId: 'concert',
    folder: 'inbox',
    avatar: 0,
    date: 1700000000000,
    from: '林知夏',
    email: 'xia@example.test',
    to: email,
    subject: '周末音乐会',
    body: '请从南门入场。',
    unread: true,
    starred: true,
    tags: ['music', 'weekend'],
    files: [new File(['A-17'], 'Ticket.txt', { type: 'text/plain' })],
  }
  const other = { ...invite, files: [], starred: false, unread: false, tags: [], body: '' }
  return {
    id,
    name: 'Yume ' + id,
    label: id,
    email,
    prefs: { ...defaultPreferences },
    tags: [
      { id: 'music', name: '音乐', color: '#369' },
      { id: 'weekend', name: '周末', color: '#69c' },
    ],
    messages: [
      invite,
      { ...other, id: 'read', subject: '工作安排', threadId: 'work' },
      { ...other, id: 'archived', folder: 'archive', tags: ['music'] },
      { ...other, id: 'sent', folder: 'sent', email, from: 'Yume', to: invite.email },
      { ...other, id: 'removed', folder: 'trash', previousFolder: 'inbox', starred: true, tags: ['music'] },
    ],
    drafts: [{ id: 'draft', mode: 'new', to: '', subject: '音乐会', body: '尚未发送', files: [], date: 1 }],
  }
}

function ids(box, options = {}) {
  return rowsFor(box, { ...start, ...options }).map((item) => item.id)
}

test('永久删除单封邮件及其附件时保留同主题邮件、独立草稿与标签', () => {
  const box = mailbox()
  const [source] = box.messages
  const other = box.drafts[0]
  const draft = { ...other, id: 'reply', originalId: source.id, mode: 'reply', files: source.files }
  const next = withoutMessage({ ...box, drafts: [other, draft] }, source.id)
  assert.deepEqual(next.messages, box.messages.slice(1))
  assert.equal(next.drafts[0], other)
  assert.equal(next.drafts[1].originalId, undefined)
  assert.equal(next.drafts[1].files, draft.files)
  assert.equal(next.drafts[1].body, draft.body)
  assert.equal(next.tags, box.tags)
})

test('回复沿用会话，收件人为对方，不重复添加回复前缀或带回原附件', () => {
  const box = mailbox()
  const original = box.messages[0]
  const reply = newDraft(box, 'reply', original)
  assert.equal(reply.to, original.email)
  assert.equal(reply.originalId, original.id)
  assert.equal(reply.threadId, original.threadId)
  assert.equal(reply.subject, '回复：周末音乐会')
  assert.deepEqual(reply.files, [])
  assert.equal(reply.body, '')
  for (const subject of ['Re: Invite', 'RE：Invite', reply.subject]) {
    const sent = { ...box.messages.find((m) => m.folder === 'sent'), subject }
    const followUp = newDraft(box, 'reply', sent)
    assert.equal(followUp.to, original.email)
    assert.equal(followUp.subject, subject)
  }
})

test('转发引用原信并附带文件，收件人需重新填写，发送后建立新会话', async () => {
  const box = mailbox()
  const original = box.messages[0]
  const draft = newDraft(box, 'forward', original)
  assert.equal(draft.subject, '转发：周末音乐会')
  assert.equal(draft.to, '')
  for (const field of ['from', 'email', 'subject', 'body']) assert.ok(draft.body.includes(original[field]))
  assert.notEqual(draft.files, original.files)
  assert.equal(draft.files[0].name, 'Ticket.txt')
  assert.equal(await draft.files[0].text(), 'A-17')
  const [sent] = sendDraft(box, { ...draft, to: 'friend@example.test' }).messages
  assert.equal(sent.threadId, sent.id)
  assert.notEqual(sent.threadId, original.threadId)
  assert.equal(await sent.files[0].text(), 'A-17')
})

test('新建草稿从空白开始，再次保存同一草稿时覆盖旧内容并保留其他草稿', () => {
  const box = mailbox()
  const draft = newDraft(box, 'new')
  assert.equal(draft.to + draft.subject + draft.body, '')
  assert.deepEqual(draft.files, [])
  const first = saveDraft(box, { ...draft, body: '第一版' })
  const second = saveDraft(first, { ...draft, body: '新版本' })
  assert.deepEqual(ids(second, { view: 'drafts' }), [draft.id, 'draft'])
  assert.equal(second.drafts[0].body, '新版本')
  assert.equal(first.drafts[0].body, '第一版')
  assert.equal(box.drafts.length, 1)
})

test('模拟发送只移除已发送草稿，回复在原会话和已发送中对应同一条记录', async () => {
  const box = mailbox()
  const original = box.messages[0]
  const reply = {
    ...newDraft(box, 'reply', original),
    to: '  xia@example.test ',
    subject: ' 回复：周末音乐会 ',
    body: '收到！\n周六见。',
    files: [new File(['route'], '路线.txt')],
  }
  const saved = saveDraft(box, reply)
  const result = sendDraft(saved, reply)
  const [sent] = result.messages
  assert.equal(sent.from, box.name)
  assert.equal(sent.email, box.email)
  assert.equal(sent.to, original.email)
  assert.equal(sent.subject, reply.subject.trim())
  assert.equal(sent.body, reply.body)
  assert.equal(await sent.files[0].text(), 'route')
  assert.equal(sent.unread, false)
  assert.equal(sent.starred, false)
  assert.deepEqual(sent.tags, [])
  assert.equal(sent.threadId, original.threadId)
  assert.deepEqual(ids(result, { view: 'sent' }), [sent.id, 'sent'])
  assert.deepEqual(ids(result, { view: 'drafts' }), ['draft'])
  assert.deepEqual(ids(saved, { view: 'drafts' }), [reply.id, 'draft'])
  assert.equal(result.messages.length, box.messages.length + 1)
  assert.equal(result.messages.filter((m) => m.id === sent.id).length, 1)
})

test('多个搜索词跨字段匹配，忽略大小写与多余空白，回收站和草稿需单独搜索', () => {
  const box = mailbox()
  assert.ok(matches(box.messages[0], '   知夏   XIA@  周末  南门  ticket.TXT   personal@ '))
  assert.deepEqual(ids(box, { query: '  音乐会  ' }), ['invite', 'archived', 'sent'])
  assert.deepEqual(ids(box, { query: '音乐会 北门' }), [])
  assert.deepEqual(ids(box, { view: 'trash', query: '音乐会' }), ['removed'])
  assert.deepEqual(ids(box, { view: 'drafts', query: '音乐会 尚未' }), ['draft'])
  assert.deepEqual(ids(box, { query: '   ' }), ['invite', 'read'])
})

test('仅看未读时，刚读过的当前邮件保留至离开选中状态', () => {
  const box = mailbox()
  assert.deepEqual(ids(box, { unread: true }), ['invite'])
  const read = patchMessage(box, 'invite', { unread: false })
  assert.deepEqual(ids(read, { unread: true, selected: 'invite' }), ['invite'])
  assert.deepEqual(ids(read, { unread: true }), [])
  assert.ok(box.messages[0].unread)
})

test('归档后仍可从星标和标签访问，移入回收站后隐藏并能恢复至原目录', () => {
  const box = mailbox()
  const archived = moveTo(box, box.messages[0], 'archive')
  assert.deepEqual(ids(archived), ['read'])
  assert.deepEqual(ids(archived, { view: 'starred' }), ['invite'])
  assert.deepEqual(ids(archived, { view: 'tag:music' }), ['invite', 'archived'])
  const trashed = moveTo(archived, archived.messages[0], 'trash')
  const removed = trashed.messages[0]
  assert.equal(removed.previousFolder, 'archive')
  assert.deepEqual(ids(trashed, { view: 'trash' }), ['invite', 'removed'])
  assert.deepEqual(ids(trashed, { view: 'starred' }), [])
  assert.deepEqual(ids(trashed, { view: 'tag:music' }), ['archived'])
  assert.equal(moveTo(trashed, removed, 'trash').messages[0].previousFolder, 'archive')
  const restored = moveTo(trashed, removed, removed.previousFolder)
  assert.ok(belongs(restored.messages[0], 'archive'))
  assert.equal(restored.messages[0].previousFolder, undefined)
  assert.deepEqual(ids(restored, { view: 'starred' }), ['invite'])
  assert.equal(box.messages[0].folder, 'inbox')
})

test('删除标签清理所有目录的引用，保留其他标签及原有邮件', () => {
  const box = mailbox()
  const next = withoutTag(box, 'music')
  assert.deepEqual(
    next.tags.map((tag) => tag.id),
    ['weekend'],
  )
  assert.ok(next.messages.every((m) => !m.tags.includes('music')))
  assert.deepEqual(ids(next, { view: 'tag:weekend' }), ['invite'])
  assert.equal(next.messages.length, box.messages.length)
  assert.deepEqual(box.messages[0].tags, ['music', 'weekend'])
})

test('账户使用相同邮件、标签和草稿 ID 时，编辑、搜索和模拟发送相互独立', () => {
  const personal = mailbox('personal')
  const work = mailbox('work')
  const saved = saveDraft(personal, { ...personal.drafts[0], to: 'xia@example.test', body: '仅个人可见' })
  const edited = withoutTag(patchMessage(work, 'invite', { starred: false }), 'music')
  const result = sendDraft(saved, saved.drafts[0])
  assert.equal(result.messages[0].email, personal.email)
  assert.deepEqual(ids(result, { query: '仅个人可见' }), [result.messages[0].id])
  assert.deepEqual(ids(edited, { query: '仅个人可见' }), [])
  assert.deepEqual(ids(edited, { view: 'drafts' }), ['draft'])
  assert.equal(edited.drafts[0].body, '尚未发送')
  assert.deepEqual(ids(result, { view: 'starred' }), ['invite'])
  assert.deepEqual(ids(result, { view: 'tag:music' }), ['invite', 'archived'])
  assert.deepEqual(ids(edited, { view: 'starred' }), [])
  assert.deepEqual(ids(edited, { view: 'tag:music' }), [])
})

test('附件筛选跟随目录与关键词范围，清除筛选后恢复普通邮件', () => {
  const box = mailbox()
  const filter = { withFiles: true }
  assert.deepEqual(ids(box, filter), ['invite'])
  assert.deepEqual(ids(box, { ...filter, query: '工作' }), [])
  const archived = moveTo(box, box.messages[0], 'archive')
  assert.deepEqual(ids(archived, filter), [])
  assert.deepEqual(ids(archived, { ...filter, view: 'archive' }), ['invite'])
  assert.deepEqual(ids(archived, { ...filter, query: 'Ticket' }), ['invite'])
  assert.deepEqual(ids(moveTo(box, box.messages[0], 'trash'), { ...filter, query: 'Ticket' }), [])
  assert.deepEqual(ids(box, { ...filter, ...start }), ['invite', 'read'])
})

test('清空跨目录搜索或删掉最后一个关键词后，当前邮件仍在列表里', () => {
  const box = mailbox()
  const archived = box.messages.find((m) => m.id === 'archived')
  const session = { ...start, searching: true, query: '音乐会', selected: archived.id }
  for (const value of ['', '   ']) {
    const cleared = { ...session, ...changeQuery(session, archived, value) }
    assert.equal(cleared.view, 'archive')
    assert.deepEqual(ids(box, cleared), ['archived'])
  }
  assert.equal(changeQuery(session, archived, '会').view, 'inbox')
  assert.equal(changeQuery({ ...session, view: 'tag:music' }, archived, '').view, 'tag:music')
  assert.equal(changeQuery(session, undefined, '').view, 'inbox')
})

test('跨年的邮件列表保留年份并缩短日期，正文显示完整时间', () => {
  const year = new Date().getFullYear() - 2
  const stamp = new Date(year, 11, 21, 9, 30).getTime()
  assert.equal(timeLabel(stamp), year + '/12/21')
  assert.equal(timeLabel(stamp, true), year + '年12月21日 09:30')
})
