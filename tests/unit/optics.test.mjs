import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandSelector, mailParts, selectionSelector } from '../../src/glass/surfaces/mailbox.ts'
import { edgeField } from '../../src/glass/optics/edgeField.ts'
import { focusAmount, lightStep } from '../../src/glass/optics/controlOptics.ts'
import { bindDrops, menuLens } from '../../src/glass/optics/menuLens.ts'
import { bindFloat } from '../../src/glass/renderer/glassUniform.ts'
import { actionFlow } from '../../src/glass/optics/actionFlow.ts'
import { surfaceContact } from '../../src/glass/optics/contact.ts'
import { advanceLight } from '../../src/glass/optics/hover.ts'
import { advanceTilt, entryTilt, glassWave, waveDuration } from '../../src/glass/optics/glassWave.ts'

test('玻璃只提交变化的参数，微光尾帧、跨层交替和重新链接都不丢失', () => {
  const calls = []
  const gl = {
    getUniformLocation: (program, key) => key === 'unused' ? null : program + '/' + key,
    uniform1f: (...args) => calls.push(args),
    uniform2f: (...args) => calls.push(args),
    uniform4f: (...args) => calls.push(args),
  }
  const gain = bindFloat(gl, 'mail', 'gain')
  gain(0)
  gain(0)
  gain(.000001)
  bindFloat(gl, 'restored', 'gain')(.000001)
  bindFloat(gl, 'mail', 'unused')(0)
  assert.deepEqual(calls, [['mail/gain', 0], ['mail/gain', .000001], ['restored/gain', .000001]])

  const paint = bindDrops(gl, 'mail', 'rail')
  const drop = { x: 20, y: 30, rx: 18, ry: 18, radius: 18, across: true, reach: 1,
    pull: 0, alpha: 1, strip: true, top: 2, bottom: 60 }
  paint(drop)
  calls.length = 0
  paint(drop)
  assert.equal(calls.length, 0)
  paint({ ...drop, x: 900, bottom: 62 })
  paint(drop)
  paint(undefined)
  paint(undefined)
  paint(drop)
  assert.deepEqual(calls, [
    ['mail/raildropCursor', 900, 30, 18, 18], ['mail/raildropClip', 2, 62],
    ['mail/raildropCursor', 20, 30, 18, 18], ['mail/raildropClip', 2, 60],
    ['mail/raildropLight', 0, 0, 0, 0], ['mail/raildropLight', 0, 1, 0, .86],
  ])
})

function menuFixture() {
  const rect = { x: 85, y: 140, top: 140, bottom: 302 }
  const list = {
    scrollTop: 0,
    matches: () => false,
    getBoundingClientRect: () => rect,
    querySelector: name => name.includes('hover') ? list.hover : list.focus,
  }
  const row = i => ({
    ownerDocument: {},
    getBoundingClientRect: () => ({
      x: rect.x + 10, y: rect.y + 8 + i * 48 - list.scrollTop, width: 186, height: 44,
    }),
  })
  return { list, row, rect, cursor: menuLens(list) }
}

test('邮箱工具区与后台共享水滴拖尾，打开语言菜单后保留原按钮折射', () => {
  for (const mode of ['wide', 'reading', 'phone']) {
    const across = mode !== 'reading'
    const { list, rect } = menuFixture()
    Object.assign(rect, { width: mode === 'phone' ? 375 : 64, height: 162 })
    const host = {
      matches: () => false,
      closest: () => list,
      getBoundingClientRect: () => mode === 'phone' ? { width: 0, height: 0 }
        : { width: across ? 185 : 38, height: across ? 38 : 185 },
      querySelector: s => s.includes('aria-expanded') ? host.open : s.includes('hover') ? host.hover : null,
    }
    const icon = i => ({
      ownerDocument: {}, isConnected: true,
      getBoundingClientRect: () => ({
        x: rect.x + 6 + (across ? 47 * i : 0), y: rect.y + 8 + (across ? 0 : 47 * i),
        width: 38, height: 38,
      }),
    })
    const lens = menuLens(host, 'utilities')
    const language = icon(0)
    host.hover = language
    const first = lens.step(rect, 1, false)
    assert.equal(first.across, across)
    host.hover = icon(1)
    const moving = lens.step(rect, 1 / 60, false)
    assert.equal(moving.fixed.x, first.x)
    assert.equal(moving.fixed.y, first.y)
    host.open = language
    host.hover = null
    const held = lens.step(rect, 1, false)
    assert.ok(Math.hypot(held.x - first.x, held.y - first.y) < .01)
    assert.ok(held.alpha > 0 && !held.fixed)
    assert.equal(lens.step(rect, 1 / 60, true).moving, false)
    host.open = null
    assert.equal(lens.step(rect, 1 / 60, true), undefined)
  }
})

