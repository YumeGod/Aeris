import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createVault } from '../../server/storage/vault.mjs'

const login = 'imap:fixture-user@example.test'
const password = 'Aeris 独立测试密码'
const record = {
  id: 'mail-' + 'a'.repeat(32),
  profile: { email: 'fixture-user@example.test', name: '本机测试用户', imapPort: 993 },
  password: 'private-upstream-password',
}
const oauth = {
  id: 'mail-' + 'b'.repeat(32),
  profile: { ...record.profile, provider: 'google' },
  refreshToken: 'private-refresh-token',
}
const denied = { status: 401, code: 'BAD_LOGIN' }

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'aeris-accounts-'))
  const masterKey = randomBytes(32).toString('base64')
  const handles = []
  t.after(() => {
    for (const handle of handles.reverse()) handle.close()
    rmSync(directory, { recursive: true, force: true })
  })
  function open(key = masterKey) {
    const vault = createVault({ directory, masterKey: key })
    handles.push(vault)
    return vault
  }
  function inspect() {
    const db = new DatabaseSync(join(directory, 'aeris.sqlite'))
    handles.push(db)
    return db
  }
  return { open, inspect, directory }
}

test('注册持久化调用时的记录，独立密码与上游授权码分离，错误主密钥无法打开', async (t) => {
  const { open } = fixture(t)
  const vault = open()
  assert.equal(vault.hasLogin(login), false)
  const source = structuredClone(record)
  const pending = vault.registerLogin(login, password, source)
  source.profile.name = '保存后的改动'
  assert.equal(await pending, undefined)
  assert.equal(vault.hasLogin(login), true)
  assert.equal(vault.hasLogin('other:' + login), false)
  vault.close()
  assert.throws(() => open(randomBytes(32).toString('base64')))
  const reopened = open()
  assert.deepEqual(await reopened.loginWithPassword(login, password), record)
  await assert.rejects(reopened.loginWithPassword(login, record.password), denied)
})

test('未知登录名和错误密码使用相同的公开错误，且不泄露输入内容', async (t) => {
  const vault = fixture(t).open()
  await vault.registerLogin(login, password, record)
  const messages = []
  for (const name of [login, 'unknown:local-user']) {
    await assert.rejects(vault.loginWithPassword(name, 'private-wrong'), (err) => {
      assert.equal(err.status, 401)
      assert.equal(err.code, 'BAD_LOGIN')
      assert.ok(err.publicMessage)
      assert.doesNotMatch(err.stack + JSON.stringify(err), /private-|fixture-user|unknown:local-user/)
      messages.push(err.publicMessage)
      return true
    })
  }
  assert.equal(messages[0], messages[1])
})

test('两个独立数据库连接并行注册同名账号，只有首个成功写入的记录可登录', async (t) => {
  const { open } = fixture(t)
  const a = open(),
    b = open()
  const other = { ...record, password: 'private-second-credential' }
  const attempts = await Promise.allSettled([
    a.registerLogin(login, password, record),
    b.registerLogin(login, password + '2', other),
  ])
  const winner = attempts.findIndex((result) => result.status === 'fulfilled')
  assert.notEqual(winner, -1)
  const duplicate = attempts[1 - winner]
  assert.equal(duplicate.status, 'rejected')
  assert.equal(duplicate.reason.status, 409)
  assert.equal(duplicate.reason.code, 'ACCOUNT_EXISTS')
  assert.deepEqual(
    await a.loginWithPassword(login, winner === 0 ? password : password + '2'),
    winner === 0 ? record : other,
  )
})

test('更新凭据需要原密码，失败时不覆盖旧记录，成功后仍使用相同独立密码', async (t) => {
  const vault = fixture(t).open()
  await vault.registerLogin(login, password, record)
  const updated = { ...record, password: 'private-new-credential' }
  await assert.rejects(vault.replaceLogin(login, 'private-wrong', updated), denied)
  await assert.rejects(vault.replaceLogin('other:unknown', password, updated), denied)
  assert.deepEqual(await vault.loginWithPassword(login, password), record)
  await vault.replaceLogin(login, password, updated)
  assert.deepEqual(await vault.loginWithPassword(login, password), updated)
})

test('OAuth 令牌的旧值仅可使用一次，登录进行中也能读到另一连接刚轮换的令牌', async (t) => {
  const { open } = fixture(t)
  const a = open(),
    b = open()
  const name = 'google:local-user'
  await a.registerLogin(name, password, oauth)
  const inFlight = a.loginWithPassword(name, password)
  assert.equal(b.rotateToken(name, oauth.refreshToken, 'private-new'), true)
  assert.equal(a.rotateToken(name, oauth.refreshToken, 'private-stale'), false)
  assert.equal(b.rotateToken(name, 'private-new', ''), false)
  assert.equal(b.rotateToken('missing', oauth.refreshToken, 'private-another'), false)
  assert.deepEqual(await inFlight, { ...oauth, refreshToken: 'private-new' })
  a.close()
  b.close()
  assert.deepEqual(await open().loginWithPassword(name, password), { ...oauth, refreshToken: 'private-new' })
})

