import { ease, type SelectionFrame } from '../optics/selectionSpring.ts'
import { mailParts } from '../surfaces/mailbox.ts'

// Preserve the same neck, rounded cut points and faint tail without WebGL.
export function drawSelectionOutline(
  mail: HTMLElement,
  stage: DOMRect,
  pane: DOMRect,
  row: DOMRect,
  expanded: boolean,
  state: SelectionFrame,
) {
  const visible = expanded && pane.width > 0 && row.width > 0 && pane.left > row.left
  mail.classList.toggle('joined', visible)
  if (!visible) return

  const { py, tail, bond, pullStrength, peel, pullSide, splitY, splitSpan, tendon, recovery, echo: wave } = state
  const x = pane.left - stage.left
  const y = pane.top - stage.top
  const right = x + pane.width
  const bottom = y + pane.height
  const rowLeft = row.left - stage.left
  const rowTop = row.top - stage.top
  const halfHeight = row.height / 2
  const rowMid = rowTop + halfHeight
  const rowBottom = rowTop + halfHeight * 2
  const center = rowMid - tail * 9
  const joinX = x - 51

  // Trace clockwise. Only the pane's left edge and the row's right edge change.
  const panel = `M ${x + 36} ${y} H ${right - 36} q 36 0 36 36 V ${bottom - 36} q 0 36 -36 36 H ${x + 36} q -36 0 -36 -36 `
  const panelEnd = ` V ${y + 36} q 0 -36 36 -36 Z`
  const listEdge = ` H ${rowLeft + 23} q -23 0 -23 -23 V ${rowTop + 23} q 0 -23 23 -23 H ${joinX}`
  const pull = 4 * ease(0.02, 0.28, bond)
  let shape: string
  if (pullStrength > 0.4 && peel < 1) {
    const fixed = rowMid + tendon.offset
    const attach = center - pullSide * ease(0, 0.64, peel) * 10
    const length = Math.hypot(attach - fixed, 22)
    const span = 0.74 + (halfHeight * 0.81 - 0.74) * Math.pow(1 - peel, 1.65)
    const mid = (fixed + attach) / 2
    const dx = ((attach - fixed) / length) * span
    const dy = (22 / length) * span
    const nx = x - 11 + dx,
      ny = mid + dy
    const sx = x - 11 - dx,
      sy = mid - dy
    const openSize = 23 + span
    const vx = 7.1,
      vy = (attach - fixed) * 0.245
    const lower =
      ` V ${fixed + openSize} C ${x} ${fixed + span} ${Math.min(x, nx + vx)} ${ny - vy} ${nx} ${ny}` +
      ` C ${nx - vx} ${ny + vy} ${x - 14} ${rowBottom} ${joinX} ${rowBottom}`
    const upper =
      ` C ${x - 14} ${rowTop} ${sx - vx} ${sy + vy} ${sx} ${sy}` +
      ` C ${Math.min(x, sx + vx)} ${sy - vy} ${x} ${fixed - span} ${x} ${fixed - openSize}`
    shape = panel + lower + listEdge + upper + panelEnd
  } else if (recovery > 0 && pullStrength > 0.4 && bond <= 0.28) {
    const fixed = rowMid + tendon.offset
    const span = splitSpan - 1.8 * pullSide - 3.5 * tail
    // Two separate cubic outlines start at the same two cut points.
    // Rotate the round tips to face each other while their bases settle.
    function endCap(reader: boolean) {
      const u = Math.min(1, recovery * (reader ? 1 : 1.16))
      const k = (1 - u) ** 3 * (1 + 2.25 * u)
      const weight = ease(0.08, 0.86, u)
      const mix = (a: number, b: number) => a + (b - a) * weight
      const cx = reader ? x - 11 * k : x - 16 + pull + (5 - pull) * k
      const cy = reader ? fixed + 0.5 * span * k : center - (10 * pullSide + 0.5 * span) * k
      const rad = (0.74 + 3.4 * ease(0, 0.36, u)) * (1 - ease(0.4, 0.94, u))
      const theta = Math.atan2(span, 22) * (1 - ease(0.06, 0.59, u))
      const ax = -Math.cos(theta),
        ay = Math.sin(theta)
      const side = reader ? 1 : -1
      const dx = side * rad * ay,
        dy = side * rad * -ax
      const vx = side * rad * 1.333 * ax,
        vy = side * rad * 1.333 * ay
      const tip = ` C ${cx + dx + vx} ${cy + dy + vy} ${cx - dx + vx} ${cy - dy + vy} ${cx - dx} ${cy - dy}`

      const handle = side * 7.1 * k * (1 - ease(0.15, 0.66, u))
      const vertical = side * span * 0.245 * k
      const offset = weight * side * (reader ? 10 : 21)
      const baseX = reader ? x : mix(x - 14, x - 23)
      const startY = reader ? mix(fixed + rad, fixed + 8) : rowTop
      const endY = reader ? mix(fixed - rad, fixed - 9) : rowBottom
      const clampX = (v: number) => (reader ? Math.min(x, v) : v)
      const start = reader ? ` V ${fixed + 23.74}` : ''
      const end = reader ? `${x} ${fixed - 23.74}` : `${joinX} ${rowBottom}`
      const startHandle = `${clampX(cx + dx + handle)} ${cy + dy - vertical + offset}`
      const endHandle = `${clampX(cx - dx - handle)} ${cy - dy + vertical - offset}`
      const toTip = ` C ${baseX} ${startY} ${startHandle} ${cx + dx} ${cy + dy}`
      const fromTip = ` C ${endHandle} ${baseX} ${endY} ${end}`
      return start + toTip + tip + fromTip
    }
    shape = panel + endCap(true) + panelEnd + ` M ${joinX} ${rowBottom}` + listEdge + endCap(false) + ' Z'
  } else if (bond <= 0.28) {
    const end = x - 16 + pull
    const panelLip =
      ` V ${center + 32} C ${x} ${center + 8} ${x - pull} ${center + 10} ${x - pull} ${center}` +
      ` S ${x} ${center - 9} ${x} ${center - 32}`
    const rowLip =
      ` C ${x - 23} ${rowTop} ${end} ${center - 21} ${end} ${center}` +
      ` S ${x - 23} ${rowBottom} ${joinX} ${rowBottom} Z`
    shape = panel + panelLip + panelEnd + ` M ${joinX} ${rowBottom}` + listEdge + rowLip
  } else {
    const reach = ease(0.28, 1, bond)
    const neck = reach * halfHeight * 0.81 + 1
    const pin = x - 8 - 5 * reach
    const low = center + neck
    const high = center - neck
    const lower =
      ` V ${low + 23} Q ${x} ${low} ${pin} ${low}` +
      ` C ${pin - 12} ${low} ${x - 21} ${rowBottom} ${joinX} ${rowBottom}`
    const upper = ` C ${x - 21} ${rowTop} ${pin - 12} ${high} ${pin} ${high} Q ${x} ${high} ${x} ${high - 23}`
    shape = panel + lower + listEdge + upper + panelEnd
  }

  mail.querySelector(mailParts.outline.selector + ' path')!.setAttribute('d', shape)
  const tailLight = mail.querySelector<SVGPathElement>(mailParts.echo.selector)!
  const u = wave.panel
  const opacity = wave.strength * wave.panelGain * ease(0, 0.14, u) * (1 - ease(0.12, 1, u)) * (1 - 0.32 * u)
  tailLight.setAttribute('opacity', String(0.32 * opacity))
  if (opacity > 0) {
    const radius = 57 * u * (1.49 - 0.49 * u)
    const at = rowMid + splitY - py
    tailLight.setAttribute('d', `M ${x + 0.6} ${at - radius} a ${radius / 2.7} ${radius} 0 0 1 0 ${2 * radius}`)
    tailLight.style.strokeWidth = String(1.2 + 1.9 * u)
  }
}
