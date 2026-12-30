import { test } from 'node:test'
import assert from 'node:assert/strict'
import { surfaceContact } from '../../src/glass/optics/contact.ts'

const dt = 1 / 60
const row = (y, ry = 32) => ({ x: 400, y, rx: 360, ry, alpha: .72 })
const pair = (fixed, cursor) => ({ ...cursor, fixed, pull: 4, reach: 15 })
const first = row(66), second = row(134)
const rows = pair(first, second)

test('跨行时按实际交点成形，左右镜像路径的拉伸方向相反', () => {
  function cross(sign) {
    const contact = surfaceContact()
    contact.step(undefined, { x: 400 + sign * 180, y: 70 }, dt)
    return contact.step(rows, { x: 400 + sign * 60, y: 130 }, dt).flow
  }
  const left = cross(-1), right = cross(1)
  // The crossing is halfway between the samples, not at either endpoint.
  assert.ok(left.x > 220 && left.x < 340)
  assert.ok(Math.abs(left.x + right.x - 800) < .01)
  assert.ok(left.shear > 0 && right.shear < 0)
  assert.ok(left.lift > 0 && right.lift > 0)
  assert.ok(left.right.bias > left.left.bias)
  assert.ok(Math.abs(left.right.bias - right.left.bias) < 1e-6)
  assert.ok(Math.abs(left.left.bias - right.right.bias) < 1e-6)
})

test('竖直越过接缝或只用键盘时不偏向任意一侧', () => {
  for (const x of [null, 260, 400, 620]) {
    const contact = surfaceContact()
    contact.step(undefined, x && { x, y: 64 }, dt)
    for (let i = 0; i < 25; i++) {
      const { flow } = contact.step(rows, x && { x, y: 132 }, dt)
      assert.equal(flow.left.bias, 0)
      assert.equal(flow.right.bias, 0)
    }
  }
})

test('已经黏住时横向移动也会带动近侧，折返后先后顺序交换，停稳后恢复', () => {
  const contact = surfaceContact()
  const move = x => contact.step(rows, { x, y: 101 }, dt)
  for (let i = 0; i < 50; i++) move(250)
  const right = Array.from({length: 7}, (_, i) => move(270 + i * 20)).at(-1).flow
  assert.ok(right.right.bias > right.left.bias + .06)
  const turn = move(370).flow
  assert.ok(turn.lead > 0)
  const left = Array.from({length: 10}, (_, i) => move(350 - i * 20)).at(-1).flow
  assert.ok(left.lead < 0 && left.left.bias > left.right.bias)
  for (let i = 0; i < 90; i++) move(170)
  const still = move(170)
  assert.ok(Math.abs(still.flow.left.bias) + Math.abs(still.flow.right.bias) < .001)
  assert.equal(still.moving, false)
})

test('同一路径快扫比慢移拉伸更强，折返先保留惯性再反向', () => {
  function sweep(count) {
    const contact = surfaceContact()
    const at = i => contact.step(rows, { x: 180 + 120 * i / count, y: 70 + 60 * i / count }, dt).flow
    for (let i = 0; i < count; i++) at(i)
    const down = at(count)
    const turn = at(count - 1)
    for (let i = count - 2; i > 0; i--) at(i)
    return { down, turn, up: at(0) }
  }
  const { down, turn, up } = sweep(8)
  const slow = sweep(40).down
  assert.ok(down.speed > slow.speed && down.lift > slow.lift && slow.lift > 0)
  assert.ok(turn.x > down.x && turn.shear > 0)
  assert.ok(up.shear < 0 && up.lift < 0)
})

test('急转时接点和倾斜方向一起滑行，再跟随指针回转，帧率不影响方向', () => {
  for (const hz of [30, 60, 120]) {
    for (const sign of [-1, 0, 1]) {
      const tracker = surfaceContact()
      const cross = t => tracker.step(rows, { x: 400 + sign * 110 * t, y: 65 + 70 * t }, 1 / hz).flow
      for (let i = 0; i < hz / 10; i++) cross(i * 10 / hz)
      const start = cross(1)
      // Coalesced events can put the cursor back across the seam in one frame.
      const samples = Array.from({ length: hz / 6 }, () => cross(0))
      const coast = samples[hz / 30 - 1], caught = samples[hz / 10 - 1]
      assert.ok(coast.lift > 0 && caught.lift < 0)
      if (!sign) {
        assert.ok(samples.every(s => s.x === 400 && !s.lead && !s.shear))
        continue
      }
      const drift = sign * (coast.x - start.x)
      assert.ok(drift > 5 && drift < 23 && sign * (caught.x - coast.x) < 0)
      assert.ok(sign * coast.shear > 0 && sign * coast.lead > 0)
      assert.ok(sign * caught.shear < 0 && sign * caught.lead < 0)
    }
  }
})

