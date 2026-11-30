import type { KeyboardModel } from '../device/model'
import { DAX_ENCODER_IDENTIFIER, ENCODER_BINDING_KEY, ENCODER_MAX_TAP_MS, ENCODER_SENSOR_NAME_KEY, type EncoderModel, decodeEncoderBinding, encodeEncoderBinding, isEncoderOnlyBehavior } from './dax-encoder'
import { createFakeDaxGesture, dax6GestureSettings } from './dax-gesture-fake'
import { createFakeDaxMacro, type FakeMacroDefault } from './dax-macro-fake'
import { DAX_POINTER_IDENTIFIER, POINTER_KEYS, POINTER_NAME_KEY } from './dax-pointer'
import { DaxSettingKind, encodeBool, encodeInt32 } from './dax-settings'
import { createFakeDaxSettings, type FakeSettingDefinition, type FakeSettingsOwner } from './dax-settings-fake'
import { createFakeDaxSystem } from './dax-system-fake'
import { DAX_TRACKBALL_CPI_KEY, DAX_TRACKBALL_IDENTIFIER } from './dax-trackball'
import type { FakeSubsystem } from './fake'
import { createFakeRuntimeCombo, dax6ComboDefaults } from './runtime-combo-fake'

export type { FakeSubsystem } from './fake'

/** The sensor settings: the PAW3222 range and the dax6 devicetree default. */
export const trackballSettings: FakeSettingsOwner = {
  owner: DAX_TRACKBALL_IDENTIFIER,
  settings: [{ key: DAX_TRACKBALL_CPI_KEY, slots: 1, kind: DaxSettingKind.INT32, min: 608, max: 4826, defaultValue: () => encodeInt32(1400) }],
}

/**
 * The two pointer processors of dax6, with their devicetree values, in a keymap of `layerCount` layers.
 * Scroll turns movement into scrolling on the Scroll layer (7th), the one setting that picks it.
 */
export function pointerSettings(layerCount: number): FakeSettingsOwner {
  const processors = [
    { name: 'Pointer', scaleDivisor: 1, xInvert: true, yInvert: false, xySwapEnabled: true, xyToScrollEnabled: false, activeLayers: 0 },
    { name: 'Scroll', scaleDivisor: 64, xInvert: false, yInvert: true, xySwapEnabled: false, xyToScrollEnabled: true, activeLayers: 1 << 6 },
  ]
  const slots = processors.length
  const number = (key: string, min: number, max: number, value: (slot: number) => number): FakeSettingDefinition => ({
    key,
    slots,
    kind: DaxSettingKind.INT32,
    min,
    max,
    defaultValue: (slot) => encodeInt32(value(slot)),
  })
  const flag = (key: string, value: (slot: number) => boolean): FakeSettingDefinition => ({
    key,
    slots,
    kind: DaxSettingKind.BOOL,
    defaultValue: (slot) => encodeBool(value(slot)),
  })
  return {
    owner: DAX_POINTER_IDENTIFIER,
    settings: [
      { key: POINTER_NAME_KEY, slots, kind: DaxSettingKind.BYTES, size: 24, readOnly: true, defaultValue: (slot) => new TextEncoder().encode(processors[slot].name) },
      number(POINTER_KEYS.scaleMultiplier, 1, 65535, () => 1),
      number(POINTER_KEYS.scaleDivisor, 1, 32767, (slot) => processors[slot].scaleDivisor),
      number(POINTER_KEYS.rotationDegrees, -360, 360, () => 0),
      flag(POINTER_KEYS.xySwapEnabled, (slot) => processors[slot].xySwapEnabled),
      flag(POINTER_KEYS.xInvert, (slot) => processors[slot].xInvert),
      flag(POINTER_KEYS.yInvert, (slot) => processors[slot].yInvert),
      flag(POINTER_KEYS.xyToScrollEnabled, (slot) => processors[slot].xyToScrollEnabled),
      number(POINTER_KEYS.activeLayers, 0, 0x7fffffff, (slot) => processors[slot].activeLayers),
      flag(POINTER_KEYS.tempLayerEnabled, () => false),
      number(POINTER_KEYS.tempLayerLayer, 0, layerCount - 1, () => 0),
      number(POINTER_KEYS.tempLayerActivationDelayMs, 0, 60000, () => 100),
      number(POINTER_KEYS.tempLayerDeactivationDelayMs, 0, 60000, () => 500),
    ],
  }
}

/**
 * The encoder bindings as the firmware declares them: a sensor name per sensor and a binding slot
 * per sensor, layer id and direction. Only the counts matter to the keyboard contract; a fake
 * keyboard also gives each turn its default from `seed` and refuses what the firmware refuses.
 */
export function encoderSettings({ sensors, layerCount, seed, playable }: { sensors: string[]; layerCount: number; seed?: EncoderModel[]; playable?: (behaviorId: number) => boolean }): FakeSettingsOwner {
  const turnOf = (slot: number) => {
    const place = Math.floor(slot / 2)
    const layer = seed?.find((encoder) => encoder.sensor.index === Math.floor(place / layerCount))?.layers.find((entry) => entry.layer === place % layerCount)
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

/** The subsystems a fake keyboard seeded from `seed` carries unless told otherwise. */
export function defaultFakeSubsystems(seed: KeyboardModel, { macroDefaults }: { macroDefaults?: FakeMacroDefault[] } = {}): FakeSubsystem[] {
  const behaviorIds = seed.behaviors.map((behavior) => behavior.id)
  const subsystems: FakeSubsystem[] = [
    createFakeRuntimeCombo({ behaviorIds, defaults: dax6ComboDefaults(seed.behaviors) }),
    createFakeDaxMacro({ behaviorIds, defaults: macroDefaults, keyPressBehaviorId: seed.behaviors.find((behavior) => behavior.displayName === 'Key Press')?.id }),
    createFakeDaxSystem(),
  ]
  const layerCount = seed.keymap.layers.length + seed.keymap.availableLayers
  // Sensor behaviors play only from a layer's sensor-bindings; a step cannot press one.
  const presses = new Set(seed.behaviors.filter((behavior) => !isEncoderOnlyBehavior(behavior.displayName)).map((behavior) => behavior.id))
  const encoders = seed.encoders
    ? [encoderSettings({ sensors: seed.encoders.map((encoder) => encoder.sensor.name), layerCount, seed: seed.encoders, playable: (id) => presses.has(id) })]
    : []
  subsystems.push(
    // Own the sensor, pointer and encoder settings and answer no request of their own.
    { identifier: DAX_TRACKBALL_IDENTIFIER, handle: () => new Uint8Array() },
    { identifier: DAX_POINTER_IDENTIFIER, handle: () => new Uint8Array() },
    ...(seed.encoders ? [{ identifier: DAX_ENCODER_IDENTIFIER, handle: () => new Uint8Array() }] : []),
    createFakeDaxGesture(),
    createFakeDaxSettings([trackballSettings, pointerSettings(layerCount), ...encoders, dax6GestureSettings(seed.behaviors)]),
  )
  return subsystems
}
