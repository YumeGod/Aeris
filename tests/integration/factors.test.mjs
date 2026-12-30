import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { URI } from 'otpauth'
import { createFactors } from '../../server/auth/factors.mjs'
import { createVault } from '../../server/storage/vault.mjs'

const user = 'person+mail@example.test'
const invalid = { status: 400, code: 'FACTOR_INVALID' }
const expired = { status: 400, code: 'FACTOR_EXPIRED' }
const enabled = { status: 409, code: 'FACTOR_ENABLED' }
const off = { enabled: false, remaining: 0 }

function fixture(t) {
  let time = 1_234_567_890_000
  t.mock.method(Date, 'now', () => time)
  const records = new Map()
  const read = key => records.get(key) ?? {}
  const write = t.mock.fn((key, changes) => records.set(key, { ...read(key), ...changes }))
  const factors = createFactors({ read, write })
  t.after(() => factors.close())
  return { factors, read, write, clock(seconds) { time = seconds * 1000 } }
}

// Last six digits of the SHA-1 vectors in RFC 6238, Appendix B.
const vector = { secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', backups: [], counter: 0 }
test('动态验证码兼容 RFC 6238，保留前导零，拒绝重复时间步及时间回退', t => {
  const { factors, clock, write } = fixture(t)
  write(user, { factor: vector })
  for (const [time, token] of [
    [59, '287082'], [1111111109, '081804'], [1111111111, '050471'],
    [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130'],
  ]) {
    clock(time)
    assert.deepEqual(factors.verify(user, token), { backup: false })
    assert.throws(() => factors.verify(user, token), invalid)
  }
  clock(59)
  assert.throws(() => factors.verify(user, '287082'), invalid)
})

test('仅容许前后一个时间步，使用超前验证码后不能退回上一时间步', t => {
  const { factors, write, clock } = fixture(t)
  for (const skew of [-60, -30, 0, 30, 60]) {
    write(user, { factor: vector })
    clock(1111111111 + skew)
    if (Math.abs(skew) === 60) assert.throws(() => factors.verify(user, '050471'), invalid)
    else {
      assert.deepEqual(factors.verify(user, '050 471'), { backup: false })
      assert.throws(() => factors.verify(user, '081804'), invalid)
    }
  }
})

test('设置须持当前身份的有效凭据，重新申请、取消、五分钟超时或关闭后失效', t => {
  const { factors, write, clock } = fixture(t)
  const first = factors.begin(user)
  assert.ok(/^[A-Z2-7]{32}$/.test(first.secret))
  assert.ok(!first.uri.includes(first.setup))
  const otp = URI.parse(first.uri)
  assert.equal(otp.label, user)
  assert.equal(otp.issuer, 'Aeris')
  assert.equal(otp.digits, 6)
  assert.equal(otp.period, 30)
  assert.ok(otp.secret.base32 === first.secret)
  const proof = { setup: first.setup, code: otp.generate() }
  const admin = factors.begin('admin')
  assert.equal(URI.parse(admin.uri).label, 'Aeris Admin')
  assert.throws(() => factors.confirm('admin', proof), expired)
  assert.throws(() => factors.confirm(user, { setup: first.setup, code: '0000' }), invalid)
  assert.throws(() => factors.confirm(user, null), expired)
  const replacement = factors.begin(user)
  assert.ok(replacement.setup !== first.setup && replacement.secret !== first.secret)
  assert.throws(() => factors.confirm(user, proof), expired)
  factors.cancel(user)
  assert.throws(() => factors.confirm(user, replacement), expired)
  clock(1234567890 + 300)
  const code = URI.parse(admin.uri).generate()
  assert.throws(() => factors.confirm('admin', { setup: admin.setup, code }), expired)
  const last = factors.begin(user)
  factors.close()
  assert.throws(() => factors.confirm(user, last), expired)
  assert.deepEqual(factors.status(user), off)
  assert.throws(() => factors.verify(user, proof.code), invalid)
  assert.equal(write.mock.callCount(), 0)
})

test('确认后仅返回十组一次性恢复码，换发作废旧码，关闭保持其他身份元数据', t => {
  const { factors, read, write } = fixture(t)
  write(user, { name: '测试', recovery: { digest: 'private' } })
  const { setup, uri } = factors.begin(user)
  const proof = { setup, code: URI.parse(uri).generate() }
  const confirmed = factors.confirm(user, proof)
  assert.deepEqual(Object.keys(confirmed), ['codes'])
  const { codes } = confirmed
  assert.equal(codes.length, 10)
  assert.equal(new Set(codes).size, 10)
  assert.ok(codes.every(code => /^(?:[A-F0-9]{5}-){3}[A-F0-9]{5}$/.test(code)))
  assert.ok(codes.every(code => !JSON.stringify(read(user)).includes(code.replaceAll('-', ''))))
  assert.deepEqual(factors.status(user), { enabled: true, remaining: 10 })
  assert.throws(() => factors.begin(user), enabled)
  assert.throws(() => factors.confirm(user, proof), enabled)
  assert.throws(() => factors.verify('admin', codes[0]), invalid)
  for (const value of [null, 123456, ['123456'], '１２３４５６', 'a'.repeat(65), '01234567', '1\0']) {
    assert.throws(() => factors.verify(user, value), invalid)
  }
  assert.deepEqual(factors.verify(user, codes[0].toLowerCase().replaceAll('-', ' ')), { backup: true })
  assert.throws(() => factors.rotate(user, codes[0]), invalid)
  assert.throws(() => factors.disable(user, codes[0]), invalid)
  assert.equal(factors.status(user).remaining, 9)
  const fresh = factors.rotate(user, codes[1])
  for (const code of codes) assert.throws(() => factors.verify(user, code), invalid)
  assert.equal(factors.status(user).remaining, 10)
  assert.deepEqual(factors.disable(user, fresh.codes[0]), { ok: true })
  assert.deepEqual(factors.status(user), off)
  assert.equal(read(user).name, '测试')
  assert.equal(read(user).recovery.digest, 'private')
  assert.throws(() => factors.verify(user, fresh.codes[1]), invalid)
  assert.throws(() => factors.confirm(user, proof), expired)
})

test('验证并换发仅提交一次，写入失败不消耗原凭据，恢复码用完仍须双重验证', t => {
  const { factors, write } = fixture(t)
  write(user, { factor: vector })
  write.mock.mockImplementationOnce(() => { throw Error('write failed') })
  assert.throws(() => factors.rotate(user, '005924'), /write failed/)
  const { codes } = factors.rotate(user, '005924')
  assert.equal(write.mock.callCount(), 3)
  assert.throws(() => factors.disable(user, '005924'), invalid)
  for (const code of codes) {
    assert.deepEqual(factors.verify(user, code), { backup: true })
    assert.throws(() => factors.verify(user, code), invalid)
  }
  assert.deepEqual(factors.status(user), { enabled: true, remaining: 0 })
})

test('重启后保留验证状态及已使用的时间步和恢复码，账户库中不出现明文', t => {
  const root = mkdtempSync(join(tmpdir(), 'aeris-factors-'))
  const directory = join(root, 'account')
  const masterKey = randomBytes(32).toString('base64')
  let vault
  function open() {
    vault = createVault({ directory, masterKey })
    return createFactors({ read: vault.identityData, write: vault.identityData })
  }
  t.after(() => { vault?.close(); rmSync(root, { recursive: true, force: true }) })
  const initial = open()
  const { secret, uri, setup } = initial.begin(user)
  const { codes } = initial.confirm(user, { setup, code: URI.parse(uri).generate() })
  initial.verify(user, codes[0])
  vault.identityData('admin', { factor: vector })
  t.mock.method(Date, 'now', () => 1234567890000)
  initial.verify('admin', '005924')
  for (const file of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, file))
    for (const text of [user, secret, setup, vector.secret, ...codes]) assert.ok(!bytes.includes(text))
  }
  initial.close()
  vault.close()
  const restored = open()
  assert.deepEqual(restored.status(user), { enabled: true, remaining: 9 })
  assert.throws(() => restored.verify(user, codes[0]), invalid)
  assert.throws(() => restored.verify('admin', '005924'), invalid)
  restored.disable(user, codes[1])
  assert.ok(!Object.hasOwn(vault.identityData(user), 'factor'))
  assert.equal(restored.status('admin').enabled, true)
  restored.close()
})
