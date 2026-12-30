// These nodes stay mounted for the mailbox lifetime. Styling can change
// independently of which element owns a sheet or receives a measurement.
function part(name: string) {
  return {
    props: { 'data-glass-part': name },
    selector: `[data-glass-part="${name}"]`,
  }
}

export const mailParts = {
  canvas: part('canvas'),
  shell: part('shell'),
  stack: part('stack'),
  front: part('front'),
  rail: part('rail'),
  selectRow: part('selection'),
  list: part('list'),
  heading: part('heading'),
  compose: part('compose'),
  outline: part('outline'),
  echo: part('echo'),
}

// Commands hand a drop to the next button. A selection keeps an anchor,
// and formatting/batch controls can have several neighbours pressed.
export const toolbarFlow = {
  inbox: 'commands',
  reader: 'commands',
  composer: 'commands',
  reply: 'commands',
  move: 'commands',
  utilities: 'utilities',
  scope: 'selection',
  batch: 'multiple',
  format: 'multiple',
} as const

export type ToolbarKind = keyof typeof toolbarFlow

export function toolbarSelector(...kinds: ToolbarKind[]) {
  return kinds.map(kind => `[data-glass-toolbar="${kind}"]`).join(',')
}

function flowSelector(flow: typeof toolbarFlow[ToolbarKind]) {
  return `[data-glass-flow="${flow}"]`
}

export const commandSelector = flowSelector('commands')
export const multipleSelector = flowSelector('multiple')
export const selectionSelector = flowSelector('selection')
export const replyStrip = toolbarSelector('reply')
export const primaryTools = toolbarSelector('reader', 'composer')
export const keyboardStrips = [mailParts.rail.selector, primaryTools, toolbarSelector('inbox')].join(',')
export const filterStrip = toolbarSelector('scope')
export const batchStrip = toolbarSelector('batch') + ':not([inert])'
export const formatStrip = '.am-format-drawer:not([inert]) ' + toolbarSelector('format')
export const utilityStrip = toolbarSelector('utilities')
