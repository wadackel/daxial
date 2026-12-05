import { ACCELERATION_OFF, type AccelerationCurve, type AccelerationSettings, conditionOf, type Mode } from '../subsystems/dax-pointer'

/**
 * A pointer mode's speed as the hand meets it: counts per inch of ball travel (CPI, or scroll steps per
 * inch while a mode turns movement into scrolling) at a ball speed in cm/s. The firmware applies the
 * modes that are on in slot order, each scaling what the one before it gave; a mode measures the
 * speed its acceleration follows on the counts it takes, so a later mode sees an earlier one's speed.
 * While a mode that is on turns movement into scrolling, every other mode scales without its factor.
 */

export const CM_PER_INCH = 2.54

/** What the app writes for a mode's speed: its scale and its acceleration. */
export interface SpeedValues {
  scaleMultiplier: number
  scaleDivisor: number
  slowPercent: number
  fastPercent: number
  /** Counts per second as the mode takes them. */
  fastSpeed: number
  curve: AccelerationCurve
}

/**
 * A mode's speed as the screen sets it: the value at rest, the value from `fastCm` on, and the curve
 * between. With `off`, the mode's own acceleration is off: it gives `slow` times what the modes under
 * it give, and `fast`, `fastCm` and `curve` are only what the keyboard still holds.
 */
export interface SpeedTarget {
  slow: number
  fast: number
  fastCm: number
  curve: AccelerationCurve
  off: boolean
}

const SCALE_MUL_MAX = 65535
const SCALE_DIV_MAX = 32767
const PERCENT_MAX = 1000
const ACCEL_ONE = 65536

/** How far from slow to fast the factor is at `t` of the way to the fast speed, as the firmware draws it. */
export const curveAt = (curve: AccelerationCurve, t: number) => {
  const clamped = Math.min(Math.max(t, 0), 1)
  return curve === 'linear' ? clamped : clamped * clamped * (3 - 2 * clamped)
}

/** The factor in percent at a speed in counts per second, rounded to a whole percent as the firmware does. */
export function factorAt(acceleration: AccelerationSettings, countsPerSecond: number): number {
  const { slowPercent, fastPercent, fastSpeed, curve } = acceleration
  if (countsPerSecond >= fastSpeed) return fastPercent
  const t = Math.floor((countsPerSecond * ACCEL_ONE) / fastSpeed) / ACCEL_ONE
  return slowPercent + Math.round((fastPercent - slowPercent) * curveAt(curve, t))
}

const accelerating = (mode: Mode) => !!mode.acceleration && (mode.acceleration.slowPercent !== ACCELERATION_OFF || mode.acceleration.fastPercent !== ACCELERATION_OFF)

/** Factors this close (relative) do not differ to a hand, such as 999 and 1000: the screen shows them as Off. */
const UNFELT = 0.005

/**
 * Whether the screen shows the mode's own acceleration as Off: its factors are equal, or too close for
 * a hand to feel. The speed is still worked out from the factors as they are.
 */
export const readsOff = (mode: Mode) => !mode.acceleration || Math.abs(mode.acceleration.fastPercent - mode.acceleration.slowPercent) <= UNFELT * Math.max(mode.acceleration.fastPercent, mode.acceleration.slowPercent)

export const scrolls = (stack: Mode[]) => stack.some((mode) => mode.xyToScrollEnabled)

/** Whether the mode's acceleration applies in `stack`: a mode waits while another one scrolls. */
const factorApplies = (mode: Mode, stack: Mode[]) => accelerating(mode) && (mode.xyToScrollEnabled || !stack.some((other) => other.slot !== mode.slot && other.xyToScrollEnabled))

/** What one mode multiplies by, taking counts at `rate` per second. */
const gainOf = (mode: Mode, stack: Mode[], rate: number) => (mode.scaleMultiplier / mode.scaleDivisor) * (factorApplies(mode, stack) ? factorAt(mode.acceleration!, rate) / 100 : 1)

