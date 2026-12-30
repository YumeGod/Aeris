import { t as tr } from './i18n.ts'
import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { Mailbox } from './model'
import { usePopupMotion } from './usePopupMotion'

export function Icon({
  icon: Glyph,
  label,
  className = '',
  ...props
}: ComponentProps<'button'> & { icon: LucideIcon; label: string }) {
  return (
    <button type="button" className={'ico ' + className} aria-label={label} data-tip={label} {...props}>
      <Glyph key={label} aria-hidden />
    </button>
  )
}

function monogram(name: string, email: string) {
  const initial = /[\p{L}\p{N}]/u
  return (name.match(initial)?.[0] || email.match(initial)?.[0] || '?').toUpperCase()
}

export function Owner({ box }: { box: Mailbox }) {
  return (
    <span className="owner" aria-hidden>
      {monogram(box.name, box.email)}
    </span>
  )
}

// Derive a stable colour from the address without requesting a remote portrait.
export function SenderFace({ name, email }: { name: string; email: string }) {
  let tone = 0
  for (const char of (email || name).toLowerCase()) tone = (tone * 31 + char.charCodeAt(0)) | 0
  return (
    <span aria-hidden className={'face z' + (5 + (tone & 3))}>
      {monogram(name, email)}
    </span>
  )
}

export interface Menu {
  type: 'folders' | 'accounts' | 'more' | 'filter' | 'move' | 'scope'
  anchor: HTMLElement
}

export function Popover({
  menu,
  close,
  children,
  exiting,
}: {
  menu: Menu
  exiting: boolean
  close: () => void
  children: ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)
  const displayed = useRef(children)
  useLayoutEffect(() => {
    if (!exiting) displayed.current = children
  }, [children, exiting])
  useLayoutEffect(() => {
    if (exiting) return
    const pop = panel.current!,
      button = menu.anchor
    let frame = 0
    function position() {
      const a = button.getBoundingClientRect()
      // At a breakpoint the trigger can be replaced by an inline control.
      // Leave the fading panel at its last location, never at (0, 0).
      if (!a.width || !a.height || !button.isConnected || button.closest('[inert]')) {
        close()
        if (menu.type === 'filter' && pop.contains(document.activeElement)) {
          pop.closest('.mail')?.querySelector<HTMLElement>('.scope [aria-pressed="true"]')?.focus({ preventScroll: true })
        }
        return
      }
      const base = pop.offsetParent!.getBoundingClientRect()
      // Keep the inbox menu attached to the title while its contents change.
      // A tall group scrolls inside this space instead of moving the whole menu.
      if (menu.type === 'folders') pop.style.maxHeight = Math.max(0, base.bottom - a.bottom - 19) + 'px'
      const r = { width: pop.offsetWidth, height: pop.offsetHeight }
      let x = menu.type === 'more' || menu.type === 'move' || menu.type === 'filter' ? a.right - r.width : a.left
      let y = a.bottom + 9
      if (menu.type === 'accounts' && base.width > 685) {
        x = a.right + 17
        y = a.bottom - r.height
      }
      if (y + r.height > base.bottom - 10 && a.top > base.top + r.height + 9) y = a.top - r.height - 9
      // Reuse the placement instead of forcing layout to read it back
      // on each frame while the mail columns are moving.
      const left = Math.max(10, Math.min(x - base.left, base.width - r.width - 10))
      const top = Math.max(10, Math.min(y - base.top, base.height - r.height - 10))
      pop.style.left = left + 'px'
      pop.style.top = top + 'px'
      pop.style.transformOrigin =
        Math.max(0, Math.min(r.width, a.left + a.width / 2 - base.left - left)) +
        'px ' +
        Math.max(0, Math.min(r.height, a.top + a.height / 2 - base.top - top)) +
        'px'
      // A fold can move the anchor without resizing it.
      if (!frame && button.closest('[data-arranging], [data-folding]')) {
        frame = requestAnimationFrame(() => { frame = 0; position() })
      }
    }
    function outside(event: Event) {
      const el = event.target as Node
      if (!pop.contains(el) && !button.contains(el)) close()
    }
    function keys(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
        button.focus({ preventScroll: true })
        return
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      const choices = [...pop.querySelectorAll<HTMLButtonElement>('button:enabled')].filter(b => !b.closest('[inert]'))
      const i = choices.indexOf(document.activeElement as HTMLButtonElement)
      const index =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? choices.length - 1
            : (i + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length
      choices[index]?.focus()
    }
    const ro = new ResizeObserver(position)
    ro.observe(pop)
    ro.observe(button)
    ro.observe(pop.offsetParent!)
    position()
    const current = pop.querySelector<HTMLButtonElement>('.rail-toggle.active, button[aria-pressed="true"]:not([inert] *)')
    const start = menu.type === 'more' || !current ? pop.querySelector('button') : current
    start?.focus({ preventScroll: true })
    if (start && start.offsetTop + start.offsetHeight > pop.clientHeight) {
      pop.scrollTop = start.offsetTop - 8
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', keys, true)
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', keys, true)
    }
  }, [menu, exiting])
  usePopupMotion(panel, !exiting, 'menu', menu.anchor)
  return (
    <div
      ref={panel}
      inert={exiting}
      data-leaving={exiting}
      className={'liquid-surface popover pop-' + menu.type}
      role="group"
      onClickCapture={event => {
        const command = (event.target as Element).closest('button')
        // Return focus before the menu becomes inert or opens a modal. A tag
        // toggle stays in the menu so more tags can be selected in sequence.
        if (!command || command.matches('.rail-toggle') || (menu.type === 'more' && command.hasAttribute('aria-pressed'))) return
        menu.anchor.focus({ preventScroll: true })
      }}
      aria-label={
        { accounts: tr("独立账户"), folders: tr("文件夹与标签"), more: tr("更多邮件操作"), filter: tr("筛选邮件"), move: tr("移至文件夹"), scope: tr("搜索范围") }[menu.type]
      }
    >
      {exiting ? displayed.current : children}
    </div>
  )
}
