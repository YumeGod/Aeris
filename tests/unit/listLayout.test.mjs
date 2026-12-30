import { test } from 'node:test'
import assert from 'node:assert/strict'
import { folderScroll, foldWindow, revealFolder, revealRow, seam, subjectPath, visibleRows } from '../../src/motion/listLayout.ts'
import { restoreListPosition, saveListPosition } from '../../src/motion/transitions.ts'

test('舒适与紧凑模式在手机、平板和桌面都按实际列表高度排整行', () => {
  for (const [height, split, wide, comfortable, compact] of [
    [530, false, true, 7, 9],
    [474, true, true, 5, 7],
    [386, false, false, 4, 5],
    [649, false, false, 6, 9],
  ]) {
    assert.equal(visibleRows(height, false, split, wide), comfortable)
    assert.equal(visibleRows(height, true, split, wide), compact)
  }
})

test('焦点恢复保留可见行的滚动位置，超出视口时仅移动必要距离', () => {
  const list = { clientHeight: 530, scrollTop: 36.5 }
  const row = { offsetTop: 36, offsetHeight: 72 }
  revealRow(list, row)
  assert.equal(list.scrollTop, 36.5)
  revealRow(list, { ...row, offsetTop: 495 })
  assert.equal(list.scrollTop, 36.5)
  revealRow(list, { ...row, offsetTop: 571 })
  assert.equal(list.scrollTop, 113)
  revealRow(list, row)
  assert.equal(list.scrollTop, 36)
})

test('读信和返回时保留同一封邮件的行内滚动比例，邮件消失后恢复原位置', t => {
  globalThis.getComputedStyle = () => ({ rowGap: '4px' })
  t.after(() => { delete globalThis.getComputedStyle })
  const row = (id, top, height) => ({
    dataset: { record: id }, offsetTop: top, getBoundingClientRect: () => ({ height }),
  })
  const first = row('a', 0, 72.25)
  const anchor = row('b', 76, 72.25)
  const list = {
    clientHeight: 300,
    scrollTop: 76 + 76.25 / 2,
    querySelector: selector => {
      if (selector === '[data-record]') return first
      assert.equal(selector, '#result-1')
      return { parentElement: anchor }
    },
  }
  const positions = new Map()
  saveListPosition(positions, 'inbox', list)
  const saved = positions.get('inbox')
  assert.equal(saved.id, 'b')
  assert.equal(saved.fraction, 0.5)
  const reader = { clientHeight: 300, querySelectorAll: () => [row('b', 192, 92.5)] }
  restoreListPosition(reader, saved)
  assert.equal(reader.scrollTop, 192 + 96.5 / 2)
  reader.querySelectorAll = () => []
  restoreListPosition(reader, saved)
  assert.equal(reader.scrollTop, list.scrollTop)
})

test('开信时主题随列表收窄，遇到阅读区前留足整行宽度', () => {
  for (const [dx, start, end] of [
    [168, { x: 544, y: 144, width: 398 }, { x: 209, y: 165, width: 301 }],
    [7, { x: 306, y: 186, width: 330 }, { x: 154, y: 189, width: 174 }],
  ]) {
    const [from, bend, to] = subjectPath(start, end, dx, -8, true)
    assert.equal(from.x + end.x + dx, start.x)
    assert.equal(from.y + end.y - 8, start.y)
    assert.equal(bend.offset, seam)
    assert.ok(bend.x + dx * (1 - seam) + bend.width <= end.width + 0.001)
    assert.ok(bend.width > 90)
    assert.deepEqual(to, { x: 0, y: 0, width: end.width, offset: 1 })
  }
})

test('返回列表时主题先让开发件人，再与摘要一同上移', () => {
  const start = { x: 209, y: 165, width: 301 }
  const end = { x: 544, y: 144, width: 398 }
  const [from, mid, to] = subjectPath(start, end, -168, 8, false)
  assert.ok(Math.abs(mid.x) < Math.abs(from.x) * 0.5)
  assert.ok(mid.y > from.y * 0.5)
  assert.equal(to.width, end.width)
})

test('五行阅读栏返回七行收件箱时，两端新露出的行都有连续起点', () => {
  const total = 16
  const pitch = (506 + 4) / 5
  const top = foldWindow(total, 0, 506, pitch)
  const bottom = foldWindow(total, total * pitch - 510, 506, pitch)
  assert.equal(top.first, 0)
  assert.ok(top.last >= 7)
  assert.equal(bottom.last, total)
  assert.ok(bottom.first <= total - 7)
  assert.deepEqual(foldWindow(0, 0, 506, 0), { first: 0, last: 0 })
  const middle = foldWindow(10000, 54321.5, 506, 91.25)
  assert.ok(middle.last - middle.first <= 19)
})

test('侧栏仅在已滚到底时跟随底部，容纳全部目录或用户向上滚动时不吸附', () => {
  const list = { clientHeight: 388, scrollHeight: 461, scrollTop: 72.5 }
  assert.deepEqual(folderScroll(list), { top: 72.5, end: true })
  assert.equal(folderScroll({ ...list, scrollTop: 49 }).end, false)
  assert.equal(folderScroll({ ...list, scrollTop: 0, scrollHeight: 388 }).end, false)
})

test('长侧栏只滚动到能完整看见目标行的位置，保留两侧的玻璃渐隐', () => {
  const moves = []
  const list = { clientHeight: 280, getBoundingClientRect: () => ({ top: 105, bottom: 385 }),
    scrollBy: delta => moves.push(delta) }
  const row = top => ({ offsetHeight: 32, closest: () => null, getBoundingClientRect: () => ({ top, bottom: top + 32 }) })
  revealFolder(list, row(240), false)
  revealFolder(list, row(341.4), false)
  revealFolder(list, row(690), false)
  revealFolder(list, row(70), false)
  revealFolder(list, { ...row(510), closest: () => ({ inert: true }) }, false)
  revealFolder({ ...list, clientHeight: 0 }, row(510), false)
  assert.deepEqual(moves, [{ top: 349, behavior: 'instant' }, { top: -47, behavior: 'instant' }])
})
