import { test } from 'node:test'
import assert from 'node:assert/strict'
import { movePopup, popupExitMs } from '../../src/motion/usePopupMotion.ts'

function fixture(t) {
  const quiet = Object.assign(new EventTarget(), { matches: false })
  globalThis.matchMedia = () => quiet
  globalThis.document = { timeline: { currentTime: 42 } }
  t.after(() => {
    delete globalThis.matchMedia
    delete globalThis.document
  })
  function surface() {
    return {
      offsetHeight: 320, offsetWidth: 236,
      animate(frames, { duration }) {
        return this.animation = {
          frames, duration, currentTime: 0,
          cancel() { this.cancelled = true },
        }
      },
    }
  }
  const arrow = surface()
  return { quiet, surface, arrow, trigger: { matches: () => true, querySelector: () => arrow } }
}

test('菜单与箭头共用惯性，离场前先减速，在减速途中重开不重播入场', t => {
  const { surface, arrow, trigger } = fixture(t)
  const menu = surface()
  const entry = movePopup(menu, true, 'menu', undefined, trigger)
  const first = menu.animation
  first.currentTime = 100
  const exit = movePopup(menu, false, 'menu', entry, trigger)
  const leaving = menu.animation
  const [start, coast, end] = leaving.frames
  assert.ok(first.cancelled)
  assert.ok(start.opacity > 0 && coast.opacity > start.opacity && coast.opacity < 1)
  assert.equal(end.opacity, 0)
  assert.ok(leaving.duration <= popupExitMs)
  for (const [i, frame] of arrow.animation.frames.entries()) {
    assert.equal(frame.rotate, leaving.frames[i].opacity * 180 + 'deg')
    assert.equal(frame.offset, leaving.frames[i].offset)
  }
  leaving.currentTime = 20
  movePopup(menu, true, 'menu', exit, trigger)
  assert.ok(leaving.cancelled)
  assert.ok(menu.animation.frames[0].opacity > start.opacity)
  assert.equal(menu.animation.frames.at(-1).opacity, 1)
})

test('语言图标按钮打开菜单时保留方向，只有展开箭头参与旋转', t => {
  const { surface, arrow: languageIcon, trigger } = fixture(t)
  trigger.querySelector = selector => selector === '.lucide-chevron-down' ? null : languageIcon
  const menu = surface()
  movePopup(menu, true, 'menu', undefined, trigger)
  assert.ok(menu.animation)
  assert.equal(languageIcon.animation, undefined)
})

test('同一联系人列表内容更新不重放，新通知不继承旧通知的透明度与速度', t => {
  const { surface } = fixture(t)
  for (const kind of ['contacts', 'hint', 'notice']) {
    const node = surface()
    const active = movePopup(node, true, kind)
    const first = node.animation
    first.currentTime = 70
    assert.equal(movePopup(node, true, kind, active), active)
    assert.equal(node.animation, first)
    const next = surface()
    movePopup(next, true, kind, active)
    assert.ok(first.cancelled)
    assert.equal(next.animation.frames[0].opacity, 0)
    assert.ok(!('translate' in next.animation.frames[0]))
  }
})

test('打开减少动态效果后清理进行中的过渡，不再启动新动画', t => {
  const { surface, quiet, arrow, trigger } = fixture(t)
  const menu = surface()
  const entry = movePopup(menu, true, 'menu', undefined, trigger)
  const first = menu.animation
  quiet.matches = true
  quiet.dispatchEvent(new Event('change'))
  assert.ok(first.cancelled && arrow.animation.cancelled)
  assert.equal(entry.interrupt, undefined)
  movePopup(menu, false, 'menu', entry, trigger)
  assert.equal(menu.animation, first)
})
