import { CURVE_LIMITS, CURVE_MAX_POINTS, type Curve, type CurveKind, type CurvePoint, curveAt } from '../subsystems/speed-curve'

/** One press of an arrow or a nudge button, in the units the keyboard stores: 0.5 cm/s, 10 CPI, 0.5 steps an inch. */
export const STEPS = { x: 5, pointer: 10, scroll: 5 } as const
export const stepOf = (axis: 'x' | 'y', kind: CurveKind) => (axis === 'x' ? STEPS.x : STEPS[kind])

/** Where point `index` may go: past neither neighbor, within what the keyboard takes. */
export function pointBounds(curve: Curve, index: number, kind: CurveKind) {
  return {
    x: { min: index > 0 ? curve[index - 1].x + 1 : CURVE_LIMITS.x.min, max: index < curve.length - 1 ? curve[index + 1].x - 1 : CURVE_LIMITS.x.max },
    y: CURVE_LIMITS[kind],
  }
}

export const clamp = (value: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, value))

/** The point moved by whole steps, kept within its bounds. */
export function nudged(curve: Curve, index: number, kind: CurveKind, by: { x: number; y: number }): CurvePoint {
  const bounds = pointBounds(curve, index, kind)
  const { x, y } = curve[index]
  return { x: clamp(x + by.x * stepOf('x', kind), bounds.x), y: clamp(y + by.y * stepOf('y', kind), bounds.y) }
}

/** A point halfway along the widest gap between points, on the curve, or 10 cm/s past the only one. */
export function pointToAdd(curve: Curve): { index: number; point: CurvePoint } | null {
  if (curve.length >= CURVE_MAX_POINTS) return null
  if (curve.length === 1) {
    const x = curve[0].x + 100 <= CURVE_LIMITS.x.max ? curve[0].x + 100 : curve[0].x - 100
    return { index: x > curve[0].x ? 1 : 0, point: { x, y: curve[0].y } }
  }
  let widest = 0
  for (let index = 1; index < curve.length - 1; index++) if (curve[index + 1].x - curve[index].x > curve[widest + 1].x - curve[widest].x) widest = index
  const x = Math.round((curve[widest].x + curve[widest + 1].x) / 2)
  if (x <= curve[widest].x) return null
  return { index: widest + 1, point: { x, y: Math.round(curveAt(curve, x)) } }
}