/** The counts per inch of ball travel after each mode of `stack` in turn, at a ball speed. */
function gains(stack: Mode[], cpi: number, cm: number): { slot: number; rateIn: number; after: number }[] {
  let gain = cpi
  return stack.map((mode) => {
    const rateIn = (gain * cm) / CM_PER_INCH
    gain *= gainOf(mode, stack, rateIn)
    return { slot: mode.slot, rateIn, after: gain }
  })
}

/** What `stack` gives at a ball speed, per inch of ball travel. */
export const speedAt = (stack: Mode[], cpi: number, cm: number) => gains(stack, cpi, cm).at(-1)?.after ?? cpi

/** The counts per second the mode in `slot` takes at a ball speed. */
const rateInto = (stack: Mode[], slot: number, cpi: number, cm: number) => gains(stack, cpi, cm).find((each) => each.slot === slot)?.rateIn ?? 0

/** The modes on while `mode` is on by itself or called: every mode that is always on, and `mode`, in slot order. */
export const stackOf = (mode: Mode, modes: Mode[]) => modes.filter((each) => each.slot === mode.slot || conditionOf(each) === 'always')

/** The mode whose speed is the sensor's: the first that is always on and moves the pointer. */
export const baseOf = (modes: Mode[]) => modes.find((mode) => conditionOf(mode) === 'always' && !mode.xyToScrollEnabled)

const FAST_CM_MAX = 1000

/** The ball speed at which the mode in `slot` takes `rate` counts per second: the first, should it rise and fall. */
function cmAt(stack: Mode[], slot: number, cpi: number, rate: number): number {
  if (rate <= 0) return 0
  let low = 0
  let high = 0
  for (let cm = 0.5; cm <= FAST_CM_MAX; cm *= 1.25) {
    if (rateInto(stack, slot, cpi, cm) >= rate) {
      high = cm
      break
    }
    low = cm
  }
  if (high === 0) return FAST_CM_MAX
  for (let step = 0; step < 40; step++) {
    const middle = (low + high) / 2
    if (rateInto(stack, slot, cpi, middle) >= rate) high = middle
    else low = middle
  }
  return high
}

/** The speed `mode` gives with the modes of its stack, as the screen shows and sets it. */
export function targetOf(mode: Mode, modes: Mode[], cpi: number): SpeedTarget {
  const stack = stackOf(mode, modes)
  const acceleration = factorApplies(mode, stack) ? mode.acceleration : null
  const fastCm = acceleration ? cmAt(stack, mode.slot, cpi, acceleration.fastSpeed) : mode.acceleration ? cmAt(stack, mode.slot, cpi, mode.acceleration.fastSpeed) : 0
  return { slow: speedAt(stack, cpi, 0), fast: speedAt(stack, cpi, fastCm), fastCm, curve: mode.acceleration?.curve ?? 'smooth', off: readsOff(mode) }
}

const valuesOf = (mode: Mode): SpeedValues => ({
  scaleMultiplier: mode.scaleMultiplier,
  scaleDivisor: mode.scaleDivisor,
  slowPercent: mode.acceleration?.slowPercent ?? ACCELERATION_OFF,
  fastPercent: mode.acceleration?.fastPercent ?? ACCELERATION_OFF,
  fastSpeed: mode.acceleration?.fastSpeed ?? 0,
  curve: mode.acceleration?.curve ?? 'smooth',
})

/** The mode with `values` written to it. */
export const withValues = (mode: Mode, values: SpeedValues): Mode => ({
  ...mode,
  scaleMultiplier: values.scaleMultiplier,
  scaleDivisor: values.scaleDivisor,
  acceleration: mode.acceleration && { ...mode.acceleration, slowPercent: values.slowPercent, fastPercent: values.fastPercent, fastSpeed: values.fastSpeed, curve: values.curve },
})

