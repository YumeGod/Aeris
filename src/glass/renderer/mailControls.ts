import { advanceLens, lensTarget } from '../optics/hover.ts'
import { menuLens } from '../optics/menuLens.ts'
import type { actionFlow } from '../optics/actionFlow.ts'
import { editorLens } from '../optics/editorLens.ts'
import { surfaceContact } from '../optics/contact.ts'
import { focusAmount } from '../optics/controlOptics.ts'
import { utilityStrip, filterStrip, batchStrip, formatStrip, mailParts } from '../surfaces/mailbox.ts'
import type { MailBindings } from './mailScene.ts'

type Menu = ReturnType<typeof menuLens>
type Commands = ReturnType<typeof actionFlow>
type Lens = ReturnType<typeof advanceLens>
type Point = { x: number; y: number }
type Flow = NonNullable<ReturnType<ReturnType<typeof surfaceContact>['step']>>['flow']
type Uniforms = MailBindings['uniforms']

interface Frame {
  t: number
  dt: number
  live: boolean
  step: number
  pointer: Point | null
  point: Point | null
  rect: DOMRect
  view: DOMRect
  open: boolean
  composing: boolean
  single: boolean
  folding: boolean
  batching: boolean
  blocked: boolean
  selection: Element | null
  panelOpacity: number
  inboxAlpha: number
  tools: Element | null
  onHeading: boolean
  flow: ReturnType<Commands['step']>
}

const detailTargets = [
  '.am-token', '.am-chip:not(.am-leaving) .am-peek', '.remote-fetch-failed button',
  '.am-choose', '.thread-toggle', '.thread-range', '.am-token button:last-child', '.am-remove',
  '.am-head button', '.header .back',
].join(',')

// The field and the hit area stay still. Only their refracted image
// follows the pointer, using the same spring as the navigation rail.
function toolTarget(button: Element, area: DOMRect, offset: number, point: Point | null, strength: number) {
  const b = button.getBoundingClientRect()
  const inset = button.matches('.row-actions .ico, .erase') ? 2 : 0
  const x = b.left - area.left + inset, y = b.top - area.top + offset + inset
  const width = b.width - 2 * inset, height = b.height - 2 * inset
  const radius = parseFloat(getComputedStyle(button).borderTopLeftRadius) || 18
  const aim = point && point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom
    ? { x: Math.max(x, Math.min(x + width, point.x - area.left)),
        y: Math.max(y, Math.min(y + height, point.y - area.top + offset)) }
    : { x: x + width / 2, y: y + height / 2 }
  return lensTarget(aim, [{ x, y, width, height, radius, strength }], true)
}

// Positive x locates a shared contact, -1 lets a single rim respond
// to approach, and zero leaves compact controls and reduced motion alone.
function sendFlow(location: Uniforms['fieldFlow'], phase: Uniforms['fieldPhase'], flow: Flow | undefined, responsive = false) {
  if (flow) location(flow.x, flow.shear, flow.lift, flow.speed)
  else location(responsive ? -1 : 0, 0, 0, 0)
  phase(flow?.left.bias ?? 0, flow?.right.bias ?? 0)
}

