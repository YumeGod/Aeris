import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailParts, utilityStrip } from '../../src/glass/surfaces/mailbox.ts'
import { advanceBridge, advanceChoice, advanceLens, hoverLens, lensTarget, railBridge, railChoiceBox } from '../../src/glass/optics/hover.ts'
import {
  addressAt,
  addressBook,
  recipientError,
  suggestions,
  beginEntry,
  changeEntry,
  entryValue,
} from '../../src/domain/recipients.ts'

test('侧栏镜片沿移动方向拉伸，在不同帧率下抵达同一位置', () => {
  const origin = { x: 37, y: 85, radius: 22, strength: 0.8, horizontal: false }
  const start = advanceLens(undefined, origin, 1)
  const down = { ...origin, y: 191 }
  const moving = advanceLens(start, down, 1 / 60)
  assert.ok(moving.y > start.y && moving.y < down.y)
  assert.ok(moving.rx < moving.ry)
  const across = advanceLens(start, { ...origin, x: 110, horizontal: true }, 1 / 60)
  assert.ok(across.rx > across.ry)
  for (const hz of [30, 60, 120]) {
    let lens = start
    for (let i = 0; i < hz / 2; i++) lens = advanceLens(lens, down, 1 / hz)
    assert.ok(Math.abs(lens.y - down.y) < 0.01)
    assert.ok(Math.abs(lens.ry - lens.rx) < 0.01)
    assert.ok(Math.abs(lens.alpha - 0.8) < 0.001)
  }
})

test('离开侧栏时镜片柔和收缩、淡出，不遗留光圈', () => {
  let lens = advanceLens(undefined, { x: 30, y: 80, radius: 19, strength: 0.8, horizontal: false }, 0.5)
  for (let i = 0; i < 30 && lens; i++) {
    const next = advanceLens(lens, null, 1 / 60)
    if (next) {
      assert.ok(next.alpha < lens.alpha && next.rx < lens.rx)
      assert.equal(next.y, 80)
    }
    lens = next
  }
  assert.equal(lens, undefined)
})

test('宽导航按真实按钮取样，跨小缝连续，空白、组间和不可见区域没有镜片', () => {
  const row = { x: 24, y: 100, width: 190, height: 44, strength: 0.79 }
  const rows = [row, { ...row, y: 150 }, { ...row, y: 250 }, { ...row, width: 0, y: 212 }]
  const at = (x, y) => lensTarget({ x, y }, rows, false)
  const target = at(119, 122)
  assert.deepEqual([target.rx, target.ry, target.radius], [95, 22, 16])
  assert.equal(lensTarget({ x: 119, y: 118 }, [{ ...row, height: 36, radius: 13 }], false).radius, 13)
  assert.equal(at(119, 147).y, 147)
  assert.ok(at(119, 145).y < at(119, 148).y)
  for (const point of [
    [119, 225],
    [119, 350],
    [15, 122],
    [23, 147],
    [24, 212],
  ])
    assert.equal(at(...point), null)
  const horizontal = [row, { ...row, x: 220 }]
  assert.equal(lensTarget({ x: 217, y: 122 }, horizontal, true).x, 217)
  assert.equal(lensTarget({ x: 217, y: 96 }, horizontal, true), null)
})

test('选中镜片实时跟随原位折叠，换项才滑动，减少动态效果时直接就位', () => {
  const box = { x: 24, y: 100, width: 190, height: 44 }
  const button = { getBoundingClientRect: () => box }
  let lens = advanceChoice(undefined, button, false, 1 / 60, true)
  assert.deepEqual([lens.x, lens.y, lens.rx, lens.ry, lens.radius], [119, 122, 95, 22, 16])
  Object.assign(box, { x: 12, y: 120, width: 42, height: 42 })
  lens = advanceChoice(lens, button, false, 1 / 60, true)
  assert.deepEqual([lens.x, lens.y, lens.rx, lens.ry, lens.radius], [33, 141, 21, 21, 21])
  const next = { getBoundingClientRect: () => ({ ...box, y: 222 }) }
  lens = advanceChoice(lens, next, false, 1 / 60, true)
  assert.ok(lens.y > 141 && lens.y < 243 && lens.ry > lens.rx)
  lens = advanceChoice(lens, next, false, 1 / 60, false)
  assert.equal(lens.y, 243)
  assert.equal(lens.ry, lens.rx)
  box.width = 0
  assert.equal(advanceChoice(lens, button, false, 1 / 60, true), undefined)
})

