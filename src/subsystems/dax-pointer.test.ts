import { describe, expect, it } from 'vitest'
import type { SubsystemChannel } from './channel'
import { DAX_POINTER_IDENTIFIER, listProcessors, POINTER_KEYS, resetProcessor, writeProcessor } from './dax-pointer'
import { DaxSettingsApi, DaxSettingsError, DaxSettingsErrorCode } from './dax-settings'
import { createFakeDaxSettings } from './dax-settings-fake'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { settingsOwnersOf } from './fakes'

function connect() {
  const fake = createFakeDaxSettings(settingsOwnersOf(fromSnapshot(snapshot as DeviceSnapshot)).filter(({ owner }) => owner === DAX_POINTER_IDENTIFIER))
  const channel: SubsystemChannel = {
    call: async (payload) => fake.handle(payload, () => undefined),
    onNotification: () => () => undefined,
  }
  return new DaxSettingsApi(channel)
}

describe('the pointer processors', () => {
  it('are read per slot, with their names, values and the ranges the keyboard accepts', async () => {
    const [pointer, scroll] = await listProcessors(connect())
    expect(pointer).toMatchObject({ slot: 0, name: 'Pointer', scaleMultiplier: 1, scaleDivisor: 1, xySwapEnabled: true, xInvert: true, yInvert: false, written: false })
    expect(scroll).toMatchObject({ slot: 1, name: 'Scroll', scaleDivisor: 64, yInvert: true, xySwapEnabled: false, xyToScrollEnabled: true, activeLayers: 1 << 6 })
    expect(pointer.ranges).toMatchObject({ scaleDivisor: { min: 1, max: 32767 }, tempLayerLayer: { min: 0, max: 9 }, rotationDegrees: { min: -360, max: 360 } })
  })

  it('take a number or a switch in their own slot only', async () => {
    const api = connect()
    await writeProcessor(api, 1, 'scaleMultiplier', 3)
    await writeProcessor(api, 1, 'activeLayers', 1 << 5)
    const [pointer, scroll] = await listProcessors(api)
    expect(scroll).toMatchObject({ scaleMultiplier: 3, activeLayers: 1 << 5, written: true })
    expect(pointer).toMatchObject({ scaleMultiplier: 1, activeLayers: 0, written: false })
  })

  it('refuse a divisor the input listener cannot keep a remainder for', async () => {
    const refusal = await writeProcessor(connect(), 0, 'scaleDivisor', 40000).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(DaxSettingsError)
    expect((refusal as DaxSettingsError).code).toBe(DaxSettingsErrorCode.INVALID)
  })

  it('reset forgets only what was written to that processor, which Discard brings back', async () => {
    const api = connect()
    await writeProcessor(api, 0, 'rotationDegrees', 90)
    await writeProcessor(api, 1, 'scaleDivisor', 32)
    await api.save(DAX_POINTER_IDENTIFIER)
    await resetProcessor(api, 0)
    const [pointer, scroll] = await listProcessors(api)
    expect(pointer).toMatchObject({ rotationDegrees: 0, written: false })
    expect(scroll).toMatchObject({ scaleDivisor: 32, written: true })
    const unsaved = (await api.list(DAX_POINTER_IDENTIFIER)).filter((setting) => setting.unsaved)
    expect(unsaved.map(({ key, slot }) => ({ key, slot }))).toEqual([{ key: POINTER_KEYS.rotationDegrees, slot: 0 }])
    await api.discard(DAX_POINTER_IDENTIFIER)
    expect((await listProcessors(api))[0]).toMatchObject({ rotationDegrees: 90, written: true })
  })
})
