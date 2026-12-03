import { describe, expect, it } from 'vitest'
import type { Acceleration, Mode } from '../subsystems/dax-pointer'
import { afterWrites, factorAt, fractionOf, keepOthers, percentsOf, plan, rangeText, type SpeedTarget, solve, speedAt, stackOf, targetOf, withValues } from './pointer-speed'

const acceleration = (slowPercent = 100, fastPercent = 100, fastSpeed = 5000): Acceleration => ({
  slowPercent,
  fastPercent,
  fastSpeed,
  curve: 'smooth',
  ranges: { slowPercent: { min: 1, max: 1000 }, fastPercent: { min: 1, max: 1000 }, fastSpeed: { min: 0, max: 1000000 } },
})

const mode = (slot: number, name: string, settings: Partial<Mode> = {}): Mode => ({
  slot,
  name,
  scaleMultiplier: 1,
  scaleDivisor: 1,
  rotationDegrees: 0,
  xInvert: false,
  yInvert: false,
  xySwapEnabled: false,
  xyToScrollEnabled: false,
  activeLayers: 0,
  calledOnly: false,
  builtIn: true,
  written: false,
  ranges: { scaleMultiplier: { min: 1, max: 65535 }, scaleDivisor: { min: 1, max: 32767 }, rotationDegrees: { min: -360, max: 360 }, activeLayers: { min: 0, max: 2147483647 } },
  acceleration: acceleration(),
  ...settings,
})

/** dax6 as it comes, with a slower mode a key calls. */
const dax6 = () => [
  mode(0, 'Pointer'),
  mode(1, 'Scroll', { xyToScrollEnabled: true, activeLayers: 1 << 6, scaleDivisor: 64, yInvert: true }),
  mode(2, 'Precision', { calledOnly: true, scaleDivisor: 3 }),
]
const sensor = { value: 1400, min: 608, max: 4826 }

const apply = afterWrites

describe('factorAt', () => {
  it('follows the firmware: slow at rest, fast from the fast speed on, and the curve between', () => {
    const settings = acceleration(50, 200, 4000)
    expect(factorAt(settings, 0)).toBe(50)
    expect(factorAt(settings, 4000)).toBe(200)
    expect(factorAt(settings, 9000)).toBe(200)
    // Halfway along smoothstep is halfway between the factors.
    expect(factorAt(settings, 2000)).toBe(125)
    expect(factorAt({ ...settings, curve: 'linear' }, 1000)).toBe(88)
    expect(factorAt({ ...settings, fastSpeed: 0 }, 0)).toBe(200)
  })
})

describe('fractionOf and percentsOf', () => {
  it('give the shortest fraction, and whole percents as far apart as the firmware takes', () => {
    expect(fractionOf(1 / 3)).toEqual({ mul: 1, div: 3 })
    expect(fractionOf(0.4)).toEqual({ mul: 2, div: 5 })
    expect(fractionOf(1e-9)).toEqual({ mul: 1, div: 32767 })
    expect(percentsOf(2.5)).toEqual({ slow: 400, fast: 1000 })
    expect(percentsOf(1500 / 1400)).toEqual({ slow: 924, fast: 990 })
    expect(percentsOf(1600 / 1300)).toEqual({ slow: 806, fast: 992 })
    expect(percentsOf(0.5)).toEqual({ slow: 1000, fast: 500 })
    expect(percentsOf(1)).toEqual({ slow: 100, fast: 100 })
    expect(percentsOf(5000)).toEqual({ slow: 1, fast: 1000 })
  })
})