const replace = (modes: Mode[], mode: Mode) => modes.map((each) => (each.slot === mode.slot ? mode : each))
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * The shortest fraction within the firmware's ranges that is within `tolerance` (relative) of
 * `value`, or else the closest.
 */
export function fractionOf(value: number, tolerance = 1e-6): { mul: number; div: number } {
  const target = clamp(value, 1 / SCALE_DIV_MAX, SCALE_MUL_MAX)
  let best = { mul: 1, div: 1, error: Infinity }
  for (let div = 1; div <= SCALE_DIV_MAX; div++) {
    const mul = Math.round(target * div)
    if (mul < 1) continue
    if (mul > SCALE_MUL_MAX) break
    const error = Math.abs(mul / div - target) / target
    // A shorter fraction wins unless a longer one is clearly closer.
    if (error < best.error - 1e-9) best = { mul, div, error }
    if (error < tolerance) break
  }
  return { mul: best.mul, div: best.div }
}

/** The lowest the larger factor goes to bring the pair's ratio closer: it keeps at least this many steps. */
const PERCENT_LARGER_MIN = 600

/**
 * Two whole percents whose ratio (fast over slow) is closest to `ratio`, the larger as high as the
 * firmware takes: it keeps factors in whole percents, so the curve between them rises in as many steps
 * as the percents are apart, and a pair close together, such as 14 and 15, would rise in one. The
 * scale takes up what is left; the firmware multiplies by both at once, so a large factor moves in no steps.
 */
export function percentsOf(ratio: number): { slow: number; fast: number } {
  if (Math.abs(ratio - 1) < 1e-9) return { slow: ACCELERATION_OFF, fast: ACCELERATION_OFF }
  const apart = Math.min(ratio, 1 / ratio)
  let best = { larger: PERCENT_MAX, smaller: 1, error: Infinity }
  for (let larger = PERCENT_MAX; larger >= PERCENT_LARGER_MIN; larger--) {
    const smaller = clamp(Math.round(larger * apart), 1, larger)
    const error = Math.abs(smaller / larger - apart) / apart
    if (error < best.error - 1e-9) best = { larger, smaller, error }
    if (error < 1e-9) break
  }
  // Equal factors only scale, which the scale does: 100 and 100 is what the firmware means by none.
  if (best.smaller === best.larger) return { slow: ACCELERATION_OFF, fast: ACCELERATION_OFF }
  return ratio > 1 ? { slow: best.smaller, fast: best.larger } : { slow: best.larger, fast: best.smaller }
}

/**
 * The values that make `mode` give `target` with the rest of its stack as it is. A mode without
 * acceleration, or one that waits for another that scrolls, gives `target.slow` at any speed. A
 * target with acceleration off writes both factors as 100 and keeps the fast speed and the curve.
 * `typed` takes the shortest fraction that shows the same speed, which reads better in the settings;
 * a speed kept for another mode takes the closest, or each edit of Pointer would move it a little more.
 */
