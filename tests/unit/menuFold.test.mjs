import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuLens } from '../../src/glass/optics/menuLens.ts'

function folderMenu() {
  const rect = { x: 10, y: 20, top: 20, bottom: 720 }
  const host = {
    scrollTop: 0,
    matches: s => s.includes('.pop-folders'),
    getBoundingClientRect: () => rect,
    querySelector: s => s.includes('aria-pressed') ? host.selected : s.includes('hover') ? host.hover : null,
  }
  const group = {
    flowing: true,
    hasAttribute: name => name === 'data-flowing' && group.flowing,
    querySelector: s => s === '.rail-toggle' ? title : s === '.rail-panel' ? panel : null,
  }
  const panel = {
    height: 320, parentElement: group,
    getBoundingClientRect: () => ({ height: panel.height }),
    hasAttribute: name => name === 'inert' && panel.inert,
  }
  const row = (y, member = true, heading = false) => ({
    ownerDocument: {}, isConnected: true,
    hasAttribute: name => name === 'aria-pressed' && !heading,
    classList: { contains: name => name === 'rail-toggle' && heading },
    closest: s => {
      if (s === '.rail-group' && member) return group
      return member && !heading && (s === '.rail-panel' || s === '.rail-panel[inert]' && panel.inert) ? panel : null
    },
    getBoundingClientRect: () => ({
      x: rect.x + 10, y: rect.y + y() - host.scrollTop, width: heading ? 160 : 200, height: heading ? 38 : 40,
    }),
  })
  const title = row(() => 160, true, true)
  host.hover = title
  const cursor = menuLens(host)
  return { host, panel, group, title, row, cursor, step: (reduced = false, dt = 1 / 60) => cursor.step(rect, dt, reduced) }
}

test('顶部目录折叠时，深处选中行随裁切边缘滑向标题，反向展开沿原路返回', () => {
  const { host, panel, row, group, step } = folderMenu()
  host.selected = row(() => 1158)
  panel.inert = true
  const at = height => {
    panel.height = height
    const { fixed } = step()
    assert.ok(fixed.y + fixed.ry <= 198 + height + 1e-6)
    return fixed.y
  }
  const mid = at(160)
  assert.ok(at(80) < mid)
  panel.inert = false
  assert.equal(at(160), mid)
  panel.inert = true
  group.flowing = false
  assert.equal(at(0), 179)
})

test('长目录首行在可见行程结束时就位，补全屏外内容不跳动，收起后清除悬浮', () => {
  const { host, panel, row, group, step } = folderMenu()
  host.selected = row(() => 198)
  panel.height = 40
  const before = step()
  assert.equal(before.fixed.y, 218)
  group.flowing = false
  panel.height = 1000
  assert.equal(step().fixed.y, before.fixed.y)
  host.hover = host.selected
  step()
  panel.inert = true
  panel.height = 0
  assert.equal(step(), undefined)
})

test('下方选中标签的高光紧跟文件夹高度和滚动位置，不额外迟滞', () => {
  const { host, panel, row, step } = folderMenu()
  const tags = { hasAttribute: () => false }
  const tagPanel = { parentElement: tags, hasAttribute: () => false }
  host.selected = { ...row(() => 241 + panel.height),
    closest: s => s === '.rail-panel' ? tagPanel : s === '.rail-group' ? tags : null }
  for (const height of [320, 236, 120, 78, 0, 260, 320]) {
    panel.height = height
    host.scrollTop = height / 4
    assert.equal(step().fixed.y, 261 + height - host.scrollTop)
  }
})

test('收件箱选中时，折叠标题只显示一个悬浮高光，途中不凭空生成第二滴', () => {
  const { host, panel, row, step } = folderMenu()
  host.selected = row(() => 0, false)
  assert.equal(step(false, 1).fixed, undefined)
  for (const height of [160, 32, 97, 12, 0, 60, 160, 320]) {
    panel.height = height
    const drop = step()
    assert.ok(drop.alpha > 0)
    assert.equal(drop.fixed, undefined)
    assert.equal(drop.reach, 0)
    assert.equal(drop.pull, 0)
  }
  assert.equal(step(true).fixed, undefined)
})

test('只有靠近实际选中行或标题时才显示选中反光，不扫过其他文件夹', () => {
  const { host, panel, row, step } = folderMenu()
  host.selected = row(() => 398)
  const light = height => {
    panel.height = height
    return step(false, 1).fixed.alpha
  }
  assert.ok(light(0) > light(20))
  for (const h of [40, 80, 120, 160, 200]) assert.equal(light(h), 0)
  assert.ok(light(240) > light(220))
})
