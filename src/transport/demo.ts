import type { DeviceSnapshot } from '../device/snapshot'
import { fromSnapshot } from '../device/snapshot'
import type { Transport } from '../rpc/transport'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { dax6MacroDefaults } from '../subsystems/runtime-macro-fake'
import { createFakeKeyboard } from './fake-keyboard'

/** An in-browser keyboard for trying the app without hardware. Nothing persists past a reload. */
export async function openDemoKeyboard(): Promise<Transport> {
  const { default: snapshot } = await import('../../fixtures/dax6.snapshot.json')
  const model = fromSnapshot(snapshot as DeviceSnapshot)
  return { ...createFakeKeyboard(model, defaultFakeSubsystems(model, { macroDefaults: dax6MacroDefaults(model.behaviors) })), simulated: true }
}