function mailFixture(height = 82, space = 6) {
  const { list, rect } = menuFixture()
  list.matches = selector => selector === mailParts.list.selector
  list.querySelector = selector => selector.includes('.focus') ? list.open : null
  const rows = Array.from({ length: 8 }, (_, i) => ({
    ownerDocument: {}, isConnected: true,
    getBoundingClientRect: () => ({
      x: rect.x + 8, y: rect.y + 4 + i * (height + space) - list.scrollTop, width: 840, height,
    }),
  }))
  const cursor = menuLens(list)
  const frame = (i, dt = 1 / 60, reduced = false, rate = 1) => cursor.step(rect, dt, reduced, false, rows[i], rate)
  return { list, rows, frame }
}

test('列表折返时，隐藏的选中行不参与碰撞，重现后立即接住相邻水滴', () => {
  const { list, rows, frame } = mailFixture()
  list.open = { ...rows[0], hidden: true }
  assert.equal(frame(1, 1).fixed, undefined)
  list.open.hidden = false
  const active = frame(1)
  assert.ok(active.fixed && active.fixed.y < active.y)
  list.open.hidden = true
  assert.equal(frame(1).fixed, undefined)
})

test('经过行间空隙后两滴各自成形，快速折返接住原来的一滴', () => {
  const { frame } = mailFixture()
  const start = frame(0, 1)
  assert.ok(Math.abs(frame(null).alpha - start.alpha) < .001)
  const glide = frame(1)
  assert.equal(glide.fixed.y, start.y)
  assert.ok(glide.y - glide.ry > start.y + start.ry && glide.rx >= start.rx - 3)
  const returning = frame(0, 1 / 120)
  assert.ok(Math.abs(returning.y - start.y) < 2 && returning.fixed.y === glide.y)
  assert.ok(Math.abs(returning.alpha - glide.fixed.alpha) < .02)
  assert.equal(frame(2).fixed, undefined)
})

test('邮件快要分开时折返，旧边缘略微滑出再回拢，中途不闪断', () => {
  for (const i of [0, 1]) {
    const { frame } = mailFixture(68, 4)
    frame(i, 1)
    const before = Array.from({ length: 27 }, () => frame(1 - i)).at(-1)
    const back = Array.from({ length: 12 }, () => frame(i))
    const gap = d => Math.abs(d.y - d.fixed.y) - d.fixed.ry - d.ry
    const depth = d => d.pull + .365 * d.reach - .5 * gap(d)
    assert.ok(depth(before) > 0 && depth(before) < 1)
    assert.ok(back.every(d => depth(d) > 0))
    assert.ok(gap(back[0]) > gap(before) && gap(back[0]) < gap(before) + 1)
    assert.ok(back[0].alpha < before.fixed.alpha && back[5].alpha > before.fixed.alpha)
    assert.ok(gap(back[5]) < gap(before) && depth(back.at(-1)) > 5)
    assert.equal(frame(i, 1).fixed, undefined)
  }
})

test('回拢期间连续换向，已经接住的水滴不会停在半途或反复断开', () => {
  for (const hz of [30, 60, 120]) {
    const { frame } = mailFixture(68, 4)
    frame(0, 1)
    const tick = i => frame(i, 1 / hz)
    for (let i = 0; i < Math.floor(.45 * hz); i++) tick(1)
    const interval = Math.round(.05 * hz)
    const turns = Array.from({ length: 6 * interval }, (_, i) => tick(Math.floor(i / interval) % 2))
    const gap = d => Math.abs(d.y - d.fixed.y) - d.fixed.ry - d.ry
    assert.ok(turns.every(d => d.pull + .365 * d.reach > .5 * gap(d)))
    assert.ok(gap(turns.at(-1)) < 6)
    assert.equal(Array.from({ length: hz }, () => tick(1)).at(-1).moving, false)
  }
})

