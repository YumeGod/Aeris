import assert from 'node:assert/strict'
import { test } from 'node:test'
import { railDisclosure } from '../../src/features/mailbox/railDisclosure.ts'

function storage(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const values = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  return values
}

test('文件夹和标签初次收起，手动展开按账户、分组分别记忆', t => {
  const values = storage(t)
  values.set('aeris-rail:one:tags', 'closed')
  const folders = railDisclosure('one', 'folders')
  assert.equal(folders.read(), false)
  assert.equal(railDisclosure('one', 'tags').read(), false)
  folders.change(true)
  assert.equal(railDisclosure('one', 'folders').read(), true)
  assert.equal(railDisclosure('one', 'tags').read(), false)
  assert.equal(railDisclosure('two', 'folders').read(), false)
  folders.change(false)
  assert.equal(railDisclosure('one', 'folders').read(), false)
})

test('新建后侧栏和菜单同步展示，临时展开不会改掉下次打开的状态', t => {
  storage(t)
  const tags = railDisclosure('one', 'tags')
  const sidebar = [], popup = []
  tags.subscribe(() => sidebar.push(tags.read()))
  const closeMenu = tags.subscribe(() => popup.push(tags.read()))
  tags.reveal()
  tags.reveal()
  assert.equal(railDisclosure('one', 'tags').read(), false)
  closeMenu()
  tags.change(false)
  tags.change(true)
  assert.deepEqual(sidebar, [true, false, true])
  assert.deepEqual(popup, [true])
  assert.equal(railDisclosure('one', 'tags').read(), true)
})

test('本地存储不可用时仍从收起状态开始，允许连续展开收起', t => {
  storage(t)
  Object.defineProperty(globalThis, 'localStorage', { get() { throw new Error('blocked') } })
  const folders = railDisclosure('one', 'folders')
  assert.equal(folders.read(), false)
  folders.change(true)
  assert.equal(folders.read(), true)
  folders.change(false)
  assert.equal(folders.read(), false)
})