describe('targetOf', () => {
  it('reads each mode with the modes that are always on, Pointer first', () => {
    const modes = dax6()
    expect(targetOf(modes[0], modes, 1400)).toMatchObject({ slow: 1400, fast: 1400 })
    expect(targetOf(modes[2], modes, 1400).slow).toBeCloseTo(1400 / 3)
    // Scroll is 1/64 of the sensor, in steps per inch.
    expect(targetOf(modes[1], modes, 1400).slow).toBeCloseTo(1400 / 64)
    expect(stackOf(modes[2], modes).map((each) => each.name)).toEqual(['Pointer', 'Precision'])
  })

  it('places the fast speed where the mode takes accel_speed counts per second', () => {
    const modes = [mode(0, 'Pointer', { acceleration: acceleration(50, 100, 5000) })]
    // 5000 counts/s at 1400 CPI is 9.07 cm/s.
    expect(targetOf(modes[0], modes, 1400)).toMatchObject({ slow: 700, fast: 1400 })
    expect(targetOf(modes[0], modes, 1400).fastCm).toBeCloseTo((5000 / 1400) * 2.54, 3)
  })

  it('measures a later mode on what the earlier ones gave it', () => {
    const modes = [mode(0, 'Pointer', { scaleDivisor: 2 }), mode(2, 'Precision', { calledOnly: true, acceleration: acceleration(100, 200, 5000) })]
    // Precision takes half the sensor's counts, so it reaches 5000 counts/s at twice the ball speed.
    expect(targetOf(modes[1], modes, 1400).fastCm).toBeCloseTo((10000 / 1400) * 2.54, 3)
  })

  it('leaves out an earlier mode’s factor while a mode scrolls, as the firmware does', () => {
    const modes = [mode(0, 'Pointer', { acceleration: acceleration(50, 200) }), mode(1, 'Scroll', { xyToScrollEnabled: true, activeLayers: 64, scaleDivisor: 64 })]
    expect(speedAt(stackOf(modes[1], modes), 1400, 0)).toBeCloseTo(1400 / 64)
    expect(speedAt(stackOf(modes[1], modes), 1400, 30)).toBeCloseTo(1400 / 64)
  })
})

describe('solve', () => {
  it('gives the typed speeds within a CPI, slow and fast', () => {
    const modes = dax6()
    const target: SpeedTarget = { slow: 300, fast: 600, fastCm: 12, curve: 'linear' }
    const values = solve(modes[2], modes, 1400, target)
    const solved = modes.map((each) => (each.slot === 2 ? withValues(each, values) : each))
    expect(targetOf(solved[2], solved, 1400).slow).toBeCloseTo(300, 0)
    expect(targetOf(solved[2], solved, 1400).fast).toBeCloseTo(600, 0)
    expect(targetOf(solved[2], solved, 1400).fastCm).toBeCloseTo(12, 1)
    expect(values.curve).toBe('linear')
  })

  it('gives only a scale to a mode on a firmware without acceleration', () => {
    const modes = dax6().map((each) => ({ ...each, acceleration: null }))
    const values = solve(modes[2], modes, 1400, { slow: 350, fast: 350, fastCm: 0, curve: 'smooth' })
    expect(values).toMatchObject({ scaleMultiplier: 1, scaleDivisor: 4 })
  })

  it('writes the shortest fraction that shows the typed speed, and no acceleration for one speed', () => {
    const modes = dax6()
    // 17.2 steps/cm at 1400 CPI is 1/32 to the shown digit, though 639/20477 is closer.
    expect(solve(modes[1], modes, 1400, { slow: 17.2 * 2.54, fast: 17.2 * 2.54, fastCm: 9, curve: 'smooth' }, true)).toMatchObject({ scaleMultiplier: 1, scaleDivisor: 32, slowPercent: 100, fastPercent: 100 })
  })

  it('settles a mode followed by one that accelerates on what it gives', () => {
    const modes = [mode(0, 'Pointer'), mode(1, 'After', { acceleration: acceleration(100, 300, 3000) })]
    const values = solve(modes[0], modes, 1400, { slow: 1400, fast: 5000, fastCm: 10, curve: 'smooth' })
    const solved = [withValues(modes[0], values), modes[1]]
    expect(speedAt(solved, 1400, 0)).toBeCloseTo(1400, -1)
    expect(speedAt(solved, 1400, 10)).toBeCloseTo(5000, -1)
  })
})

