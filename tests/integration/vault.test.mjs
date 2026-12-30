import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createVault } from '../../server/storage/vault.mjs'

const account = 'mail-' + 'a'.repeat(32)
const other = 'mail-' + 'b'.repeat(32)
const request = 'draft-1:123'
const digest = 'd'.repeat(64)
const delivery = { internetId: '<id@example.test>', rejected: ['recipient@example.test'] }
const conflict = { status: 409, code: 'CONFLICT' }
const draft = {
  drafts: [{ id: 'draft-1', subject: '周末出游', body: '仅供本地测试的未发送草稿' }],
  tags: [{ id: 'a', name: '个人' }],
  labels: { 'inbox:1:2': ['a'] },
  prefs: { background: 'aurora' },
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'aeris-vault-'))
  const directory = join(root, 'private')
  const path = join(directory, 'aeris.sqlite')
  const masterKey = randomBytes(32).toString('base64')
  const handles = []
  t.after(() => {
    for (const handle of handles.reverse()) handle.close()
    rmSync(root, { recursive: true, force: true })
  })
  function open(key = masterKey) {
    const vault = createVault({ directory, masterKey: key })
    handles.push(vault)
    return vault
  }
  function inspect() {
    const db = new DatabaseSync(path)
    handles.push(db)
    return db
  }
  return { directory, masterKey, open, inspect }
}

const login = 'external/user@example.test'
const password = 'test-original-login-secret'
const nextPassword = 'test-updated-login-secret'
const badLogin = { status: 401, code: 'BAD_LOGIN' }

test('修改登录密码轮换盐和密文，保留上游授权码与账户快照，重启后仅接受新密码', async (t) => {
  const { open, inspect, directory } = fixture(t)
  const vault = open()
  const record = { id: account, profile: { email: 'user@example.test' }, password: 'private-test-app-code' }
  await vault.registerLogin(login, password, record)
  vault.save(account, 0, draft)
  const db = inspect()
  const credentials = db.prepare('SELECT salt, verifier, sealed FROM logins')
  const before = credentials.get()
  const validate = t.mock.fn(value => assert.deepEqual(value, record))
  await vault.changePassword(login, password, nextPassword, validate)
  assert.equal(validate.mock.callCount(), 1)
  const after = credentials.get()
  for (const field of ['salt', 'verifier', 'sealed']) assert.notDeepEqual(after[field], before[field])
  db.exec('PRAGMA wal_checkpoint(FULL)')
  for (const file of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, file))
    for (const secret of [login, password, nextPassword, record.password]) assert.equal(bytes.includes(secret), false)
  }
  vault.close()
  const again = open()
  await assert.rejects(again.loginWithPassword(login, password), badLogin)
  await assert.rejects(again.replaceLogin(login, password, { id: other }), badLogin)
  assert.deepEqual(await again.loginWithPassword(login, nextPassword), record)
  assert.deepEqual(again.read(account), { version: 1, data: draft })
})

test('原密码错误、新密码无效或写入前会话失效时保留原凭据', async (t) => {
  const { open, inspect } = fixture(t)
  const vault = open()
  await vault.registerLogin(login, password, { name: '本机测试' })
  const credentials = inspect().prepare('SELECT * FROM logins')
  const before = credentials.get()
  const validate = t.mock.fn(() => { throw Object.assign(new Error(), { code: 'DISCONNECTED' }) })
  await assert.rejects(vault.changePassword(login, 'wrong', nextPassword, validate), badLogin)
  for (const value of ['', password, null, 'x'.repeat(1025)]) {
    await assert.rejects(vault.changePassword(login, password, value, validate), { code: 'INVALID' })
  }
  assert.equal(validate.mock.callCount(), 0)
  await assert.rejects(vault.changePassword(login, password, nextPassword, validate), { code: 'DISCONNECTED' })
  assert.deepEqual(credentials.get(), before)
})

