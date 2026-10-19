import type { KeyboardModel } from '../device/model'
import { createFakeCustomSettings, createFakeSettingsOwner } from './custom-settings-fake'
import { createFakeDaxGesture, dax6GestureSettings } from './dax-gesture-fake'
import { createFakeDaxSystem } from './dax-system-fake'
import { DAX_TRACKBALL_CPI_KEY, DAX_TRACKBALL_IDENTIFIER } from './dax-trackball'
import type { FakeSubsystem } from './fake'
import { createFakeRip } from './rip-fake'
import { createFakeRsr } from './rsr-fake'
import { createFakeRuntimeCombo, dax6ComboDefaults } from './runtime-combo-fake'
import { createFakeRuntimeMacro, type FakeMacroDefault } from './runtime-macro-fake'

export type { FakeSubsystem } from './fake'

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
  // The PAW3222 range and the dax6 devicetree default.
  const settings = [
    { owner: DAX_TRACKBALL_IDENTIFIER, key: DAX_TRACKBALL_CPI_KEY, defaultValue: 1400, min: 608, max: 4826 },
    ...dax6GestureSettings(seed.behaviors),
  ]
  subsystems.push(
    createFakeSettingsOwner(DAX_TRACKBALL_IDENTIFIER),
    createFakeDaxGesture(),
    createFakeCustomSettings(settings, (owner) => subsystems.findIndex((subsystem) => subsystem.identifier === owner)),
  )
  return subsystems
}
