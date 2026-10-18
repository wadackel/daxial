import type { GestureDirection } from '../subsystems/dax-gesture'
import { shapePath } from './gesture-shape'

/**
 * A gesture as it is drawn on the trackball: a start dot, the path and an arrowhead on its last
 * stroke, over a faint grid one unit wider than the path on each side.
 */
export function GestureShape({ pattern, size, selected }: { pattern: GestureDirection[]; size: number; selected?: boolean }) {
  const points = shapePath(pattern)
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  // The divisor counts the grid's margin unit on each side, so the grid as well as the path stays
  // inside the 80% of the square left by the padding.
  const unit = (0.8 * size) / (Math.max(maxX - minX, maxY - minY) + 2)
  const scale = size / 52
  const at = (x: number, y: number) => [size / 2 + (x - (minX + maxX) / 2) * unit, size / 2 + (y - (minY + maxY) / 2) * unit] as const
  const grid: Array<readonly [number, number]> = []
  for (let y = minY - 1; y <= maxY + 1; y++) for (let x = minX - 1; x <= maxX + 1; x++) grid.push(at(x, y))
  const ink = selected ? '#5b5bd6' : '#1b1d27'
  const drawn = points.map(([x, y]) => at(x, y))
  const [startX, startY] = drawn[0]
  const last = drawn[drawn.length - 1]
  const before = drawn[drawn.length - 2]
  const strokeWidth = 2.5 * scale
  // The line keeps its width as the shape grows, so the start dot and the arrowhead never get
  // smaller than it, and the grid dots never larger than a fraction of a unit.
  const head = Math.max(Math.min(unit * 0.3, 6 * scale), strokeWidth * 1.6)
  const arrowhead = before
    ? (() => {
        const [dx, dy] = [Math.sign(last[0] - before[0]), Math.sign(last[1] - before[1])]
        const side = (s: number) => `${last[0] - dx * head - s * dy * head},${last[1] - dy * head + s * dx * head}`
        return `M${side(1)}L${last[0]},${last[1]}L${side(-1)}`
      })()
    : null
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="shrink-0">
      {grid.map(([x, y]) => (
        <circle key={`${x},${y}`} cx={x} cy={y} r={Math.max(0.6, Math.min(1.5 * scale, unit * 0.12))} fill="#a2a7b4" />
      ))}
      <circle cx={startX} cy={startY} r={Math.max(strokeWidth * 0.9, Math.min(3.5 * scale, unit * 0.16))} fill={ink} />
      {drawn.length > 1 && (
        <path
          d={`M${drawn.map(([x, y]) => `${x},${y}`).join('L')}${arrowhead ? arrowhead : ''}`}
          fill="none"
          stroke={ink}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  )
}