test('官方重新授权只接受已有令牌的同一账户，不能把手动登录改为 OAuth', async (t) => {
  const vault = fixture(t).open()
  assert.equal(vault.reauthorize('missing', oauth.id, 'private-new'), false)
  for (const provider of ['google', 'microsoft']) {
    const name = provider + ':local-user'
    const existing = { ...oauth, profile: { ...oauth.profile, provider } }
    await vault.registerLogin(name, password, existing)
    assert.equal(vault.reauthorize(name, record.id, 'private-wrong'), false)
    assert.equal(vault.reauthorize(name, existing.id, ''), false)
    assert.equal(vault.reauthorize(name, existing.id, 'private-renewed'), true)
    assert.equal(vault.rotateToken(name, existing.refreshToken, 'private-stale'), false)
    assert.deepEqual(await vault.loginWithPassword(name, password), {
      ...existing,
      refreshToken: 'private-renewed',
    })
  }
  const withoutToken = { id: oauth.id, profile: oauth.profile }
  await vault.registerLogin('google:no-token', password, withoutToken)
  assert.equal(vault.reauthorize('google:no-token', oauth.id, 'private-wrong'), false)
  await vault.registerLogin(login, password, record)
  assert.equal(vault.reauthorize(login, record.id, 'private-wrong'), false)
  assert.equal(vault.rotateToken(login, undefined, 'private-wrong'), false)
  await vault.registerLogin('other:provider', password, { ...oauth, profile: { provider: 'other' } })
  assert.equal(vault.reauthorize('other:provider', oauth.id, 'private-wrong'), false)
})

test('不同账户的盐和密文独立，数据库与 WAL 均不包含登录名、密码、邮箱或令牌明文', async (t) => {
  const { open, inspect, directory } = fixture(t)
  const vault = open()
  const name = 'google:separate-account'
  await vault.registerLogin(login, password, record)
  await vault.registerLogin(name, password, oauth)
  const db = inspect()
  const [first, second] = db.prepare('SELECT * FROM logins ORDER BY rowid').all()
  assert.notDeepEqual(first.salt, second.salt)
  assert.notDeepEqual(first.verifier, second.verifier)
  db.exec('PRAGMA wal_checkpoint(FULL)')
  for (const file of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, file))
    for (const value of [
      login,
      name,
      record.profile.email,
      record.profile.name,
      password,
      record.password,
      oauth.refreshToken,
    ]) {
      assert.equal(bytes.includes(value), false)
    }
  }
  assert.deepEqual(await vault.loginWithPassword(name, password), oauth)
  assert.deepEqual(await vault.loginWithPassword(login, password), record)
})

test('跨账号替换密文、盐或校验值都不能冒用账户，损坏记录不能被密码更新覆盖', async (t) => {
  const { open, inspect } = fixture(t)
  const vault = open()
  const name = 'google:other'
  await vault.registerLogin(login, password, record)
  await vault.registerLogin(name, password, oauth)
  const db = inspect()
  const [a, b] = db.prepare('SELECT * FROM logins ORDER BY rowid').all()
  const swap = db.prepare('UPDATE logins SET sealed=?, salt=?, verifier=? WHERE login=?')
  swap.run(b.sealed, a.salt, a.verifier, a.login)
  await assert.rejects(vault.loginWithPassword(login, password), denied)
  await assert.rejects(vault.replaceLogin(login, password, oauth), denied)
  swap.run(b.sealed, b.salt, b.verifier, a.login)
  await assert.rejects(vault.loginWithPassword(login, password), denied)
  a.sealed[12] ^= 1
  swap.run(a.sealed, a.salt, a.verifier, a.login)
  await assert.rejects(vault.loginWithPassword(login, password), denied)
  assert.deepEqual(await vault.loginWithPassword(name, password), oauth)
})

test('无效和过长的字段或不可序列化记录不会写入账户', async (t) => {
  const vault = fixture(t).open()
  const cyclic = {}
  cyclic.self = cyclic
  for (const bad of [null, 42, '', 'x'.repeat(1025)]) {
    await assert.rejects(vault.registerLogin(bad, password, record), { status: 400 })
    await assert.rejects(vault.registerLogin(login, bad, record), { status: 400 })
  }
  for (const item of [null, [], cyclic, { body: '文'.repeat(44 * 1024) }]) {
    await assert.rejects(vault.registerLogin(login, password, item), { status: 400 })
  }
  assert.equal(vault.hasLogin(login), false)
})

test('异步注册期间关闭数据库不会写入损坏凭据，重开后仍可正常注册', async (t) => {
  const { open } = fixture(t)
  const vault = open()
  const pending = vault.registerLogin(login, password, record)
  vault.close()
  await assert.rejects(pending)
  const next = open()
  assert.equal(next.hasLogin(login), false)
  await next.registerLogin(login, password, record)
  assert.equal(next.hasLogin(login), true)
})

test('多个连接共用有界的密码计算队列，高峰过后可再次处理登录', async (t) => {
  const { open } = fixture(t)
  const vaults = [open(), open()]
  const jobs = Array.from({ length: 11 }, (_, i) =>
    vaults[i % 2].registerLogin('login:' + i, password, record),
  )
  const results = await Promise.allSettled(jobs)
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 10)
  const error = results.find((result) => result.status === 'rejected').reason
  assert.equal(error.status, 429)
  assert.equal(error.code, 'RATE_LIMIT')
  assert.deepEqual(await vaults[0].loginWithPassword('login:0', password), record)
})