test('改密期间并行更新的 OAuth 令牌不会丢失，写入前最后发生的更新会触发冲突', async (t) => {
  const { open } = fixture(t)
  const a = open(), b = open()
  const record = { id: account, profile: { provider: 'google' }, refreshToken: 'test-token-1' }
  await a.registerLogin(login, password, record)
  const changing = a.changePassword(login, password, nextPassword, current => {
    assert.equal(current.refreshToken, 'test-token-2')
  })
  assert.equal(b.rotateToken(login, 'test-token-1', 'test-token-2'), true)
  await changing
  assert.deepEqual(await b.loginWithPassword(login, nextPassword), { ...record, refreshToken: 'test-token-2' })
  await assert.rejects(a.changePassword(login, nextPassword, password, () => {
    assert.equal(b.rotateToken(login, 'test-token-2', 'test-token-3'), true)
  }), conflict)
  assert.deepEqual(await a.loginWithPassword(login, nextPassword), { ...record, refreshToken: 'test-token-3' })
})

test('并发使用同一原密码改密时仅一个写入成功', async (t) => {
  const { open } = fixture(t)
  const a = open(), b = open()
  const record = { name: '本机测试' }
  const choices = [nextPassword, nextPassword + '-b']
  await a.registerLogin(login, password, record)
  const results = await Promise.allSettled([a, b].map((vault, i) => vault.changePassword(login, password, choices[i])))
  const winner = results.findIndex(result => result.status === 'fulfilled')
  assert.notEqual(winner, -1)
  assert.equal(results[1 - winner].status, 'rejected')
  assert.ok(['CONFLICT', 'BAD_LOGIN'].includes(results[1 - winner].reason.code))
  assert.deepEqual(await b.loginWithPassword(login, choices[winner]), record)
  await assert.rejects(a.loginWithPassword(login, choices[1 - winner]), badLogin)
})

test('新账户从版本 0 开始，关闭和重开后各自保留独立快照', (t) => {
  const { open } = fixture(t)
  const vault = open()
  assert.equal(vault.healthy(), true)
  assert.deepEqual(vault.read(account), { version: 0, data: null })
  assert.deepEqual(vault.save(account, 0, draft), { version: 1 })
  assert.deepEqual(vault.read(other), { version: 0, data: null })
  const second = { drafts: [], prefs: { theme: 'dark' } }
  assert.deepEqual(vault.save(other, 0, second), { version: 1 })
  const copy = vault.read(account)
  copy.data.drafts[0].body = '未保存'
  assert.deepEqual(vault.read(account), { version: 1, data: draft })
  vault.close()
  assert.equal(vault.healthy(), false)
  assert.throws(() => vault.save(account, 1, second))
  const reopened = open()
  assert.deepEqual(reopened.read(account), { version: 1, data: draft })
  assert.deepEqual(reopened.read(other), { version: 1, data: second })
})

test('SQLite 和 WAL 使用私有权限，文件中没有明文快照或主密钥', (t) => {
  const { directory, masterKey, open, inspect } = fixture(t)
  const vault = open()
  vault.save(account, 0, draft)
  const db = inspect()
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  db.exec('PRAGMA wal_checkpoint(FULL)')
  const files = readdirSync(directory)
  assert.ok(files.includes('aeris.sqlite'))
  assert.ok(files.includes('aeris.sqlite-wal'))
  if (process.platform !== 'win32') assert.equal(statSync(directory).mode & 0o777, 0o700)
  for (const file of files) {
    const path = join(directory, file)
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
    const bytes = readFileSync(path)
    assert.equal(bytes.includes(draft.drafts[0].body), false)
    assert.equal(bytes.includes(masterKey), false)
    assert.equal(bytes.includes(Buffer.from(masterKey, 'base64')), false)
  }
})

test('两个连接通过版本号原子写入，过期写入和错误的初始版本均报告冲突', (t) => {
  const { open } = fixture(t)
  const a = open(),
    b = open()
  const conflict = (error) => {
    assert.equal(error.code, 'CONFLICT')
    assert.equal(error.status, 409)
    assert.ok(error.publicMessage)
    return true
  }
  assert.throws(() => b.save(other, 1, draft), conflict)
  assert.deepEqual(a.save(account, 0, draft), { version: 1 })
  assert.throws(() => b.save(account, 0, {}), conflict)
  const next = { ...draft, drafts: [] }
  assert.deepEqual(b.save(account, 1, next), { version: 2 })
  assert.throws(() => a.save(account, 1, draft), conflict)
  assert.deepEqual(a.read(account), { version: 2, data: next })
})