test('宽邮件行保持两端清晰，先黏连再拉长，断开时两端仍有余光', () => {
  for (const [height, space] of [[48, 4], [68, 4], [82, 6], [100, 4]]) {
    for (const hz of [30, 60, 120]) {
      const { frame } = mailFixture(height, space)
      const start = frame(0, 1)
      const frames = Array.from({ length: hz }, () => frame(1, 1 / hz))
      const at = time => frames[Math.round(time * hz) - 1]
      const gap = r => r.y - r.ry - r.fixed.y - r.fixed.ry
      // At the centre of the shared edge the smooth union reduces the
      // signed distance by reach / 4 on each side of the two tips.
      const joined = r => 2 * r.pull + r.reach / 2 > gap(r)
      assert.equal(at(.13).fixed.y, start.y)
      assert.ok(at(.2).fixed.alpha > .55 && at(.2).alpha > .7)
      assert.ok(gap(at(.2)) > 3 && joined(at(.2)))
      assert.ok(gap(at(.37)) > gap(at(.2)) + 4 && joined(at(.37)))
      assert.ok(!joined(at(.55)) && at(.55).fixed.alpha > .22 && at(.55).pull > 0)
      assert.ok(at(.7).fixed.alpha < .15)
      assert.equal(at(1).fixed, undefined)
      assert.equal(at(1).moving, false)
      assert.ok(Math.abs(at(1).y - start.y - height - space) < .01)
    }
  }
})

test('邮件斜划时近侧先合拢也先分开，停住鼠标仍保留方向，向上划不翻面', () => {
  for (const hz of [30, 60, 120]) {
    for (const direction of [1, -1]) {
      const { frame } = mailFixture(68, 4)
      const tracker = surfaceContact()
      const start = direction === 1 ? 0 : 1
      tracker.step(frame(start, 1), { x: 210, y: 74 - direction * 36 }, 1 / hz)
      const samples = Array.from({ length: hz / 2 }, () => {
        const drop = frame(1 - start, 1 / hz, false, tracker.releaseRate)
        return tracker.step(drop, { x: 340, y: 74 + direction * 36 }, 1 / hz).flow
      })
      const joining = samples[hz / 10 - 1]
      const peeling = samples[Math.round(hz * .45) - 1]
      assert.ok(joining.right.bias > joining.left.bias + .45)
      assert.ok(peeling.right.bias < peeling.left.bias - .35)
    }
  }
})

test('停在邮件交界处只延缓回缩，不拖慢下一行出现，帧率不同也能自行分开', () => {
  for (const hz of [30, 60, 120]) {
    const run = y => {
      const { frame } = mailFixture(68, 4)
      const tracker = surfaceContact()
      tracker.step(frame(0, 1), { x: 300, y: 65 }, 1 / hz)
      return Array.from({length: Math.round(hz * 1.3)}, () => {
        const pair = frame(1, 1 / hz, false, tracker.releaseRate)
        tracker.step(pair, { x: 300, y }, 1 / hz)
        return pair
      })
    }
    const edge = run(76), middle = run(110)
    const at = Math.floor(hz * .15)
    assert.equal(edge[at].alpha, middle[at].alpha)
    assert.ok(edge[hz / 2].pull > middle[hz / 2].pull + 1)
    assert.equal(edge.at(-1).fixed, undefined)
    assert.equal(edge.at(-1).moving, false)
  }
})

test('快速连续扫过三行，第一滴在中间行另一侧短暂回缩，折返和跳转时无多余残影', () => {
  const { frame } = mailFixture()
  frame(0, 1)
  const previous = Array.from({length: 8}, () => frame(1)).at(-1)
  const third = frame(2)
  assert.equal(third.fixed.y, previous.y)
  assert.ok(third.receding.y < third.fixed.y && third.fixed.y < third.y)
  assert.ok(third.receding.alpha > .5 && third.receding.alpha < previous.fixed.alpha)
  assert.ok(third.receding.pull > 0)
  for (let i = 0; i < 12; i++) frame(2)
  assert.equal(frame(2).receding, undefined)
  assert.ok(frame(3).receding)
  assert.equal(frame(2).receding, undefined)
  assert.equal(frame(7).receding, undefined)
})

test('阅读时只和相邻邮件黏连，远处滑动、滚动跳转和减少动效相互独立', () => {
  const { frame, rows, list } = mailFixture()
  list.open = rows[0]
  const nearby = frame(1, 1)
  assert.ok(nearby.reach > 0 && nearby.fixed.y === 45)
  for (let i = 0; i < 60; i++) frame(2)
  assert.equal(frame(2).fixed, undefined)
  assert.equal(Math.round(frame(3).fixed.y), 221)
  list.scrollTop = 88 * 5
  const jumped = frame(7)
  assert.equal(jumped.y, 221)
  assert.equal(jumped.fixed, undefined)
  assert.equal(frame(6, .016, true).fixed, undefined)
  assert.equal(frame(null, .016, true), undefined)
})

