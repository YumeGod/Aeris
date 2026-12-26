import { useId, useImperativeHandle, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode, type Ref } from 'react'
import { ChevronRight } from 'lucide-react'
import { revealNewFolder } from './listLayout'
import { moveGroup } from './railMotion'

export type RailGroupHandle = { reveal: (value: string) => void }

// The rail and its compact menu share a preference, not their scroll positions.
export function railDisclosure(account: string, group: 'folders' | 'tags') {
  const key = 'aeris-rail:' + account + ':' + group
  let open = true
  try { open = localStorage.getItem(key) !== 'closed' } catch { /* Optional preference. */ }
  const listeners = new Set<() => void>()
  return {
    title: group === 'folders' ? '文件夹' : '标签',
    read: () => open,
    subscribe(update: () => void) {
      listeners.add(update)
      return () => { listeners.delete(update) }
    },
    change(next: boolean) {
      if (open === next) return
      open = next
      try {
        if (next) localStorage.removeItem(key)
        else localStorage.setItem(key, 'closed')
      } catch { /* A blocked storage API must not disable the controls. */ }
      for (const notify of listeners) notify()
    },
  }
}

export function RailGroup({ disclosure, count, current, manage, children, ref }: {
  disclosure: ReturnType<typeof railDisclosure>
  count: number
  current: boolean
  manage: ReactNode
  children: ReactNode
  ref?: Ref<RailGroupHandle>
}) {
  const { title, read, subscribe, change } = disclosure
  const open = useSyncExternalStore(subscribe, read)
  const panelId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const requested = useRef<string>(undefined)
  const run = useRef<ReturnType<typeof moveGroup>>(undefined)
  const previous = useRef(open)

  function settled() {
    run.current = undefined
    const value = requested.current
    requested.current = undefined
    if (value && panel.current && read()) revealNewFolder(panel.current.closest('.nav-tags'), value)
  }
  useImperativeHandle(ref, () => ({
    reveal(value) {
      const el = panel.current!
      if (!el.querySelector('[data-folder="' + CSS.escape(value) + '"]')) return
      // The compact menu closes to open its editor. Reveal the new entry
      // next time it opens, without scrolling a hidden desktop rail.
      if (!el.offsetWidth || el.parentElement?.closest('[inert]')) {
        change(true)
        return
      }
      requested.current = value
      if (!read()) change(true)
      else if (!run.current) settled()
    },
  }))

  useLayoutEffect(() => {
    const el = panel.current!
    if (previous.current === open) {
      el.style.height = open ? '' : '0px'
      return
    }
    previous.current = open
    if (!open) requested.current = undefined
    run.current = moveGroup(el, open, settled, run.current)
    if (!run.current) settled()
  }, [open])
  useLayoutEffect(() => () => run.current?.release(), [])

  return (
    <div className="rail-group" data-state={open ? 'open' : 'closed'}>
      <div className="tag-title">
        <button type="button" className={'ico rail-toggle' + (current && !open ? ' active' : '')}
          aria-expanded={open} aria-controls={panelId} onClick={() => change(!open)}
          onKeyDown={event => {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
            event.preventDefault()
            change(event.key === 'ArrowRight')
          }}>
          <ChevronRight aria-hidden />
          {title}
          <small aria-hidden>{count || ''}</small>
        </button>
        {manage}
      </div>
      <div ref={panel} id={panelId} className="rail-panel" inert={!open} aria-hidden={!open}>
        <div className="rail-clip">
          <div className="rail-items">
            {count ? children : <span className="rail-empty">暂无{title}</span>}
          </div>
        </div>
      </div>
    </div>
  )
}
