import { describe, expect, it } from 'vitest'
import type { SubsystemChannel } from './channel'
import { ACCELERATION_KEYS, accelerates, DAX_POINTER_IDENTIFIER, listPointerModes, MissingSettingError, nameMode, nameProblem, POINTER_KEYS, resetMode, writeAcceleration, writeMode, writeMouseLayer } from './dax-pointer'
import { DaxSettingsApi, DaxSettingsError, DaxSettingsErrorCode, DaxSettingKind, encodeBool } from './dax-settings'
import { createFakeDaxSettings, type FakeSettingsOwner } from './dax-settings-fake'
import daxs from '../../fixtures/daxs.snapshot.json' with { type: 'json' }
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { settingsOwnersOf } from './fakes'

/** The pointer owner dax6 records: Pointer, Scroll and six free slots, in a keymap of ten layers. */
const pointerOwner = () => settingsOwnersOf(fromSnapshot(snapshot as DeviceSnapshot)).find(({ owner }) => owner === DAX_POINTER_IDENTIFIER)!
const FREE_MODE_SLOTS = 6
/** The pointer owner daxs records, on a firmware whose modes accelerate. */
const acceleratingOwner = () => settingsOwnersOf(fromSnapshot(daxs as DeviceSnapshot)).find(({ owner }) => owner === DAX_POINTER_IDENTIFIER)!

function connect(owner: FakeSettingsOwner = pointerOwner()) {
  const fake = createFakeDaxSettings([owner])
  const channel: SubsystemChannel = {
    call: async (payload) => fake.handle(payload, () => undefined),
    onNotification: () => () => undefined,
  }
  return new DaxSettingsApi(channel)
}

const code = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => (error instanceof DaxSettingsError ? error.code : error))