describe('plan', () => {
  it('sets the sensor from Pointer’s faster speed and scales Pointer down from it', () => {
    const modes = dax6()
    const writes = plan(modes[0], modes, sensor, { slow: 1120, fast: 2800, fastCm: 9, curve: 'smooth' })
    expect(writes[0]).toEqual({ sensor: 2800 })
    const after = apply(modes, 1400, writes)
    const pointer = targetOf(after.modes[0], after.modes, after.cpi)
    expect(pointer.slow).toBeCloseTo(1120, 0)
    expect(pointer.fast).toBeCloseTo(2800, 0)
    expect(pointer.fastCm).toBeCloseTo(9, 1)
  })

  it('rises in fine steps and lands on the typed speeds, however close they are', () => {
    const modes = [mode(0, 'Pointer')]
    for (const [slow, fast] of [
      [1300, 1600],
      [1400, 1500],
      [2000, 900],
    ]) {
      const after = apply(modes, 1400, plan(modes[0], modes, sensor, { slow, fast, fastCm: 9, curve: 'smooth' }))
      const pointer = targetOf(after.modes[0], after.modes, after.cpi)
      expect(Math.round(pointer.slow)).toBe(slow)
      expect(Math.round(pointer.fast)).toBe(fast)
      // The firmware's factor is whole percents: far apart, the curve has many steps.
      const levels = new Set(Array.from({ length: 200 }, (_, i) => speedAt(after.modes, after.cpi, (9 * i) / 200)))
      expect(levels.size).toBeGreaterThan(50)
    }
  })

  it('keeps the other modes’ speeds when Pointer changes', () => {
    const modes = dax6()
    const before = modes.map((each) => targetOf(each, modes, 1400))
    const after = apply(modes, 1400, plan(modes[0], modes, sensor, { slow: 1120, fast: 2800, fastCm: 9, curve: 'smooth' }))
    for (const [index, each] of after.modes.entries()) {
      if (index === 0) continue
      const now = targetOf(each, after.modes, after.cpi)
      expect(now.slow / before[index].slow).toBeCloseTo(1, 2)
      expect(now.fast / before[index].fast).toBeCloseTo(1, 2)
    }
  })

  it('keeps the other modes’ speeds however many times Pointer changes', () => {
    let now = { modes: dax6(), cpi: 1400 }
    const before = targetOf(now.modes[1], now.modes, now.cpi).slow
    for (const fast of [1500, 1600, 1700, 1800, 1900, 2000]) {
      now = apply(now.modes, now.cpi, plan(now.modes[0], now.modes, { ...sensor, value: now.cpi }, { slow: 1300, fast, fastCm: 9, curve: 'smooth' }))
    }
    expect(targetOf(now.modes[1], now.modes, now.cpi).slow / before).toBeCloseTo(1, 3)
  })

  it('leaves the sensor and the other modes to a mode a key calls', () => {
    const modes = dax6()
    const writes = plan(modes[2], modes, sensor, { slow: 200, fast: 200, fastCm: 9, curve: 'smooth' })
    expect(writes.map((write) => ('sensor' in write ? 'sensor' : write.slot))).toEqual([2])
  })

  it('writes nothing for the speed a mode already gives', () => {
    const modes = dax6()
    expect(plan(modes[2], modes, sensor, targetOf(modes[2], modes, 1400))).toEqual([])
  })
})

describe('keepOthers', () => {
  it('rewrites the other modes after Pointer and the sensor went back to their defaults', () => {
    const modes = dax6()
    const changed = apply(modes, 1400, plan(modes[0], modes, sensor, { slow: 2000, fast: 2000, fastCm: 9, curve: 'smooth' }))
    const reset = changed.modes.map((each) => (each.slot === 0 ? modes[0] : each))
    const kept = apply(reset, 1400, keepOthers(0, changed.modes, changed.cpi, reset, 1400))
    expect(targetOf(kept.modes[2], kept.modes, 1400).slow).toBeCloseTo(targetOf(changed.modes[2], changed.modes, changed.cpi).slow, 0)
  })
})

describe('rangeText', () => {
  it('sums a mode up in CPI, or steps/cm while it scrolls', () => {
    const modes = dax6()
    expect(rangeText(modes[0], modes, 1400)).toBe('1400 CPI')
    expect(rangeText(modes[1], modes, 1400)).toBe('8.6 steps/cm')
    const accelerated = [mode(0, 'Pointer', { acceleration: acceleration(50, 100) })]
    expect(rangeText(accelerated[0], accelerated, 1400)).toBe('700–1400 CPI')
  })
})
