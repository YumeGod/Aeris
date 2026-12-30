import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindButtonPress } from '../../src/motion/buttonPress.ts'
import { motion } from '../../src/motion/motion.ts'

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = new AbortController()
  const quiet = Object.assign(new EventTarget(), { matches: false })
  class Trigger extends EventTarget {
    control = 'button:enabled'
    disabled = false
    inert = false
    attrs = new Set()
    get offsetWidth() { assert.fail('按压反馈不应触发宽度测量') }
    animate() { assert.fail('释放应延续 CSS 过渡') }
    setAttribute(name) { this.attrs.add(name) }
    removeAttribute(name) { this.attrs.delete(name) }
    get pressed() { return this.attrs.has('data-tap') }
    closest(selector) {
      if (selector.includes('[inert]')) return this.inert ? this : null
      return !this.disabled && selector.includes(this.control) ? this : null
    }
    fire(type, options = {}) {
      this.dispatchEvent(Object.assign(new Event(type), { button: 0, isPrimary: true, detail: 1, ...options }))
    }
  }
  globalThis.Element = Trigger
  globalThis.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  t.after(() => {
    events.abort()
    delete globalThis.Element
    delete globalThis.window
  })
  const button = new Trigger()
  bindButtonPress(button, quiet, events.signal)
  return { button, quiet, events }
}

test('触控板轻点在同一帧内完成，仍保留一段按压，点击动作立即执行', t => {
  const { button } = setup(t)
  let clicks = 0
  button.addEventListener('click', () => clicks++)
  button.fire('pointerdown')
  button.fire('pointerup')
  button.fire('click')
  assert.equal(clicks, 1)
  t.mock.timers.tick(motion.press - 1)
  assert.equal(button.pressed, true)
  t.mock.timers.tick(1)
  assert.equal(button.pressed, false)
})

test('按住时交还给原生 active，松开不重复播放，单独的 click 也有反馈', t => {
  const { button } = setup(t)
  button.fire('pointerdown')
  t.mock.timers.tick(200)
  assert.equal(button.pressed, false)
  button.fire('pointerup')
  button.fire('click')
  assert.equal(button.pressed, false)
  button.fire('click')
  assert.equal(button.pressed, true)
  t.mock.timers.tick(motion.press)
  assert.equal(button.pressed, false)
})

test('连续轻点覆盖上一次计时，取消、失焦、减少动态效果和卸载都释放按压', t => {
  const { button, quiet, events } = setup(t)
  button.fire('pointerdown')
  button.fire('click')
  t.mock.timers.tick(40)
  button.fire('pointerdown')
  button.fire('click')
  t.mock.timers.tick(motion.press - 40)
  assert.equal(button.pressed, true)
  button.fire('pointercancel')
  assert.equal(button.pressed, false)
  button.fire('pointerdown')
  window.dispatchEvent(new Event('blur'))
  assert.equal(button.pressed, false)
  button.fire('pointerdown')
  quiet.matches = true
  quiet.dispatchEvent(new Event('change'))
  button.fire('click')
  assert.equal(button.pressed, false)
  quiet.matches = false
  button.fire('click')
  events.abort()
  assert.equal(button.pressed, false)
})

test('禁用、不可交互的面板、右键和非主指针都没有按压反馈', t => {
  const { button } = setup(t)
  button.disabled = true
  button.fire('pointerdown')
  button.fire('click')
  assert.equal(button.pressed, false)
  button.disabled = false
  button.inert = true
  button.fire('pointerdown')
  button.fire('click')
  assert.equal(button.pressed, false)
  button.inert = false
  button.fire('pointerdown', { button: 2 })
  button.fire('pointerdown', { isPrimary: false })
  assert.equal(button.pressed, false)
})

test('按钮、附件下载、联系人建议与单选项共用一次轻点，释放不重启计时', t => {
  const { button } = setup(t)
  for (button.control of ['button:enabled', 'a[download]', '[role=option]', 'input[type=radio]:enabled']) {
    button.fire('pointerdown')
    assert.equal(button.pressed, true)
    t.mock.timers.tick(motion.press - 10)
    button.fire('pointerup')
    button.fire('click')
    assert.equal(button.pressed, true)
    t.mock.timers.tick(10)
    assert.equal(button.pressed, false)
  }
})

test('指针移出后未触发点击，随后的键盘操作仍有反馈', t => {
  const { button } = setup(t)
  button.fire('pointerdown')
  t.mock.timers.tick(motion.press)
  assert.equal(button.pressed, false)
  button.fire('click', { detail: 0 })
  assert.equal(button.pressed, true)
  t.mock.timers.tick(motion.press)
  assert.equal(button.pressed, false)
})

test('提交后按钮立即进入忙碌状态，已开始的轻点仍能自然结束', t => {
  const { button } = setup(t)
  button.addEventListener('click', () => { button.disabled = true })
  button.fire('pointerdown')
  button.fire('click')
  assert.equal(button.disabled, true)
  assert.equal(button.pressed, true)
  t.mock.timers.tick(motion.press)
  assert.equal(button.pressed, false)
})