test('菜单只移动一层轻盈的高光，按键可以从悬停位置接管焦点', () => {
  const { list, row, rect, cursor } = menuFixture()
  list.hover = row(0)
  const start = cursor.step(rect, 1, false)
  list.focus = row(1)
  cursor.input(true)
  const shifting = cursor.step(rect, 1 / 60, false)
  assert.ok(shifting.y > start.y && shifting.y < start.y + 48)
  assert.ok(shifting.ry > start.ry)
  for (let i = 0; i < 60; i++) cursor.step(rect, 1 / 60, false)
  const end = cursor.step(rect, 1 / 60, false)
  assert.ok(Math.abs(end.y - 78) < .001)
  assert.ok(end.alpha > 0 && end.alpha < .65)
  assert.equal(end.moving, false)
  cursor.input(false)
  assert.equal(cursor.step(rect, .016, true).y, start.y)
})

test('菜单静置时没有常驻镜片，指针移开后高光在原位渐隐', () => {
  const { list, row, rect, cursor } = menuFixture()
  assert.equal(cursor.step(rect, .016, false), undefined)
  list.hover = row(1)
  const over = cursor.step(rect, 1, false)
  list.hover = null
  const fading = cursor.step(rect, .016, false)
  assert.equal(fading.y, over.y)
  assert.ok(fading.alpha < over.alpha && fading.alpha > 0)
  for (let i = 0; i < 30; i++) cursor.step(rect, 1 / 60, false)
  assert.equal(cursor.step(rect, .016, false), undefined)
})

test('联系人默认建议保留回车选择，只有悬停和方向键激活镜片', () => {
  const { list, row, rect } = menuFixture()
  list.matches = selector => selector === '.am-contacts'
  list.hasAttribute = key => key === 'data-navigating' && list.byKey
  list.focus = row(0)
  const cursor = menuLens(list)
  assert.equal(cursor.step(rect, 1, false), undefined)
  list.hover = list.focus
  const over = cursor.step(rect, 1, false)
  assert.equal(over.y, 30)
  list.hover = null
  list.byKey = true
  list.focus = row(1)
  assert.equal(cursor.step(rect, .016, true).y, 78)
  list.scrollTop = 48 * 8
  list.focus = row(10)
  const wrapped = cursor.step(rect, .016, false)
  assert.equal(wrapped.fixed.y, 126)
  assert.equal(wrapped.y, wrapped.fixed.y)
  assert.equal(wrapped.reach, 0)
  list.byKey = false
  assert.equal(cursor.step(rect, .016, true), undefined)
})

test('确认按钮之间的高光横向伸展，嵌套弹窗打开后底层不再折射', () => {
  const { list, rect } = menuFixture()
  list.matches = selector => selector === 'dialog'
  list.querySelector = selector => selector === 'dialog[open]' ? list.child : list.hover
  const buttons = {}
  const button = x => ({
    ownerDocument: {},
    closest: selector => selector.includes('.am-confirm-choices') ? buttons : null,
    getBoundingClientRect: () => ({ x: rect.x + x, y: rect.y + 80, width: 80, height: 34 }),
  })
  const cursor = menuLens(list)
  list.hover = button(0)
  const start = cursor.step(rect, 1, false)
  list.hover = button(88)
  const shift = cursor.step(rect, 1 / 60, false)
  assert.ok(shift.x > start.x && shift.x < start.x + 88)
  assert.equal(shift.y, start.y)
  assert.ok(shift.rx > start.rx && shift.ry < start.ry)
  list.child = {}
  assert.equal(cursor.step(rect, 1 / 60, false), undefined)
  list.child = null
  assert.equal(cursor.step(rect, 1 / 60, false).x, start.x + 88)
})

test('长菜单滚动时镜片跟随内容，首尾跳转和减少动态时没有残影', () => {
  const { list, row, rect, cursor } = menuFixture()
  list.hover = row(1)
  const start = cursor.step(rect, 1, false)
  list.scrollTop = 48
  const scrolled = cursor.step(rect, .016, false)
  assert.equal(scrolled.y, start.y - 48)
  list.scrollTop = 48 * 39
  list.hover = row(40)
  assert.equal(cursor.step(rect, .016, false).y, start.y)
  list.hover = null
  assert.equal(cursor.step(rect, .016, true), undefined)
})