test('折叠分组时选中镜片沿原路汇入标题，反向时不越过下一分组', () => {
  const head = { x: 24, y: 120, width: 154, height: 32 }
  const row = { x: 24, y: 760, width: 192, height: 32 }
  const button = {}
  let lens
  for (const t of [1, .82, .24, .31, .52, .08, 0, .36, .87, 1]) {
    const box = railChoiceBox(head, row, t)
    lens = advanceChoice(lens, button, false, 1 / 60, true, box)
    assert.equal(lens.offset, 0)
    assert.ok(lens.y + lens.ry <= 152 + 640 * t + .001)
    assert.ok(lens.rx >= head.width / 2 && lens.rx <= row.width / 2)
  }
  assert.deepEqual(railChoiceBox(head, row, 0), { ...head, radius: 14 })
  assert.deepEqual(railChoiceBox(head, row, 1), { ...row, radius: 13 })
})

test('分组标题和首行靠左融合，独立的管理按钮不牵动选中行', () => {
  const head = advanceLens(undefined, { x: 101, y: 90, rx: 77, ry: 16, radius: 14, strength: .79, horizontal: false }, 1)
  const row = { x: 120, y: 128, rx: 96, ry: 16, radius: 13 }
  const manages = { ...head, x: 200, rx: 16 }
  const next = railBridge(undefined, row, head, 1 / 30)
  assert.ok(next.reach > 10)
  assert.equal(railBridge(undefined, row, manages, 1 / 30).reach, 0)
  assert.equal(railBridge(next, row, undefined, 1 / 30), undefined)
})

test('镜片转向时保留惯性，接触选中态后脱离较慢', () => {
  const rest = { x: 50, y: 60, radius: 21, horizontal: false, strength: 0.8 }
  const start = advanceLens(undefined, rest, 1)
  const below = { ...rest, y: 120 }
  const moving = advanceLens(start, below, 1 / 60)
  assert.ok(advanceLens(moving, rest, 1 / 120).y > moving.y)
  assert.ok(advanceLens(start, below, 1 / 60, 1).y < moving.y)
})

test('液桥沿排列方向相接，分离后两端逐步回缩，完全重合时不膨胀', () => {
  for (const horizontal of [false, true]) {
    const axis = horizontal ? 'x' : 'y'
    const lens = advanceLens(undefined, { x: 100, y: 100, radius: 22, horizontal, strength: 0.8 }, 1)
    const same = advanceBridge(undefined, lens, lens, 1)
    assert.equal(same.reach, 0)
    assert.equal(same.pull, 0)
    const near = { ...lens, [axis]: 151 }
    const joined = advanceBridge(same, lens, near, 1 / 60)
    // At the midpoint smooth union lowers the distance by reach / 4.
    assert.ok(2 * joined.pull + joined.reach / 2 > 7)
    const apart = { ...lens, [axis]: 202 }
    let split = advanceBridge(joined, lens, apart, 1 / 60)
    assert.equal(split.reach, 0)
    assert.ok(split.pull > 0 && split.pull < joined.pull)
    for (let i = 0; i < 30; i++) split = advanceBridge(split, lens, apart, 1 / 60)
    assert.ok(split.pull < 0.001)
    assert.equal(advanceBridge(split, lens, undefined, 1 / 60), undefined)
  }
})

