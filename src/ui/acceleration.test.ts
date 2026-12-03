import { describe, expect, it } from 'vitest'
import { curveAt, speedUnit } from './acceleration'

describe('the speed unit of a mode', () => {
  it('shows counts/s as they are when the sensor resolution is not known', () => {
    expect(speedUnit(null)).toMatchObject({ unit: 'counts/s' })
    expect(speedUnit(null).shown(1234)).toBe(1234)
  })

  it('shows mm/s of the ball by the resolution', () => {
    expect(speedUnit(1400)).toMatchObject({ unit: 'mm/s' })
    expect(speedUnit(1400).shown(5000)).toBe(91)
    expect(speedUnit(800).shown(5000)).toBe(159)
  })
})

describe('the acceleration curve', () => {
  it('rises from 0 at rest to 1 at the fast speed, and stays there', () => {
    for (const curve of ['smooth', 'linear'] as const) {
      expect(curveAt(curve, 0)).toBe(0)
      expect(curveAt(curve, 0.5)).toBe(0.5)
      expect(curveAt(curve, 1)).toBe(1)
      expect(curveAt(curve, 2)).toBe(1)
    }
    // Smooth keeps slow movement near the slow factor and levels off into the fast one.
    expect(curveAt('smooth', 0.2)).toBeCloseTo(0.104)
    expect(curveAt('smooth', 0.8)).toBeCloseTo(0.896)
    expect(curveAt('linear', 0.2)).toBe(0.2)
  })
})