test('错误密钥在启动时即被拒绝，旧快照和密钥校验信息仍然有效', (t) => {
  const { open, masterKey } = fixture(t)
  for (const invalid of ['', masterKey + '?', randomBytes(31).toString('base64')]) {
    assert.throws(() => open(invalid))
  }
  const first = open()
  first.close()
  const wrong = randomBytes(32).toString('base64')
  assert.throws(() => open(wrong))
  const ready = open()
  ready.save(account, 0, draft)
  ready.close()
  assert.throws(() => open(wrong))
  assert.deepEqual(open().read(account), { version: 1, data: draft })
})

test('丢失密钥校验信息时拒绝重建，健康检查同时报告失败', (t) => {
  const { open, inspect } = fixture(t)
  const vault = open()
  const db = inspect()
  db.exec('DELETE FROM metadata')
  assert.equal(vault.healthy(), false)
  vault.close()
  assert.throws(() => open())
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM metadata').get().n, 0)
})

test('每次写入使用独立随机 IV，跨账户替换、修改版本和密文损坏均无法读出数据', (t) => {
  const { open, inspect } = fixture(t)
  const vault = open()
  const db = inspect()
  const get = db.prepare('SELECT sealed FROM snapshots WHERE account = ?')
  vault.save(account, 0, draft)
  const first = get.get(account).sealed
  vault.save(account, 1, draft)
  const second = get.get(account).sealed
  assert.notDeepEqual(first.subarray(0, 12), second.subarray(0, 12))
  vault.save(other, 0, { drafts: [] })
  db.prepare('UPDATE snapshots SET sealed=? WHERE account=?').run(first, other)
  assert.throws(() => vault.read(other))
  db.prepare('UPDATE snapshots SET version=3 WHERE account=?').run(account)
  assert.throws(() => vault.read(account))
  second[second.length - 1] ^= 1
  db.prepare('UPDATE snapshots SET version=2, sealed=? WHERE account=?').run(second, account)
  assert.throws(() => vault.read(account))
})

test('按 UTF-8 字节限制快照大小，JSON 编码或超限失败不会改动旧版本', (t) => {
  const { open } = fixture(t)
  const vault = open()
  vault.save(account, 0, draft)
  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(() => vault.save(account, 1, cyclic))
  const large = { text: '文'.repeat(12 * 1024 ** 2) }
  assert.throws(() => vault.save(account, 1, large), { status: 413, code: 'TOO_LARGE' })
  assert.deepEqual(vault.read(account), { version: 1, data: draft })
})

test('两个进程竞争同一投递时只有一个获得首占，未显式关闭连接也不会丢失占位', async (t) => {
  const { open, directory, masterKey } = fixture(t)
  open().close()
  const module = new URL('../../server/storage/vault.mjs', import.meta.url)
  // Exit immediately after beginDelivery, without running any application cleanup.
  const source = `
    import { writeSync } from 'node:fs'
    import { createVault } from ${JSON.stringify(module.href)}
    const [directory, account, request, digest] = process.argv.slice(1)
    const vault = createVault({ directory, masterKey: process.env.VAULT_TEST_KEY })
    writeSync(1, JSON.stringify(vault.beginDelivery(account, request, digest)))
    process.exit(0)
  `
  const claim = async () => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', source, directory, account, request, digest],
      { env: { VAULT_TEST_KEY: masterKey } },
    )
    return JSON.parse(stdout)
  }
  const results = await Promise.all([claim(), claim()])
  assert.deepEqual(results.map((r) => r.fresh).sort(), [false, true])
  const vault = open()
  assert.deepEqual(vault.beginDelivery(account, request, digest), { fresh: false })
  vault.finishDelivery(account, request, digest, delivery)
  vault.close()
  assert.deepEqual(open().beginDelivery(account, request, digest), { fresh: false, result: delivery })
})

