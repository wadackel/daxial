import type { ProcessorSettings } from '../subsystems/dax-pointer'

type Direction = Pick<ProcessorSettings, 'rotationDegrees' | 'xInvert' | 'yInvert' | 'xySwapEnabled' | 'xyToScrollEnabled'>

/** What the sensor's own move up and to the right, (1, −1), is sent as. */
export const SENSOR_MOVE = { x: 1, y: -1 }

const round = (value: number) => Math.round(value * 1000) / 1000 || 0

/**
 * The vector a processor sends for the sensor's move (1, −1), in the processor's own numbers. It
 * follows the pointer processor: rotation first, then inversion on the sensor's axes, then the
 * swap, which scrolling overrides.
 */
export function sentAs(settings: Direction): { x: number; y: number } {
  const angle = (settings.rotationDegrees * Math.PI) / 180
  const { x, y } = SENSOR_MOVE
  const rx = x * Math.cos(angle) - y * Math.sin(angle)
  const ry = x * Math.sin(angle) + y * Math.cos(angle)
  const ix = settings.xInvert ? -rx : rx
  const iy = settings.yInvert ? -ry : ry
  const [ox, oy] = !settings.xyToScrollEnabled && settings.xySwapEnabled ? [iy, ix] : [ix, iy]
  return { x: round(ox), y: round(oy) }
}
