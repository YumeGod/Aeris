import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { deviceText, language, languages, onLanguageChange, preferredLanguage, restoreLanguage, serverText, setLanguage, subscribeLanguage, t } from '../../src/locales/i18n.ts'
import { names, timeLabel, folderName } from '../../src/domain/mail.ts'
import english from '../../src/locales/english.ts'
import traditional from '../../src/locales/zh-TW.ts'

test('三种界面语言的字典覆盖登录、向导、邮箱和站长后台，插值字段完全一致', async () => {
  const { default: ts } = await import('typescript')
  const dir = new URL('../../src/', import.meta.url)
  const sources = new Set()
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || file.startsWith('locales/')) continue
    const code = readFileSync(new URL(file, dir), 'utf8')
    if (!/\bfrom ['"].*\/i18n/.test(code)) continue
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
    function visit(node) {
      if (ts.isCallExpression(node) && ['tr', 't'].includes(node.expression.getText(source))) {
        const [key] = node.arguments
        if (key && ts.isStringLiteralLike(key)) sources.add(key.text)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.deepEqual(languages.map(x => x.value), ['zh-CN', 'zh-TW', 'en'])
  assert.ok(sources.has('安装 Aeris') && sources.has('申请进度') && sources.has('收件箱') && sources.has('站点概览'))
  assert.deepEqual(Object.keys(english).sort(), Object.keys(traditional).sort())
  const fields = s => (s.match(/\{\w+\}/g) ?? []).sort()
  for (const key of new Set([...sources, ...Object.keys(english)])) {
    for (const catalog of [english, traditional]) {
      assert.ok(catalog[key]?.trim(), 'Missing translation: ' + key)
      assert.deepEqual(fields(catalog[key]), fields(key), key)
    }
    assert.doesNotMatch(english[key], /\p{Script=Han}/u, key)
  }
})

test('连续切换语言以最后一次为准，系统文件夹和日期即时更新，自定义内容保持原文', async () => {
  const changes = []
  const stop = subscribeLanguage(() => changes.push(language()))
  try {
    await Promise.all([setLanguage('en'), setLanguage('zh-TW')])
    assert.deepEqual(changes, ['zh-TW'])
    assert.equal(names.inbox, '收件匣')
    assert.equal(t('界面语言'), '介面語言')
    await setLanguage('en')
    assert.equal(names.inbox, 'Inbox')
    assert.equal(deviceText('浏览器 · Linux'), 'Browser · Linux')
    assert.equal(deviceText('Firefox · iOS'), 'Firefox · iOS')
    assert.equal(t('使用 {provider} 登录', { provider: 'Google' }), 'Sign in with Google')
    assert.equal(t('搜索{scope}', { scope: '草稿箱 {scope} $1' }), 'Search 草稿箱 {scope} $1')
    assert.equal(folderName({ folders: [{ id: 'custom-a', name: '收件箱' }] }, 'custom-a'), '收件箱')
    assert.match(timeLabel(new Date(2001, 9, 8).getTime()), /Oct.*8.*2001/)
    assert.match(serverText('操作过于频繁，请在 18 秒后重试。'), /18 seconds/)
    assert.equal(serverText('原始邮件 · 账号或密码不正确。'), '原始邮件 · 账号或密码不正确。')
    assert.equal(t('__proto__'), '__proto__')
    await setLanguage('unknown')
    assert.equal(language(), 'en')
  } finally {
    stop()
    await setLanguage('zh-CN', false)
  }
  assert.equal(names.inbox, '收件箱')
  assert.deepEqual(changes, ['zh-TW', 'en'])
})

test('按浏览器语言优先顺序选择简繁和英文，显式文字系统优先于地区', () => {
  for (const locale of ['zh-HK','zh-TW','zh-Hant','zh-MO','zh-Hant-CN']) {
    assert.equal(preferredLanguage(['ja-JP',locale,'en']), 'zh-TW')
  }
  assert.equal(preferredLanguage(['zh-Hans-HK','en']), 'zh-CN')
  assert.equal(preferredLanguage(['zh-SG','en']), 'zh-CN')
  assert.equal(preferredLanguage(['?', 'fr-FR','en-GB','zh-TW']), 'en')
  assert.equal(preferredLanguage(['es']), 'zh-CN')
})

test('语言偏好只保存在浏览器本地，存储不可用时仍可切换', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const memory = new Map()
  try {
    const system = { languages: ['zh-HK'] }
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: system })
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value),
    } })
    await restoreLanguage()
    assert.equal(language(), 'zh-TW')
    system.languages = ['zh-CN']
    await onLanguageChange()
    assert.equal(language(), 'zh-CN')
    assert.equal(memory.size, 0)
    await setLanguage('en')
    await onLanguageChange()
    assert.equal(language(), 'en')
    await setLanguage('zh-CN', false)
    await restoreLanguage()
    assert.equal(language(), 'en')
    assert.deepEqual([...memory], [['aeris.language', 'en']])
    memory.set('aeris.language', 'unsupported')
    await restoreLanguage()
    assert.equal(language(), 'zh-CN')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
    await setLanguage('zh-TW')
    assert.equal(language(), 'zh-TW')
  } finally {
    if (nav) Object.defineProperty(globalThis, 'navigator', nav)
    else delete globalThis.navigator
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
    await setLanguage('zh-CN', false)
  }
})
