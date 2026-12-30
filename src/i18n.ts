// Only interface literals and known API messages belong here. User content
// (mail, notes, names, folders, admin feedback) always stays in its own language.
export const languages = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'en', label: 'English' },
] as const
export type Language = typeof languages[number]['value']
type Catalog = Record<string, string>
const key = 'aeris.language'
const listeners = new Set<() => void>()
let current: Language = 'zh-CN'
let copy: Catalog = {}
let revision = 0
let followBrowser = true

export function preferredLanguage(locales: readonly string[]): Language {
  for (const tag of locales) {
    try {
      const locale = new Intl.Locale(tag)
      if (locale.language === 'en') return 'en'
      if (locale.language === 'zh') return locale.maximize().script === 'Hant' ? 'zh-TW' : 'zh-CN'
    } catch { /* Skip malformed preferences and try the next language. */ }
  }
  return 'zh-CN'
}

function browserLanguage() {
  if (typeof navigator === 'undefined') return 'zh-CN'
  return preferredLanguage(navigator.languages?.length ? navigator.languages : [navigator.language])
}

export function subscribeLanguage(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export const language = () => current

// Load just the requested catalog. If two downloads cross, the last choice wins.
export async function setLanguage(next: Language, remember = true) {
  if (!languages.some(item => item.value === next)) return
  const ticket = ++revision
  let catalog: Catalog = {}
  if (next === 'en') catalog = (await import('./locales/english.ts')).default
  if (next === 'zh-TW') catalog = (await import('./locales/zh-TW.ts')).default
  if (ticket !== revision) return
  current = next
  copy = catalog
  if (typeof document !== 'undefined') document.documentElement.lang = next
  if (remember) {
    followBrowser = false
    try { localStorage.setItem(key, next) } catch { /* Current tab still works in private browsing. */ }
  }
  listeners.forEach(listener => listener())
}

export async function restoreLanguage() {
  let saved: string | null = null
  try { saved = localStorage.getItem(key) } catch { /* The system preference still works. */ }
  const option = languages.find(item => item.value === saved)
  followBrowser = !option
  try {
    await setLanguage(option?.value ?? browserLanguage(), false)
  } catch { /* The built-in Simplified Chinese interface also works offline. */ }
}

export function onLanguageChange() {
  if (followBrowser) return setLanguage(browserLanguage(), false).catch(() => {})
}

export function t(source: string, params?: Record<string, string | number>): string {
  const template = Object.hasOwn(copy, source) ? copy[source] : source
  return params ? template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.hasOwn(params, name) ? String(params[name]) : match) : template
}

// Only the API's fixed notices are eligible. Never match or translate arbitrary
// substrings inside an upstream diagnostic or a user-provided message.
export function serverText(message: string) {
  if (current === 'zh-CN' || !message) return message
  const retry = /^操作过于频繁，请在 (\d+) 秒后重试。$/.exec(message)
  if (retry) return t('操作过于频繁，请在 {seconds} 秒后重试。', { seconds: retry[1] })
  const failed = /^有 (\d+) 个地址未送达，取回后仅包含这些收件人。$/.exec(message)
  if (failed) return t('有 {count} 个地址未送达，取回后仅包含这些收件人。', { count: failed[1] })
  return t(message)
}

// API device labels have a fixed browser name and an optional platform suffix.
export function deviceText(label: string) {
  return label.replace(/^浏览器(?= · |$)/, () => t('浏览器'))
}
