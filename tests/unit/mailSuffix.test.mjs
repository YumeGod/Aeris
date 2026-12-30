import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loginAddress, loginSuffixes } from '../../src/features/auth/mailSuffix.ts'
import { sampleInertia } from '../../src/motion/inertia.ts'
import { resizingDrops, sampleSuffixWidth, suffixDrops, suffixFlight, suffixWidth } from '../../src/motion/suffixMotion.ts'

test('后缀按自有域名、Google、Microsoft、站长预设排列，只包含开启的入口', () => {
  const presets = { 'qq.com': {}, '163.com': {} }
  for (let mask = 0; mask < 16; mask++) {
    const domain = mask & 1 ? 'Company.Example.com' : null
    const providers = []
    if (mask & 4) providers.push('microsoft')
    if (mask & 2) providers.push('google')
    const suffixes = loginSuffixes({ domain, allowImap: !!(mask & 8), presets }, providers)
    assert.deepEqual(suffixes, [
      mask & 1 && 'company.example.com',
      mask & 2 && 'gmail.com',
      mask & 4 && 'outlook.com',
      mask & 8 && 'qq.com',
      mask & 8 && '163.com',
    ].filter(Boolean))
  }
})

test('预设重复时保留首个位置，关闭 Google 授权后仍可选择站长允许的 Gmail 预设', () => {
  const login = {
    domain: 'my.example.com', allowImap: true,
    presets: { 'QQ.COM': {}, 'Gmail.com': {}, 'MY.EXAMPLE.COM': {}, 'qq.com': {} },
  }
  assert.deepEqual(loginSuffixes(login, ['google']), ['my.example.com', 'gmail.com', 'qq.com'])
  assert.deepEqual(loginSuffixes(login, []), ['my.example.com', 'qq.com', 'gmail.com'])
  assert.deepEqual(loginSuffixes({ domain: null, allowImap: true, presets: {} }, []), [])
})

test('只为非空用户名补全后缀，保留长域名和手动输入的地址', () => {
  const domain = 'long-mailbox.subdomain.example.com'
  const [suffix] = loginSuffixes({ domain, allowImap: false, presets: {} }, [])
  assert.equal(loginAddress('  Lin+test  ', suffix), 'Lin+test@' + domain)
  assert.equal(loginAddress('  Lin+test@example.org  ', suffix), 'Lin+test@example.org')
  assert.equal(loginAddress('Lin@', suffix), 'Lin@')
  assert.equal(loginAddress('  ', suffix), '')
  assert.equal(loginAddress('  Lin  ', undefined), 'Lin')
})

test('输入和删除 @ 时可连续折返，保留水滴的位置与速度', () => {
  for (const manual of [true, false]) {
    const flight = suffixFlight(manual, 140)
    const current = sampleInertia(flight, 170)
    const back = suffixFlight(!manual, 140, current)
    const join = sampleInertia(back, 0)
    assert.ok(Math.abs(join.position - current.position) < 1e-6)
    assert.ok(Math.abs(join.velocity - current.velocity) < 1e-6)
    assert.ok(sampleInertia(back, 33).velocity * current.velocity > 0)
    const again = suffixFlight(manual, 140, sampleInertia(back, 12))
    for (let ms = 0; ms < again.duration; ms += 8) {
      const { position } = sampleInertia(again, ms)
      assert.ok(position >= 0 && position <= 1)
    }
    assert.deepEqual(sampleInertia(again, again.duration), { position: +manual, velocity: 0 })
  }
})

test('后缀水滴沿右缘融合，文字收起后不受布局宽度影响，静止时没有额外玻璃层', () => {
  const drop = (phase, width = 128) => suffixDrops(phase, width, 320, 22, 1)
  assert.equal(drop(0), undefined)
  assert.equal(drop(1), undefined)
  for (const width of [65, 128, 190]) {
    const start = drop(.12, width)
    const middle = drop(.42, width)
    assert.ok(start.x + start.rx < start.fixed.x - start.fixed.rx)
    assert.ok(middle.x > start.x && middle.x + middle.rx > middle.fixed.x - middle.fixed.rx)
    assert.ok(middle.pull > 0 && middle.reach > 0)
    assert.deepEqual(drop(.65, width), drop(.65, 0))
    assert.ok(drop(.95, width).alpha < .1)
  }
})

test('连续选择不同长度的域名，左缘继承速度，右端不漂移', () => {
  for (const [start, end] of [[136, 85], [85, 136]]) {
    const first = suffixWidth(start, end)
    for (const ms of [45, 130, 290, 420]) {
      const { position, velocity } = sampleSuffixWidth(first, ms)
      const reverse = suffixWidth(position, start, velocity)
      const handoff = sampleSuffixWidth(reverse, 0)
      assert.ok(Math.abs(handoff.position - position) < .001)
      assert.ok(Math.abs(handoff.velocity - velocity) < .00001)
      assert.ok(sampleSuffixWidth(reverse, 33).velocity * velocity > 0)
      const { duration } = reverse.flight
      assert.deepEqual(sampleSuffixWidth(reverse, duration), { position: start, velocity: 0 })
      for (let i = 0; i <= duration; i += 16) {
        const { position: width } = sampleSuffixWidth(reverse, i)
        const cap = resizingDrops(i / duration, start - position, width, 320, 22, 1)
        assert.ok(width > 80 && width < 141)
        assert.equal(cap.x + cap.rx, 312)
        assert.ok(cap.ry >= 13 && cap.ry <= 18)
      }
    }
  }
})

test('等宽域名也有轻微融合，前后两端不残留高光', () => {
  const same = suffixWidth(114, 114, -.2)
  assert.deepEqual(sampleSuffixWidth(same, 100), { position: 114, velocity: 0 })
  for (const delta of [-40, 0, 40]) {
    const cap = p => resizingDrops(p, delta, 114, 350, 22, 1)
    assert.equal(cap(0).alpha, 0)
    assert.equal(cap(1).alpha, 0)
    const mid = cap(.5)
    assert.ok(mid.alpha > 0 && mid.fixed.alpha > 0 && mid.pull > 0)
    assert.ok(mid.fixed.x < mid.x && mid.fixed.x + mid.fixed.rx > mid.x - mid.rx)
  }
})