test('筛选条常驻一滴水，邻项相连，隔项分离，换项时选中态滑入指针', () => {
  const { list, rect } = menuFixture()
  list.matches = selector => selector === selectionSelector
  list.querySelector = selector => selector.includes('aria-pressed') ? list.selected :
    selector.includes('hover') ? list.hover : list.focus
  const buttons = [0, 1, 2].map(i => ({
    ownerDocument: {},
    getBoundingClientRect: () => ({ x: rect.x + 3 + i * 54, y: rect.y + 3, width: 54, height: 32 }),
  }))
  list.selected = buttons[0]
  const cursor = menuLens(list)
  const frame = () => cursor.step(rect, 1 / 60, false)
  const rest = frame()
  assert.equal(rest.fixed.x, 30)
  assert.equal(rest.alpha, 0)
  assert.equal(rest.moving, false)
  list.hover = buttons[1]
  for (let i = 0; i < 60; i++) frame()
  const touch = frame()
  assert.ok(touch.across && touch.reach > 16)
  assert.equal(touch.y, touch.fixed.y)
  list.hover = buttons[2]
  const stretch = frame()
  assert.ok(stretch.x > touch.x && stretch.x < 138 && stretch.rx > touch.rx)
  for (let i = 0; i < 72; i++) frame()
  assert.equal(frame().reach, 0)
  list.selected = buttons[2]
  const sliding = frame()
  assert.ok(sliding.fixed.x > rest.fixed.x && sliding.fixed.x < 138)
  assert.ok(sliding.fixed.rx > rest.fixed.rx)
  for (let i = 0; i < 72; i++) frame()
  const merged = frame()
  assert.ok(Math.abs(merged.fixed.x - merged.x) < .01)
  assert.equal(merged.reach, 0)
  assert.equal(merged.moving, false)
  list.focus = buttons[1]
  cursor.input(true)
  const reduced = cursor.step(rect, .016, true)
  assert.equal(reduced.x, 84)
  assert.equal(reduced.moving, false)
  assert.equal(cursor.step(rect, .016, true, true).alpha, 0)
})

test('宽选项组首尾切换不中断，跨组不拉丝，调色盘保留水滴间的窄缝', () => {
  const { list, rect } = menuFixture()
  list.matches = selector => selector === 'dialog'
  list.querySelector = selector => selector === 'dialog[open]' ? null : list.hover
  const cursor = menuLens(list)
  function choices(width, palette) {
    const group = { classList: { contains: name => palette && name === 'label-palette' },
      querySelector: () => labels[0] }
    const labels = [0, 1, 2].map(i => ({
      tagName: 'LABEL', parentElement: group, ownerDocument: {},
      closest: selector => selector.includes('radiogroup') ? group : null,
      getBoundingClientRect: () => ({ x: rect.x + i * width, y: rect.y + (palette ? 80 : 0), width, height: 44 }),
    }))
    return labels
  }
  const theme = choices(94, false)
  list.hover = theme[0]
  cursor.step(rect, 1, false)
  list.hover = theme[2]
  const across = cursor.step(rect, 1 / 60, false)
  assert.ok(across.x > 47 && across.x < 235)
  list.hover = choices(59, true)[1]
  const color = cursor.step(rect, 1 / 60, false)
  assert.equal(color.x, 88.5)
  assert.equal(color.y, 102)
  const linked = cursor.step(rect, 1, false)
  const gap = linked.x - linked.rx - linked.fixed.x - linked.fixed.rx
  assert.ok(gap > 0 && linked.reach / 2 + linked.pull * 2 > gap)
})

test('纵向筛选、搜索范围和多选标签只与相邻选中项融合，操作行不吸附其他标签', () => {
  for (const host of ['.pop-filter', '.pop-scope', '.pop-folders', '.pop-more']) {
    const { list, rect, row } = menuFixture()
    list.matches = selector => selector.includes(host)
    const selected = { ...row(0), matches: selector => selector.includes('aria-pressed') }
    list.querySelector = selector => selector.includes('aria-pressed') ? selected : list.hover
    const cursor = menuLens(list)
    list.hover = { ...row(1), hasAttribute: () => true, previousElementSibling: selected }
    const pair = cursor.step(rect, 1, false)
    assert.equal(pair.across, false)
    assert.equal(pair.fixed.y, 30)
    assert.ok(pair.reach > 0)
    list.hover = { ...row(2), hasAttribute: () => false }
    const action = cursor.step(rect, 1, false)
    assert.equal(action.fixed, undefined)
    assert.equal(action.reach, 0)
  }
})