// Own the transient lenses on the inbox and foreground layers. The render
// loop samples each group once, using a common pointer and frame clock.
export function mailControls(mail: HTMLElement, list: HTMLElement, front: HTMLElement,
  commands: Commands, extend: (until: number) => void) {
  const utilities = menuLens(mail.querySelector<HTMLElement>(utilityStrip)!, 'utilities')
  const heading = mail.querySelector<HTMLElement>(mailParts.heading.selector)!
  const composeButton = mail.querySelector(mailParts.compose.selector)
  const rowContact = surfaceContact(), fieldContact = surfaceContact()
  const canHover = matchMedia('(hover: hover) and (pointer: fine)')
  let scopeStrip: HTMLElement | null | undefined, routingGroup: HTMLElement | null | undefined
  let scopeLens: Menu | undefined, routingLens: Menu | undefined, messageLenses: Menu | undefined
  let writingArea: HTMLElement | null | undefined, writingLens: ReturnType<typeof editorLens> | undefined
  let rowLens: ReturnType<Menu['step']>, hoveredRow: Element | null | undefined
  let rowActions: Element | null | undefined, expandedRow: Element | undefined
  let detailLens: Lens, detailArea: Element | undefined, detailTarget: Element | null | undefined
  let shortcutLens: Lens, shortcutRow: Element | undefined
  let searchFocus = 0, folderFocus = 0, headerFocus = 0, headerButton: Element | null = null

  function reset(switched: boolean) {
    scopeStrip = scopeLens = undefined
    routingGroup = routingLens = messageLenses = undefined
    writingArea = writingLens = undefined
    rowContact.reset()
    fieldContact.reset()
    rowLens = hoveredRow = undefined
    detailLens = detailArea = detailTarget = shortcutLens = shortcutRow = undefined
    if (switched) {
      folderFocus = 0
      headerFocus = 0
      headerButton = null
      rowActions = undefined
    }
  }

  function input(target: Element, event?: PointerEvent) {
    commands.input(target, event)
    utilities.input(!event, event)
    scopeLens?.input(!event, event)
    routingLens?.input(!event, event)
    if (event) writingLens?.input(event.pointerType !== 'touch')
  }

  // Standalone actions move in content coordinates, even while scrolling.
  function detailHighlight(U: Uniforms, frame: Frame, hit: Element | null) {
    const { rect, dt, live, open, blocked, pointer, panelOpacity: visible } = frame
    let target
    if (open && !blocked) {
      if (hit && front.contains(hit) && !hit.closest(':disabled, [inert], .am-contacts'))
        target = hit.closest(detailTargets)
    }
    if (target !== detailTarget && live) extend(performance.now() + 480)
    detailTarget = target
    if (target) {
      const area = target.closest('.am-scroll, .reading') ?? front
      if (detailArea !== area) detailLens = undefined
      detailArea = area
    }
    if (!live || !visible || !detailArea?.isConnected) detailLens = undefined
    if (!detailArea || (!target && !detailLens)) {
      detailArea = undefined
      U.detailLight(0, 0, 0, 0)
      return
    }
    const area = detailArea.getBoundingClientRect()
    const offset = detailArea.scrollTop
    const aim = target && toolTarget(target, area, offset, pointer, .54)
    detailLens = advanceLens(detailLens, aim ?? null, live ? dt : 1)
    if (detailLens) {
      const { x, y, rx, ry, radius, alpha } = detailLens
      U.detailBox(x + area.left - rect.left, y + area.top - rect.top - offset, rx, ry)
      U.detailLight(radius, alpha, area.top - rect.top, area.bottom - rect.top)
    } else U.detailLight(0, 0, 0, 0)
  }

  function sample(bindings: MailBindings, frame: Frame) {
    const { uniforms: U } = bindings
    const { t, dt, live, step, pointer, point, rect, view, open, composing, single, folding, batching,
      blocked, selection, panelOpacity, inboxAlpha, tools, onHeading, flow } = frame
    if (expandedRow && !expandedRow.isConnected) expandedRow = undefined
    const focused = document.activeElement
    const byKey = focused?.matches(':focus-visible') ? focused : null
    const overList = pointer && canHover.matches && !single && pointer.x >= view.left &&
      pointer.x <= view.right && pointer.y >= view.top && pointer.y <= view.bottom
    const hit = pointer && !blocked && (overList || open)
      ? document.elementFromPoint(pointer.x, pointer.y) : null
    detailHighlight(U, frame, point ? hit : byKey)
    const editor = (open && composing) || (!open && panelOpacity && writingArea)
      ? front.querySelector<HTMLElement>('.am-scroll') : null
    const field = heading.querySelector('.find')
    const lane = field?.parentElement
    const searchAlpha = lane?.parentElement && !single
      ? Number(getComputedStyle(lane).opacity) * Number(getComputedStyle(lane.parentElement).opacity)
      : 0
    searchFocus = focusAmount(searchFocus, !!field?.matches(':focus-within'), step)
    U.searchLight(searchAlpha, searchFocus)
    if (editor !== writingArea) {
      writingArea = editor
      writingLens = editor ? editorLens(editor) : undefined
      fieldContact.reset()
    }
    const scope = single ? null : heading.querySelector<HTMLElement>(batching ? batchStrip : filterStrip)
    const visible = scope?.offsetWidth ? scope : null
    if (scopeStrip !== visible) {
      scopeStrip = visible
      scopeLens = visible ? menuLens(visible) : undefined
    }
    const drops = scopeLens?.step(rect, dt, !live, !!blocked)
    bindings.drops(drops, visible ? Number(getComputedStyle(batching ? visible.parentElement ?? visible : visible).opacity) : 0)
    const utilityDrops = utilities.step(rect, dt, !live, blocked || single)
    // The dock utilities and the inbox commands share the inbox pass.
    // Give the active strip priority over a departing droplet on the other.
    const strip = onHeading && (commands.active || !utilityDrops) ? flow : utilityDrops
    bindings.utilities(single ? undefined : strip)
    if (drops?.moving || utilityDrops?.moving) extend(t + 1)
    // More than one message can now show its routing details inline.
    // The active recipient list owns the lens, even in an earlier reply.
    const routing = editor ? front.querySelector<HTMLElement>(formatStrip)
      : (open || panelOpacity)
        ? (point ? hit : byKey)?.closest<HTMLElement>('.envelope-wrap[aria-hidden=false] .routing')
          ?? (routingGroup?.isConnected && routingGroup.matches('.envelope-wrap[aria-hidden=false] .routing') ? routingGroup : null)
        : null
    if (routing !== routingGroup) {
      routingGroup = routing
      routingLens = routing ? menuLens(routing) : undefined
    }
    // The format strip borrows the foreground pass only while the
    // pointer is there. Continue integrating the field underneath it.
    const toolDrops = routingLens?.step(rect, dt, !live, !!blocked)
    const writingDrops = writingLens?.step(rect, dt, !live, !!blocked, fieldContact.releaseRate)
    const frontDrops = toolDrops || writingDrops
    const activeEditor = !!writingLens && !toolDrops && live && !blocked
    if (!activeEditor) fieldContact.reset()
    const fieldMotion = activeEditor ? fieldContact.step(frontDrops || undefined, point, dt) : undefined
    sendFlow(U.fieldFlow, U.fieldPhase, fieldMotion?.flow, activeEditor)
    if (frontDrops?.moving || fieldMotion?.moving) extend(t + 1)
    const folder = single ? null : heading.querySelector('.current-folder')
    const lit = folder && (folder.matches('[aria-expanded=true],:focus-visible') ||
      (canHover.matches && folder.matches(':hover')))
    folderFocus = folder ? focusAmount(folderFocus, !!lit, step) : 0
    // Empty state and pagination are mutually exclusive last children.
    // Scope light probes to this small subtree, never to every message.
    const footer = !single && list.lastElementChild?.matches('.empty,.mail-load') ? list.lastElementChild : null
    const action = footer?.querySelector('button')
    const hot = single || blocked || batching ? null : heading.querySelector(':is(.cancel-search,.scope-picker,.erase):enabled:is(:hover,:focus-visible,[aria-expanded=true])')
    if (hot !== headerButton && hot) {
      headerButton = hot
      headerFocus = 0
    }
    headerFocus = !batching && !single && headerButton?.isConnected ? focusAmount(headerFocus, !!hot, step) : 0
    if (!headerFocus) headerButton = null
    const alpha = (el?: Element | null) => (el ? Number(getComputedStyle(el).opacity) : 0)
    const detail = {
      folderBox: folderFocus ? folder : null,
      headerBox: headerButton,
      emptyIcon: footer?.querySelector('.empty-glass'),
      listAction: action,
      searchBox: searchAlpha > 0.001 ? field : null,
      composeBox: single ? null : composeButton,
      sendBox: editor && front.querySelector('.am-actions .am-send'),
      insertBox: editor && tools,
      rowActions,
    }
    U.inboxAlpha(inboxAlpha)
    // The hover lens is behind the words and foreground actions. During a
    // layout transition the sheet, rather than the pointer, owns the row.
    const paused = !live || single || mail.hasAttribute('data-arranging') ||
      folding || blocked
    const focusRow = byKey && list.contains(byKey) && byKey.closest('.row')
    const activeRow = expandedRow || (overList && hit && list.contains(hit) && hit.closest('.row:hover')) || focusRow || null
    // Resolve from the actual hover state so a stationary pointer still
    // catches the row that arrives under it after a scroll or a fold.
    const row = paused || activeRow === selection ? null : activeRow
    if (row !== hoveredRow && !paused) extend(t + 390)
    hoveredRow = row
    if (paused) {
      messageLenses = undefined
      rowContact.reset()
    }
    else messageLenses ??= menuLens(list)
    rowLens = messageLenses?.step(rect, dt, false, false, row, rowContact.releaseRate)
    const rowMotion = !paused ? rowContact.step(rowLens || undefined, point, dt) : undefined
    sendFlow(U.rowFlow, U.rowPhase, rowMotion?.flow, !paused)
    sendFlow(U.lastFlow, U.lastPhase, rowMotion?.trail)
    if (rowLens?.moving || rowMotion?.moving) extend(t + 1)
    bindings.messages(rowLens)
    // A row's shortcuts appear after a dwell and remain visible briefly
    // after pointer exit. Use their own animation, not the row hover alpha.
    const shortcuts = activeRow?.querySelector('.row-actions')
    if (shortcuts || !rowActions?.isConnected || !alpha(rowActions)) rowActions = shortcuts
    detail.rowActions = single ? null : rowActions
    // Only the active row is inspected, regardless of the inbox size.
    // As the small lens rises the group yields its light to that button.
    if (activeRow && shortcutRow !== activeRow) {
      shortcutRow = activeRow
      shortcutLens = undefined
    }
    if (paused || !shortcutRow?.isConnected) shortcutLens = shortcutRow = undefined
    const shortcut = !paused && activeRow && (byKey || hit)?.closest('.row-actions .ico:enabled, button.row-file:enabled, .row-action-toggle:enabled')
    const tool = shortcut && activeRow?.contains(shortcut) ? shortcut : null
    const targetTool = tool && toolTarget(tool, view, list.scrollTop, pointer, .62)
    shortcutLens = advanceLens(shortcutLens, targetTool, dt)
    if (shortcutLens) {
      const { x, y, rx, ry, alpha: gain } = shortcutLens
      U.shortcutBox(x + view.left - rect.left, y + view.top - rect.top - list.scrollTop, rx, ry)
      if (!tool) extend(t + 1)
      U.shortcutAlpha(gain)
    } else U.shortcutAlpha(0)
    U.actionLight(folderFocus * alpha(folder?.parentElement),
      alpha((action ?? detail.emptyIcon)?.parentElement), alpha(detail.rowActions),
      headerFocus * alpha(headerButton?.parentElement))
    U.listViewport(view.top - rect.top, view.bottom - rect.top)
    return { detail, editor, frontDrops, highlighted: !!detailLens }
  }

  return {
    sample, reset, input,
    leave() { writingLens?.input(false) },
    stillHover(target: Element, event: PointerEvent) {
      commands.input(target, event)
      utilities.input(false, event)
    },
    rowChanged(target: Element) {
      if (target.matches('.row[data-actions-open=true]')) expandedRow = target
      else if (target === expandedRow) expandedRow = undefined
    },
    get overRow() { return !!rowLens },
    get moving() {
      return (folderFocus > 0 && folderFocus < 1) || (headerFocus > 0 && headerFocus < 1)
    },
  }
}
