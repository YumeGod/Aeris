import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import { useDisclosure } from '../../motion/transitions'

export type Controls<T extends string> = { section?: T; disabled: boolean; toggle: (section: T) => void }
export function Row<T extends string>({ controls, name, icon: Glyph, label, detail, children }: {
  controls: Controls<T>; name: T; icon: LucideIcon; label: string; detail?: ReactNode; children: ReactNode
}) {
  const id = useId()
  const open = controls.section === name
  const disclosure = useDisclosure(open)
  const trigger = useRef<HTMLButtonElement>(null)
  const previous = useRef(open)
  useLayoutEffect(() => {
    if (previous.current && !controls.section) trigger.current?.focus({ preventScroll: true })
    previous.current = open
  }, [open, controls.section])
  function cancel(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    if (!controls.disabled) {
      controls.toggle(name)
      trigger.current?.focus()
    }
  }
  return <>
    <button type="button" className="pref-link pref-edit-connection pref-password-toggle" ref={trigger}
      aria-expanded={open} aria-controls={id} aria-label={label} aria-describedby={id + 'detail'} disabled={controls.disabled}
      onClick={() => controls.toggle(name)} onKeyDown={cancel}>
      <Glyph aria-hidden />{label}
      <span aria-live="polite"><bdi id={id + 'detail'}>{detail}</bdi><ChevronDown aria-hidden/></span>
    </button>
    <div ref={disclosure} id={id} data-setting={name} className="pref-password pref-advanced" inert={!open} aria-hidden={!open} onKeyDown={cancel}>
      <div className="pref-advanced-inner">
        <div className="pref-password-content">{children}</div>
      </div>
    </div>
  </>
}
