import type { ComponentProps } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { Mailbox } from '../domain/model'

export { Popover, type Menu } from './GlassPopover'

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