export function solve(mode: Mode, modes: Mode[], cpi: number, target: SpeedTarget, typed = false): SpeedValues {
  const stack = stackOf(mode, modes)
  const kept = valuesOf(mode)
  const others = (values: SpeedValues, cm: number) => speedAt(replace(stack, withValues(mode, { ...values, scaleMultiplier: 1, scaleDivisor: 1, slowPercent: 100, fastPercent: 100 })), cpi, cm)
  const unit = unitOf(stack)
  const tolerance = typed ? (0.25 * 10 ** -unit.decimals) / unit.per / target.slow : undefined
  if (!mode.acceleration || !factorApplies(withValues(mode, { ...kept, slowPercent: 100, fastPercent: 101 }), stack)) {
    const { mul, div } = fractionOf(target.slow / others(kept, 0), tolerance)
    return { ...kept, scaleMultiplier: mul, scaleDivisor: div }
  }
  if (target.off) {
    const { mul, div } = fractionOf(target.slow / others(kept, 0), tolerance)
    return { ...kept, scaleMultiplier: mul, scaleDivisor: div, slowPercent: ACCELERATION_OFF, fastPercent: ACCELERATION_OFF }
  }
  // At rest every factor is its slowest, whatever the mode scales by.
  const atRest = target.slow / others(kept, 0)
  const fastSpeed = clamp(Math.round(rateInto(stack, mode.slot, cpi, target.fastCm)), mode.acceleration.ranges.fastSpeed.min, mode.acceleration.ranges.fastSpeed.max)
  // A whole fast speed is reached a little before or after the ball speed asked for: the fast speed shows there.
  const reachedCm = cmAt(stack, mode.slot, cpi, fastSpeed)
  // A mode after this one may follow the speed this one gives it: settle that by trying.
  let ratio = target.fast / others(kept, reachedCm) / atRest
  let values = kept
  for (let round = 0; round < 6; round++) {
    const percents = percentsOf(ratio)
    const { mul, div } = fractionOf(atRest / (percents.slow / 100))
    values = { scaleMultiplier: mul, scaleDivisor: div, slowPercent: percents.slow, fastPercent: percents.fast, fastSpeed, curve: target.curve }
    const solved = replace(stack, withValues(mode, values))
    // Only what the rest of the stack makes of the percents is settled here. Chasing what whole
    // percents miss of the ratio would swing between the pairs on either side of it.
    const rest = speedAt(solved, cpi, reachedCm) / speedAt(solved, cpi, 0) / (percents.fast / percents.slow)
    const next = target.fast / target.slow / rest
    if (Math.abs(next - ratio) / ratio < 1e-6) break
    ratio = next
  }
  // Whole percents miss the ratio a little. Fitted to Slow alone, the scale would put all of that on
  // Fast, and a Fast many times Slow would then show a unit off what was typed: split it between them.
  const solved = replace(stack, withValues(mode, values))
  const landed = [speedAt(solved, cpi, 0), speedAt(solved, cpi, reachedCm)]
  const share = (target.slow + target.fast) / (landed[0] + landed[1])
  // A shorter fraction misses each speed by the same share, the faster one by most: it may take half of
  // what the percents leave of the unit there, so both still show as typed.
  const missed = Math.max(Math.abs(landed[0] * share - target.slow), Math.abs(landed[1] * share - target.fast))
  const slack = Math.max(0, (0.5 * 10 ** -unit.decimals) / unit.per - missed)
  const { mul, div } = fractionOf((values.scaleMultiplier / values.scaleDivisor) * share, typed ? slack / 2 / Math.max(target.slow, target.fast) : undefined)
  return { ...values, scaleMultiplier: mul, scaleDivisor: div }
}

/** A sensor resolution the keyboard takes, and what it holds. */
export interface Sensor {
  value: number
  min: number
  max: number
}

/**
 * The sensor's resolution for the base mode's `target`: the higher of its two speeds, so the base
 * mode only scales counts down. Scaled up, the pointer would move in steps. Without its acceleration
 * the base mode scales the same at any speed, so its speed at rest is the one.
 */
export function sensorFor(base: Mode, modes: Mode[], sensor: Sensor, target: SpeedTarget): number {
  const stack = stackOf(base, modes)
  const neutral = replace(stack, withValues(base, { ...valuesOf(base), scaleMultiplier: 1, scaleDivisor: 1, slowPercent: 100, fastPercent: 100 }))
  const othersAt = (cm: number) => speedAt(neutral, sensor.value, cm) / sensor.value
  const highest = target.off ? target.slow / othersAt(0) : Math.max(target.slow / othersAt(0), target.fast / othersAt(target.fastCm))
  return clamp(Math.round(highest), sensor.min, sensor.max)
}

/** A write the app makes for a speed: a setting of a mode, or the sensor's resolution. */
export type SpeedWrite = { slot: number; values: Partial<SpeedValues> } | { sensor: number }