describe('the pointer modes', () => {
  it('are read per slot, with their names, values and the ranges the keyboard accepts; a slot without a name is free', async () => {
    const { modes, free, reserved, mouseLayer } = await listPointerModes(connect())
    const [pointer, scroll] = modes
    expect(modes).toHaveLength(2)
    expect(pointer).toMatchObject({ slot: 0, name: 'Pointer', builtIn: true, calledOnly: false, scaleMultiplier: 1, scaleDivisor: 1, xySwapEnabled: true, xInvert: true, written: false })
    expect(scroll).toMatchObject({ slot: 1, name: 'Scroll', scaleDivisor: 64, yInvert: true, xyToScrollEnabled: true, activeLayers: 1 << 6 })
    expect(pointer.ranges).toMatchObject({ scaleDivisor: { min: 1, max: 32767 }, rotationDegrees: { min: -360, max: 360 } })
    expect(free).toEqual(Array.from({ length: FREE_MODE_SLOTS }, (_, index) => index + 2))
    expect(reserved).toEqual([
      { slot: 0, name: 'Pointer' },
      { slot: 1, name: 'Scroll' },
    ])
    expect(mouseLayer).toMatchObject({ enabled: false, layer: 0, activationDelayMs: 100, deactivationDelayMs: 500, written: false, ranges: { layer: { min: 0, max: 9 } } })
  })

  it('writes a mode name as a name field would, so one that looks like another mode is that mode', async () => {
    const api = connect()
    await nameMode(api, 2, 'Cafe\u0301\u200B ')
    expect((await listPointerModes(api)).modes[2]!.name).toBe('Café')
    // Only whitespace and a zero-width space: the same as Scroll once cleaned, so the keyboard refuses it.
    expect(await code(nameMode(api, 3, ' Scroll\u200B'))).toBe(DaxSettingsErrorCode.INVALID)
  })

  it('makes a mode by naming a free slot, which starts off unless called, at ×1', async () => {
    const api = connect()
    await nameMode(api, 2, 'Precision')
    const { modes, free } = await listPointerModes(api)
    expect(modes.map((mode) => mode.name)).toEqual(['Pointer', 'Scroll', 'Precision'])
    expect(modes[2]).toMatchObject({ slot: 2, builtIn: false, calledOnly: true, scaleMultiplier: 1, scaleDivisor: 1, written: true })
    expect(free).not.toContain(2)
  })

  it('refuses a name another mode shows or the firmware gives another mode, as the app says before writing', async () => {
    const api = connect()
    await nameMode(api, 2, 'Precision')
    expect(await code(nameMode(api, 3, 'Precision'))).toBe(DaxSettingsErrorCode.INVALID)
    await nameMode(api, 0, 'Fast')
    // Pointer is renamed, yet its firmware name stays its own: a reset must not repeat a name.
    expect(await code(nameMode(api, 3, 'Pointer'))).toBe(DaxSettingsErrorCode.INVALID)
    const listed = await listPointerModes(api)
    expect(nameProblem('Precision', 3, listed)).not.toBeNull()
    expect(nameProblem('Pointer', 3, listed)).not.toBeNull()
    expect(nameProblem('Pointer', 0, listed)).toBeNull()
    expect(nameProblem('Precision', 2, listed)).toBeNull()
    expect(nameProblem('', 3, listed)).not.toBeNull()
  })

  it('takes a number or a switch in its own slot only, and keeps the mouse layer apart from every mode', async () => {
    const api = connect()
    await writeMode(api, 1, 'scaleMultiplier', 3)
    await writeMode(api, 1, 'calledOnly', true)
    await writeMouseLayer(api, 'enabled', true)
    const { modes, mouseLayer } = await listPointerModes(api)
    expect(modes[1]).toMatchObject({ scaleMultiplier: 3, calledOnly: true, written: true })
    // The mouse layer's settings sit in slot 0, yet Pointer has nothing written.
    expect(modes[0]).toMatchObject({ scaleMultiplier: 1, written: false })
    expect(mouseLayer).toMatchObject({ enabled: true, written: true })
  })

  it('reset forgets what was written: a firmware mode shows its values again, a made one is gone, and Discard brings either back', async () => {
    const api = connect()
    await writeMode(api, 0, 'rotationDegrees', 90)
    await nameMode(api, 2, 'Precision')
    await writeMode(api, 2, 'scaleDivisor', 3)
    await api.save(DAX_POINTER_IDENTIFIER)
    await resetMode(api, 0)
    await resetMode(api, 2)
    const reset = await listPointerModes(api)
    expect(reset.modes[0]).toMatchObject({ name: 'Pointer', rotationDegrees: 0, written: false })
    expect(reset.free).toContain(2)
    const unsaved = (await api.list(DAX_POINTER_IDENTIFIER)).filter((setting) => setting.unsaved)
    expect(unsaved.map(({ key, slot }) => ({ key, slot }))).toEqual(
      expect.arrayContaining([
        { key: POINTER_KEYS.rotationDegrees, slot: 0 },
        { key: 'name', slot: 2 },
        { key: POINTER_KEYS.scaleDivisor, slot: 2 },
      ]),
    )
    await api.discard(DAX_POINTER_IDENTIFIER)
    const back = await listPointerModes(api)
    expect(back.modes[0]).toMatchObject({ rotationDegrees: 90, written: true })
    expect(back.modes[2]).toMatchObject({ name: 'Precision', scaleDivisor: 3 })
  })

  it('refuses a divisor the input listener cannot keep a remainder for', async () => {
    expect(await code(writeMode(connect(), 0, 'scaleDivisor', 40000))).toBe(DaxSettingsErrorCode.INVALID)
  })

  it('says the firmware does not match when a setting the app expects is missing', async () => {
    // A firmware from before modes: no called_only, and no mouse layer of the whole owner.
    const old = pointerOwner()
    const settings = old.settings.filter((setting) => setting.key !== POINTER_KEYS.calledOnly)
    settings.push({ key: 'temp_layer_on', slots: 8, kind: DaxSettingKind.BOOL, defaultValue: () => encodeBool(false) })
    const error = await listPointerModes(connect({ ...old, settings })).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MissingSettingError)
    expect((error as Error).message).toMatch(/called_only/)
  })

  it('have no acceleration on a firmware that lists none of its keys', async () => {
    const { modes } = await listPointerModes(connect())
    expect(modes.map((mode) => mode.acceleration)).toEqual([null, null])
  })

  it('read the acceleration of each mode, off until written, and write it in its own slot', async () => {
    const api = connect(acceleratingOwner())
    const before = await listPointerModes(api)
    expect(before.modes[0].acceleration).toMatchObject({ slowPercent: 100, fastPercent: 100, fastSpeed: 5000, curve: 'smooth', ranges: { fastPercent: { min: 1, max: 1000 }, fastSpeed: { min: 0, max: 1000000 } } })
    expect(accelerates(before.modes[0].acceleration!)).toBe(false)
    await writeAcceleration(api, 1, 'fastPercent', 300)
    await writeAcceleration(api, 1, 'curve', 'linear')
    const { modes } = await listPointerModes(api)
    expect(modes[1]).toMatchObject({ written: true, acceleration: { fastPercent: 300, curve: 'linear' } })
    expect(accelerates(modes[1].acceleration!)).toBe(true)
    expect(modes[0]).toMatchObject({ written: false, acceleration: { fastPercent: 100 } })
    expect(await code(writeAcceleration(api, 1, 'fastPercent', 1001))).toBe(DaxSettingsErrorCode.INVALID)
    // A reset forgets the acceleration with the rest of the mode.
    await resetMode(api, 1)
    expect((await listPointerModes(api)).modes[1]).toMatchObject({ written: false, acceleration: { fastPercent: 100, curve: 'smooth' } })
  })

  it('says the firmware does not match when it lists only some of the acceleration keys', async () => {
    const owner = acceleratingOwner()
    const error = await listPointerModes(connect({ ...owner, settings: owner.settings.filter((setting) => setting.key !== ACCELERATION_KEYS.fastSpeed) })).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MissingSettingError)
    expect((error as Error).message).toMatch(/accel_speed/)
  })
})
