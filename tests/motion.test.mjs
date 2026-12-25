import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachmentShift, fieldDrift, timing, afterglow, foldFlight, sampleFlight, motion, releaseCurve, turnFlight } from '../src/motion.ts'

test('开信和返回途中反向，先沿原方向减速，再停在目标布局', () => {
  for (const open of [true, false]) {
    const outward = foldFlight(open)
    const atTurn = sampleFlight(outward, 174)
    const back = foldFlight(!open, atTurn)
    const first = sampleFlight(back, 0)
    assert.equal(first.position, atTurn.position)
    assert.ok(Math.abs(first.velocity - atTurn.velocity) < 1e-9)
    const coast = sampleFlight(back, 18)
    assert.ok((coast.position - atTurn.position) * atTurn.velocity > 0)
    assert.ok(Math.abs(coast.velocity) < Math.abs(atTurn.velocity))
    assert.ok(sampleFlight(back, back.duration / 2).velocity * atTurn.velocity < 0)
    assert.deepEqual(sampleFlight(back, back.duration), { position: +!open, velocity: 0 })
    assert.ok(back.duration < motion.fold)
  }
})

test('减速时再次折返，连续接住每次转向且不越过左右边界', () => {
  for (const hz of [30, 60, 90, 120, 144]) {
    let flight = foldFlight(true)
    for (const step of [170, 1000 / hz, 1000 / hz, 97, 15, 266, 28, 34, 12, 16]) {
      const current = sampleFlight(flight, step)
      flight = foldFlight(!flight.to, current)
      const incoming = sampleFlight(flight, 0)
      assert.ok(Math.abs(incoming.velocity - current.velocity) < 1e-8)
      assert.equal(incoming.position, current.position)
      for (let ms = 0; ms <= flight.duration; ms += 1000 / hz) {
        const { position } = sampleFlight(flight, ms)
        assert.ok(position >= 0 && position <= 1)
      }
    }
  }
})

test('面板展开与隐藏使用同一个速度单位，在起点或终点折返也不会出现无效曲线', () => {
  const panel = { from: 0, to: 1, duration: motion.smooth, curve: releaseCurve }
  for (const t of [0, 1, 50, 159, 314, 320]) {
    const current = sampleFlight(panel, t)
    const flight = turnFlight(0, current, motion.smooth)
    assert.ok(flight.curve.every(Number.isFinite))
    assert.equal(sampleFlight(flight, 0).position, current.position)
    assert.equal(sampleFlight(flight, flight.duration).position, 0)
  }
})

test('登录卡片切换时玻璃边缘留在双栏间隙和标签间距之内，反向切换保持方向', () => {
  for (const delta of [0.1, 6, 72, 320, 900]) {
    const dx = fieldDrift(delta, 'x'), dy = fieldDrift(delta, 'y')
    assert.ok(dx > 0 && dy > 0)
    assert.equal(fieldDrift(-delta, 'x'), -dx)
    assert.equal(fieldDrift(-delta, 'y'), -dy)
    assert.ok(dx + fieldDrift(delta, 'halfWidth') < 12)
    assert.ok(dy + fieldDrift(delta, 'halfHeight') < 6)
  }
  assert.equal(fieldDrift(0, 'y'), 0)
})

test('附件换行时文件名退隐后才跨行，原行先让位再出现下一项', () => {
  const horizontal = attachmentShift(266, 0, 1, 258)
  const across = attachmentShift(-266, 62, .63, 258)
  assert.equal(across[0].opacity, .63)
  assert.equal(across[0].translate, across[1].translate)
  assert.equal(across[1].opacity, 0)
  assert.equal(across[2].opacity, 0)
  assert.equal(horizontal[0].translate, horizontal[1].translate)
  assert.ok(horizontal[1].offset >= across[1].offset && horizontal[1].offset < across[2].offset)
  assert.deepEqual(across.at(-1), horizontal.at(-1))
})

test('单列附件从当前可见的位置继续上移，不重复播放入场', () => {
  const frames = attachmentShift(0, 38, .71, 258)
  assert.equal(frames[0].translate, '0px 38px')
  assert.ok(frames.every(frame => frame.opacity >= .71))
  assert.equal(frames.at(-1).opacity, 1)
  assert.equal(frames.at(-1).translate, '0 0')
})

test('定稿的黏连与回缩时长，选中行在阅读面板之前收稳', () => {
  assert.equal(timing.hold, 380)
  assert.equal(timing.returnMs, 250)
  assert.equal(afterglow(215).strength, 0)
  assert.ok(afterglow(216).row > 0)
  assert.equal(afterglow(250).panel, 0)
  assert.ok(afterglow(251).panel > 0)
  assert.equal(afterglow(340).panel, 0.25)
})

test('余波在 960 毫秒内持续向外扩散，微光多停留 240 毫秒且没有二次增亮', () => {
  const { returnMs, fadeMs, lingerMs } = timing
  assert.equal(lingerMs, 240)
  assert.equal(fadeMs + lingerMs, 960)
  let last = afterglow(returnMs)
  for (let i = 1; i <= 960; i++) {
    const sample = afterglow(i + returnMs)
    assert.ok(sample.panel > last.panel)
    assert.ok(sample.panelGain <= last.panelGain)
    assert.ok(sample.rowGain <= last.rowGain)
    if (i < 960) assert.ok(sample.panelGain > 0)
    last = sample
  }
  assert.equal(last.strength, 0)
  assert.equal(last.panelGain, 0)
  assert.equal(afterglow(Infinity).strength, 0)
  assert.equal(afterglow(410, 0).strength, 0)
})