test('玻璃下拉框与选中项相邻时融合，滚动到远处时在连续两项间保留水滴', () => {
  const { list, row, rect } = menuFixture()
  const options = Array.from({ length: 12 }, (_, i) => row(i))
  for (const [i, option] of options.entries()) {
    option.previousElementSibling = options[i - 1]
    option.nextElementSibling = options[i + 1]
  }
  list.matches = selector => selector === '.pop-select'
  list.querySelector = selector => selector.includes('aria-selected') ? options[0]
    : selector.includes('hover') ? list.hover : list.focus
  const cursor = menuLens(list)
  list.hover = options[1]
  const pair = cursor.step(rect, 1, false)
  assert.equal(pair.fixed.y, 30)
  assert.ok(pair.reach > 0)
  list.scrollTop = 48 * 8
  list.hover = options[8]
  const far = cursor.step(rect, 1, false)
  assert.equal(far.fixed, undefined)
  assert.equal(far.y, 30)
  list.hover = options[9]
  const motion = Array.from({ length: 12 }, () => cursor.step(rect, 1 / 60, false))
  assert.equal(motion[0].fixed.y, 30)
  assert.ok(motion.some(frame => frame.reach > 0 && frame.fixed.y === 30))
  list.focus = options[10]
  cursor.input(true)
  const keyboard = cursor.step(rect, .016, true)
  assert.equal(keyboard.y, 126)
  assert.equal(keyboard.fixed, undefined)
})

test('密码眼睛与域名在输入框内显现，登录选项之间使用横向水滴，移开后休眠', () => {
  for (const host of ['.login-page', 'dialog']) {
    const { list, rect } = menuFixture()
    list.matches = selector => selector === host
    list.querySelector = selector => selector.includes(':hover') ? list.hover : null
    const field = { matches: s => s.includes('.credential') }
    const links = { matches: () => false }
    const button = (name, group, left, width) => ({
      classList: { contains: key => key === name }, ownerDocument: {},
      closest: selector => selector.includes('.account-links') ? group : null,
      getBoundingClientRect: () => ({ x: rect.x + left, y: rect.y + 8, width, height: 44 }),
    })
    const cursor = menuLens(list)
    const step = (dt = 1 / 60) => cursor.step(rect, dt, false)
    list.hover = button('password-eye', field, 120, 44)
    const eye = step(1)
    assert.ok(eye.insideField && eye.ry === 16 && eye.rx === 16)
    assert.equal(eye.x, 142)
    list.hover = null
    const exit = step()
    assert.ok(exit.insideField && exit.alpha < eye.alpha)
    assert.equal(step(1), undefined)
    list.hover = button('suffix-trigger', field, 34, 130)
    assert.ok(step(1).insideField)
    list.hover = button('', links, 0, 80)
    assert.ok(!step(1).insideField)
    list.hover = button('', links, 90, 80)
    const next = step()
    assert.ok(next.across && next.fixed && next.x > next.fixed.x)
    assert.equal(step(1).moving, false)
  }
})

test('搜索与表单使用同一聚焦曲线，切换焦点连续，减少动态时立即到位', () => {
  for (const hz of [30, 60, 120]) {
    const step = lightStep(1 / hz, true)
    let amount = 0
    for (let i = 0; i < hz / 10; i++) amount = focusAmount(amount, true, step)
    assert.ok(Math.abs(amount - (1 - Math.exp(-1.3))) < 1e-8)
    const returning = focusAmount(amount, false, step)
    assert.ok(returning < amount && returning > 0)
    assert.ok(focusAmount(returning, true, step) > returning)
    for (let i = 0; i < hz; i++) amount = focusAmount(amount, false, step)
    assert.equal(amount, 0)
  }
  assert.equal(focusAmount(.2, true, lightStep(0, false)), 1)
  assert.equal(focusAmount(.8, false, lightStep(0, false)), 0)
})

test('掠过按钮时高光先行，折射滞后，帧率变化不影响回落', () => {
  const origin = { x: 37, y: 154 }
  const target = { x: 117, y: 94 }
  const start = advanceLight(undefined, origin, 1)
  const moving = advanceLight(start, target, .1)
  assert.ok(origin.x < moving.tailX && moving.tailX < moving.x && moving.x < target.x)
  assert.ok(moving.slipX > 0 && moving.slipY < 0)
  assert.ok(Math.hypot(moving.slipX, moving.slipY) < 1)
  const reverse = advanceLight(moving, origin, .05)
  assert.ok(reverse.slipX < 0 && reverse.slipY > 0)
  for (const hz of [30, 60, 120]) {
    let light = start
    for (let i = 0; i < hz / 10; i++) light = advanceLight(light, target, 1 / hz)
    assert.ok(Math.abs(light.slipX - moving.slipX) < 1e-8)
    for (let i = 0; i < hz; i++) light = advanceLight(light, target, 1 / hz)
    assert.ok(Math.hypot(light.slipX, light.slipY) < .001)
  }
})

