import { describe, expect, it } from 'vitest'
import type { SubsystemChannel } from './channel'
import {
  BASE_CURVE_KEYS,
  CURVE_KEYS,
  DAX_POINTER_IDENTIFIER,
  decodeSpeedReport,
  encodeSpeedReport,
  listPointerModes,
  MissingSettingError,
  nameMode,
  nameProblem,
  POINTER_KEYS,
  resetBaseSpeed,
  resetMode,
  writeBaseCurve,
  writeMode,
  writeModeCurve,
  writeMouseLayer,
} from './dax-pointer'
import { createFakeDaxPointer } from './dax-pointer-fake'
import { DaxSettingsApi, DaxSettingsError, DaxSettingsErrorCode, DaxSettingKind, encodeBool } from './dax-settings'
import { createFakeDaxSettings, type FakeSettingsOwner } from './dax-settings-fake'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { settingsOwnersOf } from './fakes'

/** The pointer owner dax6 records: Pointer, Scroll and six free slots, in a keymap of ten layers. */
const pointerOwner = () => settingsOwnersOf(fromSnapshot(snapshot as DeviceSnapshot)).find(({ owner }) => owner === DAX_POINTER_IDENTIFIER)!
const FREE_MODE_SLOTS = 6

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
    expect(pointer).toMatchObject({ slot: 0, name: 'Pointer', builtIn: true, calledOnly: false, curves: { pointer: null, scroll: null }, xySwapEnabled: true, xInvert: true, written: false })
    expect(scroll).toMatchObject({ slot: 1, name: 'Scroll', curves: { pointer: null, scroll: null }, yInvert: true, xyToScrollEnabled: true, activeLayers: 1 << 6 })
    expect(pointer.ranges).toMatchObject({ rotationDegrees: { min: -360, max: 360 } })
    expect(free).toEqual(Array.from({ length: FREE_MODE_SLOTS }, (_, index) => index + 2))
    expect(reserved).toEqual([
      { slot: 0, name: 'Pointer' },
      { slot: 1, name: 'Scroll' },
    ])
    expect(mouseLayer).toMatchObject({ enabled: false, layer: 0, activationDelayMs: 100, deactivationDelayMs: 500, written: false, ranges: { layer: { min: 0, max: 9 } } })
  })

  it('reads the base speed: dax6 comes with 1400 CPI and 21.9 scroll steps an inch, flat', async () => {
    const { base } = await listPointerModes(connect())
    expect(base).toEqual({ curves: { pointer: [{ x: 0, y: 1400 }], scroll: [{ x: 0, y: 219 }] }, written: { pointer: false, scroll: false } })
  })

  it('makes a mode by naming a free slot, which starts off unless called, with both curves unchanged', async () => {
    const api = connect()
    await nameMode(api, 2, 'Precision')
    const { modes, free } = await listPointerModes(api)
    expect(modes.map((mode) => mode.name)).toEqual(['Pointer', 'Scroll', 'Precision'])
    expect(modes[2]).toMatchObject({ slot: 2, builtIn: false, calledOnly: true, curves: { pointer: null, scroll: null }, written: true })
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

  it('takes a curve, a number or a switch in its own slot only, and keeps the mouse layer and the base speed apart from every mode', async () => {
    const api = connect()
    const precision = [
      { x: 10, y: 300 },
      { x: 120, y: 600 },
    ]
    await writeModeCurve(api, 1, 'pointer', precision)
    await writeMode(api, 1, 'calledOnly', true)
    await writeMouseLayer(api, 'enabled', true)
    await writeBaseCurve(api, 'scroll', [{ x: 0, y: 50 }])
    const { modes, mouseLayer, base } = await listPointerModes(api)
    expect(modes[1]).toMatchObject({ curves: { pointer: precision, scroll: null }, calledOnly: true, written: true })
    // The mouse layer's and the base speed's settings sit in slot 0, yet Pointer has nothing written.
    expect(modes[0]).toMatchObject({ curves: { pointer: null, scroll: null }, written: false })
    expect(mouseLayer).toMatchObject({ enabled: true, written: true })
    expect(base).toEqual({ curves: { pointer: [{ x: 0, y: 1400 }], scroll: [{ x: 0, y: 50 }] }, written: { pointer: false, scroll: true } })
    // Resetting a mode leaves the base speed; resetting the base speed leaves the modes.
    await resetMode(api, 1)
    expect((await listPointerModes(api)).base.written.scroll).toBe(true)
    await writeModeCurve(api, 0, 'scroll', [{ x: 0, y: 30 }])
    await resetBaseSpeed(api)
    const after = await listPointerModes(api)
    expect(after.base).toEqual({ curves: { pointer: [{ x: 0, y: 1400 }], scroll: [{ x: 0, y: 219 }] }, written: { pointer: false, scroll: false } })
    expect(after.modes[0].curves.scroll).toEqual([{ x: 0, y: 30 }])
    await writeModeCurve(api, 0, 'scroll', null)
    expect((await listPointerModes(api)).modes[0].curves.scroll).toBeNull()
  })

  it('reset forgets what was written: a firmware mode shows its values again, a made one is gone, and Discard brings either back', async () => {
    const api = connect()
    await writeMode(api, 0, 'rotationDegrees', 90)
    await nameMode(api, 2, 'Precision')
    await writeModeCurve(api, 2, 'pointer', [{ x: 0, y: 600 }])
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
        { key: CURVE_KEYS.pointer, slot: 2 },
      ]),
    )
    await api.discard(DAX_POINTER_IDENTIFIER)
    const back = await listPointerModes(api)
    expect(back.modes[0]).toMatchObject({ rotationDegrees: 90, written: true })
    expect(back.modes[2]).toMatchObject({ name: 'Precision', curves: { pointer: [{ x: 0, y: 600 }] } })
  })

  it('refuses a curve the firmware cannot use', async () => {
    expect(await code(writeModeCurve(connect(), 0, 'pointer', [{ x: 0, y: 99 }]))).toBe(DaxSettingsErrorCode.INVALID)
    expect(await code(writeModeCurve(connect(), 0, 'scroll', [{ x: 0, y: 2001 }]))).toBe(DaxSettingsErrorCode.INVALID)
    expect(await code(writeBaseCurve(connect(), 'pointer', [{ x: 10, y: 900 }, { x: 10, y: 1800 }]))).toBe(DaxSettingsErrorCode.INVALID)
  })

  it('says the firmware does not match when it still has ratios rather than curves', async () => {
    // The firmware before #193: scale_mul and scale_div, and no curves.
    const old = pointerOwner()
    const curveKeys: string[] = [...Object.values(CURVE_KEYS), ...Object.values(BASE_CURVE_KEYS)]
    const settings = old.settings.filter((setting) => !curveKeys.includes(setting.key))
    const error = await listPointerModes(connect({ ...old, settings })).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MissingSettingError)
    expect((error as Error).message).toMatch(/pointer_curve/)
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
})

