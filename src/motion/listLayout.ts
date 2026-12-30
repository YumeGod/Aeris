import { reducedMotionQuery } from './motion.ts'

// Pitch includes the 4px gap between rows. There is no gap after the
// last visible row. Compact lists also fit a whole number of rows.
export function visibleRows(height: number, dense: boolean, split: boolean, wide: boolean) {
  const table = wide && !split
  const pitch = dense ? (table ? 58 : 72) : table ? 76 : wide ? 96 : 106
  return Math.max(1, Math.round((height + 4) / pitch))
}

// The taller reader rows can turn into several extra inbox rows. Measure
// one screen on either side so those rows move in order through the edge.
export function foldWindow(count: number, scroll: number, height: number, pitch: number) {
  if (height <= 0 || pitch <= 0) return { first: 0, last: 0 }
  return {
    first: Math.max(0, Math.floor((scroll - height) / pitch)),
    last: Math.min(count, Math.ceil((scroll + height * 2) / pitch)),
  }
}

// Scrollers retain fractional pixels while offsetTop and offsetHeight round.
// A one-pixel rounding difference shouldn't nudge the list on every focus.
export function revealRow(list: HTMLElement, row: HTMLElement) {
  const top = row.offsetTop
  const end = top + row.offsetHeight - list.clientHeight
  if (top < list.scrollTop - 1) list.scrollTop = top
  else if (end > list.scrollTop + 1) list.scrollTop = end
}

// Rows can be nested under a translated group or a dialog. Scroll only
// the requested panel and leave room for the fading glass at either edge.
export function revealFolder(list: HTMLElement, row: HTMLElement | null, animate = true) {
  if (!list.clientHeight || !row?.offsetHeight || row.closest('[inert]')) return
  const viewport = list.getBoundingClientRect()
  const item = row.getBoundingClientRect()
  const gap = Math.max(0, Math.min(12, (list.clientHeight - row.offsetHeight) / 2))
  const before = item.top - viewport.top - gap
  const after = item.bottom - viewport.bottom + gap
  const top = before < -1 ? before : after > 1 ? after : 0
  if (top) list.scrollBy({ top, behavior: animate && !matchMedia(reducedMotionQuery).matches ? 'smooth' : 'instant' })
}

export function revealNewFolder(list: HTMLElement | null, id: string) {
  if (list) revealFolder(list, list.querySelector<HTMLElement>('[data-folder="' + CSS.escape(id) + '"]'))
}

// Preserve the last row through a rail resize, but don't jump to the bottom
// when a previously non-scrolling list starts overflowing.
export function folderScroll(list: Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'scrollTop'>) {
  const top = list.scrollTop
  const limit = list.scrollHeight - list.clientHeight
  return { top, end: limit > 1 && top >= limit - 1 }
}

// Fraction of the eased movement when the new reader edge reaches the list.
// Shrink the available line with it, so even the tablet layout can ellipsize
// the last word instead of slicing a character off at the viewport boundary.
export const seam = 0.64
type Line = Pick<DOMRect, 'x' | 'y' | 'width'>
export function subjectPath(start: Line, end: Line, dx: number, dy: number, opening: boolean) {
  const x = start.x - end.x - dx
  const y = start.y - end.y - dy
  const turnX = x * (opening ? 0.39 : 0.23)
  const turnY = y * (opening ? 0.15 : 0.77)
  const available = end.width - turnX - dx * (1 - seam)
  return [
    { x, y, width: start.width, offset: 0 },
    {
      x: turnX,
      y: turnY,
      width: opening ? Math.max(0, Math.min(end.width, available)) : Math.min(start.width, end.width),
      offset: opening ? seam : 0.48,
    },
    { x: 0, y: 0, width: end.width, offset: 1 },
  ]
}

// Preserve subpixel heights through both a layout fold and a scroll restore.
export function rowPitch(list: HTMLElement, row: HTMLElement) {
  return row.getBoundingClientRect().height + parseFloat(getComputedStyle(list).rowGap)
}

// Keep keyboard navigation in the same list when rows are recycled.
export function focusResult(list: HTMLElement | null, index: number) {
  const rows = list?.querySelectorAll<HTMLElement>('.open-message')
  if (!list || !rows?.length) return
  const button = rows[Math.max(0, Math.min(index, rows.length - 1))]
  button.focus({ preventScroll: true })
  revealRow(list, button.parentElement!)
}

// The row height changes with the reading layout. Track the first visible
// message and fraction of a row instead of a pixel offset.
export type ListPosition = { id: string; fraction: number; top: number }

export function saveListPosition(cache: Map<string, ListPosition>, key: string, el: HTMLElement) {
  const first = el.querySelector<HTMLElement>('[data-record]')
  if (!first) return
  const pitch = rowPitch(el, first)
  const row = el.querySelector<HTMLElement>('#result-' + Math.floor(el.scrollTop / pitch))?.parentElement
  if (!row?.dataset.record) return
  cache.delete(key)
  cache.set(key, {
    id: row.dataset.record,
    fraction: (el.scrollTop - row.offsetTop) / pitch,
    top: el.scrollTop,
  })
  if (cache.size > 64) cache.delete(cache.keys().next().value!)
}
export function restoreListPosition(el: HTMLElement, anchor?: ListPosition) {
  if (!el.clientHeight) return
  if (!anchor) {
    el.scrollTop = 0
    return
  }
  const row = [...el.querySelectorAll<HTMLElement>('[data-record]')].find(
    (r) => r.dataset.record === anchor.id,
  )
  el.scrollTop = row
    ? row.offsetTop + rowPitch(el, row) * anchor.fraction
    : anchor.top
}
