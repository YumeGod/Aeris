import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeVault } from '../../server/api/hosted.mjs'
import { glassMaterial } from '../../src/glass/appearance.ts'
import { applyLoginTheme, loginTheme, rememberLoginTheme } from '../../src/app/loginTheme.ts'
import { defaultPreferences, restorePreferences } from '../../src/domain/model.ts'
import { remoteAccount } from '../../src/services/remote.ts'

const legacy = {
  theme: 'dark', fontSize: 17, density: 'compact', rain: false, background: 'mist',
  transparency: 100, blur: 0,
}

test('登录页初始跟随系统，手动选择只应用到本次登录的邮箱', async t => {
  const memory = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original)
    else delete globalThis.sessionStorage
  })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value),
  } })
  const accounts = [{ id: 'one', prefs: defaultPreferences }, { id: 'two', prefs: legacy }]
  assert.equal(loginTheme().theme, 'system')
  assert.equal(applyLoginTheme(accounts, loginTheme().choice), accounts)
  rememberLoginTheme('dark', true)
  const afterRedirect = await import('../../src/app/loginTheme.ts?redirect')
  const initial = applyLoginTheme(accounts, afterRedirect.loginTheme().choice)
  assert.equal(initial[0].prefs.theme, 'dark')
  assert.equal(accounts[0].prefs.theme, 'system')
  assert.equal(initial[1], accounts[1])
  assert.equal(applyLoginTheme(initial, 'dark'), initial)
  rememberLoginTheme('dark')
  assert.equal(loginTheme().theme, 'dark')
  assert.equal(applyLoginTheme(accounts, loginTheme().choice), accounts)
})

test('新邮箱默认使用 dusk，重新登录保留已保存的 glow 背景', () => {
  const profile = {
    email: 'user@example.test', name: '林澈',
    imapHost: 'imap.example.test', imapPort: 993, smtpHost: 'smtp.example.test', smtpPort: 465,
  }
  const box = remoteAccount(profile)
  assert.equal(defaultPreferences.background, 'dusk')
  assert.equal(box.prefs.background, 'dusk')
  const saved = { ...box, prefs: restorePreferences({ ...legacy, background: 'glow' }) }
  assert.equal(remoteAccount(profile, saved).prefs.background, 'glow')
})

test('默认玻璃匹配原来的最通透效果，仍能继续调高透明度或提高清晰度', () => {
  const { transparency, blur, waveStrength, highlightStrength } = defaultPreferences
  assert.deepEqual([transparency, blur, waveStrength, highlightStrength], [80, 20, 30, 50])
  const base = glassMaterial(defaultPreferences)
  assert.ok(Math.abs(base.opacity - .3) < 1e-8)
  assert.equal(base.frost, 0)
  assert.equal(base.veil, 0)
  assert.equal(base.blurPx, 0)
  assert.ok(glassMaterial({ transparency: 100, blur }).opacity < base.opacity)
  assert.ok(glassMaterial({ transparency, blur: 0 }).frost < base.frost)
})

test('旧外观只换算一次，保留自选设置和 WebGL、CSS 两种玻璃的原有表现', () => {
  for (const [t, b, transparency, blur] of [[100, 0, 80, 20], [89, 13, 71.2, 30.4], [0, 100, 0, 100]]) {
    const prefs = restorePreferences({ ...legacy, transparency: t, blur: b })
    assert.deepEqual(prefs, { ...legacy, transparency, blur, glassVersion: 2, waveStrength: 30, highlightStrength: 50 })
    assert.deepEqual(restorePreferences(prefs), prefs)
    const material = glassMaterial(prefs)
    const expected = { opacity: 1 + (75 - t) * .028, frost: b * .05, veil: (100 - t) / 170, blurPx: b * .16 }
    for (const [key, value] of Object.entries(expected)) assert.ok(Math.abs(material[key] - value) < 1e-8, key)
  }
})

test('托管保存兼容旧外观，允许关闭动效，拒绝缺项和越界值', () => {
  const vault = { save: (_, __, data) => data.prefs }
  const save = prefs => writeVault(vault, 'test', { version: 0, data: { prefs, tags: [], labels: [], drafts: [] } })
  const custom = { ...defaultPreferences, transparency: 71.2, blur: 30.4, waveStrength: 0, highlightStrength: 100 }
  for (const prefs of [legacy, custom]) assert.deepEqual(save(prefs), prefs)
  assert.throws(() => save({ ...legacy, glassVersion: 2 }), { code: 'INVALID' })
  for (const key of ['transparency', 'blur', 'waveStrength', 'highlightStrength']) {
    for (const value of [-1, 101]) assert.throws(() => save({ ...custom, [key]: value }), { code: 'INVALID' })
  }
})