test('正文加长及主题与正文交换焦点时，接点只取决于相向的两条边', () => {
  const longBody = row(502, 400) // Same upper edge as the short second row.
  const short = surfaceContact(), long = surfaceContact()
  for (let i = 0; i <= 12; i++) {
    const pointer = { x: 190 + i * 9, y: 70 + i * 5 }
    const fields = i < 6 ? pair(first, longBody) : pair(longBody, first)
    assert.deepEqual(long.step(fields, pointer, dt).flow, short.step(rows, pointer, dt).flow)
  }
})

test('指针离开后在原侧停稳，移除或重置后不带入上个接点', () => {
  const contact = surfaceContact()
  contact.step(rows, { x: 140, y: 74 }, dt)
  assert.ok(contact.step(rows, { x: 180, y: 118 }, dt).moving)
  for (let i = 0; i < 120; i++) contact.step(rows, null, dt)
  const settled = contact.step(rows, null, dt)
  assert.ok(settled.flow.x < 300 && settled.flow.speed < .01)
  assert.equal(settled.moving, false)
  assert.equal(contact.step(undefined, null, dt), undefined)
  assert.equal(contact.step(rows, null, dt).flow.x, first.x)
  contact.step(rows, { x: 560, y: 98 }, dt)
  contact.reset()
  assert.equal(contact.step(rows, null, dt).flow.x, first.x)
})

test('在长正文底部移动鼠标不会拖动顶部接缝', () => {
  const contact = surfaceContact(), fields = pair(first, row(502, 400))
  const start = contact.step(fields, { x: 190, y: 110 }, dt).flow
  for (let i = 0; i < 30; i++) {
    const { flow } = contact.step(fields, { x: 200 + 11 * i, y: 400 }, dt)
    assert.equal(flow.x, start.x)
    assert.equal(flow.speed, 0)
  }
})

test('贴近接缝时延长黏连，掠过和离开时恢复，静止时也会完全释放', () => {
  const contact = surfaceContact()
  contact.step(rows, { x: 160, y: 67 }, dt)
  contact.step(rows, { x: 230, y: 100 }, dt)
  const fast = contact.releaseRate
  for (let i = 0; i < 50; i++) contact.step(rows, { x: 230, y: 100 }, dt)
  assert.ok(contact.releaseRate > .6 && contact.releaseRate < .75)
  assert.ok(fast > contact.releaseRate + .2)
  contact.step(rows, { x: 230, y: 140 }, dt)
  assert.ok(contact.releaseRate > .98)
  contact.step(rows, null, dt)
  assert.equal(contact.releaseRate, 1)
  contact.step(rows, { x: 230, y: 100 }, dt)
  contact.reset()
  assert.equal(contact.releaseRate, 1)
})

test('连续掠过三行，旧接点留在原处直到尾光消散', () => {
  const contact = surfaceContact()
  contact.step(undefined, { x: 310, y: 74 }, dt)
  const old = contact.step(rows, { x: 175, y: 98 }, dt).flow
  const next = pair(second, row(202))
  const trailing = { ...next, receding: { ...first, pull: 3, reach: 12 } }
  for (let i = 0; i < 6; i++) {
    const { flow, trail } = contact.step(trailing, { x: 310 + i * 22, y: 178 }, dt)
    assert.equal(trail.x, old.x)
    assert.equal(trail.lead, old.lead)
    assert.ok(trail.lead < 0 && flow.lead > 0)
    assert.ok(Number.isFinite(trail.right.bias))
    assert.ok(flow.x > trail.x)
  }
  assert.equal(contact.step(next, { x: 500, y: 180 }, dt).trail, undefined)
})
