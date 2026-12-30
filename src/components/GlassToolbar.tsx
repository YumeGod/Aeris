import type { ComponentProps } from 'react'
import { toolbarFlow, type ToolbarKind } from '../glass/surfaces/mailbox'

const classes: Record<ToolbarKind, string> = {
  inbox: 'inbox-tools',
  reader: 'tools',
  composer: 'am-insert tools',
  reply: 'quick',
  move: 'move liquid-control',
  utilities: 'utilities',
  scope: 'scope',
  batch: 'batch-options',
  format: 'am-format',
}

// Render the actual strip, without an extra positioning or clipping layer.
export function GlassToolbar({ kind, ...props }: Omit<ComponentProps<'div'>, 'className'> & { kind: ToolbarKind }) {
  return <div className={classes[kind]} data-glass-toolbar={kind} data-glass-flow={toolbarFlow[kind]} {...props} />
}
