import type { KeyboardModel } from '../device/model'
import { createFakeDaxGesture, dax6GestureSettings } from './dax-gesture-fake'
import { DaxSettingKind, encodeInt32 } from './dax-settings'
import { createFakeDaxSettings, type FakeSettingsOwner } from './dax-settings-fake'
import { createFakeDaxSystem } from './dax-system-fake'
import { DAX_TRACKBALL_CPI_KEY, DAX_TRACKBALL_IDENTIFIER } from './dax-trackball'
import type { FakeSubsystem } from './fake'
import { createFakeRip } from './rip-fake'
import { createFakeRsr } from './rsr-fake'
import { createFakeRuntimeCombo, dax6ComboDefaults } from './runtime-combo-fake'
import { createFakeRuntimeMacro, type FakeMacroDefault } from './runtime-macro-fake'

export type { FakeSubsystem } from './fake'

/** The sensor settings: the PAW3222 range and the dax6 devicetree default. */
export const trackballSettings: FakeSettingsOwner = {
  owner: DAX_TRACKBALL_IDENTIFIER,
  settings: [{ key: DAX_TRACKBALL_CPI_KEY, slots: 1, kind: DaxSettingKind.INT32, min: 608, max: 4826, defaultValue: () => encodeInt32(1400) }],
}

/** The subsystems a fake keyboard seeded from `seed` carries unless told otherwise. */
export function defaultFakeSubsystems(seed: KeyboardModel, { macroDefaults }: { macroDefaults?: FakeMacroDefault[] } = {}): FakeSubsystem[] {
  const behaviorIds = seed.behaviors.map((behavior) => behavior.id)
  const subsystems: FakeSubsystem[] = [
    ...(seed.encoders ? [createFakeRsr(seed.encoders)] : []),
    createFakeRip(),
    createFakeRuntimeCombo({ behaviorIds, defaults: dax6ComboDefaults(seed.behaviors) }),
    createFakeRuntimeMacro({ behaviorIds, defaults: macroDefaults, keyPressBehaviorId: seed.behaviors.find((behavior) => behavior.displayName === 'Key Press')?.id }),
    createFakeDaxSystem(),
  ]
  subsystems.push(
    // Owns the sensor settings and answers no request of its own.
    { identifier: DAX_TRACKBALL_IDENTIFIER, handle: () => new Uint8Array() },
    createFakeDaxGesture(),
    createFakeDaxSettings([trackballSettings, dax6GestureSettings(seed.behaviors)]),
  )
  return subsystems
}
