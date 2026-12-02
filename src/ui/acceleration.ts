import type { AccelerationCurve, AccelerationSettings } from '../subsystems/dax-pointer'

const MM_PER_INCH = 25.4

/**
 * A mode's speed as the app shows it: the ball's speed in mm/s by the sensor's resolution, which is
 * what a hand can judge, or the counts the firmware takes when the keyboard does not list it. The
 * firmware takes counts as the mode receives them, so for a mode after others it is off by their
 * scale and acceleration.
 */
export interface SpeedUnit {
  unit: string
  shown: (counts: number) => number
}

export function speedUnit(cpi: number | null): SpeedUnit {
  if (!cpi) return { unit: 'counts/s', shown: (counts) => counts }
  return { unit: 'mm/s', shown: (counts) => Math.round((counts * MM_PER_INCH) / cpi) }
}

/** A ratio to three significant digits below a thousand, so a small one still reads as a number: 1/3000 is ×0.000333. */
export const times = (value: number) => `×${value >= 1000 ? Math.round(value) : Number(value.toPrecision(3))}`

/** A factor in percent as a ratio: 50 is ×0.5. */
export const percentRatio = (percent: number) => times(percent / 100)

/** How far from slow to fast the factor is at `t` of the way to the fast speed, as the firmware draws it. */
export const curveAt = (curve: AccelerationCurve, t: number) => {
  const clamped = Math.min(Math.max(t, 0), 1)
  return curve === 'linear' ? clamped : clamped * clamped * (3 - 2 * clamped)
}

/** The curve in one sentence, for a screen reader: the graph says it to the eye. */
export function accelerationWords({ slowPercent, fastPercent, fastSpeed, curve }: AccelerationSettings, speed: SpeedUnit): string {
  if (fastSpeed === 0) return `${percentRatio(fastPercent)} once it moves.`
  if (fastPercent === slowPercent) return `${percentRatio(fastPercent)} at any speed.`
  const way = fastPercent < slowPercent ? 'falling' : 'rising'
  return `${percentRatio(slowPercent)} at rest, ${way} ${curve === 'linear' ? 'linearly' : 'smoothly'} to ${percentRatio(fastPercent)} at ${speed.shown(fastSpeed)} ${speed.unit}.`
}
