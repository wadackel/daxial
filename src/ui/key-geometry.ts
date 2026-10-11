import type { KeyPhysicalAttrs } from '../gen/keymap_pb.js'

/** The key next to `from` in a direction, by the keys' centers; `from` itself at an edge. */
export function neighborKey(keys: KeyPhysicalAttrs[], from: number, direction: 'left' | 'right' | 'up' | 'down'): number {
  const center = (key: KeyPhysicalAttrs) => ({ x: key.x + key.width / 2, y: key.y + key.height / 2 })
  const origin = keys[from]
  if (!origin) return from
  const here = center(origin)
  const horizontal = direction === 'left' || direction === 'right'
  const sign = direction === 'left' || direction === 'up' ? -1 : 1
  let best = from
  let bestCost = Infinity
  keys.forEach((key, position) => {
    if (position === from) return
    const there = center(key)
    const along = (horizontal ? there.x - here.x : there.y - here.y) * sign
    const across = Math.abs(horizontal ? there.y - here.y : there.x - here.x)
    // Half a key off the line still counts as the same row or column.
    if (along < origin.width / 2) return
    const cost = along + across * 2.5
    if (cost < bestCost) {
      bestCost = cost
      best = position
    }
  })
  return best
}
