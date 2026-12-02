import { defaultBytes, type KeyboardSeed, type SettingsOwnerDeclaration, settingKind } from '../device/snapshot'
import { DAX_ENCODER_IDENTIFIER, ENCODER_BINDING_KEY, ENCODER_MAX_TAP_MS, ENCODER_SENSOR_NAME_KEY, type EncoderModel, decodeEncoderBinding, encodeEncoderBinding, isEncoderOnlyBehavior } from './dax-encoder'
import { DAX_GESTURE_IDENTIFIER } from './dax-gesture'
import { createFakeDaxGesture, gestureSlotRules } from './dax-gesture-fake'
import { type MacroDetail, MacroSource } from './dax-macro'
import { createFakeDaxMacro } from './dax-macro-fake'
import { DaxSettingKind } from './dax-settings'
import { createFakeDaxSettings, type FakeSettingDefinition, type FakeSettingsOwner } from './dax-settings-fake'
import { DAX_POINTER_IDENTIFIER, MODE_NAME_BYTES, POINTER_NAME_KEY } from './dax-pointer'
import { createFakeDaxPointer, curveSettingRules } from './dax-pointer-fake'
import { createFakeDaxSystem } from './dax-system-fake'
import type { FakeSubsystem } from './fake'
import { createFakeRuntimeCombo } from './runtime-combo-fake'

export type { FakeSubsystem } from './fake'

/**
 * What a dax settings owner's firmware does with a slot beyond its kind, by owner and key. The forms
 * and the defaults come from the snapshot.
 */
const settingRules = (seed: KeyboardSeed, owner: SettingsOwnerDeclaration): Record<string, Pick<FakeSettingDefinition, 'size' | 'accepts'>> => {
  if (owner.owner === DAX_POINTER_IDENTIFIER) return { ...curveSettingRules(), [POINTER_NAME_KEY]: modeNameRules(owner) }
  if (owner.owner !== DAX_GESTURE_IDENTIFIER) return {}
  const profiles = owner.settings.find((setting) => setting.key === 'profile_name')?.defaults.length ?? 0
  return { gesture: gestureSlotRules(seed.behaviors, profiles) }
}

/**
 * A pointer mode's name, as the firmware checks it: at most MODE_NAME_BYTES bytes without a NUL, and
 * no name another slot shows or has from the devicetree.
 */
function modeNameRules(owner: SettingsOwnerDeclaration): Pick<FakeSettingDefinition, 'size' | 'accepts'> {
  const declaration = owner.settings.find((setting) => setting.key === POINTER_NAME_KEY)
  const given = (slot: number) => (declaration ? defaultBytes(declaration, slot) : null)
  const same = (left: Uint8Array | null, right: Uint8Array) => left !== null && left.length === right.length && left.every((byte, index) => byte === right[index])
  const slots = declaration?.defaults.length ?? 0
  return {
    size: MODE_NAME_BYTES,
    accepts: (slot, value, shown) =>
      !value.includes(0) &&
      Array.from({ length: slots }, (_, other) => other).every((other) => other === slot || (!same(shown(POINTER_NAME_KEY, other), value) && !same(given(other), value))),
  }
}

/** The dax settings owners of a seeded keyboard, as its snapshot records them, the encoder bindings aside. */
export function settingsOwnersOf(seed: KeyboardSeed): FakeSettingsOwner[] {
  return (seed.settings ?? []).map((owner) => {
    const rules = settingRules(seed, owner)
    return {
      owner: owner.owner,
      settings: owner.settings.map((declaration) => ({
        key: declaration.key,
        slots: declaration.defaults.length,
        kind: settingKind(declaration.kind),
        min: declaration.min,
        max: declaration.max,
        readOnly: declaration.readOnly,
        defaultValue: (slot) => defaultBytes(declaration, slot),
        ...rules[declaration.key],
      })),
    }
  })
}

/**
 * The encoder bindings as the firmware declares them: a sensor name per sensor and a binding slot
 * per sensor, layer id and direction. Only the counts matter to the keyboard contract; a fake
 * keyboard also gives each turn its default from `seed` and refuses what the firmware refuses.
 */
