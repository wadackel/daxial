import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import { KEYCODES, withModifiers } from '../keys/keycodes'
import { DaxSettingKind, encodeBool, encodeInt32 } from './dax-settings'
import type { FakeSettingDefinition, FakeSettingsOwner } from './dax-settings-fake'
import { DAX_GESTURE_IDENTIFIER, decodeGesture, encodeGesture, type Gesture, type GestureDirection, isValidPattern, packPattern } from './dax-gesture'
import type { FakeSubsystem } from './fake'

const SLOT_COUNT = 16
const SLOT_DELETED = 0xfe
const LEFT_GUI = 0x08
const RIGHT_CONTROL = 0x10

const key = (name: string, mods = 0) => {
  const keycode = KEYCODES.find((candidate) => candidate.names.includes(name))
  if (!keycode) throw new Error(`no keycode named ${name}`)
  return withModifiers(keycode.value, mods)
}

/**
 * The gesture settings as the dax6 firmware declares them: its devicetree tuning, three profiles
 * (Android on layers 9 + 1, browsing on 9, macOS on 8), and their gestures as the defaults of the
 * first slots.
 */
export function dax6GestureSettings(behaviors: GetBehaviorDetailsResponse[]): FakeSettingsOwner {
  const keyPress = behaviors.find((behavior) => behavior.displayName === 'Key Press')?.id ?? 0
  const gesture = (profile: number, direction: GestureDirection, param1: number): Gesture => ({
    profile,
    pattern: [direction],
    binding: { behaviorId: keyPress, param1, param2: 0 },
  })
  const defaults: Gesture[] = [
    gesture(0, 'left', key('C_AC_BACK')),
    gesture(1, 'left', key('LBKT', LEFT_GUI)),
    gesture(1, 'right', key('RBKT', LEFT_GUI)),
    gesture(1, 'up', key('UP', LEFT_GUI)),
    gesture(1, 'down', key('DOWN', LEFT_GUI)),
    gesture(2, 'up', key('F11')),
    gesture(2, 'right', key('UP', RIGHT_CONTROL)),
    gesture(2, 'down', key('DOWN', RIGHT_CONTROL)),
    gesture(2, 'left', key('SPACE', LEFT_GUI)),
  ]
  const profiles = [
    { name: 'android', layers: 1 << 9, require: 1 << 1 },
    { name: 'browse', layers: 1 << 9, require: 0 },
    { name: 'mac', layers: 1 << 8, require: 0 },
  ]
  const number = (key: string, min: number, max: number, value: (slot: number) => number, slots = 1): FakeSettingDefinition => ({
    key,
    slots,
    kind: DaxSettingKind.INT32,
    min,
    max,
    defaultValue: (slot) => encodeInt32(value(slot)),
  })
  const flag = (key: string, value: boolean, slots = 1): FakeSettingDefinition => ({
    key,
    slots,
    kind: DaxSettingKind.BOOL,
    defaultValue: () => encodeBool(value),
  })
  const settings: FakeSettingDefinition[] = [
    number('stroke_size', 10, 10000, () => 300),
    number('idle_ms', 0, 10000, () => 150),
    number('cooldown_ms', 0, 10000, () => 200),
    number('partial_ms', 0, 10000, () => 400),
    flag('eager', true),
    {
      key: 'profile_name',
      slots: profiles.length,
      kind: DaxSettingKind.BYTES,
      size: 24,
      readOnly: true,
      defaultValue: (slot) => new TextEncoder().encode(profiles[slot].name),
    },
    number('profile_layers', 0, 0x7fffffff, (slot) => profiles[slot].layers, profiles.length),
    number('profile_require', 0, 0x7fffffff, (slot) => profiles[slot].require, profiles.length),
    flag('profile_suppress', true, profiles.length),
    {
      key: 'gesture',
      slots: SLOT_COUNT,
      kind: DaxSettingKind.BYTES,
      size: 15,
      defaultValue: (slot) => (defaults[slot] ? encodeGesture(defaults[slot]) : null),
      // As the firmware's gesture_validate, short of checking the binding against the behavior's
      // metadata, which also refuses parameters for a behavior that publishes none (&mmv, &msc).
      accepts: (_, value) => {
        if (value.length === 1) return value[0] === SLOT_DELETED
        const decoded = decodeGesture(value)
        return (
          decoded !== null &&
          decoded.profile < profiles.length &&
          isValidPattern(decoded.pattern) &&
          behaviors.some((behavior) => behavior.id === decoded.binding.behaviorId)
        )
      },
    },
  ]
  return { owner: DAX_GESTURE_IDENTIFIER, settings }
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
