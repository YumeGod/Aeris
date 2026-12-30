// Keep the light response independent of the element's size and label.
export const refractionPower = 1.2
export const controlRole = { field: 1, action: 2, tool: 3, emblem: 4 } as const
export const popupSurfaces = 'dialog[open].liquid-surface, :is(.popover,.am-contacts,.notice,.hint).liquid-surface'

export function lightStep(dt: number, animated: boolean) {
  return animated ? 1 - Math.exp(-dt * 13) : 1
}

export function focusAmount(previous: number, focused: boolean, step: number) {
  const target = focused ? 1 : 0
  const next = previous + (target - previous) * step
  return Math.abs(target - next) < .001 ? target : next
}

// A compound field owns one permanent rim. Its small actions share the
// transient drop used by the rest of the form.
export const formControls = [
  '.login-emblem', '.credential', '.login-go', '.flow-submit', '.register-address', '.pref-choices',
  '.login-page .login-provider', '.login-page .flow-back', '.login-tools button',
  '.connect-body input:not(.register-address input)', '.connect-body .port-trigger', '.label-field',
].join(',')

export const loginActions = '.setup-card .pref-choices label, .setup-card .setup-switch, .setup-card .setup-copy, .password-eye, .suffix-trigger, .account-links button, .login-cancel'

// One transient reflection for the whole dialog. Whole rows are hit targets
// even if their text and trailing icon are separate native buttons.
export const dialogActions = [
  loginActions, '.plan-entry', '.plan-action', '.plan-row .ico', '.pref-expand', '.pref-value:not([aria-disabled=true])',
  '.aeris-panel-head .ico', '.aeris-panel-actions button', '.label-list li',
  '.pref-connection > button', '.pref-data button', '.pref-default', '.pref-image-actions button',
  '.pref-choices label', '.pref-swatches label', '.label-palette label',
  '.login-add .login-provider', '.login-add .flow-back',
  '.am-confirm-choices button', '.file-picker header .ico', '.file-picker .am-chip',
  '.am-preview-top button', '.am-page-controls button',
].join(',')

export function roleOf(node: HTMLElement) {
  if (node.matches('.login-emblem')) return controlRole.emblem
  if (node.matches('.primary')) return controlRole.action
  if (node.matches('input,.port-trigger,.credential,.register-address,.label-field')) return controlRole.field
  return controlRole.tool
}
