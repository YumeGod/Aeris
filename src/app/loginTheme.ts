import type { Mailbox, Theme } from '../domain/model.ts'

// Remember the last appearance for sign-out and OAuth round trips in this
// tab. Only a deliberate choice on the sign-in screen follows a new login.
const key = 'aeris-login-theme'
let cached: string | null | undefined

export function loginTheme() {
  if (cached === undefined) {
    try { cached = sessionStorage.getItem(key) } catch { cached = null }
  }
  const choice = cached === 'choose:dark' ? 'dark' : cached === 'choose:light' ? 'light' : undefined
  const theme: Theme = choice ?? (cached === 'dark' || cached === 'light' ? cached : 'system')
  return { theme, choice } as const
}

export function rememberLoginTheme(theme: Theme, explicit = false) {
  cached = explicit ? 'choose:' + theme : theme
  try { sessionStorage.setItem(key, cached) } catch { /* The in-memory choice still works. */ }
}

export function applyLoginTheme(initial: Mailbox[], choice?: Theme) {
  const first = initial[0]
  if (!choice || !first || first.prefs.theme === choice) return initial
  return [{ ...first, prefs: { ...first.prefs, theme: choice } }, ...initial.slice(1)]
}
