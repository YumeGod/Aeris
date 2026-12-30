import test from 'node:test'
import assert from 'node:assert/strict'
import { canRegister, loadReceipt, reviewCode, saveReceipt } from '../../src/features/auth/registration.ts'

const code = '0123-4567-89AB-CDEF-0123-4567-89AB-CDEF'
const domain = 'example.test'
const ticket = { code, expiresAt: 1800000000000 }

function tab(t, storage) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'sessionStorage', before)
    else delete globalThis.sessionStorage
  })
}

test('查询码支持分组粘贴，仅接受完整的 32 位十六进制码', () => {
  assert.equal(reviewCode(code), code)
  assert.equal(reviewCode(code.toLowerCase().replaceAll('-', ' \n')), code)
  assert.equal(reviewCode(code.replaceAll('-', '')), code)
  for (const text of ['', code + 'A', code.slice(1), code.replace('F', 'G'), 'https://example.test/?' + code])
    assert.equal(reviewCode(text), undefined)
})

test('本标签页仅保存查询码和有效期，按域名隔离，可忘记、清理损坏和过期记录', t => {
  const records = new Map()
  tab(t, {
    getItem: key => records.get(key),
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key),
  })
  const now = ticket.expiresAt - 1
  saveReceipt(domain, { ...ticket, email: 'person@example.test', message: 'private', name: 'Person' })
  assert.deepEqual(JSON.parse([...records.values()][0]), ticket)
  assert.deepEqual(loadReceipt(domain.toUpperCase(), now), ticket)
  assert.equal(loadReceipt('another.test', now), undefined)
  saveReceipt(domain)
  assert.equal(records.size, 0)
  saveReceipt(domain, ticket)
  // A late approval may extend the grant up to seven days beyond the original date.
  assert.deepEqual(loadReceipt(domain, ticket.expiresAt + 1), ticket)
  assert.equal(loadReceipt(domain, ticket.expiresAt + 7 * 86400000), undefined)
  assert.equal(records.size, 0)
  for (const invalid of ['{', '{}', JSON.stringify({ code: 'bad', expiresAt: ticket.expiresAt }), JSON.stringify({ code })]) {
    saveReceipt(domain, ticket)
    records.set([...records.keys()][0], invalid)
    assert.equal(loadReceipt(domain, now), undefined)
    assert.equal(records.size, 0)
  }
})

test('禁用本地存储时仍可手动查进度', t => {
  const denied = () => { throw Error('Storage disabled') }
  tab(t, { getItem: denied, setItem: denied, removeItem: denied })
  assert.equal(loadReceipt(domain), undefined)
  assert.doesNotThrow(() => saveReceipt(domain, ticket))
  assert.doesNotThrow(() => saveReceipt(domain))
  assert.equal(reviewCode(code), code)
})

test('只有通过审核且尚未过期、未暂停的申请可以设密注册', () => {
  const approved = { status: 'approved', expiresAt: ticket.expiresAt }
  const now = approved.expiresAt - 1
  assert.equal(canRegister(approved, now), true)
  assert.equal(canRegister(approved, approved.expiresAt), false)
  assert.equal(canRegister({ ...approved, paused: true }, now), false)
  assert.equal(canRegister(undefined, now), false)
  for (const status of ['pending', 'used', 'rejected', 'revoked', 'expired'])
    assert.equal(canRegister({ ...approved, status }, now), false)
})
