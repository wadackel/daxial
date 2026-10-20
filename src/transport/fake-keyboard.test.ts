import { describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { describeKeyboard, FEATURE_SUBSYSTEMS } from '../../test/keyboard-scenarios'
import { loadKeyboard } from '../device/model'
import { DeviceSession } from '../device/session'
import { type DeviceSnapshot, fromSnapshot, toSnapshot } from '../device/snapshot'
import { DAX_ENCODER_IDENTIFIER } from '../subsystems/dax-encoder'
import { DAX_SYSTEM_IDENTIFIER, DaxSystemApi, RebootMode } from '../subsystems/dax-system'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { dax6MacroDefaults } from '../subsystems/dax-macro-fake'
import { createFakeDevice, createFakeKeyboard, type FakeDevice } from './fake-keyboard'

const seed = () => fromSnapshot(snapshot as DeviceSnapshot)

const dax6Subsystems = () => {
  const model = seed()
  return defaultFakeSubsystems(model, { macroDefaults: dax6MacroDefaults(model.behaviors) })
}

/** The scenario options for one fake keyboard, kept across the restarts the scenarios ask for. */
const fakeKeyboard = (subsystems: () => ReturnType<typeof dax6Subsystems>) => {
  let device: FakeDevice | undefined
  return {
    open: async () => (device = createFakeDevice(seed(), subsystems())).connect(),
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

describeKeyboard('fake keyboard seeded from the dax6 snapshot', fakeKeyboard(dax6Subsystems))

// Reversed, so every subsystem sits at another index: the app must find each one by its identifier.
describeKeyboard('fake keyboard with its subsystems in another order', fakeKeyboard(() => dax6Subsystems().reverse()))

describe('fake keyboard', () => {
  it('reads back exactly the snapshot it was seeded with', async () => {
    const session = await DeviceSession.open(createFakeKeyboard(seed()))
    expect(toSnapshot(await loadKeyboard(session))).toEqual(snapshot)
    await session.close()
  })

  it('reports no encoder support when the snapshot has none', async () => {
    const session = await DeviceSession.open(createFakeKeyboard({ ...seed(), encoders: null }))
    expect(session.subsystemIndex(DAX_ENCODER_IDENTIFIER)).toBeNull()
    expect((await loadKeyboard(session)).encoders).toBeNull()
    await session.close()
  })
})
