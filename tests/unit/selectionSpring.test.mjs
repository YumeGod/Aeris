import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectionSpring } from '../../src/glass/optics/selectionSpring.ts'

function reader(hz) {
  const spring = selectionSpring()
  const frame = (y, options) => spring.advance({
    dt: 1 / hz, live: true, opening: false, open: true, attached: true,
    folding: false, rowH: 96, rowOffset: 0, y, ...options,
  })
  assert.equal(frame(30, { opening: true }).bond, 0)
  for (let i = 0; i < hz; i++) frame(30)
  return { frame, invalidate: spring.invalidate }
}

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`)

test('选中相邻邮件时沿用原有拉伸轨迹，断开后静止的行仍保留余波', () => {
  // Reference samples from the original renderer for a 96px row change.
  for (const [hz, split, span] of [[60, 22, 69.7239568104], [120, 44, 69.6248632284]]) {
    const { frame } = reader(hz)
    const frames = Array.from({ length: 2 * hz }, () => frame(126))
    assert.equal(frames.findIndex(f => f.peel >= 1) + 1, split)
    close(frames[split - 1].splitSpan, span)
    assert.ok(frames[split].recovery > 0)
    const resting = frames[hz]
    assert.equal(resting.transform, 'translateY(126px) scale(1,1)')
    assert.ok(resting.moving && resting.echo.strength > 0)
    assert.equal(frames.at(-1).echo.strength, 0)
    assert.equal(frames.at(-1).moving, false)
  }
})

test('水滴折返先沿原方向滑行，双栏折叠时锚点与选中行同步平移', () => {
  const { frame } = reader(60)
  const { frame: reference } = reader(60)
  function together(y) {
    reference(y)
    return frame(y)
  }
  const before = Array.from({ length: 6 }, () => together(126)).at(-1)
  const turn = together(30)
  assert.ok(turn.py > before.py && turn.vy > 0 && turn.vy < before.vy)
  assert.ok(turn.tendon.amount > 0 && turn.pullSide === -turn.direction)
  for (let i = 0; i < 7; i++) together(30)
  const expected = reference(30)
  const folded = frame(90, { folding: true, rowOffset: -60 })
  assert.ok(folded.vy < 0)
  close(folded.py - 60, expected.py)
  close(folded.vy, expected.vy)
  close(folded.tendon.offset, expected.tendon.offset)
  close(folded.splitY - 60, expected.splitY)
})

test('减少动效或重置布局时停止拖尾，下一行直接对齐且不残留余波', () => {
  for (const live of [true, false]) {
    const { frame, invalidate } = reader(60)
    for (let i = 0; i < 50; i++) frame(126)
    assert.ok(frame(126).echo.strength > 0)
    if (live) invalidate()
    const next = frame(222, { live })
    assert.equal(next.transform, 'translateY(222px) scale(1,1)')
    assert.equal(next.echo.strength, 0)
    assert.equal(next.moving, false)
  }
})