/** Two speeds a hand cannot tell apart. With acceleration off, the mode sets only its speed at rest. */
const same = (a: SpeedTarget, b: SpeedTarget) =>
  a.off === b.off && Math.abs(a.slow / b.slow - 1) < 1e-4 && (a.off || (Math.abs(a.fast / b.fast - 1) < 1e-4 && Math.abs(a.fastCm - b.fastCm) < 0.01 && a.curve === b.curve))

/** What another mode keeps when one under it changes: its speed, with acceleration on where the screen holds it on. */
const keptOf = (mode: Mode, modes: Mode[], cpi: number, heldOn: ReadonlySet<number>): SpeedTarget => {
  const target = targetOf(mode, modes, cpi)
  return heldOn.has(mode.slot) ? { ...target, off: false } : target
}

/** Two speeds the screen shows the same, each rounded as it shows it. */
const shownSame = (unit: SpeedUnit, a: SpeedTarget, b: SpeedTarget) =>
  a.off === b.off &&
  shownIn(unit, a.slow) === shownIn(unit, b.slow) &&
  (a.off || (shownIn(unit, a.fast) === shownIn(unit, b.fast) && roundCm(a.fastCm) === roundCm(b.fastCm) && a.curve === b.curve))

const changed = (before: SpeedValues, after: SpeedValues): Partial<SpeedValues> =>
  Object.fromEntries(Object.entries(after).filter(([key, value]) => before[key as keyof SpeedValues] !== value)) as Partial<SpeedValues>

/**
 * What to write so that `mode` gives `target`. The base mode sets the sensor with it. Every other mode
 * whose stack holds `mode` (when `mode` is always on) keeps the speed it gave, so a change to one mode
 * moves no other. One whose own acceleration is off keeps it off: it keeps its speed at rest and takes
 * on the acceleration of the modes under it, as Off means. A mode in `heldOn` is one the screen shows
 * with acceleration on though its factors read as Off (Fast set equal to Slow): it keeps its flat curve.
 * A target the screen shows the same as the speed the mode gives writes nothing.
 */
export function plan(mode: Mode, modes: Mode[], sensor: Sensor, target: SpeedTarget, heldOn: ReadonlySet<number> = new Set()): SpeedWrite[] {
  // Solved again from the speeds as the screen rounds them, the speed the mode already gives would
  // still move the sensor and the other modes a little.
  const shown = { ...targetOf(mode, modes, sensor.value), off: readsOff(mode) && !heldOn.has(mode.slot) }
  if (shownSame(unitOf(stackOf(mode, modes)), shown, target)) return []
  const writes: SpeedWrite[] = []
  const keep = conditionOf(mode) === 'always' ? modes.filter((other) => other.slot !== mode.slot).map((other) => ({ other, target: keptOf(other, modes, sensor.value, heldOn) })) : []
  let nextCpi = sensor.value
  if (baseOf(modes)?.slot === mode.slot) {
    nextCpi = sensorFor(mode, modes, sensor, target)
    if (nextCpi !== sensor.value) writes.push({ sensor: nextCpi })
  }
  const values = solve(mode, modes, nextCpi, target, true)
  let now = replace(modes, withValues(mode, values))
  const own = changed(valuesOf(mode), values)
  if (Object.keys(own).length) writes.push({ slot: mode.slot, values: own })
  for (const { other, target: kept } of keep) {
    const before = now.find((each) => each.slot === other.slot)!
    if (same(targetOf(before, now, nextCpi), kept)) continue
    const next = solve(before, now, nextCpi, kept)
    now = replace(now, withValues(before, next))
    const diff = changed(valuesOf(before), next)
    if (Object.keys(diff).length) writes.push({ slot: other.slot, values: diff })
  }
  return writes
}

