import type { KeyPhysicalAttrs } from '../gen/keymap_pb.js'

const center = (key: KeyPhysicalAttrs) => ({ x: key.x + key.width / 2, y: key.y + key.height / 2 })

/**
 * Where a block of keys lands when its first key is put on `anchor`: each key as far from the
 * anchor as it was from the block's first key, on the board rather than in key numbers. Rows differ
 * in length, so a number offset would send the lower rows of a block sideways. A key with no key
 * within half a key of its place is left out.
 */
export function placeBlock(keys: KeyPhysicalAttrs[], block: number[], anchor: number): Map<number, number> {
  const placed = new Map<number, number>()
  const first = keys[block[0] ?? -1]
  const target = keys[anchor]
  if (!first || !target) return placed
  const from = center(first)
  const to = center(target)
  const taken = new Set<number>()
  for (const position of block) {
    const key = keys[position]
    if (!key) continue
    const here = center(key)
    const want = { x: to.x + here.x - from.x, y: to.y + here.y - from.y }
    const at = keys.findIndex((candidate, index) => {
      const there = center(candidate)
      return !taken.has(index) && Math.abs(there.x - want.x) < candidate.width / 2 && Math.abs(there.y - want.y) < candidate.height / 2
    })
    if (at === -1) continue
    taken.add(at)
    placed.set(position, at)
  }
  return placed
}

/**
 * The keys of the row `from` is in, by position. Geometry alone cannot say which row a key half a key
 * off two rows belongs to, but the order can: a layout lists its keys row by row, left to right, so a
 * row runs on for as long as each key is to the right of the one before and within half a key of its height.
 */
function rowOf(keys: KeyPhysicalAttrs[], from: number): number[] {
  const continues = (previous: number, next: number) => {
    const before = center(keys[previous])
    const after = center(keys[next])
    return after.x > before.x && Math.abs(after.y - before.y) <= keys[previous].height / 2
  }
  let first = from
  while (first > 0 && continues(first - 1, first)) first--
  let last = from
  while (last < keys.length - 1 && continues(last, last + 1)) last++
  return Array.from({ length: last - first + 1 }, (_, offset) => first + offset)
}

/** The key next to `from` in a direction, by the keys' centers; `from` itself at an edge. */
export function neighborKey(keys: KeyPhysicalAttrs[], from: number, direction: 'left' | 'right' | 'up' | 'down'): number {
  const origin = keys[from]
  if (!origin) return from
  const here = center(origin)
  const sign = direction === 'left' || direction === 'up' ? -1 : 1
  let best = from
  let bestCost = Infinity

  // Sideways there is nothing but the row: the arrows stop at its end.
  if (direction === 'left' || direction === 'right') {
    for (const position of rowOf(keys, from)) {
      const along = (center(keys[position]).x - here.x) * sign
      if (along > 0 && along < bestCost) {
        bestCost = along
        best = position
      }
    }
    return best
  }

  let bestInLine = false
  keys.forEach((key, position) => {
    if (position === from) return
    const there = center(key)
    const along = (there.y - here.y) * sign
    const across = Math.abs(there.x - here.x)
    if (along < origin.height / 2) return
    // A key up to half a key off the line is in the same column, and any such key beats one that is
    // not. Failing that, up and down may step to a key that is offset, as thumb keys are.
    const inLine = across <= origin.width / 2
    if (!inLine && bestInLine) return
    const cost = along + across * 2.5
    if (cost < bestCost || (inLine && !bestInLine)) {
      bestCost = cost
      best = position
      bestInLine = inLine
    }
  })
  return best
}
