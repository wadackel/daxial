import { describe, expect, it } from 'vitest'
import { type Curve, curveAt, curveProblem, curveSummary, decodeCurve, encodeCurve } from './speed-curve'

const curveOf = (...pairs: number[]): Curve => Array.from({ length: pairs.length / 2 }, (_, index) => ({ x: pairs[index * 2], y: pairs[index * 2 + 1] }))

// The same cases as the firmware's tests/curve/test_curve.c: the graph must draw what the keyboard does.
describe('a speed curve', () => {
  it('is flat with one point, and flat before the first point and after the last', () => {
    const one = curveOf(100, 1800)
    for (const x of [0, 100, 2000]) expect(curveAt(one, x)).toBeCloseTo(1800)
    const two = curveOf(50, 900, 300, 1800)
    expect(curveAt(two, 0)).toBeCloseTo(900)
    expect(curveAt(two, 50)).toBeCloseTo(900)
    expect(curveAt(two, 300)).toBeCloseTo(1800)
    expect(curveAt(two, 1999)).toBeCloseTo(1800)
  })

  it('eases in and out between two points', () => {
    const curve = curveOf(100, 1000, 300, 2000)
    expect(curveAt(curve, 200)).toBeCloseTo(1500)
    expect(curveAt(curve, 120)).toBeCloseTo(1028)
    expect(curveAt(curve, 280)).toBeCloseTo(1972)
  })

  it('never goes past a point, and passes through every one', () => {
    const curve = curveOf(0, 300, 10, 2000, 20, 2100, 400, 600, 410, 4826, 2000, 100)
    let previous = curveAt(curve, 0)
    for (let x = 0; x <= 2000; x++) {
      const y = curveAt(curve, x)
      expect(y).toBeGreaterThanOrEqual(100 - 0.01)
      expect(y).toBeLessThanOrEqual(4826 + 0.01)
      if ((x > 0 && x <= 20) || (x > 400 && x <= 410)) expect(y).toBeGreaterThanOrEqual(previous - 0.01)
      if ((x > 20 && x <= 400) || x > 410) expect(y).toBeLessThanOrEqual(previous + 0.01)
      previous = y
    }
    for (const { x, y } of curve) expect(curveAt(curve, x)).toBeCloseTo(y)
  })

  it('keeps the slope of a straight line of points through the middle one', () => {
    const curve = curveOf(0, 600, 100, 1200, 200, 1800)
    expect((curveAt(curve, 100.1) - curveAt(curve, 99.9)) / 0.2).toBeCloseTo(6, 1)
  })

  it('goes over the wire as 4 bytes a point, and refuses what the firmware refuses', () => {
    const curve = curveOf(0, 300, 150, 600)
    expect(encodeCurve(curve)).toEqual(Uint8Array.of(0, 0, 0x2c, 0x01, 150, 0, 0x58, 0x02))
    expect(decodeCurve(encodeCurve(curve), 'pointer')).toEqual(curve)
    expect(decodeCurve(new Uint8Array(), 'pointer')).toBeNull()
    expect(decodeCurve(Uint8Array.of(0, 0, 0x78), 'pointer')).toBeNull()
    expect(curveProblem(curveOf(0, 100), 'pointer')).toBeNull()
    expect(curveProblem(curveOf(2000, 4826), 'pointer')).toBeNull()
    expect(curveProblem(curveOf(0, 99), 'pointer')).not.toBeNull()
    expect(curveProblem(curveOf(0, 4827), 'pointer')).not.toBeNull()
    expect(curveProblem(curveOf(2001, 1800), 'pointer')).not.toBeNull()
    expect(curveProblem(curveOf(0, 5), 'scroll')).toBeNull()
    expect(curveProblem(curveOf(0, 4), 'scroll')).not.toBeNull()
    expect(curveProblem(curveOf(0, 2001), 'scroll')).not.toBeNull()
    expect(curveProblem(curveOf(10, 900, 10, 1800), 'pointer')).not.toBeNull()
    expect(curveProblem(curveOf(20, 900, 10, 1800), 'pointer')).not.toBeNull()
    expect(curveProblem(curveOf(0, 100, 1, 100, 2, 100, 3, 100, 4, 100, 5, 100, 6, 100), 'pointer')).not.toBeNull()
  })

  it('is summed up in the units a person reads', () => {
    expect(curveSummary(curveOf(0, 1400), 'pointer')).toBe('1400 CPI')
    expect(curveSummary(curveOf(10, 300, 120, 600), 'pointer')).toBe('300–600 CPI')
    expect(curveSummary(curveOf(0, 219), 'scroll')).toBe('21.9 steps/in')
  })
})
