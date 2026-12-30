import { t as tr } from '../../locales/i18n.ts'
// The sidebar and compact menu subscribe to the same per-account state.
export function railDisclosure(account: string, group: 'folders' | 'tags') {
  const key = 'aeris-rail:' + account + ':' + group
  let open = false
  try { open = localStorage.getItem(key) === 'open' } catch { /* Optional preference. */ }
  const listeners = new Set<() => void>()

  function update(next: boolean) {
    if (open === next) return
    open = next
    for (const notify of listeners) notify()
  }

  return {
    get title() { return group === 'folders' ? tr('文件夹') : tr('标签') },
    read: () => open,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    // Creating an entry reveals it once without changing the user's preference.
    reveal: () => update(true),
    change(next: boolean) {
      try {
        if (next) localStorage.setItem(key, 'open')
        else localStorage.removeItem(key)
      } catch { /* A blocked storage API must not disable the controls. */ }
      update(next)
    },
  }
}
