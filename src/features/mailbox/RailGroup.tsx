import { t as tr } from '../../locales/i18n.ts'
import { useId, useImperativeHandle, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode, type Ref } from 'react'
import { ChevronRight } from 'lucide-react'
import { revealNewFolder } from '../../motion/listLayout'
import { moveGroup } from '../../motion/railMotion'
import { railDisclosure } from './railDisclosure'

export { railDisclosure }
export type RailGroupHandle = { reveal: (value: string) => void }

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
        disclosure.reveal()
        return
      }
      requested.current = value
      if (!read()) disclosure.reveal()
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
            {count ? children : <span className="rail-empty">{tr('暂无{group}', { group: title })}</span>}
          </div>
        </div>
      </div>
    </div>
  )
}
