import {
  advanceBridge, advanceChoice, advanceLens, dropWake, fitRow, handoffRow,
  lensJumpLimit, lensTarget, railBridge, railChoiceAtHeight, releaseRow, rowBond,
} from './hover.ts'
import { mailParts, multipleSelector, selectionSelector } from '../surfaces/mailbox.ts'
import { bindFloat } from '../renderer/glassUniform.ts'
import { dialogActions, loginActions } from './controlOptics.ts'

const rows = '.label-list, .pref-scroll'
const field = '.credential, .connect-password'
const horizontal = field + ', .account-links, .aeris-panel-actions, .am-confirm-choices, .am-preview-top, .am-page-controls, [role=radiogroup], .login-providers, .pref-image-actions'
const pressed = 'button[aria-pressed=true]'

// Measure the visible material, not just the hit target. The caption below a
// photo and the space around a colour dot are where the refraction is visible.
function measure(element: Element, area: DOMRect, offset: number) {
  const r = element.getBoundingClientRect()
  const x = r.x - area.x, y = r.y - area.y + offset
  // Keep the full tap target. The lens lives a few pixels inside the
  // enclosing field so the two bright edges never form a double outline.
  if (element.classList?.contains('password-eye')) {
    const size = Math.min(32, r.width - 4, r.height - 4)
    return { x: x + (r.width - size) / 2, y: y + (r.height - size) / 2, width: size, height: size, radius: size / 2 }
  }
  if (element.classList?.contains('suffix-trigger')) {
    const height = Math.min(32, r.height)
    return { x, y: y + (r.height - height) / 2, width: r.width, height, radius: height / 2 }
  }
  if (element.tagName === 'LABEL') {
    if (element.parentElement?.classList.contains('label-palette')) {
      // Allow the outer shoulders to touch even on a wide colour palette.
      const height = Math.min(34, r.width - 4)
      return { x: x + 3, y: y + (r.height - height) / 2, width: r.width - 6, height, radius: height / 2 }
    }
    if (element.parentElement?.classList.contains('pref-swatches'))
      return { x: x - 2, y: y + r.height - 23, width: r.width + 4, height: 28, radius: 14 }
  }
  const radius = parseFloat(element.ownerDocument.defaultView?.getComputedStyle(element).borderTopLeftRadius ?? '')
  return { x, y, width: r.width, height: r.height, radius: radius || 16 }
}

// The same selected button remains mounted throughout a fold. Move the
// optical surface into the title before the following group passes over it.
function folderChoice(selected: Element, area: DOMRect, offset: number) {
  const panel = selected.closest?.<HTMLElement>('.rail-panel')
  const group = panel?.parentElement
  if (!panel || !group || (!panel.hasAttribute('inert') && !group.hasAttribute('data-flowing'))) return
  const title = group.querySelector('.rail-toggle')
  if (!title) return
  const head = measure(title, area, offset)
  if (!group.hasAttribute('data-flowing')) return { box: head, light: 1 }
  return railChoiceAtHeight(head, measure(selected, area, offset), panel.getBoundingClientRect().height)
}

