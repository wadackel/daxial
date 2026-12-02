import { decodeBool, decodeInt32 } from './dax-settings'
import type { FakeSettingDefinition } from './dax-settings-fake'
import { BASE_CURVE_KEYS, CURVE_KEYS, DAX_POINTER_IDENTIFIER, encodeSpeedReport, POINTER_KEYS, POINTER_NAME_KEY, type SpeedReport } from './dax-pointer'
import type { FakeSubsystem } from './fake'
import { CURVE_MAX_POINTS, type CurveKind, curveAt, decodeCurve } from './speed-curve'

/** A curve setting as the firmware checks it: one to six points in range, the ball's speed rising. */
export function curveRules(kind: CurveKind): Pick<FakeSettingDefinition, 'size' | 'accepts'> {
  return { size: CURVE_MAX_POINTS * 4, accepts: (_, value) => decodeCurve(value, kind) !== null }
}

export const curveSettingRules = (): Record<string, Pick<FakeSettingDefinition, 'size' | 'accepts'>> => ({
  [CURVE_KEYS.pointer]: curveRules('pointer'),
  [CURVE_KEYS.scroll]: curveRules('scroll'),
  [BASE_CURVE_KEYS.pointer]: curveRules('pointer'),
  [BASE_CURVE_KEYS.scroll]: curveRules('scroll'),
})

/** What a dax_pointer slot holds, as the settings fake shows it. */
type Shown = (key: string, slot: number) => Uint8Array | null

/** The ball's speeds the script reports, in tenths of a cm/s. */
const SCRIPT = [40, 60, 80]

/**
 * The pointer subsystem's own request. There is no trackball, so it plays a script: turning the
 * speed reports on reports the ball rolling faster three times, with what the curve in use gives,
 * chosen as the firmware chooses it for a keyboard on its first layer that no key calls a mode on.
 * A keyboard without base curves has no speed step, and refuses.
 */
export function createFakeDaxPointer(shown: Shown, slots: number): FakeSubsystem {
  const report = (speed: number): SpeedReport | null => {
    const bytes = (key: string, slot: number) => shown(key, slot)
    // On by their own condition on the first layer; among them, the later slot wins.
    const on = Array.from({ length: slots }, (_, slot) => slot).filter((slot) => {
      const named = (bytes(POINTER_NAME_KEY, slot)?.length ?? 0) > 0
      const layers = decodeInt32(bytes(POINTER_KEYS.activeLayers, slot)) ?? 0
      return named && !decodeBool(bytes(POINTER_KEYS.calledOnly, slot)) && (layers === 0 || layers % 2 === 1)
    })
    const kind: CurveKind = on.some((slot) => decodeBool(bytes(POINTER_KEYS.xyToScrollEnabled, slot))) ? 'scroll' : 'pointer'
    const winner = on.findLast((slot) => decodeCurve(bytes(CURVE_KEYS[kind], slot), kind) !== null)
    const curve = decodeCurve(winner === undefined ? bytes(BASE_CURVE_KEYS[kind], 0) : bytes(CURVE_KEYS[kind], winner), kind)
    return curve && { kind, slot: winner ?? null, speed, value: Math.round(curveAt(curve, speed)) }
  }
  return {
    identifier: DAX_POINTER_IDENTIFIER,
    handle: (payload, notify) => {
      if (payload[0] !== 0x01 || shown(BASE_CURVE_KEYS.pointer, 0) === null) return Uint8Array.of(1)
      if (payload[1]) {
        for (const speed of SCRIPT) {
          const each = report(speed)
          if (each) notify(encodeSpeedReport(each))
        }
      }
      return Uint8Array.of(0)
    },
  }
}
