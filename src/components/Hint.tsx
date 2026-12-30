import { useEffect, useRef, useState } from 'react'
import { useDeparture } from '../motion/transitions'
import { popupExitMs, usePopupMotion } from '../motion/usePopupMotion'
import { mailParts, utilityStrip } from '../glass/surfaces/mailbox'

const keys: Record<string, string> = {
  写邮件: 'C',
  收起草稿: 'Esc',
  核对后发送: /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ ↵' : 'Ctrl ↵',
  搜索邮件: '/',
  加星标: 'S',
  取消星标: 'S',
  返回列表: 'Esc',
  上一封: '↑',
  下一封: '↓',
}

export function Hint() {
  const [hint, setHint] = useState<{ label: string; x: number; y: number; rail: boolean }>()
  const panel = useRef<HTMLDivElement>(null)
  const presented = useDeparture(hint, 'tooltip', popupExitMs)
  usePopupMotion(panel, !!hint, 'hint')
  useEffect(() => {
    let timer = 0,
      anchor: HTMLElement | null = null
    const clear = () => {
      window.clearTimeout(timer)
      anchor = null
      setHint(undefined)
    }
    function over(event: Event) {
      if (event instanceof PointerEvent && event.pointerType !== 'mouse') return
      if (!(event.target instanceof Element)) return
      const el = event.target.closest<HTMLElement>('[data-tip]')
      if (!el || el === anchor || el.closest('dialog,.popover') || el.matches(':disabled')) return
      if (event.type === 'focusin' && !el.matches(':focus-visible')) return
      clear()
      anchor = el
      timer = window.setTimeout(
        () => {
          if (!el.isConnected || el.closest('[inert]') || document.querySelector('dialog[open],.popover'))
            return
          if (!el.matches(':hover,:focus-visible')) return
          const a = el.getBoundingClientRect()
          if (
            !a.width ||
            !a.height ||
            innerWidth <= 685 ||
            (a.width > 100 && el.matches(mailParts.rail.selector + ' *, .search-icon')) ||
            (el.matches('.mail-connection') && el.querySelector('span')?.offsetWidth)
          )
            return
          // The utility strip rotates into a row in the wide inbox. Keep
          // its hints above the row, clear of the neighbouring controls.
          const strip = el.closest(utilityStrip)?.getBoundingClientRect()
          const horizontal = strip && strip.width > strip.height
          const rail = !horizontal && !!el.closest(mailParts.rail.selector)
          const x = rail ? a.right + 14 : a.left + a.width / 2
          const y = rail ? a.top + a.height / 2 - 16 : horizontal || a.bottom > innerHeight - 60 ? a.top - 39 : a.bottom + 7
          const label = el.dataset.tip
          if (!label) return
          const inset = el.matches('.row-file') ? 126 : 75
          setHint({ x: rail ? x : Math.max(inset, Math.min(innerWidth - inset, x)), y, label, rail })
        },
        event.type === 'focusin' ? 410 : 610,
      )
    }
    function leave(e: Event) {
      if (anchor && anchor.contains(e.target as Node)) {
        if ('relatedTarget' in e && e.relatedTarget instanceof Node && anchor.contains(e.relatedTarget))
          return
        clear()
      }
    }
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    // A control sliding under a stationary cursor is not an intentional hover.
    for (const type of ['pointermove', 'focusin']) document.addEventListener(type, over, options)
    for (const type of ['focusout', 'pointerout']) document.addEventListener(type, leave, options)
    for (const type of ['pointerdown', 'keydown', 'scroll', 'click'])
      document.addEventListener(type, clear, options)
    window.addEventListener('resize', clear, options)
    window.addEventListener('blur', clear, options)
    return () => {
      events.abort()
      clearTimeout(timer)
    }
  }, [])
  return presented ? (
    <div
      ref={panel}
      className="hint liquid-surface"
      data-leaving={!hint}
      aria-hidden
      style={{ left: presented.x, top: presented.y, translate: presented.rail ? undefined : '-50%' }}
    >
      <span className="hint-label">{presented.label}</span>
      {keys[presented.label] && <kbd>{keys[presented.label]}</kbd>}
    </div>
  ) : null
}