// One pair per surface. The fixed drop stays on the selected option while
// the second one follows the pointer. Without a nearby selection the first
// drop briefly trails the second. Springs live in content coordinates.
export function menuLens(host: HTMLElement, layout?: 'horizontal' | 'vertical' | 'rows' | 'utilities' | 'actions') {
  const contacts = host.matches('.am-contacts')
  const dialog = host.matches('dialog')
  const form = dialog || host.matches('.login-page')
  const actions = `:is(${dialog ? dialogActions : loginActions}):not(:disabled, [inert] *)`
  const toolbar = host.matches(multipleSelector)
  const strip = layout === 'actions'
  const utilities = layout === 'utilities'
  const scope = toolbar || strip || host.matches(selectionSelector) || layout === 'horizontal' || layout === 'vertical' || utilities
  const routing = host.matches('.routing')
  const messages = layout === 'rows' || host.matches(mailParts.list.selector)
  const select = host.matches('.pop-select')
  const folders = host.matches('.pop-folders')
  const popover = select || host.matches('.pop-folders,.pop-filter,.pop-accounts,.pop-more,.pop-scope,.pop-move')
  const selectable = toolbar || layout ? 'button:enabled' : select ? 'button[role=option]' : 'button[aria-pressed]'
  const multi = host.matches('.pop-more')
  const hover = form ? actions + ':is(:hover,:active)' : 'button:enabled:is(:hover,:active)'
  const focus = form ? actions + ':is(:focus-visible,:has(:focus-visible))' : 'button:focus-visible'
  // The narrow dock uses display:contents. Its buttons still have real
  // rectangles, but only the dock itself has a usable scroll/clip region.
  let list: HTMLElement = utilities ? host.closest<HTMLElement>(mailParts.rail.selector) ?? host : host
  let group: Element | null = null
  let clip: Element | null = null
  let lens: ReturnType<typeof advanceLens>
  let choice: ReturnType<typeof advanceChoice>
  let bridge: ReturnType<typeof advanceBridge>
  let wake: ReturnType<typeof dropWake>
  let outgoing: ReturnType<typeof handoffRow>['wake']
  let receding: ReturnType<typeof releaseRow>
  let gap = 0
  let previousNode: Element | null = null
  let keyboard = false
  let touch = false
  let point: { x: number; y: number } | undefined
  let tapped: Element | null = null
  let hold = 0
  let committed: Element | null = null

  function reset() {
    lens = choice = bridge = wake = outgoing = receding = undefined
    gap = 0
    previousNode = null
  }

  function selection(node: Element | null) {
    // A star is a property of the message, not a selected tab. Always hand
    // off from the last visited command, including on a starred message.
    if (strip) return null
    if (toolbar) {
      // More than one mark may be active. Only merge with a neighbour.
      if (!node) return null
      return [node.previousElementSibling, node.nextElementSibling].find(el => el?.matches(pressed)) ?? null
    }
    if (scope) return host.querySelector(pressed)
    if (routing) return host.querySelector('.routing-line[data-state=copied] .routing-value')
    // The selection is always the first child. Looking for a *visible*
    // match would traverse every message on every closed-inbox frame.
    if (messages) {
      const mark = host.querySelector<HTMLElement>('.focus')
      return mark?.hidden ? null : mark
    }
    if (!node) return null
    // A suggestion is only explored after an explicit pointer or key move.
    if (contacts) return node
    if (select) {
      const current = committed ?? host.querySelector('button[aria-selected=true]')
      // Further down a long list, let successive rows touch each other
      // instead of stretching a bridge to a distant or offscreen option.
      return current === node || current === node.previousElementSibling || current === node.nextElementSibling
        ? current : null
    }
    if (folders && node.classList?.contains('rail-toggle')) {
      const active = host.querySelector(pressed)
      return active?.closest?.('.rail-group') ? active : null
    }
    if (popover && node.hasAttribute('aria-pressed')) {
      // There may be several checked tags. Only the neighbour touching
      // the explored row participates, never a chain of checked rows.
      if (multi) {
        const neighbour = [node.previousElementSibling, node.nextElementSibling].find(el => el?.matches(pressed))
        return neighbour ?? null
      }
      return committed ?? host.querySelector(pressed)
    }
    if (form) {
      const radios = node.closest('[role=radiogroup]')
      if (radios) return radios.querySelector('label:has(input:checked)')
      if (list !== host && list.matches('.label-list')) return list.querySelector('li[data-active=true]')
    }
    return null
  }

  function locate(node: Element) {
    if (!form) return
    const next = node.closest<HTMLElement>(rows) ?? host
    const row = node.closest(horizontal)
    // Never sweep light across unrelated fields or between scroll regions.
    if (next !== list || group !== row) reset()
    list = next
    group = row
    clip = node.closest('.pref-advanced-inner')
  }

  function input(byKey: boolean, event?: PointerEvent) {
    keyboard = byKey
    point = event && !byKey ? { x: event.clientX, y: event.clientY } : undefined
    touch = event?.pointerType === 'touch'
    if (!touch || event?.type === 'pointerdown') {
      hold = 0
      tapped = null
    }
    if (event?.type !== 'pointerdown' || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return
    const hit = event.target.closest(form ? actions : routing ? '.routing-value' :
      folders ? 'button.rail-toggle,button[aria-pressed]' : selectable)
    if (!hit || !host.contains(hit)) return
    locate(hit)
    // A quick tap can change :checked before the first animation frame.
    // Remember its departure point without postponing the actual action.
    const from = selection(hit)
    if (from && !choice) {
      const area = list.getBoundingClientRect()
      const box = (folders ? folderChoice(from, area, list.scrollTop)?.box : undefined) ?? measure(from, area, list.scrollTop)
      choice = advanceChoice(undefined, from, (scope && layout !== 'vertical') || !!group, 0, false, box)
    }
    if (touch) {
      tapped = hit
      hold = .16
    }
  }

  // Popovers freeze their children as soon as they begin to exit. Keep
  // the incoming tip alive for that last fraction of a second.
  function commit(target: EventTarget | null) {
    if (!popover || multi || !(target instanceof Element)) return
    committed = target.closest(selectable)
  }

  function explored() {
    if (utilities || layout === 'horizontal') {
      const expanded = host.querySelector('button[aria-haspopup=listbox][aria-expanded=true]')
      if (expanded) return expanded
    }
    if (contacts) return host.querySelector(host.hasAttribute('data-navigating')
      ? '[aria-selected=true]' : '[aria-selected=true]:hover')
    if (committed && host.inert) return committed
    committed = null
    const pointer = touch ? tapped : host.querySelector(hover)
    return keyboard ? host.querySelector(focus) ?? pointer : pointer ?? host.querySelector(focus)
  }

  function step(stage: DOMRect, dt: number, reduced: boolean, blocked = false, row?: Element | null, releaseRate = 1) {
    if (dialog && host.querySelector('dialog[open]')) {
      reset()
      tapped = null
      hold = 0
      return
    }
    hold = Math.max(0, hold - dt)
    if (!tapped?.isConnected || (hold === 0 && !(folders && tapped.closest('.rail-group[data-flowing]')))) tapped = null
    let node = blocked ? null : messages && layout !== 'rows' ? row ?? null : explored()
    if (folders) {
      // The pointer or touch target may still refer to an inert row for a
      // frame. Don't let its fading trail land on a newly exposed tag.
      if (node?.closest?.('.rail-panel[inert]')) node = null
      if (previousNode?.closest?.('.rail-panel[inert]')) reset()
    }
    if (messages || strip) {
      // Keep a single hand-off across icon spacing and thin separators.
      gap = node ? 0 : gap + dt
      if (!reduced && !blocked && gap < .065 && !node && previousNode?.isConnected &&
          (!strip || host.matches(':hover') && previousNode.matches(':enabled'))) node = previousNode
    }
    if (form && group?.isConnected === false) reset()
    if (!node && !lens && (!scope || utilities || strip) && !routing) return reset()
    if (node) locate(node)
    const area = list.getBoundingClientRect()
    const bar = utilities && host.getBoundingClientRect()
    const across = bar ? (bar.width ? bar.width > bar.height : area.width > area.height)
      : (scope && layout !== 'vertical') || !!group
    const offset = list.scrollTop
    const inner = (routing ? host.closest('.reading') : clip)?.getBoundingClientRect()
    const box = node && measure(node, area, offset)
    let selected = selection(node) ?? (!node && !routing && !messages && choice?.button.isConnected ? choice.button : null)
    const pinned = messages && selected ? measure(selected, area, offset) : undefined
    if (pinned) {
      // Only the immediate neighbour can touch the open message. Once
      // detached, let the pointer leave a wake between other rows again.
      const middle = pinned.y + pinned.height / 2
      const near = box && Math.abs(box.y + box.height / 2 - middle) < (box.height + pinned.height) / 2 + 28
      const releasing = choice && lens && (Math.abs(lens.y - middle) < lens.ry + pinned.height / 2 + 36 ||
        (bridge?.pull ?? 0) > .15)
      if (!near && !releasing) selected = null
    }
    const fold = folders && selected ? folderChoice(selected, area, offset) : undefined
    if (selected) {
      const bounds = pinned ?? fold?.box ??
        (selected === node && box ? box : measure(selected, area, offset))
      if (messages && box) {
        // The far edge continues into the reader. Align the vertical neck
        // to the mail column, independently of that horizontal connection.
        bounds.x = box.x
        bounds.width = box.width
        bounds.radius = 23
      }
      const jump = !scope && !across && choice && (!folders || choice.button !== selected) &&
        Math.abs(choice.y - bounds.y - bounds.height / 2) > lensJumpLimit
      if (jump) reset()
      choice = advanceChoice(choice, selected, across, dt, !reduced && !multi, bounds)
    } else if (node || scope || routing || messages) choice = undefined

    let target = null
    if (box) {
      // Clamp to the visible shape when a touch lands in the larger hit area.
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      const aim = point && !touch && !keyboard && !committed
        ? { x: Math.min(box.x + box.width, Math.max(box.x, point.x - area.x)),
            y: Math.min(box.y + box.height, Math.max(box.y, point.y - area.y + offset)) }
        : center
      const strength = messages ? .82 : strip ? .69 : !choice || contacts ? .54 : selected === node ? .42 : scope ? .79 : .63
      target = lensTarget(aim, [{ ...box, strength }], across)
      // Animate the shared left edge, so a long subject following a short
      // address changes width without sweeping across the column of labels.
      if (routing && target) target.x -= target.rx ?? target.radius
    }
    const switched = !!node && !!previousNode && node !== previousNode
    const free = !choice && !reduced && !blocked
    let resumed = false
    if (messages && free) {
      const elapsed = switched || !target || outgoing?.returning ? dt : dt * releaseRate
      const handoff = handoffRow(outgoing, lens, target, switched, elapsed)
      receding = releaseRow(receding, outgoing, handoff.wake, bridge, switched, dt)
      if (switched) {
        // The two rows exchange roles, but still share the same physical neck.
        const bond = outgoing ? rowBond(outgoing.age) : 1
        bridge = handoff.reversed && bridge ? { ...bridge, direction: -bridge.direction,
          pull: bridge.pull * bond, reach: bridge.reach * bond } : undefined
      }
      outgoing = handoff.wake
      lens = handoff.lens
      resumed = !!handoff.resumed
    } else outgoing = receding = undefined
    wake = free && (routing || popover || form || toolbar || (layout && scope))
      ? dropWake(wake, lens, target, switched, dt) : undefined
    if (node) previousNode = node
    const remnant = wake && { x: wake.x + (routing ? wake.width : 0), y: wake.y, rx: wake.width, ry: wake.height,
      radius: Math.min(wake.radius, wake.width, wake.height) }
    // A continuous strip can be much wider than the jump cut-off for lists.
    const contact = (bridge?.contact ?? 0) * (wake || outgoing ? .42 : 1)
    if (!resumed) lens = advanceLens(reduced ? undefined : lens, target, reduced ? 1 : dt, contact, (across || scope) && !!choice)
    if (!lens && !((scope || routing) && choice)) return reset()
    if (outgoing && lens) lens = fitRow(outgoing, lens)
    const anchor = choice ?? outgoing?.tip ?? remnant
    const cursor = routing && lens ? { ...lens, x: lens.x + lens.rx } : lens
    const previous = bridge
    bridge = (folders || routing) && !reduced ? railBridge(bridge, anchor, cursor, dt) :
      advanceBridge(reduced ? undefined : bridge, anchor, cursor, reduced ? 1 : dt, outgoing?.returning?.elapsed)
    const bond = outgoing ? rowBond(outgoing.age) : 1
    const alpha = lens?.alpha ?? 0
    const moving = !reduced && (hold > 0 || !!wake || !!outgoing || (gap > 0 && gap < .065) ||
      Math.abs((previous?.reach ?? 0) - (bridge?.reach ?? 0)) > .01 ||
      Math.abs((previous?.pull ?? 0) - (bridge?.pull ?? 0)) > .005 ||
      !!(choice && (Math.abs(choice.velocity) > .05 || Math.abs(choice.offset) > .01)) ||
      !!(lens && (!target || Math.abs(alpha - target.strength) > .002 ||
        Math.hypot(lens.vx, lens.vy) > .05 || Math.abs(lens.rx - (target.rx ?? lens.rx)) > .02 ||
        Math.abs(lens.ry - (target.ry ?? lens.ry)) > .02)))
    const dx = area.x - stage.x, dy = area.y - stage.y - offset
    const permanent = group?.matches?.('.pref-choices') ? group : null
    const fixedAlpha = outgoing?.tip.alpha ?? wake?.alpha ?? (scope ? .94 : permanent || routing ? .66 : Math.min(.68, alpha * 1.62))
    const enclosure = routing ? host.parentElement?.getBoundingClientRect() : undefined
    return {
      permanent, ...(strip && { strip: true }), ...(group?.matches?.(field) && { insideField: true }),
      x: (cursor?.x ?? 0) + dx, y: (cursor?.y ?? 0) + dy, rx: cursor?.rx ?? 0, ry: cursor?.ry ?? 0,
      radius: lens?.radius ?? 0, alpha, moving, across,
      fixed: anchor && { x: anchor.x + dx, y: anchor.y + dy, rx: anchor.rx, ry: anchor.ry, radius: anchor.radius,
        alpha: fixedAlpha * (fold?.light ?? 1) },
      ...(receding && { receding: {
        x: receding.x + dx, y: receding.y + dy, rx: receding.rx, ry: receding.ry,
        radius: receding.radius, alpha: receding.alpha,
        reach: receding.reach * receding.strength, pull: receding.pull * receding.strength,
      } }),
      reach: (bridge?.reach ?? 0) * bond, pull: (bridge?.pull ?? 0) * bond,
      top: Math.max(area.top, inner?.top ?? -Infinity, enclosure?.top ?? -Infinity) - stage.top,
      bottom: Math.min(area.bottom, inner?.bottom ?? Infinity, enclosure?.bottom ?? Infinity) - stage.top,
    }
  }
  return { step, input, commit }
}

// Both renderers take CSS-pixel geometry relative to their own canvas.
export function bindDrops(gl: WebGLRenderingContext, program: WebGLProgram, prefix: '' | 'mail' | 'rail' = '') {
  const messages = prefix === 'mail'
  const uniform = (name: string) => bindFloat(gl, program, prefix + name)
  const still = uniform('dropFixed'), cursor = uniform('dropCursor'), shape = uniform('dropShape')
  const light = uniform('dropLight'), clip = uniform('dropClip')
  const last = messages && uniform('dropLast'), lastLight = messages && uniform('dropLastLight')
  return (drop: ReturnType<ReturnType<typeof menuLens>['step']>, opacity = 1) => {
    if (!drop) return light(0, 0, 0, 0)
    const { fixed, x, y, rx, ry, radius, across, reach, pull, alpha } = drop
    if (last && lastLight) {
      const tail = drop.receding
      if (tail) {
        last(tail.x, tail.y, tail.rx, tail.ry)
        lastLight(tail.alpha, tail.radius, tail.reach, tail.pull)
      } else lastLight(0, 0, 0, 0)
    }
    if (fixed) still(fixed.x, fixed.y, fixed.rx, fixed.ry)
    cursor(x, y, rx, ry)
    shape(fixed?.radius ?? 0, radius, +across, reach)
    const depth = messages ? .7 : drop.strip ? .86 : drop.permanent ? .72 : fixed ? 1.06 : .70
    light((fixed?.alpha ?? 0) * opacity, alpha * opacity, pull, depth)
    clip(drop.top, drop.bottom)
  }
}
