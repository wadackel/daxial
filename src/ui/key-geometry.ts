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

/** The key next to `from` in a direction, by the keys' centers; `from` itself at an edge. */
export function neighborKey(keys: KeyPhysicalAttrs[], from: number, direction: 'left' | 'right' | 'up' | 'down'): number {
  const origin = keys[from]
  if (!origin) return from
  const here = center(origin)
  const horizontal = direction === 'left' || direction === 'right'
  const sign = direction === 'left' || direction === 'up' ? -1 : 1
  let best = from
  let bestCost = Infinity
  let bestInLine = false
  keys.forEach((key, position) => {
    if (position === from) return
    const there = center(key)
    const along = (horizontal ? there.x - here.x : there.y - here.y) * sign
    const across = Math.abs(horizontal ? there.y - here.y : there.x - here.x)
    if (along < origin.width / 2) return
    // A key up to half a key off the line is in the same row or column, and any such key beats one
    // that is not: the arrows walk along a row rather than drift into the next one.
    const inLine = across <= (horizontal ? origin.height : origin.width) / 2
    // Sideways there is nothing but the row. Up and down may step to a key that is offset, as thumb keys are.
    if (!inLine && (horizontal || bestInLine)) return
    const cost = along + across * 2.5
    if (cost < bestCost || (inLine && !bestInLine)) {
      bestCost = cost
      best = position
      bestInLine = inLine
    }
  })
  return best
}
