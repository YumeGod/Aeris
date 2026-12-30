import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuLens } from '../../src/glass/optics/menuLens.ts'

function strip(mode) {
  const horizontal = mode === 'horizontal'
  const rect = { x: 32, y: 48, top: 48, bottom: 400 }
  const items = Array.from({ length: 4 }, (_, i) => ({
    isConnected: true, ownerDocument: {},
    getBoundingClientRect: () => ({
      x: rect.x + 10 + (horizontal ? i * 86 : 0),
      y: rect.y + 10 + (horizontal ? 0 : i * 48),
      width: horizontal ? 80 : 240, height: 42,
    }),
  }))
  const host = {
    scrollTop: 0, matches: () => false, getBoundingClientRect: () => rect,
    selected: mode === 'rows' ? null : items[0],
    querySelector: s => s.includes('hover') ? host.hover : s.includes('aria-pressed') ? host.selected : null,
  }
  const lens = menuLens(host, mode)
  const step = (reduced = false, blocked = false) => lens.step(rect, 1 / 60, reduced, blocked)
  return { host, items, step }
}

test('管理侧栏和筛选条沿各自的轴融合，折返时保留速度，减少动态时立即落位', () => {
  for (const mode of ['vertical', 'horizontal']) {
    const { host, items, step } = strip(mode)
    const initial = step()
    const axis = mode === 'horizontal' ? 'x' : 'y'
    assert.equal(initial.across, mode === 'horizontal')
    assert.equal(initial.moving, false)
    host.hover = items[1]
    assert.ok(Array.from({ length: 20 }, () => step()).some(d => d.pull > 0 && d.reach > 0))
    host.selected = items[2]
    const first = step().fixed[axis]
    assert.ok(first > initial.fixed[axis])
    host.selected = items[0]
    assert.ok(step().fixed[axis] > first)
    for (let i = 0; i < 100; i++) step(false, true)
    const idle = step(false, true)
    assert.ok(Math.abs(idle.fixed[axis] - initial.fixed[axis]) < .1)
    assert.equal(idle.alpha, 0)
    assert.equal(idle.moving, false)
    host.selected = items[2]
    assert.equal(step(true).fixed[axis], initial.fixed[axis] + (axis === 'x' ? 172 : 96))
  }
})

test('管理列表在相邻行交接时留下前一滴，移出后无常驻玻璃', () => {
  const { host, items, step } = strip('rows')
  assert.equal(step(), undefined)
  host.hover = items[0]
  for (let i = 0; i < 40; i++) step()
  host.hover = items[1]
  const pair = step()
  assert.ok(pair.fixed.alpha > 0 && pair.alpha > 0 && pair.fixed.y < pair.y)
  host.hover = null
  for (let i = 0; i < 100; i++) step()
  assert.equal(step(), undefined)
})
