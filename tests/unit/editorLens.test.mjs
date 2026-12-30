import assert from 'node:assert/strict'
import { test } from 'node:test'
import { editorLens } from '../../src/glass/optics/editorLens.ts'
import { surfaceContact } from '../../src/glass/optics/contact.ts'

function fixture() {
  const stage = { top: 70, left: 30 }
  const rect = (y, height) => ({ top: y + stage.top, bottom: y + height + stage.top, left: 50, width: 320, height })
  const state = { focus: 'to', scroll: 0, recipients: 48, copies: 0, subject: 48, lines: 42, error: 0, attachments: 0 }
  const field = (key, y, height) => ({
    matches: selector => (selector === ':focus-within' ? state.focus : state.hover) === key,
    getBoundingClientRect: () => rect(y() - state.scroll, height()),
  })
  const top = () => 36 + state.recipients
  const y = () => top() + state.copies + 10 + state.error
  const letterTop = () => y() + state.subject + 6
  // The letter fills the remaining space, with an 8px bottom inset. A long
  // message pushes attachments down and scrolls together with the envelope.
  const letterHeight = () => Math.max(94, 372 - state.attachments - letterTop(), state.lines)
  const recipients = [
    field('to', () => 36, () => state.recipients),
    field('cc', () => top() + 10, () => 48),
    field('bcc', () => top() + 68, () => 48),
  ]
  const fields = {
    '.am-copy-fields': {
      contains: node => recipients.slice(1).includes(node),
      getBoundingClientRect: () => rect(top() - state.scroll, state.copies),
    },
    get '.am-contacts'() { return state.contacts },
    get '.am-token:hover,.am-choose:hover'() { return state.token },
    '.am-subject': field('subject', y, () => state.subject),
    '.am-letter': field('body', letterTop, letterHeight),
  }
  const lens = editorLens({
    getBoundingClientRect: () => rect(30, 350),
    querySelector: selector => fields[selector],
    querySelectorAll: selector => selector === '.am-recipient' ? recipients : [],
    parentElement: { querySelector: () => state.drag },
  })
  const step = (dt = 1 / 60, reduced = false, blocked = false, rate = 1) => lens.step(stage, dt, reduced, blocked, rate)
  return { state, step, input: lens.input, rect }
}

const joined = d => 2 * d.pull + d.reach / 2 > Math.abs(d.fixed.y - d.y) - d.fixed.ry - d.ry

test('抄送与密送共享焦点水滴，反向收起时反射不越过移动的主题', () => {
  const { state, step, input } = fixture()
  input(true)
  state.copies = 116
  state.focus = 'cc'
  state.hover = 'bcc'
  const both = step(1)
  assert.equal(both.fixed.y, 118)
  assert.equal(both.y, 176)
  assert.ok(joined(both))
  state.focus = 'bcc'
  state.hover = 'cc'
  const reversed = step()
  assert.equal(reversed.fixed.y, both.y)
  assert.ok(joined(reversed))
  for (const height of [102, 99, 93, 89, 94, 99, 90]) {
    state.copies = height
    const drop = step().fixed
    assert.ok(drop.ry > 0 && drop.y + drop.ry <= 84 + height)
  }
  state.copies = 0
  state.focus = 'to'
  state.hover = undefined
  assert.equal(step().alpha, 0)
})

test('键盘切换时旧玻璃留在原输入框，新玻璃原地成形，窄颈分开后光晕继续回缩', () => {
  const { state, step } = fixture()
  const initial = step(1)
  state.focus = 'subject'
  const frames = Array.from({ length: 50 }, () => step())
  assert.equal(frames[0].y, initial.fixed.y)
  assert.equal(frames[0].fixed.y, 118)
  assert.ok(frames[0].fixed.alpha < frames[0].alpha)
  assert.ok(frames.slice(10, 16).every(joined))
  const split = frames.slice(16).find(d => !joined(d))
  assert.ok(split.pull > 0 && split.alpha > 0 && split.alpha < initial.fixed.alpha)
  assert.equal(frames.at(-1).moving, false)
  assert.equal(frames.at(-1).alpha, 0)
})

