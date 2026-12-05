import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { Acceleration, Mode } from '../subsystems/dax-pointer'
import {
  afterWrites,
  factorAt,
  fractionOf,
  keepOthers,
  percentsOf,
  perInchOf,
  plan,
  rangeText,
  roundCm,
  shownIn,
  type SpeedTarget,
  solve,
  speedAt,
  stackOf,
  targetOf,
  unitOf,
  withValues,
} from './pointer-speed'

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

/** The mode's speed as the screen hands it back for the fields left alone: each speed rounded as it shows it. */
const asShown = (mode: Mode, modes: Mode[], cpi: number): SpeedTarget => {
  const unit = unitOf(stackOf(mode, modes))
  const target = targetOf(mode, modes, cpi)
  return { ...target, slow: perInchOf(unit, shownIn(unit, target.slow)), fast: perInchOf(unit, shownIn(unit, target.fast)) }
}

/** Whether the mode now shows `target` as it was typed: each speed in its unit, and the fast point to a tenth of a cm/s. */
const showsTyped = (mode: Mode, modes: Mode[], cpi: number, target: SpeedTarget) => {
  const unit = unitOf(stackOf(mode, modes))
  const got = targetOf(mode, modes, cpi)
  const shown = (each: SpeedTarget) => [shownIn(unit, each.slow), shownIn(unit, each.fast), roundCm(each.fastCm)]
  return expect(shown(got)).toEqual(shown(target))
}

/**
 * How far apart, in CPI, the closest whole percents leave Slow and Fast when the scale splits what they
 * miss of the ratio between them. Past half a CPI, no scale shows both as typed.
 */
const percentsMiss = ({ slow, fast }: { slow: number; fast: number }) => {
  const percents = percentsOf(fast / slow)
  return (Math.abs(percents.fast / percents.slow / (fast / slow) - 1) * slow * fast) / (slow + fast)
}

const speeds = fc.integer({ min: sensor.min, max: sensor.max })
const typed = fc.record({ slow: speeds, fast: speeds, fastCm: fc.integer({ min: 5, max: 1000 }).map((tenths) => tenths / 10), curve: fc.constantFrom('smooth' as const, 'linear' as const), off: fc.constant(false) })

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
    // Too close to tell apart in whole percents: equal factors would only scale, so none.
    expect(percentsOf(1.0002)).toEqual({ slow: 100, fast: 100 })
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

  it('reads a mode’s acceleration as Off when its factors are equal or too close for a hand to feel', () => {
    const offOf = (slow: number, fast: number) => {
      const modes = [mode(0, 'Pointer', { acceleration: acceleration(slow, fast) })]
      return targetOf(modes[0], modes, 1400).off
    }
    expect(offOf(100, 100)).toBe(true)
    expect(offOf(1000, 1000)).toBe(true)
    expect(offOf(999, 1000)).toBe(true)
    expect(offOf(1000, 999)).toBe(true)
    expect(offOf(990, 1000)).toBe(false)
    expect(offOf(667, 1000)).toBe(false)
    expect(targetOf(mode(0, 'Pointer', { acceleration: null }), [], 1400).off).toBe(true)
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
    const target: SpeedTarget = { slow: 300, fast: 600, fastCm: 12, curve: 'linear', off: false }
    const values = solve(modes[2], modes, 1400, target)
    const solved = modes.map((each) => (each.slot === 2 ? withValues(each, values) : each))
    expect(targetOf(solved[2], solved, 1400).slow).toBeCloseTo(300, 0)
    expect(targetOf(solved[2], solved, 1400).fast).toBeCloseTo(600, 0)
    expect(targetOf(solved[2], solved, 1400).fastCm).toBeCloseTo(12, 1)
    expect(values.curve).toBe('linear')
  })

  it('gives only a scale to a mode on a firmware without acceleration', () => {
    const modes = dax6().map((each) => ({ ...each, acceleration: null }))
    const values = solve(modes[2], modes, 1400, { slow: 350, fast: 350, fastCm: 0, curve: 'smooth', off: false })
    expect(values).toMatchObject({ scaleMultiplier: 1, scaleDivisor: 4 })
  })

  it('writes the shortest fraction that shows the typed speed, and no acceleration for one speed', () => {
    const modes = dax6()
    // 17.2 steps/cm at 1400 CPI is 1/32 to the shown digit, though 639/20477 is closer.
    expect(solve(modes[1], modes, 1400, { slow: 17.2 * 2.54, fast: 17.2 * 2.54, fastCm: 9, curve: 'smooth', off: false }, true)).toMatchObject({ scaleMultiplier: 1, scaleDivisor: 32, slowPercent: 100, fastPercent: 100 })
  })

  it('settles a mode followed by one that accelerates on what it gives', () => {
    const modes = [mode(0, 'Pointer'), mode(1, 'After', { acceleration: acceleration(100, 300, 3000) })]
    const values = solve(modes[0], modes, 1400, { slow: 1400, fast: 5000, fastCm: 10, curve: 'smooth', off: false })
    const solved = [withValues(modes[0], values), modes[1]]
    expect(speedAt(solved, 1400, 0)).toBeCloseTo(1400, -1)
    expect(speedAt(solved, 1400, 10)).toBeCloseTo(5000, -1)
  })
})

