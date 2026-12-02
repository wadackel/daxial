/**
 * A speed curve of the dax pointer modes, as proto/modules/dax/settings/settings.proto describes it:
 * from how fast the ball rolls to an absolute speed, the pointer's in CPI and scrolling's in steps
 * per inch of ball travel.
 */

/** A point in the units the keyboard stores: x in tenths of a cm/s, y in CPI or in tenths of a step per inch. */
export interface CurvePoint {
  x: number
  y: number
}

export type Curve = CurvePoint[]

export type CurveKind = 'pointer' | 'scroll'

export const CURVE_MAX_POINTS = 6
const POINT_BYTES = 4

/** What the keyboard takes, in its own units. The firmware lists no range for a BYTES setting, so these come from settings.proto. */
export const CURVE_LIMITS = {
  x: { min: 0, max: 2000 },
  pointer: { min: 100, max: 4826 },
  scroll: { min: 5, max: 2000 },
} as const

/** Tenths of a cm/s; tenths of a step per inch for scrolling, CPI for the pointer. */
export const X_SCALE = 10
export const yScale = (kind: CurveKind) => (kind === 'pointer' ? 1 : 10)
export const yUnit = (kind: CurveKind) => (kind === 'pointer' ? 'CPI' : 'steps/in')

export function encodeCurve(curve: Curve): Uint8Array {
  const bytes = new Uint8Array(curve.length * POINT_BYTES)
  const view = new DataView(bytes.buffer)
  curve.forEach(({ x, y }, index) => {
    view.setUint16(index * POINT_BYTES, x, true)
    view.setUint16(index * POINT_BYTES + 2, y, true)
  })
  return bytes
}

/** Null for bytes that are no curve of this kind, an empty slot (one without a curve of its own) included. */
export function decodeCurve(bytes: Uint8Array | null, kind: CurveKind): Curve | null {
  if (!bytes || bytes.length === 0 || bytes.length % POINT_BYTES !== 0) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const curve = Array.from({ length: bytes.length / POINT_BYTES }, (_, index) => ({ x: view.getUint16(index * POINT_BYTES, true), y: view.getUint16(index * POINT_BYTES + 2, true) }))
  return curveProblem(curve, kind) === null ? curve : null
}

/** Why the keyboard would refuse the curve, or null. */
export function curveProblem(curve: Curve, kind: CurveKind): string | null {
  if (curve.length === 0 || curve.length > CURVE_MAX_POINTS) return `A curve has 1 to ${CURVE_MAX_POINTS} points.`
  const { min, max } = CURVE_LIMITS[kind]
  for (const [index, { x, y }] of curve.entries()) {
    if (!Number.isInteger(x) || x < CURVE_LIMITS.x.min || x > CURVE_LIMITS.x.max) return 'A ball speed is outside what the keyboard takes.'
    if (!Number.isInteger(y) || y < min || y > max) return 'A speed is outside what the keyboard takes.'
    if (index > 0 && x <= curve[index - 1].x) return 'Each point needs a higher ball speed than the one before it.'
  }
  return null
}

/** The slope at each point: flat at both ends, and between them PCHIP's, so the curve never goes past a point. */
function slopes(curve: Curve): number[] {
  const m = curve.map(() => 0)
  for (let i = 1; i + 1 < curve.length; i++) {
    const h0 = curve[i].x - curve[i - 1].x
    const h1 = curve[i + 1].x - curve[i].x
    const d0 = (curve[i].y - curve[i - 1].y) / h0
    const d1 = (curve[i + 1].y - curve[i].y) / h1
    if (d0 * d1 <= 0) continue
    const w0 = 2 * h1 + h0
    const w1 = h1 + 2 * h0
    m[i] = (w0 + w1) / (w0 / d0 + w1 / d1)
  }
  return m
}

/** The curve's value at ball speed `x`, as the keyboard computes it: flat outside the points, a cubic Hermite between them. */
export function curveAt(curve: Curve, x: number): number {
  const n = curve.length
  if (n === 0) return 0
  if (x <= curve[0].x) return curve[0].y
  if (x >= curve[n - 1].x) return curve[n - 1].y
  const m = slopes(curve)
  let i = 0
  while (x >= curve[i + 1].x) i++
  const h = curve[i + 1].x - curve[i].x
  const t = (x - curve[i].x) / h
  const [t2, t3] = [t * t, t * t * t]
  return (2 * t3 - 3 * t2 + 1) * curve[i].y + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * curve[i + 1].y + (t3 - t2) * h * m[i + 1]
}

/** Every point at the speed the curve gives at its slowest, so the speed no longer depends on the ball's. */
export const flatten = (curve: Curve): Curve => [{ x: curve[0].x, y: curve[0].y }]

/** "1400 CPI" for a flat curve, "300–600 CPI" for one that rises or falls, in the units a person reads. */
export function curveSummary(curve: Curve, kind: CurveKind): string {
  const ys = curve.map((point) => point.y)
  const [low, high] = [Math.min(...ys), Math.max(...ys)]
  const shown = (y: number) => formatScaled(y, yScale(kind))
  return low === high ? `${shown(low)} ${yUnit(kind)}` : `${shown(low)}–${shown(high)} ${yUnit(kind)}`
}

/** A stored number in the units a person reads: 52 tenths as "5.2", 1400 CPI as "1400". */
export const formatScaled = (value: number, scale: number) => (scale === 1 ? String(Math.round(value)) : (value / scale).toFixed(1))

/** Every point, as "900 CPI at 2.0 cm/s, 1800 CPI at 15.0 cm/s". */
export const curveText = (curve: Curve, kind: CurveKind) => curve.map(({ x, y }) => `${formatScaled(y, yScale(kind))} ${yUnit(kind)} at ${formatScaled(x, X_SCALE)} cm/s`).join(', ')