test('从多行正文斜向左上进入主题，点击换焦后左侧仍先回缩', () => {
  const { state, step, input } = fixture()
  const tracker = surfaceContact()
  state.lines = 165
  state.focus = 'body'
  input(true)
  tracker.step(step(1), { x: 255, y: 192 }, 1 / 60)
  state.hover = 'subject'
  function tick() {
    const drops = step(1 / 60, false, false, tracker.releaseRate)
    return tracker.step(drops, { x: 142, y: 118 }, 1 / 60)?.flow
  }
  const joining = Array.from({ length: 11 }, tick).at(-1)
  assert.ok(joining.left.bias > joining.right.bias + .3)
  for (let i = 0; i < 55; i++) tick()
  state.focus = 'subject'
  const release = Array.from({ length: 36 }, tick).filter(Boolean)
  assert.ok(release.some(flow => flow.right.bias > flow.left.bias + .3))
  assert.ok(release.every(flow => flow.lead < 0))
})

test('写信时放慢接缝回缩不耽误新焦点和输入，旧框仍会消散', () => {
  const run = rate => {
    const { state, step } = fixture()
    step(1)
    state.focus = 'subject'
    return Array.from({ length: 75 }, () => step(1 / 60, false, false, rate))
  }
  const slow = run(.69), normal = run(1)
  assert.deepEqual(slow[6].fixed, normal[6].fixed)
  assert.ok(slow[27].alpha > normal[27].alpha)
  assert.ok(joined(slow[19]))
  assert.equal(slow.at(-1).alpha, 0)
})

test('悬停、点击与快速反向切换保留同一对水滴，重叠时只有一层玻璃', () => {
  const { state, step, input } = fixture()
  input(true)
  state.hover = 'to'
  assert.equal(step(1).alpha, 0)
  state.hover = 'subject'
  const hovered = step(1)
  assert.ok(joined(hovered))
  assert.ok(hovered.alpha < hovered.fixed.alpha)
  state.focus = 'subject'
  const clicked = step()
  assert.equal(clicked.fixed.y, hovered.y)
  assert.ok(joined(clicked))
  state.focus = 'to'
  input(false)
  const reversed = step()
  assert.ok(joined(reversed))
  assert.equal(reversed.fixed.y, hovered.fixed.y)
  assert.equal(step(1).alpha, 0)
})

test('写信时掠回正在回缩的输入框，水滴沿原方向稍退，接点连续地重新变宽', () => {
  for (const [focus, hover] of [['to', 'subject'], ['subject', 'body']]) {
    const { state, step, input } = fixture()
    input(true)
    state.lines = 155
    state.focus = focus
    state.hover = hover
    const settled = step(1)
    state.hover = focus
    const before = Array.from({ length: 23 }, () => step()).at(-1)
    state.hover = hover
    const back = Array.from({ length: 12 }, () => step())
    const gap = d => d.y - d.ry - d.fixed.y - d.fixed.ry
    assert.ok(back[0].alpha < before.alpha && gap(back[0]) > gap(before))
    assert.ok(back.every(d => d.pull + .365 * d.reach > .5 * gap(d)))
    assert.ok(back[5].alpha > before.alpha && gap(back[5]) < gap(before))
    assert.equal(back.at(-1).alpha, settled.alpha)
    assert.equal(Array.from({ length: 30 }, () => step()).at(-1).moving, false)
  }
})

test('回拢中再次划回收件人，主题水滴继续融合，停止后正常淡出', () => {
  const { state, step, input } = fixture()
  input(true)
  state.hover = 'subject'
  step(1)
  state.hover = 'to'
  for (let i = 0; i < 23; i++) step()
  const turns = Array.from({ length: 12 }, (_, i) => {
    state.hover = i % 6 < 3 ? 'subject' : 'to'
    return step()
  })
  assert.ok(turns.every(d => d.pull + .365 * d.reach > .5 * (d.y - d.ry - d.fixed.y - d.fixed.ry)))
  assert.ok(turns[5].alpha > turns[2].alpha)
  const still = Array.from({ length: 60 }, () => step()).at(-1)
  assert.equal(still.alpha, 0)
  assert.equal(still.moving, false)
})