test('并排工具按横向运动，非 GPU 保留圆角，触屏与离开后清除回退样式', () => {
  const props = new Map()
  const utilities = { getBoundingClientRect: () => ({ width: 190, height: 44 }) }
  const dock = {
    isConnected: true,
    dataset: {},
    contains: () => true,
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ left: 12, right: 232, top: 0, bottom: 800, width: 220, height: 800 }),
    style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) },
    removeAttribute: () => {},
  }
  const button = {
    closest: (selector) =>
      ({ [mailParts.rail.selector]: dock, [utilityStrip]: utilities, '.ico:not(:disabled)': button })[selector] ?? null,
    getBoundingClientRect: () => ({ x: 24, y: 660, width: 90, height: 44 }),
    matches: () => false,
  }
  const hover = hoverLens({
    dataset: {},
    querySelector: () => null,
    ownerDocument: { elementFromPoint: () => button },
  })
  const event = { target: button, clientX: 69, clientY: 682, pointerType: 'mouse' }
  hover.track(event)
  const lens = hover.step(1, false)
  assert.equal(lens.horizontal, true)
  assert.equal(lens.rx, 45)
  assert.equal(lens.radius, 16)
  assert.match(props.get('--lens-radius'), /% \/ .*%/)
  hover.track({ ...event, pointerType: 'touch' })
  assert.equal(hover.step(1, false), undefined)
  assert.equal(props.size, 0)
})

test('联系人建议排除本人、重复和回收站地址，优先显示最近联系人及其姓名', () => {
  const owner = 'me@example.test'
  const book = addressBook(
    [
      { date: 1, email: 'lin@example.test', from: '林知夏', to: owner, avatar: 2 },
      { date: 2, email: 'chen@example.test', from: '陈屿', to: owner, avatar: 3 },
      { date: 3, email: owner, to: 'LIN@example.test；me@EXAMPLE.TEST', folder: 'sent' },
      { date: 4, email: 'deleted@example.test', to: owner, folder: 'trash' },
    ],
    owner,
  )
  assert.deepEqual(
    book.map((c) => c.name),
    ['林知夏', '陈屿'],
  )
  assert.deepEqual(suggestions(book, addressAt('夏', 1)), [book[0]])
  assert.deepEqual(suggestions(book, addressAt('Lin@EXAMPLE.test，', 17)), [book[1]])
  assert.deepEqual(suggestions(book, addressAt('chen@example.test', 5)), [])
})

test('多个收件人中间出现错误时，只选中并替换错误的那一段', () => {
  const to = 'a@example.test， 陈； b@example.test'
  const { start, end } = recipientError(to)
  assert.equal(to.slice(start, end), '陈')
  const token = addressAt(to, end)
  assert.equal(token.query, '陈')
  assert.equal(recipientError(token.prefix + 'chen@example.test' + token.suffix), undefined)
  assert.equal(token.prefix, 'a@example.test，')
  assert.equal(token.suffix, '； b@example.test')
})

test('连续输入多个收件人后可以修改中间地址，保持顺序并忽略重复项', () => {
  const entry = changeEntry(beginEntry(''), 'a@a.test，b@b.test； A@a.test; c@c.test', true)
  assert.equal(entryValue(entry), 'a@a.test, b@b.test, c@c.test')
  const editing = beginEntry(entryValue(entry), 1)
  assert.equal(editing.text, 'b@b.test')
  assert.equal(entryValue(changeEntry(editing, 'd@d.test', true)), 'a@a.test, d@d.test, c@c.test')
  assert.equal(entryValue(changeEntry(editing, 'a@a.test', true)), 'a@a.test, c@c.test')
})

test('镜片在宽导航和圆形图标间过渡，尺寸不会在下一帧突然改变', () => {
  const row = { x: 134, y: 600, rx: 100, ry: 20, radius: 15, horizontal: false, strength: 0.79 }
  const icon = { ...row, x: 60, y: 555, rx: 20, radius: 20, horizontal: true }
  const start = advanceLens(undefined, row, 1)
  let moving = advanceLens(start, icon, 1 / 60)
  assert.ok(moving.rx > icon.rx && moving.rx < start.rx)
  for (let frame = 0; frame < 40; frame++) moving = advanceLens(moving, icon, 1 / 60)
  assert.ok(Math.abs(moving.rx - 20) < 0.01)
})
