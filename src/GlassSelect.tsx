import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Languages } from 'lucide-react'
import { useDeparture } from './transitions'
import { popupExitMs, usePopupMotion } from './usePopupMotion'
import './glassSelect.css'

interface GlassSelectProps<T> {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
  inline?: boolean
  languageIcon?: 'full' | 'compact'
}

// Scroll just the list, keeping the trigger still even inside a scrolling dialog.
function reveal(item: HTMLElement) {
  const list = item.parentElement!
  const top = item.offsetTop - 8
  const bottom = item.offsetTop + item.offsetHeight + 8
  if (top < list.scrollTop) list.scrollTop = top
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  item.focus({ preventScroll: true })
}

export function GlassSelect<T extends string | number>({
  label, value, options, onChange, disabled, inline, languageIcon,
}: GlassSelectProps<T>) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [owner, setOwner] = useState<HTMLElement>()
  const [outgoing, setOutgoing] = useState('')
  const open = !!owner && !disabled
  const surface = useDeparture(open ? owner : undefined, id, popupExitMs)
  const search = useRef({ text: '', time: 0 })
  const current = options.find(item => item.value === value)!
  function show() {
    setOwner(trigger.current!.closest<HTMLElement>('dialog, .mail')!)
  }
  function close() {
    setOwner(undefined)
    trigger.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (disabled) setOwner(undefined)
    if (!open) return
    const anchor = trigger.current!, menu = panel.current!
    const dock = languageIcon === 'compact' ? anchor.closest<HTMLElement>('.dock') : null
    const mailbox = dock?.closest<HTMLElement>('.mail')
    // The browser top layer escapes clipping by both .login-scroll and modal
    // dialogs. Its DOM parent still owns the theme, focus trap and WebGL layer.
    if (menu.showPopover && !menu.matches(':popover-open')) menu.showPopover()
    const viewport = window.visualViewport
    let frame = 0
    function position() {
      const a = anchor.getBoundingClientRect()
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0
      const width = viewport?.width ?? innerWidth, height = viewport?.height ?? innerHeight
      if (!a.width || a.bottom <= top || a.top >= top + height || anchor.closest('[inert], [data-closing]')) {
        setOwner(undefined)
        return
      }
      const below = top + height - a.bottom - 18
      const above = a.top - top - 18
      const desired = Math.min(288, menu.scrollHeight + 2)
      const flip = below < desired && above > below
      menu.style.maxHeight = Math.min(288, Math.max(56, flip ? above : below)) + 'px'
      const center = a.left + a.width / 2
      const ideal = languageIcon === 'compact' ? center - menu.offsetWidth / 2 : a.right - menu.offsetWidth
      const x = Math.max(left + 10, Math.min(ideal, left + width - 10 - menu.offsetWidth))
      const y = flip ? a.top - menu.offsetHeight - 8 : a.bottom + 8
      menu.style.left = x + 'px'
      const menuTop = Math.max(top + 8, y)
      menu.style.top = menuTop + 'px'
      // A phone's language menu opens directly over the notification
      // actions. Reserve the measured space even if a toast arrives later.
      if (mailbox) {
        const clearance = flip ? mailbox.getBoundingClientRect().bottom - menuTop + 8 : 0
        mailbox.style.setProperty('--dock-menu-clearance', clearance + 'px')
      }
      menu.style.transformOrigin = (center - x) + 'px ' + (flip ? '100%' : '0%')
      if (!frame && anchor.closest('[data-arranging], [data-folding]')) adjust()
    }
    function outside(event: Event) {
      const target = event.target as Node
      // Closing on pointerdown would move Undo out from under the pointer
      // before the click lands, especially with reduced motion.
      if (mailbox && event.type !== 'click' && target instanceof Element && target.closest('.notice')) return
      if (!anchor.contains(target) && !menu.contains(target)) setOwner(undefined)
    }
    function adjust(event?: Event) {
      if (event?.target === menu || frame) return
      frame = requestAnimationFrame(() => { frame = 0; position() })
    }
    position()
    reveal(menu.querySelector<HTMLElement>('[aria-selected=true]')!)
    search.current.text = ''
    const observer = new ResizeObserver(position)
    observer.observe(anchor)
    observer.observe(menu)
    const events = new AbortController()
    const { signal } = events
    document.addEventListener('pointerdown', outside, { signal, capture: true })
    if (mailbox) document.addEventListener('click', outside, { signal, capture: true })
    document.addEventListener('focusin', outside, { signal })
    document.addEventListener('scroll', adjust, { signal, capture: true })
    window.addEventListener('resize', adjust, { signal })
    window.addEventListener('blur', () => setOwner(undefined), { signal })
    viewport?.addEventListener('resize', adjust, { signal })
    viewport?.addEventListener('scroll', adjust, { signal })
    return () => {
      events.abort()
      observer.disconnect()
      cancelAnimationFrame(frame)
      mailbox?.style.removeProperty('--dock-menu-clearance')
    }
  }, [open, disabled, languageIcon])
  usePopupMotion(panel, open, 'menu', trigger)

  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    const { key } = event
    if (key === 'Tab') return close()
    if (key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      return close()
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const buttons = panel.current!.querySelectorAll<HTMLButtonElement>('button')
    const index = Array.from(buttons).indexOf(event.target as HTMLButtonElement)
    let next: number
    if (key === 'Home') next = 0
    else if (key === 'End') next = buttons.length - 1
    else if (key === 'ArrowUp' || key === 'ArrowDown')
      next = (index + (key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
    else if (key.length === 1 && key !== ' ') {
      const now = performance.now()
      const text = (now - search.current.time < 700 ? search.current.text : '') + key.toLowerCase()
      search.current = { text, time: now }
      next = options.findIndex(option => option.label.toLowerCase().replace(/^@/, '').startsWith(text))
    } else return
    event.preventDefault()
    event.stopPropagation()
    if (next >= 0) reveal(buttons[next])
  }

  const appearance = languageIcon === 'compact' ? 'ico'
    : languageIcon === 'full' ? 'liquid-control'
    : inline ? 'suffix-trigger' : 'port-trigger'
  return <>
    <button ref={trigger} type="button" className={'glass-select ' + appearance}
      data-tip={languageIcon === 'compact' ? label : undefined}
      aria-label={label + ' ' + current.label} aria-haspopup="listbox" aria-expanded={open}
      aria-controls={open ? id : undefined} disabled={disabled} onClick={() => open ? close() : show()}
      onKeyDown={e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          show()
        }
      }}>
      {languageIcon && <Languages size={17} aria-hidden />}
      {languageIcon !== 'compact' && <>
        {inline ? <span className="suffix-ink" dir="ltr" aria-hidden="true">
          <span>{current.label}</span>
          <span>{outgoing}</span>
        </span> : <span key={value} dir="ltr">{current.label}</span>}
        <ChevronDown aria-hidden size={14}/>
      </>}
    </button>
    {surface && createPortal(
      <div ref={panel} popover="manual" role="listbox" aria-label={label} id={id}
        className="popover liquid-surface pop-select" data-inline={inline || undefined} data-language={languageIcon}
        data-leaving={!open} inert={!open} aria-hidden={!open} onKeyDown={navigate}>
        {options.map(option => (
          <button type="button" role="option" tabIndex={-1} aria-selected={value === option.value}
            key={option.value} onClick={() => {
              close()
              if (inline && value !== option.value) setOutgoing(current.label)
              onChange(option.value)
            }}>
            <span dir="ltr">{option.label}</span>
            {value === option.value && <Check aria-hidden/>}
          </button>
        ))}
      </div>, surface)}
  </>
}
