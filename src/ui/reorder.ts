/**
 * Where a dragged row ends up: the number of the other rows whose middle is above the pointer.
 * That is the index the row is inserted at once it has been taken out of the list.
 */
export function dropIndex(midpoints: number[], from: number, y: number): number {
  return midpoints.filter((midpoint, index) => index !== from && midpoint < y).length
}

/** Where the row at `index` ends up when the row at `from` moves to `to`. */
export function movedIndex(index: number, from: number, to: number): number {
  if (index === from) return to
  if (from < index && index <= to) return index - 1
  if (to <= index && index < from) return index + 1
  return index
}
