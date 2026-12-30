import { test } from 'node:test'
import assert from 'node:assert/strict'
import { presentDialog, dismissDialog } from '../../src/components/dialog.ts'
import { inertia, sampleInertia } from '../../src/motion/inertia.ts'
import { motion } from '../../src/motion/motion.ts'

function fixture(t) {
  const quiet = Object.assign(new EventTarget(), { matches: false })
  globalThis.window = { matchMedia: () => quiet }
  globalThis.document = { timeline: { currentTime: 123 } }
  t.after(() => {
    delete globalThis.window
    delete globalThis.document
  })
  const dialog = Object.assign(new EventTarget(), {
    open: false, isConnected: true, dataset: {}, effects: [],
    showModal() { this.open = true },
    close() { this.open = false },
    animate(frames) {
      const effect = { frames, currentTime: 0, cancel() { this.cancelled = true } }
      this.effects.push(effect)
      return effect
    },
  })
  const release = presentDialog(dialog)
  const close = t.mock.fn(release)
  return { dialog, quiet, release, close }
}

test('连续退出两层弹窗，原生关闭与退场动画无论谁先完成都只清理一次，并可重开', t => {
  const { dialog, close } = fixture(t)
  for (const nativeFirst of [true, false]) {
    dialog.effects.at(-1).onfinish()
    dismissDialog(dialog, close)
    const finish = dialog.effects.at(-1).onfinish
    // A queued close event may belong to the previous opening.
    dialog.dispatchEvent(new Event('close'))
    assert.equal(dialog.open, true)
    dialog.close()
    if (nativeFirst) dialog.dispatchEvent(new Event('close'))
    else finish()
    assert.equal(close.mock.callCount(), nativeFirst ? 1 : 2)
    presentDialog(dialog)
    finish()
    dialog.dispatchEvent(new Event('close'))
    assert.equal(dialog.open, true)
    assert.equal(dialog.dataset.closing, undefined)
  }
  assert.equal(close.mock.callCount(), 2)
  dismissDialog(dialog, close)
})

test('弹窗入场中关闭，透明度、位置和缩放从同一帧滑行后折返，只执行一次关闭', t => {
  const { dialog, close } = fixture(t)
  const entrance = dialog.effects[0]
  entrance.currentTime = 96
  dismissDialog(dialog, close)
  dismissDialog(dialog, close)
  assert.equal(entrance.cancelled, true)
  assert.equal(dialog.effects.length, 2)
  const exit = dialog.effects[1]
  const [from, peak, end] = exit.frames
  const { position } = sampleInertia(inertia(true, { duration: motion.smooth, travel: 28 }), 96)
  assert.equal(from.opacity, position)
  assert.ok(peak.opacity > from.opacity && peak.opacity <= 1)
  assert.ok(Number(peak.scale) > Number(from.scale))
  assert.ok(parseFloat(peak.translate.slice(2)) < parseFloat(from.translate.slice(2)))
  assert.equal(end.opacity, 0)
  assert.equal(dialog.open, true)
  const finish = exit.onfinish
  finish()
  finish()
  assert.equal(dialog.open, false)
  assert.equal(close.mock.callCount(), 1)
})

test('弹窗卸载再挂载时旧动画不能关闭新窗口或触发旧确认', t => {
  const { dialog, release, close } = fixture(t)
  dialog.effects[0].onfinish()
  dismissDialog(dialog, close)
  const stale = dialog.effects[1].onfinish
  release()
  const unmount = presentDialog(dialog)
  stale()
  assert.equal(dialog.open, true)
  assert.equal(close.mock.callCount(), 0)
  unmount()
})

test('首帧前取消或中途开启减少动态效果会立即完成，焦点不滞留', t => {
  const { dialog, quiet, close } = fixture(t)
  dismissDialog(dialog, close)
  assert.equal(dialog.open, false)
  presentDialog(dialog)
  dialog.effects.at(-1).currentTime = 88
  dismissDialog(dialog, close)
  quiet.matches = true
  quiet.dispatchEvent(new Event('change'))
  assert.equal(dialog.open, false)
  const count = dialog.effects.length
  presentDialog(dialog)
  dismissDialog(dialog, close)
  assert.equal(dialog.effects.length, count)
  assert.equal(close.mock.callCount(), 3)
})
