import { describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { firmwareDeclarations } from '../../test/declarations'
import { describeKeyboard, FEATURE_SUBSYSTEMS } from '../../test/keyboard-scenarios'
import { withoutMacros, withReservedLayers } from '../../test/seeds'
import { loadKeyboard } from '../device/model'
import { DeviceSession } from '../device/session'
import { type DeviceSnapshot, fromSnapshot, type KeyboardSeed, readFeatures, toSnapshot, writtenOnTheKeyboard } from '../device/snapshot'
import { DAX_ENCODER_IDENTIFIER } from '../subsystems/dax-encoder'
import { DAX_POINTER_IDENTIFIER, POINTER_KEYS } from '../subsystems/dax-pointer'
import { comboApi, macroApi } from '../app/features'
import { MacroSource } from '../subsystems/dax-macro'
import { DAX_SYSTEM_IDENTIFIER, DaxSystemApi, RebootMode } from '../subsystems/dax-system'
import { ComboSource, comboConfigOf } from '../subsystems/runtime-combo'
import { defaultFakeSubsystems, type FakeSubsystem } from '../subsystems/fakes'
import { createFakeDevice, createFakeKeyboard, type FakeDevice } from './fake-keyboard'

const seed = () => fromSnapshot(snapshot as DeviceSnapshot)

/** The scenario options for one fake keyboard, kept across the restarts the scenarios ask for. */
const fakeKeyboard = (keyboard: KeyboardSeed, subsystems: (keyboard: KeyboardSeed) => FakeSubsystem[] = defaultFakeSubsystems) => {
  let device: FakeDevice | undefined
  return {
    open: async () => (device = createFakeDevice(keyboard, subsystems(keyboard))).connect(),
    // Through dax_system, as on hardware: the fake restarts when it is asked to.
    restart: async () => {
      if (!device) throw new Error('the fake keyboard was never opened')
      const session = await DeviceSession.open(device.connect())
      try {
        await new DaxSystemApi(session.subsystem(DAX_SYSTEM_IDENTIFIER)!).reboot(RebootMode.RESTART)
      } finally {
        await session.close()
      }
      return device.connect()
    },
    flashWrites: true,
    requiredSubsystems: FEATURE_SUBSYSTEMS,
  }
}

describeKeyboard('fake keyboard seeded from the dax6 snapshot', fakeKeyboard(seed()))

// The dax keymaps reserve layers for a settings app to add; this checks adding against the fake
// whether or not the snapshot was taken from a keyboard that has them. Renamed, as it is no snapshot.
describeKeyboard(
  'fake keyboard with reserved layers',
  fakeKeyboard({ ...withReservedLayers(seed(), 6), identity: { ...seed().identity, name: 'dax6 reserved' } }),
)

// Reversed, so every subsystem sits at another index: the app must find each one by its identifier.
// Renamed, so the contract checks it as a keyboard with no snapshot of its own.
describeKeyboard(
  'fake keyboard with its subsystems in another order, under another name',
  fakeKeyboard({ ...seed(), identity: { ...seed().identity, name: 'dax6 reordered' } }, (keyboard) => defaultFakeSubsystems(keyboard).reverse()),
)

describe('fake keyboard', () => {
  it('reads back exactly the snapshot it was seeded with', async () => {
    const session = await DeviceSession.open(createFakeKeyboard(seed()))
    expect(toSnapshot({ ...(await loadKeyboard(session)), ...(await readFeatures(session)) })).toEqual(snapshot)
    await session.close()
  })

  it('plays back a snapshot of a keyboard whose macros and combos were edited and saved', async () => {
    const edited = await DeviceSession.open(createFakeKeyboard(seed()))
    const macros = macroApi(edited)
    await macros.appendStep(0, { step: { case: 'delay', value: { delayMs: 20 } } })
    await macros.appendStep(await macros.createMacro('runtime'), { step: { case: 'delay', value: { delayMs: 5 } } })
    const combos = comboApi(edited)
    await combos.deleteCombo(1)
    const free = (await combos.listSlots()).slots.findIndex((slot) => slot === null)
    await combos.setCombo(free, { ...comboConfigOf((await combos.listSlots()).slots[0]!), keyPositions: [5, 6] })
    await macros.save()
    await combos.save()
    const recorded = { ...(await loadKeyboard(edited)), ...(await readFeatures(edited)) }
    await edited.close()
    expect(recorded.macros!.macros.map(({ source }) => source)).toEqual([MacroSource.OVERRIDDEN, MacroSource.RUNTIME])
    expect(recorded.combos!.combos.map(({ source }) => source)).toEqual(expect.arrayContaining([ComboSource.OVERRIDDEN, ComboSource.RUNTIME]))
    // What `pnpm snapshot` lists as going into the published demo.
    expect(writtenOnTheKeyboard(recorded)).toEqual([
      'macro 0 "esc_lang2" (edited over its default)',
      'macro 1 "runtime" (created on the keyboard)',
      'combo 1 "kl_scroll" (edited over its default)',
      `combo ${free} "" (created on the keyboard)`,
    ])
    expect(writtenOnTheKeyboard(seed())).toEqual([])

    const session = await DeviceSession.open(createFakeKeyboard(recorded))
    expect(toSnapshot({ ...(await loadKeyboard(session)), ...(await readFeatures(session)) })).toEqual(toSnapshot(recorded))
    await session.close()
  })

  it('reports no encoder support when the snapshot has none', async () => {
    const session = await DeviceSession.open(createFakeKeyboard({ ...seed(), encoders: null }))
    expect(session.subsystemIndex(DAX_ENCODER_IDENTIFIER)).toBeNull()
    expect((await loadKeyboard(session)).encoders).toBeNull()
    await session.close()
  })

  it('tells a keyboard apart from a snapshot its firmware has moved on from', async () => {
    const recorded = firmwareDeclarations(seed())
    // A processor's defaults changed, as when scrolling moved into the Scroll processor.
    const scrollDefaults = seed()
    const pointer = scrollDefaults.settings!.find(({ owner }) => owner === DAX_POINTER_IDENTIFIER)!
    for (const key of [POINTER_KEYS.xyToScrollEnabled, POINTER_KEYS.activeLayers]) {
      const declaration = pointer.settings.find((setting) => setting.key === key)!
      declaration.defaults[1] = typeof declaration.defaults[1] === 'boolean' ? !declaration.defaults[1] : 0
    }
    // The devicetree macro a key plays.
    for (const keyboard of [scrollDefaults, withoutMacros(seed())]) {
      const session = await DeviceSession.open(createFakeKeyboard(keyboard))
      expect(firmwareDeclarations(await readFeatures(session))).not.toEqual(recorded)
      await session.close()
    }
  })
})
