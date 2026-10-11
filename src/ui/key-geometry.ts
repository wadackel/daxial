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
