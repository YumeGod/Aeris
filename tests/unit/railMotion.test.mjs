import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupFlight, groupOffset, groupTravel, sampleGroup } from '../../src/motion/railMotion.ts'

const list = { before: 301, after: 66, viewport: 388, full: 19 * 32, scroll: 0, row: 32 }

test('文件夹超过视口后，标签只滑出可见区域，增加屏外行不会加快起步', () => {
  const layout = groupTravel(list, true)
  assert.deepEqual(groupTravel({ ...list, full: 100 * 32 }, true), layout)
  assert.equal(layout.travel, 105)
  assert.equal(layout.opened, 0)
  assert.equal(groupTravel({ ...list, full: 64 }, true).travel, 64)
  const first = sampleGroup(groupFlight(true, layout), 1000 / 60)
  assert.ok(first.position > 0 && first.position * layout.travel < 3)
})

test('已滚动的长目录收起时标签持续上滑，滚动归零前后没有卡顿或反弹', () => {
  const scroll = 91
  const track = groupTravel({ ...list, scroll }, false)
  const { travel, slack, closed, opened } = track
  assert.deepEqual([travel, slack, closed, opened], [196, 21, 0, scroll])
  let last = Infinity
  for (let height = travel; height >= 0; height--) {
    const top = groupOffset(height, track)
    assert.ok(top >= 0 && top <= Math.max(0, height - slack))
    assert.ok(height - top < last)
    if (height <= slack) assert.equal(top, 0)
    last = height - top
  }
})

test('标题靠近下沿时，展开会留出预览空间，同时不超出短列表的滚动范围', () => {
  const short = { ...list, viewport: 200, before: 193, after: 0, row: 44 }
  const track = groupTravel(short, true)
  assert.ok(track.opened + short.viewport - short.before >= 2 * short.row)
  assert.ok(track.travel - track.opened > short.viewport - short.before)
  assert.equal(groupTravel({ ...short, full: 44 }, true).opened, 37)
  assert.equal(groupOffset(track.travel, track), track.opened)
})

test('快速往返时每次折返接续当前高度与速度，最终准确停在展开位置', () => {
  const track = groupTravel(list, true)
  let flight = groupFlight(true, track)
  for (const elapsed of [120, 40, 78, 65]) {
    const mid = sampleGroup(flight, elapsed)
    flight = groupFlight(!flight.move.to, track, flight, elapsed)
    const start = sampleGroup(flight, 0)
    assert.ok(Math.abs(start.position - mid.position) < 1e-6)
    assert.ok(Math.abs(start.velocity - mid.velocity) < 1e-6)
  }
  assert.deepEqual(sampleGroup(flight, flight.duration), { position: 1, velocity: 0 })
})

test('快速折返时沿原方向减速数帧，行程受限，回程无二次回弹', () => {
  for (const opening of [true, false]) {
    const track = groupTravel({ ...list, scroll: 91 }, opening)
    const direction = opening ? 1 : -1
    const first = groupFlight(opening, track)
    for (const elapsed of [60, 100, 120, 220]) {
      const back = groupFlight(!opening, track, first, elapsed)
      const { duration: stop } = back.coast
      assert.ok(stop >= 45 && stop <= 80)
      const at = t => sampleGroup(back, t)
      assert.ok(at(33).velocity * direction > 0)
      const extra = track.travel * (at(stop).position - at(0).position) * direction
      assert.ok(extra > 1 && extra <= 16.001)
      assert.ok(Math.abs(at(stop).velocity) < 1e-6)
      for (let t = stop; t < back.duration; t += 8) {
        const { position, velocity } = at(t)
        assert.ok(position >= 0 && position <= 1 && velocity * direction <= 0)
      }
    }
  }
})

test('滚动中的侧栏在收起一半后重新展开，标签和滚动位置同时延续惯性', () => {
  const track = groupTravel({ ...list, scroll: 91 }, false)
  const closing = groupFlight(false, track)
  const opening = groupFlight(true, track, closing, 120)
  const at = t => {
    const height = sampleGroup(opening, t).position * track.travel
    const scroll = groupOffset(height, track)
    return { scroll, label: height - scroll }
  }
  assert.ok(at(33).scroll < at(0).scroll)
  assert.ok(at(33).label < at(0).label)
  assert.ok(at(180).label > at(33).label)
  assert.equal(at(opening.duration).scroll, 91)
})