describe('plan', () => {
  it('sets the sensor from Pointer’s faster speed and scales Pointer down from it', () => {
    const modes = dax6()
    const writes = plan(modes[0], modes, sensor, { slow: 1120, fast: 2800, fastCm: 9, curve: 'smooth', off: false })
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
      const after = apply(modes, 1400, plan(modes[0], modes, sensor, { slow, fast, fastCm: 9, curve: 'smooth', off: false }))
      const pointer = targetOf(after.modes[0], after.modes, after.cpi)
      expect(Math.round(pointer.slow)).toBe(slow)
      expect(Math.round(pointer.fast)).toBe(fast)
      // The firmware's factor is whole percents: far apart, the curve has many steps.
      const levels = new Set(Array.from({ length: 200 }, (_, i) => speedAt(after.modes, after.cpi, (9 * i) / 200)))
      expect(levels.size).toBeGreaterThan(50)
    }
  })

  it('keeps the other modes’ speeds when Pointer changes, and an Off mode Off, under Pointer’s acceleration', () => {
    const modes = dax6()
    modes[2] = mode(2, 'Precision', { calledOnly: true, scaleDivisor: 3, acceleration: acceleration(100, 150, 5000) })
    modes.push(mode(3, 'Snipe', { calledOnly: true, scaleDivisor: 4 }))
    const before = modes.map((each) => targetOf(each, modes, 1400))
    const after = apply(modes, 1400, plan(modes[0], modes, sensor, { slow: 1120, fast: 2800, fastCm: 9, curve: 'smooth', off: false }))
    const now = after.modes.map((each) => targetOf(each, after.modes, after.cpi))
    for (const index of [1, 2, 3]) expect(now[index].slow / before[index].slow).toBeCloseTo(1, 2)
    // Scroll waits for nothing of Pointer's, and Precision accelerates of its own: both keep their fast speeds.
    for (const index of [1, 2]) expect(now[index].fast / before[index].fast).toBeCloseTo(1, 2)
    // Snipe's own acceleration is off: it stays off and rises as Pointer does.
    expect(after.modes[3].acceleration).toMatchObject({ slowPercent: 100, fastPercent: 100 })
    expect(now[3]).toMatchObject({ off: true })
    const pointer = [after.modes[0]]
    for (const cm of [0, 4, 9, 20]) expect(speedAt(stackOf(after.modes[3], after.modes), after.cpi, cm) / speedAt(pointer, after.cpi, cm)).toBeCloseTo(now[3].slow / now[0].slow, 2)
  })

  it('keeps the flat curve of a mode the screen holds on, though its factors read as Off', () => {
    const modes = dax6()
    const after = apply(modes, 1400, plan(modes[0], modes, sensor, { slow: 1120, fast: 2800, fastCm: 9, curve: 'smooth', off: false }, new Set([2])))
    const precision = targetOf(after.modes[2], after.modes, after.cpi)
    expect(precision.slow).toBeCloseTo(1400 / 3, 0)
    expect(precision.fast).toBeCloseTo(1400 / 3, 0)
  })

  it('switches a mode’s acceleration off: both factors 100, Slow as the speed, and the sensor at it', () => {
    const modes = [mode(0, 'Pointer', { acceleration: acceleration(50, 100, 5000) })]
    const writes = plan(modes[0], modes, sensor, { ...targetOf(modes[0], modes, 1400), off: true })
    expect(writes[0]).toEqual({ sensor: 700 })
    const after = apply(modes, 1400, writes)
    expect(after.modes[0]).toMatchObject({ scaleMultiplier: 1, scaleDivisor: 1, acceleration: { slowPercent: 100, fastPercent: 100, fastSpeed: 5000, curve: 'smooth' } })
    expect(targetOf(after.modes[0], after.modes, after.cpi)).toMatchObject({ slow: 700, fast: 700, off: true })
  })

  it('writes no acceleration for equal speeds, after a slow speed that left factors apart', () => {
    for (const speed of [1200, 1137]) {
      let now = { modes: [mode(0, 'Pointer'), mode(2, 'Precision', { calledOnly: true, scaleDivisor: 3 })], cpi: 1800 }
      const set = (change: Partial<SpeedTarget>) => {
        now = apply(now.modes, now.cpi, plan(now.modes[0], now.modes, { ...sensor, value: now.cpi, max: 12000 }, { ...targetOf(now.modes[0], now.modes, now.cpi), ...change }))
      }
      set({ slow: speed })
      set({ fast: speed })
      expect(now.modes[0].acceleration).toMatchObject({ slowPercent: 100, fastPercent: 100 })
      expect(targetOf(now.modes[0], now.modes, now.cpi)).toMatchObject({ slow: speed, fast: speed, off: true })
    }
  })

  it('keeps the other modes’ speeds however many times Pointer changes', () => {
    let now = { modes: dax6(), cpi: 1400 }
    const before = targetOf(now.modes[1], now.modes, now.cpi).slow
    for (const fast of [1500, 1600, 1700, 1800, 1900, 2000]) {
      now = apply(now.modes, now.cpi, plan(now.modes[0], now.modes, { ...sensor, value: now.cpi }, { slow: 1300, fast, fastCm: 9, curve: 'smooth', off: false }))
    }
    expect(targetOf(now.modes[1], now.modes, now.cpi).slow / before).toBeCloseTo(1, 3)
  })

  it('leaves the sensor and the other modes to a mode a key calls', () => {
    const modes = dax6()
    const writes = plan(modes[2], modes, sensor, { slow: 200, fast: 200, fastCm: 9, curve: 'smooth', off: false })
    expect(writes.map((write) => ('sensor' in write ? 'sensor' : write.slot))).toEqual([2])
  })

  it('writes nothing for the speed a mode already gives', () => {
    const modes = dax6()
    expect(plan(modes[2], modes, sensor, targetOf(modes[2], modes, 1400))).toEqual([])
  })

  it('lands on a typed Fast many times Slow, and planning what it then shows writes nothing', () => {
    const modes = dax6()
    const target: SpeedTarget = { slow: 509, fast: 3633, fastCm: 19.8, curve: 'smooth', off: false }
    const now = apply(modes, 1400, plan(modes[0], modes, sensor, target))
    expect(now.cpi).toBe(3633)
    showsTyped(now.modes[0], now.modes, now.cpi, target)
    const on = { ...sensor, value: now.cpi }
    expect(plan(now.modes[0], now.modes, on, targetOf(now.modes[0], now.modes, now.cpi))).toEqual([])
    expect(plan(now.modes[0], now.modes, on, asShown(now.modes[0], now.modes, now.cpi))).toEqual([])
    // An edit of the curve alone leaves the sensor and the other modes.
    const writes = plan(now.modes[0], now.modes, on, { ...asShown(now.modes[0], now.modes, now.cpi), curve: 'linear' })
    expect(writes).toEqual([{ slot: 0, values: { curve: 'linear' } }])
  })

  it('shows Fast where the mode reaches its whole fast speed, a little past the ball speed asked for', () => {
    // Scroll takes few counts from this Pointer: 200.6 counts/s at 3.4 cm/s, written as 201.
    const modes = [
      mode(0, 'Pointer', { scaleMultiplier: 21, scaleDivisor: 160, acceleration: acceleration(338, 762, 6210) }),
      mode(1, 'Scroll', { xyToScrollEnabled: true, activeLayers: 1 << 6, scaleMultiplier: 331, scaleDivisor: 2270, yInvert: true }),
    ]
    const target: SpeedTarget = { slow: perInchOf(unitOf(stackOf(modes[1], modes)), 926), fast: perInchOf(unitOf(stackOf(modes[1], modes)), 211), fastCm: 3.4, curve: 'linear', off: false }
    const now = apply(modes, 1143, plan(modes[1], modes, { ...sensor, value: 1143 }, target))
    showsTyped(now.modes[1], now.modes, now.cpi, target)
  })

  it.prop([typed.filter((target) => percentsMiss(target) < 0.25), speeds])('lands on any speed the sensor reaches, as typed', (target, cpi) => {
    const modes = dax6()
    const now = apply(modes, cpi, plan(modes[0], modes, { ...sensor, value: cpi }, target))
    showsTyped(now.modes[0], now.modes, now.cpi, target)
  })

  it.prop([typed, typed, fc.constantFrom(0, 1, 2), speeds])('writes nothing for the speed a mode shows, after any edit', (pointer, other, slot, cpi) => {
    let now = { modes: dax6(), cpi }
    for (const [at, target] of [
      [0, pointer],
      [slot, other],
    ] as const) {
      const on = now.modes.find((each) => each.slot === at)!
      now = apply(now.modes, now.cpi, plan(on, now.modes, { ...sensor, value: now.cpi }, target))
    }
    for (const each of now.modes) {
      const on = { ...sensor, value: now.cpi }
      expect(plan(each, now.modes, on, targetOf(each, now.modes, now.cpi))).toEqual([])
      expect(plan(each, now.modes, on, asShown(each, now.modes, now.cpi))).toEqual([])
    }
  })
})