/** The other modes' writes that keep their speeds after `modes` became `after` (a reset of the base, say), as `plan` keeps them. */
export function keepOthers(slot: number, modes: Mode[], cpi: number, after: Mode[], afterCpi: number, heldOn: ReadonlySet<number> = new Set()): SpeedWrite[] {
  const writes: SpeedWrite[] = []
  let now = after
  for (const other of modes) {
    if (other.slot === slot) continue
    const kept = keptOf(other, modes, cpi, heldOn)
    const before = now.find((each) => each.slot === other.slot)
    if (!before || same(targetOf(before, now, afterCpi), kept)) continue
    const next = solve(before, now, afterCpi, kept)
    now = replace(now, withValues(before, next))
    const diff = changed(valuesOf(before), next)
    if (Object.keys(diff).length) writes.push({ slot: other.slot, values: diff })
  }
  return writes
}

/** A speed as the screen shows it: whole CPI, or steps/cm to a tenth while the mode scrolls. */
export interface SpeedUnit {
  unit: 'CPI' | 'steps/cm'
  /** The unit per count per inch of ball travel. */
  per: number
  decimals: number
  /** What a field takes, and a step of an arrow key. */
  min: number
  max: number
  step: number
}

const CPI: SpeedUnit = { unit: 'CPI', per: 1, decimals: 0, min: 10, max: 20000, step: 10 }
const STEPS_PER_CM: SpeedUnit = { unit: 'steps/cm', per: 1 / CM_PER_INCH, decimals: 1, min: 0.1, max: 1000, step: 0.1 }

export const unitOf = (stack: Mode[]): SpeedUnit => (scrolls(stack) ? STEPS_PER_CM : CPI)

/** A speed per inch of ball travel in the unit, rounded as the unit shows it. */
export const shownIn = (unit: SpeedUnit, perInch: number) => Number((perInch * unit.per).toFixed(unit.decimals))

/** A speed typed in the unit, per inch of ball travel. */
export const perInchOf = (unit: SpeedUnit, shown: number) => shown / unit.per

/** The modes and the sensor after `writes`, as the screen shows them while a point is dragged. */
export function afterWrites(modes: Mode[], cpi: number, writes: SpeedWrite[]): { modes: Mode[]; cpi: number } {
  let now = modes
  let nowCpi = cpi
  for (const write of writes) {
    if ('sensor' in write) nowCpi = write.sensor
    else now = now.map((each) => (each.slot === write.slot ? withValues(each, { ...valuesOf(each), ...write.values }) : each))
  }
  return { modes: now, cpi: nowCpi }
}

/** Whether the mode's acceleration applies when it is on by itself: a mode waits while another one scrolls. */
export const canAccelerate = (mode: Mode, modes: Mode[]) => !!mode.acceleration && (mode.xyToScrollEnabled || !stackOf(mode, modes).some((other) => other.slot !== mode.slot && other.xyToScrollEnabled))

/** A ball speed in cm/s to a tenth. */
export const roundCm = (cm: number) => Math.round(cm * 10) / 10

/**
 * The speed a mode gives, at rest and when fast, as the rail sums it up. Every mode that reads as Off
 * counts without what is left of its own factors, as the inspector shows it: one speed, unless a
 * mode under it accelerates. A mode in `heldOn` is shown with acceleration on, so it counts as it is.
 */
export function rangeText(mode: Mode, modes: Mode[], cpi: number, heldOn: ReadonlySet<number> = new Set()): string {
  const shown = modes.map((each) => (readsOff(each) && each.acceleration && !heldOn.has(each.slot) ? { ...each, acceleration: { ...each.acceleration, fastPercent: each.acceleration.slowPercent } } : each))
  const flat = shown.find((each) => each.slot === mode.slot) ?? mode
  const stack = stackOf(flat, shown)
  const unit = unitOf(stack)
  const { slow, fast } = targetOf(flat, shown, cpi)
  const [low, high] = [shownIn(unit, slow), shownIn(unit, fast)]
  return `${low === high ? low : `${low}–${high}`} ${unit.unit}`
}
