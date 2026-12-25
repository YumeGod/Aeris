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