test('正文反射铺满书写区，换行、删除和软换行不会挪动下沿或启动动画', () => {
  const { state, step } = fixture()
  state.focus = 'body'
  const body = step(1).fixed
  assert.equal(body.x, 180)
  assert.equal(body.y - body.ry, 148)
  assert.equal(body.y + body.ry, 372)
  for (const height of [78, 126, 204, 42, 50]) {
    state.lines = height
    const frame = step()
    assert.deepEqual(frame.fixed, body)
    assert.equal(frame.moving, false)
  }
})

test('主题换行与缩回时玻璃上沿固定，正文和交界随标题同步移动', () => {
  const { state, step, input } = fixture()
  input(true)
  state.focus = 'subject'
  state.hover = 'body'
  const initial = step(1)
  for (const height of [82, 116, 150, 116, 48]) {
    state.subject = height
    const pair = step()
    assert.equal(pair.fixed.y - pair.fixed.ry, 94)
    assert.equal(pair.fixed.ry * 2, height)
    assert.equal(pair.y - pair.ry, 94 + height + 6)
    assert.equal(pair.y + pair.ry, 372)
    assert.equal(pair.fixed.alpha, initial.fixed.alpha)
    assert.ok(joined(pair))
  }
})

test('收件人换行、抄送展开和附件增减时正文反射始终贴合剩余空间', () => {
  const { state, step } = fixture()
  state.focus = 'body'
  const body = step(1).fixed
  state.recipients += 39
  for (const copies of [0, 20, 46, 32, 29, 37, 0]) {
    state.copies = copies
    const { y, ry } = step().fixed
    assert.equal(y - ry, body.y - body.ry + 39 + copies)
    assert.equal(y + ry, 372)
  }
  state.attachments = 65
  const withFiles = step().fixed
  assert.equal(withFiles.y + withFiles.ry, 307)
  state.attachments = 0
  state.recipients -= 39
  assert.deepEqual(step().fixed, body)
})

test('长正文粘贴和滚动时光晕边缘留在视口外，滚动到附件区后消退', () => {
  const { state, step } = fixture()
  state.focus = 'body'
  const body = step(1).fixed
  state.lines = 5200
  const pasted = step()
  assert.equal(pasted.fixed.y - pasted.fixed.ry, body.y - body.ry)
  assert.equal(pasted.fixed.y + pasted.fixed.ry, pasted.bottom + 32)
  state.scroll = 800
  const scrolling = step()
  assert.equal(scrolling.fixed.y - scrolling.fixed.ry, scrolling.top - 32)
  assert.equal(scrolling.fixed.y + scrolling.fixed.ry, scrolling.bottom + 32)
  state.scroll = 5410
  assert.equal(step(1), undefined)
})

test('正文反射比信封字段更轻，悬停和换焦仍保留主题与正文之间的液桥', () => {
  const { state, step, input } = fixture()
  input(true)
  const recipient = step(1).fixed
  state.token = true
  const nested = step(1).fixed
  assert.ok(nested.alpha > 0 && nested.alpha < recipient.alpha)
  state.token = false
  state.focus = 'subject'
  step(1)
  state.hover = 'body'
  const hover = step(1)
  assert.ok(joined(hover))
  state.focus = 'body'
  state.hover = 'subject'
  const focused = step(1)
  assert.ok(joined(focused))
  assert.ok(hover.alpha > 0 && hover.alpha < focused.fixed.alpha)
  assert.ok(focused.fixed.alpha < focused.alpha && focused.alpha < hover.fixed.alpha)
})

test('联系人、校验错误和确认框不会被液桥穿过，减少动态时切换即稳定', () => {
  const { state, rect, step, input } = fixture()
  input(true)
  state.hover = 'subject'
  state.error = 48
  assert.equal(step(1).reach, 0)
  state.contacts = { getBoundingClientRect: () => rect(89, 120) }
  const picker = step()
  assert.equal(picker.bottom, 89)
  assert.equal(picker.alpha, 0)
  assert.equal(step(.016, false, true), undefined)
  state.contacts = undefined
  state.focus = 'body'
  input(false)
  const quiet = step(.016, true)
  assert.equal(quiet.moving, false)
  assert.equal(quiet.alpha, 0)
  assert.equal(quiet.fixed.y - quiet.fixed.ry, 148 + state.error)
  assert.equal(quiet.fixed.y + quiet.fixed.ry, 372)
  state.drag = true
  assert.equal(step(), undefined)
})