export function encoderSettings({ sensors, layerCount, seed, playable }: { sensors: string[]; layerCount: number; seed?: EncoderModel[]; playable?: (behaviorId: number) => boolean }): FakeSettingsOwner {
  const turnOf = (slot: number) => {
    const place = Math.floor(slot / 2)
    const layer = seed?.find((encoder) => encoder.sensor.index === place % sensors.length)?.layers.find((entry) => entry.layer === Math.floor(place / sensors.length))
    return slot % 2 === 0 ? layer?.cwBinding : layer?.ccwBinding
  }
  return {
    owner: DAX_ENCODER_IDENTIFIER,
    settings: [
      { key: ENCODER_SENSOR_NAME_KEY, slots: sensors.length, kind: DaxSettingKind.BYTES, size: 24, readOnly: true, defaultValue: (slot) => new TextEncoder().encode(sensors[slot]) },
      {
        key: ENCODER_BINDING_KEY,
        slots: sensors.length * layerCount * 2,
        kind: DaxSettingKind.BYTES,
        size: 12,
        defaultValue: (slot) => {
          const binding = turnOf(slot)
          return binding ? encodeEncoderBinding(binding) : null
        },
        // A layer that binds the sensor to something else never plays a written binding.
        accepts: (slot, value) => {
          const binding = decodeEncoderBinding(value)
          return !!turnOf(slot) && !!binding && binding.tapMs <= ENCODER_MAX_TAP_MS && (playable?.(binding.behaviorId) ?? true)
        },
      },
    ],
  }
}

/** The subsystems a fake keyboard seeded from `seed` carries: those its snapshot records. */
export function defaultFakeSubsystems(seed: KeyboardSeed): FakeSubsystem[] {
  const behaviorIds = seed.behaviors.map((behavior) => behavior.id)
  const subsystems: FakeSubsystem[] = []
  if (seed.combos) subsystems.push(createFakeRuntimeCombo({ behaviorIds, combos: seed.combos.combos, settings: seed.combos.settings }))
  if (seed.macros) {
    const { list, settings, macros } = seed.macros
    const fromDevicetree = (each: MacroDetail) => each.source === MacroSource.DEFAULT || each.source === MacroSource.OVERRIDDEN
    subsystems.push(
      createFakeDaxMacro({
        behaviorIds,
        keyPressBehaviorId: settings.keyPressBehaviorId,
        count: list.slotCount,
        maxMacroBytes: list.maxMacroBytes,
        maxNameLength: list.maxNameLength,
        tapMs: settings.tapMs,
        defaults: macros.filter(fromDevicetree),
        // An overridden macro is a default and a saved record; the devicetree's body is not listed.
        stored: macros.filter((each) => each.source === MacroSource.RUNTIME || each.source === MacroSource.OVERRIDDEN),
      }),
    )
  }
  subsystems.push(createFakeDaxSystem())
  const layerCount = seed.keymap.layers.length + seed.keymap.availableLayers
  // Sensor behaviors play only from a layer's sensor-bindings; a step cannot press one.
  const presses = new Set(seed.behaviors.filter((behavior) => !isEncoderOnlyBehavior(behavior.displayName)).map((behavior) => behavior.id))
  const encoders = seed.encoders
    ? [encoderSettings({ sensors: seed.encoders.map((encoder) => encoder.sensor.name), layerCount, seed: seed.encoders, playable: (id) => presses.has(id) })]
    : []
  const owners = [...settingsOwnersOf(seed), ...encoders]
  if (owners.length === 0) return subsystems
  const settings = createFakeDaxSettings(owners)
  const ownRequests: Record<string, () => FakeSubsystem> = {
    [DAX_GESTURE_IDENTIFIER]: () => createFakeDaxGesture(),
    [DAX_POINTER_IDENTIFIER]: () => {
      const slots = owners.find(({ owner }) => owner === DAX_POINTER_IDENTIFIER)?.settings.find((setting) => setting.key === POINTER_NAME_KEY)?.slots ?? 0
      return createFakeDaxPointer((key, slot) => settings.shown(DAX_POINTER_IDENTIFIER, key, slot), slots)
    },
  }
  // The other settings owners answer no request of their own.
  subsystems.push(...owners.map(({ owner }) => ownRequests[owner]?.() ?? { identifier: owner, handle: () => new Uint8Array() }))
  subsystems.push(settings)
  return subsystems
}
