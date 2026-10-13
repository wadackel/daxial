import { describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { describeKeyboard, FEATURE_SUBSYSTEMS } from '../../test/keyboard-scenarios'
import { loadKeyboard } from '../device/model'
import { DeviceSession } from '../device/session'
import { type DeviceSnapshot, fromSnapshot, toSnapshot } from '../device/snapshot'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { dax6MacroDefaults } from '../subsystems/runtime-macro-fake'
import { createFakeKeyboard } from './fake-keyboard'

const seed = () => fromSnapshot(snapshot as DeviceSnapshot)

const dax6Subsystems = () => {
  const model = seed()
  return defaultFakeSubsystems(model, { macroDefaults: dax6MacroDefaults(model.behaviors) })
}

describeKeyboard('fake keyboard seeded from the dax6 snapshot', {
  open: async () => createFakeKeyboard(seed(), dax6Subsystems()),
  flashWrites: true,
  requiredSubsystems: FEATURE_SUBSYSTEMS,
})

// Reversed in place: the settings fake finds its owners in this very array.
describeKeyboard('fake keyboard with its subsystems in another order', {
  open: async () => createFakeKeyboard(seed(), dax6Subsystems().reverse()),
  flashWrites: true,
  requiredSubsystems: FEATURE_SUBSYSTEMS,
})

describe('fake keyboard', () => {
  it('reads back exactly the snapshot it was seeded with', async () => {
    const session = await DeviceSession.open(createFakeKeyboard(seed()))
    expect(toSnapshot(await loadKeyboard(session))).toEqual(snapshot)
    await session.close()
  })

  it('reports no encoder support when the snapshot has none', async () => {
    const session = await DeviceSession.open(createFakeKeyboard({ ...seed(), encoders: null }))
    expect(session.rsr).toBeNull()
    expect((await loadKeyboard(session)).encoders).toBeNull()
    await session.close()
  })
})