test('移出时高光在原地隐去，重新进入时不从旧坐标扫过', () => {
  const start = advanceLight(undefined, { x: 940, y: 48 }, .03)
  assert.equal(start.slipX, 0)
  const moving = advanceLight(start, { x: 1010, y: 48 }, .03)
  const leaving = advanceLight(moving, null, .03)
  assert.equal(leaving.x, moving.x)
  assert.ok(leaving.presence > 0 && leaving.presence < moving.presence)
  assert.ok(leaving.slipX < moving.slipX)
  assert.equal(advanceLight(leaving, null, 1), undefined)
  for (const previous of [leaving, moving]) {
    const entry = advanceLight(previous, { x: 42, y: 480 }, .03)
    assert.equal(entry.x, 42)
    assert.equal(entry.tailY, 480)
    assert.equal(Math.hypot(entry.slipX, entry.slipY), 0)
  }
})

function point(field, x, y) {
  const offset = (y * field.width + x) * 4
  return field.pixels.slice(offset, offset + 4)
}

test('弹窗四边向内折射，左右、上下对称，平面区域不参与折射', () => {
  const f = edgeField(224, 160, 22)
  const left = point(f, 0, 80)
  const right = point(f, 223, 80)
  const top = point(f, 112, 0)
  const bottom = point(f, 112, 159)
  assert.ok(left[0] > 128 && top[1] > 128)
  assert.equal(left[0] + right[0], 255)
  assert.equal(top[1] + bottom[1], 255)
  assert.equal(left[1], 128)
  assert.equal(top[0], 128)
  assert.equal(point(f, 112, 80)[3], 0)
  assert.equal(point(f, 0, 0)[3], 0)
  const corner = point(f, 6, 6)
  assert.ok(corner[0] > 128 && corner[0] === corner[1])
})

test('边缘折射逐渐消失，窗口放大时限制纹理尺寸并保持实际折射宽度', () => {
  const f = edgeField(420, 240, 30)
  const large = edgeField(1680, 960, 30)
  assert.equal(large.width, 600)
  assert.equal(large.scale, f.scale)
  const mask = Array.from({ length: 13 }, (_, i) => point(f, i, 120)[2])
  assert.ok(mask[0] > 245)
  assert.ok(mask.every((weight, i) => !i || weight <= mask[i - 1]))
  assert.equal(mask.at(-1), 0)
  assert.equal(edgeField(0, 20, 5), undefined)
  assert.equal(edgeField(420, 240, 0), undefined)
})

test('指尖波随时间向外传播，柔和起落，停用动态时不留残影', () => {
  const still = { impact: 0, travel: 0 }
  assert.deepEqual(glassWave(0, true), still)
  assert.deepEqual(glassWave(120, false), still)
  assert.deepEqual(glassWave(120, true, 0), still)
  assert.deepEqual(glassWave(waveDuration, true), still)
  assert.deepEqual(glassWave(-1, true), still)
  let last = glassWave(56, true)
  const full = glassWave(56, true, 100)
  assert.ok(last.impact > .26 && last.impact < .27)
  assert.ok(Math.abs(last.impact - .3 * full.impact) < 1e-8)
  assert.equal(last.travel, full.travel)
  assert.ok(Math.abs(last.travel - 31.67) < .1)
  for (let t = 57; t < waveDuration; ++t) {
    const next = glassWave(t, true)
    assert.ok(next.travel > last.travel && next.impact < last.impact)
    last = next
  }
  assert.ok(last.impact < .00001)
})

test('玻璃随手势倾斜后以相同节奏回稳，静止时不再绘制', () => {
  const oneStep = advanceTilt(undefined, .6, -.8, .2)
  assert.ok(oneStep.x > 0 && oneStep.y < 0)
  for (const hz of [30, 60, 120]) {
    let tilt, entry = entryTilt
    for (let i = 0; i < hz / 5; ++i) tilt = advanceTilt(tilt, .6, -.8, 1 / hz)
    assert.ok(Math.abs(tilt.x - oneStep.x) < 1e-8)
    assert.ok(Math.abs(tilt.vy - oneStep.vy) < 1e-8)
    let crossed = false
    for (let i = 0; i < hz * 2; ++i) {
      tilt = advanceTilt(tilt, 0, 0, 1 / hz)
      entry = advanceTilt(entry, 0, 0, 1 / hz)
      if (tilt?.x < 0) crossed = true
    }
    assert.ok(crossed)
    assert.equal(tilt, undefined)
    assert.equal(entry, undefined)
  }
})

