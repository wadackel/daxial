import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import type { FakeSettingDefinition } from './dax-settings-fake'
import { decodeGesture, DAX_GESTURE_IDENTIFIER, isValidPattern, packPattern, type GestureDirection } from './dax-gesture'
import type { FakeSubsystem } from './fake'

const SLOT_DELETED = 0xfe

/**
 * What the firmware does with a gesture slot beyond its kind, for a keyboard with `profileCount`
 * profiles: its size, and the check of its gesture_validate.
 */
export function gestureSlotRules(behaviors: Pick<GetBehaviorDetailsResponse, 'id'>[], profileCount: number): Pick<FakeSettingDefinition, 'size' | 'accepts'> {
  return {
    size: 15,
    // Short of checking the binding against the behavior's metadata, which also refuses parameters
    // for a behavior that publishes none (&mmv, &msc).
    accepts: (_, value) => {
      if (value.length === 1) return value[0] === SLOT_DELETED
      const decoded = decodeGesture(value)
      return (
        decoded !== null &&
        decoded.profile < profileCount &&
        isValidPattern(decoded.pattern) &&
        behaviors.some((behavior) => behavior.id === decoded.binding.behaviorId)
      )
    },
  }
}

const u32 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff]

/**
 * The gesture subsystem's own requests. There is no trackball to draw with, so it plays a script:
 * a capture records `drawn` at once, and turning events on reports one recognized gesture.
 */
export function createFakeDaxGesture(drawn: GestureDirection[] = ['up', 'right']): FakeSubsystem {
  return {
    identifier: DAX_GESTURE_IDENTIFIER,
    handle: (payload, notify) => {
      switch (payload[0]) {
        case 0x01:
          if (payload[1]) {
            notify(Uint8Array.from([0x01, 1, ...u32(packPattern(['left']))]))
            notify(Uint8Array.from([0x02, 1, 1]))
          }
          return Uint8Array.of(0)
        case 0x02:
          drawn.forEach((_, index) => notify(Uint8Array.from([0x03, ...u32(packPattern(drawn.slice(0, index + 1)))])))
          notify(Uint8Array.from([0x04, ...u32(packPattern(drawn))]))
          return Uint8Array.of(0)
        case 0x03:
          notify(Uint8Array.from([0x04, ...u32(0)]))
          return Uint8Array.of(0)
        default:
          return Uint8Array.of(1)
      }
    },
  }
}