describe('keepOthers', () => {
  it('rewrites the other modes after Pointer and the sensor went back to their defaults', () => {
    const modes = dax6()
    const changed = apply(modes, 1400, plan(modes[0], modes, sensor, { slow: 2000, fast: 2000, fastCm: 9, curve: 'smooth', off: false }))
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
    // Factors too close to feel read as Off: one speed, as the inspector shows it.
    const unfelt = [mode(0, 'Pointer', { scaleDivisor: 10, acceleration: acceleration(999, 1000) })]
    expect(rangeText(unfelt[0], unfelt, 1400)).toBe('1399 CPI')
    // An Off mode under Pointer's acceleration still rises with it.
    const under = [mode(0, 'Pointer', { acceleration: acceleration(50, 100) }), mode(2, 'Precision', { calledOnly: true, scaleDivisor: 2 })]
    expect(rangeText(under[1], under, 1400)).toBe('350–700 CPI')
    // Nor does a mode under it that reads as Off make it rise.
    const unfeltUnder = [unfelt[0], mode(2, 'Precision', { calledOnly: true, scaleDivisor: 2 })]
    expect(rangeText(unfeltUnder[1], unfeltUnder, 1400)).toBe('699 CPI')
    // A mode the screen holds on counts as it is, as its fields show it.
    const close = [mode(0, 'Pointer', { scaleDivisor: 10, acceleration: acceleration(990, 994) })]
    expect(rangeText(close[0], close, 1400)).toBe('1386 CPI')
    expect(rangeText(close[0], close, 1400, new Set([0]))).toBe('1386–1392 CPI')
  })
})