test('收件箱四个按钮共享水滴，换到读信工具栏时不跨栏拉伸', () => {
  const stage = { x: 0, y: 0, top: 0, bottom: 800 }
  const commands = actionFlow()
  function group(name, x) {
    const host = {
      isConnected: true, dataset: { glassToolbar: name, glassFlow: 'commands' }, scrollTop: 0,
      matches: s => s === ':hover', closest: () => null,
      getBoundingClientRect: () => ({ x, y: 60, top: 60, bottom: 102, width: 148, height: 42 }),
      querySelector: s => s.includes('hover') ? host.hover : null,
    }
    return i => {
      host.hover = {
        isConnected: true, ownerDocument: {},
        closest: s => s === commandSelector ? host : null,
        getBoundingClientRect: () => ({ x: x + 2 + 36 * i, y: 62, width: 36, height: 38 }),
      }
      commands.input(host.hover, { type: 'pointermove', clientX: x + 20 + 36 * i, clientY: 81 })
    }
  }
  const frame = () => commands.step(stage, 1 / 60, false, false, true)
  const inbox = group('inbox', 300), reader = group('reader', 870)
  for (const i of [0, 1, 2, 3, 2]) {
    inbox(i)
    assert.ok(commands.inbox)
    for (let n = 0; n < 8; n++) frame()
    const drop = frame()
    if (i) assert.ok(drop.fixed?.alpha > 0 && drop.reach > 0)
    for (let n = 0; n < 30; n++) frame()
  }
  reader(0)
  assert.equal(commands.inbox, false)
  assert.equal(frame().fixed, undefined)
  commands.leave()
  for (let n = 0; n < 30; n++) frame()
  assert.equal(frame(), undefined)
})

test('阅读和写信工具栏横向交接水滴，已加星也只保留紧邻的上一滴', () => {
  const bounds = { x: 510, y: 92, top: 92, bottom: 135, width: 177, height: 43 }
  const icons = Array.from({ length: 4 }, (_, i) => ({
    isConnected: true, ownerDocument: {}, matches: s => s === ':enabled',
    getBoundingClientRect: () => ({ x: 513 + 43 * i, y: 95, width: 42, height: 37 }),
  }))
  const bar = {
    matches: s => s === ':hover', scrollTop: 0,
    getBoundingClientRect: () => bounds,
    querySelector: s => s.includes('hover') ? bar.hover : s.includes('pressed') ? icons[0] : bar.focus,
  }
  for (const hz of [30, 60, 120]) {
    const flow = menuLens(bar, 'actions')
    const tick = (count = 1, blocked = false) => {
      let frame
      for (let i = 0; i < count; i++) frame = flow.step(bounds, 1 / hz, false, blocked)
      return frame
    }
    bar.hover = icons[1]
    const first = tick(hz)
    assert.equal(first.across, true)
    assert.equal(first.fixed, undefined)
    // Crossing the thin gap between buttons must not discard the first tip.
    bar.hover = null
    tick()
    bar.hover = icons[2]
    const wet = tick(Math.round(.14 * hz))
    assert.equal(wet.fixed.x, first.x)
    assert.ok(wet.fixed.alpha > 0 && wet.reach > 0)
    assert.ok(wet.x > first.x && wet.x < first.x + 43)
    bar.hover = icons[1]
    const reverse = tick()
    assert.ok(reverse.fixed && reverse.x > first.x)
    assert.ok(!tick(hz).fixed)
    assert.equal(tick(hz, true), undefined)
    bar.hover = null
    bar.focus = icons[0]
    flow.input(true)
    const stationary = flow.step(bounds, 1 / hz, true)
    assert.equal(stationary.moving, false)
    assert.equal(stationary.fixed, undefined)
    bar.focus = null
    assert.equal(flow.step(bounds, 1 / hz, true), undefined)
  }
})

test('邮件详情在短地址和长主题间切换时，水滴左缘不侵入字段名', () => {
  const { list, rect } = menuFixture()
  list.matches = s => s === '.routing'
  list.closest = () => null
  const value = (i, width) => ({
    ownerDocument: {},
    getBoundingClientRect: () => ({ x: rect.x + 64, y: rect.y + i * 37, width, height: 35 }),
  })
  const cursor = menuLens(list)
  const short = value(0, 120), long = value(1, 496)
  for (const field of [short, long, short]) {
    const switched = !!list.hover
    list.hover = field
    let reach = 0
    for (let i = 0; i < 60; i++) {
      const drop = cursor.step(rect, 1 / 60, false)
      assert.ok(Math.abs(drop.x - drop.rx - 64) < .01)
      if (drop.fixed) assert.ok(Math.abs(drop.fixed.x - drop.fixed.rx - 64) < .01)
      reach = Math.max(reach, drop.reach)
      if (i === 59) assert.ok(Math.abs(2 * drop.rx - field.getBoundingClientRect().width) < .01)
    }
    if (switched) assert.ok(reach > 0)
  }
})