describe('the speed reports', () => {
  it('go over the wire as the firmware sends them: kind, slot (0xFF the base curve), speed and value', () => {
    expect(decodeSpeedReport(Uint8Array.of(0x01, 0, 0xff, 52, 0, 0x78, 0x05))).toEqual({ kind: 'pointer', slot: null, speed: 52, value: 1400 })
    expect(decodeSpeedReport(Uint8Array.of(0x01, 1, 2, 0, 1, 50, 0))).toEqual({ kind: 'scroll', slot: 2, speed: 256, value: 50 })
    expect(decodeSpeedReport(Uint8Array.of(0x01, 2, 0, 0, 0, 0, 0))).toBeNull()
    expect(decodeSpeedReport(Uint8Array.of(0x02, 0, 0, 0, 0, 0, 0))).toBeNull()
    expect(decodeSpeedReport(Uint8Array.of(0x01, 0, 0))).toBeNull()
    const report = { kind: 'scroll', slot: 7, speed: 2000, value: 219 } as const
    expect(decodeSpeedReport(encodeSpeedReport(report))).toEqual(report)
  })

  it('come from the fake keyboard from the curve the firmware would use: the base one, or that of a mode on by itself', async () => {
    const owner = pointerOwner()
    const settings = createFakeDaxSettings([owner])
    const slots = owner.settings.find((setting) => setting.key === 'name')!.slots
    const pointer = createFakeDaxPointer((key, slot) => settings.shown(DAX_POINTER_IDENTIFIER, key, slot), slots)
    const reports = () => {
      const sent: ReturnType<typeof decodeSpeedReport>[] = []
      expect(pointer.handle(Uint8Array.of(0x01, 1), (payload) => sent.push(decodeSpeedReport(payload)))).toEqual(Uint8Array.of(0))
      return sent
    }
    expect(reports().map((report) => report && { slot: report.slot, value: report.value })).toEqual([
      { slot: null, value: 1400 },
      { slot: null, value: 1400 },
      { slot: null, value: 1400 },
    ])
    const api = new DaxSettingsApi({ call: async (payload) => settings.handle(payload, () => undefined), onNotification: () => () => undefined })
    await writeModeCurve(api, 0, 'pointer', [{ x: 0, y: 500 }, { x: 80, y: 900 }])
    expect(reports().map((report) => report && { kind: report.kind, slot: report.slot, value: report.value })).toEqual([
      { kind: 'pointer', slot: 0, value: 700 },
      { kind: 'pointer', slot: 0, value: 838 },
      { kind: 'pointer', slot: 0, value: 900 },
    ])
    expect(pointer.handle(Uint8Array.of(0x01, 0), () => expect.fail('nothing is reported once they are off'))).toEqual(Uint8Array.of(0))
    expect(pointer.handle(Uint8Array.of(0x02), () => undefined)).toEqual(Uint8Array.of(1))
  })
})