test('投递按账户和请求号隔离，摘要不符时既不能确认也不能撤销占位', (t) => {
  const { open } = fixture(t)
  const a = open(),
    b = open()
  const others = [
    [other, request, digest],
    [account, 'draft-2:123', digest],
  ]
  assert.deepEqual(a.beginDelivery(account, request, digest), { fresh: true })
  for (const args of others) assert.deepEqual(b.beginDelivery(...args), { fresh: true })
  const mismatched = [account, request, 'e'.repeat(64)]
  assert.throws(() => b.beginDelivery(...mismatched), conflict)
  assert.throws(() => b.finishDelivery(...mismatched, delivery), conflict)
  assert.throws(() => b.rejectDelivery(...mismatched), conflict)
  assert.deepEqual(a.beginDelivery(account, request, digest), { fresh: false })
  b.finishDelivery(account, request, digest, delivery)
  assert.throws(() => a.beginDelivery(...mismatched), conflict)
  assert.deepEqual(a.beginDelivery(account, request, digest), { fresh: false, result: delivery })
  for (const args of others) assert.deepEqual(b.beginDelivery(...args), { fresh: false })
})

test('保存回执失败仍保留占位，明确拒收后可重试，迟到的拒收不会清除已确认回执', (t) => {
  const { open } = fixture(t)
  const vault = open()
  const args = [account, request, digest]
  assert.throws(() => vault.finishDelivery(...args, delivery), conflict)
  vault.beginDelivery(...args)
  const cyclic = {}
  cyclic.self = cyclic
  assert.throws(() => vault.finishDelivery(...args, cyclic))
  assert.deepEqual(vault.beginDelivery(...args), { fresh: false })
  vault.rejectDelivery(...args)
  assert.deepEqual(vault.beginDelivery(...args), { fresh: true })
  vault.finishDelivery(...args, delivery)
  vault.rejectDelivery(...args)
  assert.throws(() => vault.finishDelivery(...args, {}), conflict)
  assert.deepEqual(vault.beginDelivery(...args), { fresh: false, result: delivery })
})

test('回执不泄露收件人，跨账户、跨请求替换及密文损坏均不得触发重新发送', (t) => {
  const { open, inspect, directory } = fixture(t)
  const vault = open()
  const db = inspect()
  const source = [account, request, digest]
  const swapped = [
    [other, request, digest],
    [account, 'draft-2:123', digest],
  ]
  for (const args of [source, ...swapped]) vault.beginDelivery(...args)
  vault.finishDelivery(...source, delivery)
  db.exec('PRAGMA wal_checkpoint(FULL)')
  for (const file of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, file))
    for (const secret of [delivery.internetId, delivery.rejected[0], digest])
      assert.equal(bytes.includes(secret), false)
  }
  const { sealed, expires } = db
    .prepare('SELECT sealed, expires FROM deliveries WHERE account=? AND request=?')
    .get(account, request)
  const replace = db.prepare('UPDATE deliveries SET sealed=?,expires=? WHERE account=? AND request=?')
  for (const args of swapped) {
    replace.run(sealed, expires, args[0], args[1])
    assert.throws(() => vault.beginDelivery(...args), conflict)
  }
  sealed[sealed.length - 1] ^= 1
  replace.run(sealed, expires, account, request)
  assert.throws(() => vault.beginDelivery(...source), conflict)
  assert.throws(() => vault.rejectDelivery(...source), conflict)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deliveries').get().n, 3)
})

test('待确认占位和已接受结果各保留 30 天，查询不会续期，清理不影响账户快照', (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { open, inspect } = fixture(t)
  const vault = open()
  vault.save(account, 0, draft)
  const pending = [account, request, digest],
    accepted = [other, request, digest]
  vault.beginDelivery(...pending)
  vault.beginDelivery(...accepted)
  now += 1000
  vault.finishDelivery(...accepted, delivery)
  now += 30 * 86_400_000 - 1001
  assert.deepEqual(vault.beginDelivery(...pending), { fresh: false })
  assert.deepEqual(vault.beginDelivery(...accepted), { fresh: false, result: delivery })
  now += 1
  assert.deepEqual(vault.beginDelivery(...pending), { fresh: true })
  assert.deepEqual(vault.beginDelivery(...accepted), { fresh: false, result: delivery })
  vault.close()
  now += 1000
  const reopened = open()
  assert.equal(inspect().prepare('SELECT COUNT(*) AS n FROM deliveries').get().n, 1)
  assert.deepEqual(reopened.beginDelivery(...accepted), { fresh: true })
  assert.deepEqual(reopened.read(account), { version: 1, data: draft })
})
