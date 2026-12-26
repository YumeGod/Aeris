import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindButtonPress } from '../src/buttonPress.ts'
import { motion } from '../src/motion.ts'

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = new AbortController()
  const quiet = Object.assign(new EventTarget(), { matches: false })
  class Trigger extends EventTarget {
    expanded = true
    disabled = false
    attrs = new Set()
    offsetWidth = 134
    animations = []
    setAttribute(name) { this.attrs.add(name) }
    removeAttribute(name) { this.attrs.delete(name) }
    get pressed() { return this.attrs.has('data-tap') }
    matches(selector) { return selector === 'button[aria-expanded]' && this.expanded }
    closest(selector) {
      if (this.disabled || selector.startsWith('[')) return null
      if (selector.includes('[aria-expanded]') && !this.expanded) return null
      return this
    }
    animate(frames) {
      this.animations.push(frames)
      return { cancel() {} }
    }
    fire(type) {
      this.dispatchEvent(Object.assign(new Event(type), { button: 0, isPrimary: true }))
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
  assert.equal(button.animations.length, 0)
})

test('按住时交还给原生 active，松开不重复播放，单独的 click 也有反馈', t => {
  const { button } = setup(t)
  button.fire('pointerdown')
  t.mock.timers.tick(200)
  assert.equal(button.pressed, false)
  button.fire('pointerup')
  button.fire('click')
  assert.equal(button.pressed, false)
  assert.equal(button.animations.length, 0)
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

test('禁用状态没有反馈，普通按钮保留原来的回弹', t => {
  const { button } = setup(t)
  button.disabled = true
  button.fire('pointerdown')
  button.fire('click')
  assert.equal(button.pressed, false)
  button.disabled = false
  button.expanded = false
  button.fire('pointerdown')
  button.fire('click')
  assert.equal(button.pressed, false)
  assert.equal(button.animations.length, 1)
})
