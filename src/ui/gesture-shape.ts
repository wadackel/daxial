import type { GestureDirection } from '../subsystems/dax-gesture'

const STEP: Record<GestureDirection, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }

/** The points of a drawn gesture in unit steps from [0, 0], x to the right and y down. */
export function shapePath(pattern: GestureDirection[]): Array<[number, number]> {
  const points: Array<[number, number]> = [[0, 0]]
  for (const direction of pattern) {
    const [x, y] = points[points.length - 1]
    const [dx, dy] = STEP[direction]
    points.push([x + dx, y + dy])
  }
  return points
}
