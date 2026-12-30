import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldFlight, inertiaEase, sampleInertia } from '../../src/motion/inertia.ts'
import { cssCurve } from '../../src/motion/motion.ts'
import { inertiaTiming, redirect, synchronize } from '../../src/motion/transitionTiming.ts'

test('双栏折返优先保留减速段，不支持分段曲线时回退到同一时长的贝塞尔曲线', t => {
  const current = sampleInertia(foldFlight(true, 240), 156)
  const flight = foldFlight(false, 240, current)
  const easing = inertiaEase(flight)
  assert.match(easing, /^linear\(/)
  let supported = true
  globalThis.CSS = {
    supports(property, value) {
      assert.equal(property, 'animation-timing-function')
      assert.equal(value, easing)
      return supported
    },
  }
  t.after(() => { delete globalThis.CSS })
  assert.deepEqual(inertiaTiming(flight), { duration: flight.duration, easing })
  supported = false
  assert.deepEqual(inertiaTiming(flight), { duration: flight.duration, easing: cssCurve(flight.move.curve) })
})

test('侧栏和列表共用同一帧起点，折返时消除浏览器保留的旧缓动和入场延时', t => {
  globalThis.document = { timeline: { currentTime: 123.5 } }
  globalThis.KeyframeEffect = class {
    frames = [{ easing: 'ease-out', opacity: 0 }, { easing: 'linear', opacity: 1 }]
    getKeyframes() { return this.frames.map(frame => ({ ...frame })) }
    setKeyframes(frames) { this.frames = frames }
    updateTiming(timing) { this.timing = timing }
  }
  t.after(() => {
    delete globalThis.KeyframeEffect
    delete globalThis.document
  })
  const rail = { effect: new globalThis.KeyframeEffect() }
  const list = {}
  const curve = { duration: 280, easing: 'ease-out' }
  redirect(rail, curve, 35)
  synchronize(list)
  assert.equal(list.startTime, 123.5)
  assert.equal(rail.startTime, list.startTime)
  assert.deepEqual(rail.effect.frames, [{ easing: 'linear', opacity: 0 }, { easing: 'linear', opacity: 1 }])
  assert.deepEqual(rail.effect.timing, { ...curve, delay: 35 })
  redirect(rail, curve)
  assert.equal(rail.effect.timing.delay, 0)
  globalThis.document.timeline.currentTime = null
  synchronize(list)
  assert.equal(list.startTime, 123.5)
})
