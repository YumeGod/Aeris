import test from 'node:test'
import assert from 'node:assert/strict'
import { frameBudget } from '../../src/glass/renderer/frameBudget.ts'

const full = 2_100_000
const frame = 1000 / 60

function surface() {
  const budget = frameBudget()
  let now = 0
  function draw(ms, cost = 1, pixels = full) {
    now += ms
    return budget.scale(now, pixels, cost)
  }
  return { draw, rest: budget.rest }
}

test('steady 60 and 120 Hz keep the full surface, including heavier reader frames', () => {
  const { draw } = surface()
  for (const dt of [frame, frame / 2]) {
    for (let i = 0; i < 90; i++) assert.equal(draw(dt, i % 2 ? 1.72 : 1), 1)
  }
})

test('one expensive click, a background tab and short isolated gestures never ratchet down quality', () => {
  const { draw, rest } = surface()
  for (let i = 0; i < 10; i++) {
    assert.equal(draw(1800), 1)
    for (let j = 0; j < 14; j++) assert.equal(draw(j === 3 ? 160 : frame), 1)
    rest()
  }
})

test('a sustained slow animation adjusts working pixels once per window and retains headroom across a reversal', () => {
  const { draw } = surface()
  for (let i = 0; i < 12; i++) assert.equal(draw(frame * 2), 1)
  const list = draw(frame * 2)
  assert.ok(list > .55 && list < .8)
  const split = draw(frame, 1.46)
  assert.ok(split < list)
  assert.equal(draw(frame), list)
  for (let i = 0; i < 36; i++) assert.equal(draw(frame), list)
})

test('the frame cost includes the entire window, not just the last view before switching', () => {
  const a = surface(), b = surface()
  for (let i = 0; i < 12; i++) {
    a.draw(30, i < 6 ? 1 : 1.72)
    b.draw(30, i < 6 ? 1.72 : 1)
  }
  assert.equal(a.draw(30), b.draw(30))
})

test('extreme pressure respects the sampling floor and smaller canvases never upscale', () => {
  const { draw } = surface()
  for (let i = 0; i < 96; i++) draw(95)
  assert.ok(Math.abs(draw(frame) ** 2 * full - 640_000) < 1)
  assert.equal(draw(frame, 1.72, 390 * 844), 1)
})

test('recovery waits for a pause, even after a long sequence of clean frames', () => {
  const { draw, rest } = surface()
  for (let i = 0; i < 13; i++) draw(frame * 2)
  const low = draw(frame)
  for (let i = 0; i < 400; i++) assert.equal(draw(frame), low)
  rest()
  assert.ok(draw(500) > low)
})
