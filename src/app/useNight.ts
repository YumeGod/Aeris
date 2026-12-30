import { useLayoutEffect, useSyncExternalStore } from 'react'
import type { Theme } from '../domain/model'

const dark = matchMedia('(prefers-color-scheme: dark)')
function subscribe(update: () => void) {
  dark.addEventListener('change', update)
  return () => dark.removeEventListener('change', update)
}

export function useNight(theme: Theme = 'system', foreground = true) {
  const night = useSyncExternalStore(subscribe, () => theme === 'dark' || (theme === 'system' && dark.matches))
  useLayoutEffect(() => {
    // The login screen owns the toolbar until the inbox is fully revealed.
    if (!foreground) return
    const color = night ? '#111b29' : '#c8c5d7'
    // Both startup tags must agree when a manual choice overrides the OS.
    for (const tag of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
      if (tag.content !== color) tag.content = color
    document.body.style.backgroundColor = color
    document.documentElement.style.colorScheme = night ? 'dark' : 'light'
  }, [night, foreground])
  return night
}
