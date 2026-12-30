import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleInertia } from '../../src/motion/inertia.ts'
import { formFlight } from '../../src/motion/loginMotion.ts'

const login = { width: 424, height: 512, y: 110 }
const setup = { width: 520, height: 824, y: 18 }

function sample(shape, dest, ms) {
  const { position, velocity } = sampleInertia(shape.flight, ms)
  return {
    box: {
      width: dest.width + 2 * shape.w * position,
      height: dest.height + 2 * shape.h * position,
      y: dest.y + (shape.y - shape.h) * position,
    },
    speed: [shape.w, shape.h, shape.y].map(delta => delta * velocity),
  }
}

test('登录卡片快速切换表单时，宽高与中心点同时延续速度，刹车中可再次反向', () => {
  let dest = setup
  let shape = formFlight(login, dest, 540)
  for (const elapsed of [95, 40, 70, 100, 280]) {
    const before = sample(shape, dest, elapsed)
    dest = dest === login ? setup : login
    shape = formFlight(before.box, dest, 540, shape, elapsed)
    const after = sample(shape, dest, 0)
    const end = sample(shape, dest, shape.flight.duration)
    for (const key of ['width', 'height', 'y']) {
      assert.ok(Math.abs(after.box[key] - before.box[key]) < .001)
      assert.ok(Math.abs(end.box[key] - dest[key]) < .001)
    }
    before.speed.forEach((v, i) => assert.ok(Math.abs(after.speed[i] - v) < .00001))
    if (elapsed === 95) assert.ok(sample(shape, dest, 33).speed[1] > 0)
  }
})

test('同尺寸表单切换和上一段动画已结束时不沿用先前速度', () => {
  const old = formFlight(login, setup, 480)
  for (const [from, ms] of [[login, 40], [setup, 480]]) {
    const next = formFlight(from, login, 480, old, ms)
    assert.equal(next.flight.coast, undefined)
    assert.deepEqual(sample(next, login, next.flight.duration).box, login)
  }
})
