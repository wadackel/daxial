import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comboApi, encoderApi, FEATURE_CHANGES, FEATURE_RELEASE, gestureApi, macroApi, pointerApi, trackballApi } from '../src/app/features'
import { type KeyboardModel, loadKeyboard } from '../src/device/model'
import { DeviceSession } from '../src/device/session'
import { type DeviceSnapshot, fromSnapshot, readFeatures } from '../src/device/snapshot'
import { readHeldSettings, type SettingsFile, settingsFileOf } from '../src/app/settings-file'
import { applyImport, planImport } from '../src/app/settings-import'
import { StudioRequestError } from '../src/rpc/studio'
import type { Transport } from '../src/rpc/transport'
import { DAX_GESTURE_IDENTIFIER, encodeGesture, type Gesture, type GestureDirection } from '../src/subsystems/dax-gesture'
import {
  BASE_CURVE_KEYS,
  CURVE_KEYS,
  DAX_POINTER_IDENTIFIER,
  listPointerModes,
  nameMode,
  resetBaseSpeed,
  resetMode,
  resetMouseLayer,
  writeBaseCurve,
  writeMode,
  writeModeCurve,
  writeMouseLayer,
} from '../src/subsystems/dax-pointer'
import { type Curve, decodeCurve, encodeCurve } from '../src/subsystems/speed-curve'
import {
  DAX_SETTINGS_IDENTIFIER,
  type DaxSetting,
  DaxSettingsApi,
  DaxSettingsError,
  DaxSettingsErrorCode,
  encodeBool,
  encodeInt32,
} from '../src/subsystems/dax-settings'
import { encoderSettings } from '../src/subsystems/fakes'
import { DAX_ENCODER_IDENTIFIER, ENCODER_BINDING_KEY, ENCODER_SENSOR_NAME_KEY, type EncoderModel, type EncoderTurn, encoderSlot, loadEncoders, writeEncoderBinding } from '../src/subsystems/dax-encoder'
import { DAX_SYSTEM_IDENTIFIER } from '../src/subsystems/dax-system'
import { type ComboConfig, ComboSource, comboConfigOf, isEmptyCombo, RUNTIME_COMBO_IDENTIFIER, SlowReleaseOverride } from '../src/subsystems/runtime-combo'
import { DAX_MACRO_IDENTIFIER, MACRO_LIMITS, MacroErrorCode, macroErrorCode, MacroSource } from '../src/subsystems/dax-macro'
import { firmwareDeclarations, moduleForm } from './declarations'

/** The snapshots the fake keyboard and the demo are seeded from, one a keyboard. */
const SNAPSHOTS = Object.values(import.meta.glob<DeviceSnapshot>('../fixtures/*.snapshot.json', { eager: true, import: 'default' }))

export interface ScenarioOptions {
  open: () => Promise<Transport>
  /** A save writes flash, and the steps that save run only where flash writes are allowed (real hardware opts in). */
  flashWrites: boolean
  /**
   * Identifiers of the custom subsystems the keyboard is known to carry. A missing subsystem named
   * here fails its scenarios; any other missing one skips them, and a skip is easy to overlook.
   */
  requiredSubsystems: readonly string[]
  /**
   * Restarts the keyboard over dax_system, whose port the scenario has already closed, and opens it
   * again. Without it, the scenarios that need a restart are skipped.
   */
  restart?: (keyboardName: string) => Promise<Transport>
}

/** Every custom subsystem the scenarios cover. */
export const FEATURE_SUBSYSTEMS = [
  DAX_ENCODER_IDENTIFIER,
  DAX_POINTER_IDENTIFIER,
  DAX_SETTINGS_IDENTIFIER,
  DAX_GESTURE_IDENTIFIER,
  RUNTIME_COMBO_IDENTIFIER,
  DAX_MACRO_IDENTIFIER,
  DAX_SYSTEM_IDENTIFIER,
] as const

const until = async (condition: () => boolean, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
}

/** One combo slot as the app reads it: from the list of every slot. */
const comboAt = async (session: DeviceSession, index: number) => (await comboApi(session).listSlots()).slots[index]

/** The contract the app relies on, checked identically against the fake keyboard and real hardware. */
export function describeKeyboard(name: string, { open, flashWrites, requiredSubsystems, restart }: ScenarioOptions): void {
  describe(name, () => {
    let session: DeviceSession
    let model: KeyboardModel
    const unsavedNotifications: boolean[] = []

    beforeAll(async () => {
      session = await DeviceSession.open(await open())
      session.studio.onUnsavedChanged((unsaved) => unsavedNotifications.push(unsaved))
      // An earlier visit, or one that was cut short, may have left edits in RAM or events turned on.
      await releaseFeatures()
      await session.studio.discardChanges()
      const failed = await discardFeatures()
      if (failed.length > 0) throw new AggregateError(failed, 'a feature would not discard what an earlier visit left')
      model = await loadKeyboard(session)
    })

    afterAll(async () => {
      if (!session) return
      await session.studio.discardChanges().catch(() => undefined)
      await discardFeatures()
      await releaseFeatures()
      await session.close()
    })

    /** Every feature gets its turn, whatever an earlier one did; the failures are the result. */
    const discardFeatures = async (): Promise<unknown[]> => {
      const failed: unknown[] = []
      for (const identifier of session.subsystemIdentifiers) {
        if (!Object.hasOwn(FEATURE_CHANGES, identifier)) continue
        try {
          await FEATURE_CHANGES[identifier].discard(session)
        } catch (error) {
          failed.push(error)
        }
      }
      return failed
    }

    /**
     * What the app sends before it lets go of the port. A keyboard left reporting gestures fills its
     * transmit buffer once nothing reads the port, and then stops altogether.
     */
    const releaseFeatures = async () => {
      for (const identifier of session.subsystemIdentifiers) {
        if (Object.hasOwn(FEATURE_RELEASE, identifier)) await FEATURE_RELEASE[identifier](session).catch(() => undefined)
      }
    }

    /** Closes the port, restarts the keyboard and opens it again, as a power cycle would. */
    const restartKeyboard = async () => {
      if (!restart) throw new Error('no way to restart this keyboard')
      const keyboardName = session.identity.name
      await releaseFeatures()
      await session.close()
      session = await DeviceSession.open(await restart(keyboardName))
      session.studio.onUnsavedChanged((unsaved) => unsavedNotifications.push(unsaved))
    }

    /** A combo that changes no typing while a scenario holds it: switched off, in a slot nothing uses. */
    const contractCombo = (behaviorId: number): ComboConfig => ({
      keyPositions: [0, 1],
      binding: { behaviorId, param1: 0x070004, param2: 0 },
      layerMask: 0,
      enabled: false,
      timeoutMs: 0,
      requirePriorIdleMs: 0,
      slowReleaseOverride: SlowReleaseOverride.INHERIT,
    })

    /** Skips the scenario when the keyboard lacks a subsystem named here, or fails it when that subsystem was promised. */
    const need = (skip: () => never, ...identifiers: string[]) => {
      const missing = identifiers.filter((identifier) => !session.subsystemIdentifiers.includes(identifier))
      const promised = missing.filter((identifier) => requiredSubsystems.includes(identifier))
      if (promised.length > 0) throw new Error(`the keyboard does not carry ${promised.join(', ')}`)
      if (missing.length > 0) skip()
    }

    const settingsApi = () => new DaxSettingsApi(session.subsystem(DAX_SETTINGS_IDENTIFIER)!)

    /** The firmware's number of layers, which Studio splits into those listed and those it could add. */
    const layerCount = () => model.keymap.layers.length + model.keymap.availableLayers

    /** The first encoder turning clockwise on the keymap's last layer. */
    const lastTurn = (encoders: EncoderModel[]): EncoderTurn => ({ sensorIndex: encoders[0].sensor.index, layer: model.keymap.layers.at(-1)!.id, direction: 'cw' })

    /** A turn's slot as listed, so a scenario can put it back as it found it. */
    const encoderSlotListed = async (turn: EncoderTurn) => {
      const listed = await settingsApi().list(DAX_ENCODER_IDENTIFIER)
      const sensorCount = listed.filter((setting) => setting.key === ENCODER_SENSOR_NAME_KEY).length
      return listed.find((setting) => setting.key === ENCODER_BINDING_KEY && setting.slot === encoderSlot(turn, sensorCount))!
    }

    /** Drops what a scenario left unsaved, puts the slot back as found, and saves that. */
    const restoreEncoderSlot = async (found: DaxSetting) => {
      const api = encoderApi(session)
      await api.discard(DAX_ENCODER_IDENTIFIER).catch(() => undefined)
      await (found.written ? api.write(DAX_ENCODER_IDENTIFIER, found.key, found.slot, found.value) : api.reset(DAX_ENCODER_IDENTIFIER, found.key, found.slot)).catch(() => undefined)
      await api.save(DAX_ENCODER_IDENTIFIER).catch(() => undefined)
    }

    /** A pointer setting of slot 0 as listed, so a scenario can put it back as it found it. */
    const pointerSetting = async (key: string) => (await settingsApi().list(DAX_POINTER_IDENTIFIER)).find((setting) => setting.key === key && setting.slot === 0)!

    /** Drops what a scenario left unsaved, puts each setting back as found, and saves that. */
    const restorePointerSettings = async (...found: DaxSetting[]) => {
      const api = trackballApi(session)
      await api.discard(DAX_POINTER_IDENTIFIER).catch(() => undefined)
      for (const each of found) {
        await (each.written ? api.write(DAX_POINTER_IDENTIFIER, each.key, each.slot, each.value) : api.reset(DAX_POINTER_IDENTIFIER, each.key, each.slot)).catch(() => undefined)
      }
      await api.save(DAX_POINTER_IDENTIFIER).catch(() => undefined)
    }

    /** A pointer curve that rises from slow moves to fast ones, as #193 asks of the base curve; one a value higher stands apart from it. */
    const rising = (low = 900): Curve => [
      { x: 20, y: low },
      { x: 150, y: low * 2 },
    ]
    const precision: Curve = [
      { x: 10, y: 300 },
      { x: 120, y: 600 },
    ]
    const slowScroll: Curve = [{ x: 0, y: 50 }]

    /** A gesture slot nothing was written to and that has no default, so a reset leaves it exactly as found. */
    const blankGestureSlot = async () =>
      (await settingsApi().list(DAX_GESTURE_IDENTIFIER)).find(
        (setting) => setting.key === 'gesture' && !setting.written && setting.defaultValue === null,
      )?.slot

    const refusal = (request: Promise<unknown>) =>
      request.then(
        () => 'accepted',
        (error: unknown) => {
          if (error instanceof DaxSettingsError) return error.code
          throw error
        },
      )

    const pickKey = () => {
      const layer = model.keymap.layers[0]
      const transparent = model.behaviors.find((behavior) => behavior.displayName === 'Transparent')
      if (!transparent) throw new Error('the keyboard has no Transparent behavior')
      const original = layer.bindings[0]
      const replacement = { behaviorId: transparent.id, param1: 0, param2: 0 }
      expect(original.behaviorId).not.toBe(replacement.behaviorId)
      return { layerId: layer.id, keyPosition: 0, original, replacement }
    }

    const bindingAt = async (layerId: number, keyPosition: number) => {
      const layer = (await session.studio.getKeymap()).layers.find((candidate) => candidate.id === layerId)
      const { behaviorId, param1, param2 } = layer!.bindings[keyPosition]
      return { behaviorId, param1, param2 }
    }

    it('identifies itself and describes a consistent keymap', () => {
      expect(session.identity.name).not.toBe('')
      expect(session.identity.serialNumber).toMatch(/^([0-9a-f]{2})+$/)
      const keyCount = model.layouts.layouts[model.layouts.activeLayoutIndex].keys.length
      expect(keyCount).toBeGreaterThan(0)
      const behaviorIds = new Set(model.behaviors.map((behavior) => behavior.id))
      for (const layer of model.keymap.layers) {
        expect(layer.bindings).toHaveLength(keyCount)
        for (const binding of layer.bindings) expect(behaviorIds).toContain(binding.behaviorId)
      }
    })

    it('applies a key edit at once, reports it as unsaved, and reverts it on discard', async () => {
      const { layerId, keyPosition, original, replacement } = pickKey()
      expect(await session.studio.checkUnsavedChanges()).toBe(false)
      unsavedNotifications.length = 0

      await session.studio.setLayerBinding({ layerId, keyPosition, binding: replacement })
      expect(await bindingAt(layerId, keyPosition)).toEqual(replacement)
      expect(await session.studio.checkUnsavedChanges()).toBe(true)
      await until(() => unsavedNotifications.includes(true))
      expect(unsavedNotifications).toContain(true)

      expect(await session.studio.discardChanges()).toBe(true)
      expect(await bindingAt(layerId, keyPosition)).toMatchObject({
        behaviorId: original.behaviorId,
        param1: original.param1,
        param2: original.param2,
      })
      expect(await session.studio.checkUnsavedChanges()).toBe(false)
    })

    it('refuses a key position outside the layout', async () => {
      const { layerId, replacement } = pickKey()
      const keyCount = model.layouts.layouts[model.layouts.activeLayoutIndex].keys.length
      await expect(session.studio.setLayerBinding({ layerId: 256 + layerId, keyPosition: 0, binding: replacement })).rejects.toMatchObject({ code: 'INVALID_LOCATION' })
      for (const keyPosition of [keyCount, 256, -1]) {
        const attempt = session.studio.setLayerBinding({ layerId, keyPosition, binding: replacement })
        await expect(attempt).rejects.toBeInstanceOf(StudioRequestError)
        await expect(attempt).rejects.toMatchObject({ code: 'INVALID_LOCATION' })
      }
      expect(await session.studio.checkUnsavedChanges()).toBe(false)
    })

    it('renames a layer in RAM without the firmware counting it as unsaved, and keeps it across a discard', async () => {
      const layers = (await session.studio.getKeymap()).layers
      const index = layers.length - 1
      const { id } = layers[index]
      const max = model.keymap.maxLayerNameLength
      // The name it has, or the one the app shows for an unnamed layer anyway, so hardware is left
      // looking the same: a save in a later scenario keeps whatever name the layer has then.
      const name = layers[index].name || `Layer ${index}`
      const nameOf = async () => (await session.studio.getKeymap()).layers.find((layer) => layer.id === id)!.name

      await session.studio.setLayerName(id, name, max)
      expect(await nameOf()).toBe(name)
      expect(await session.studio.checkUnsavedChanges()).toBe(false)
      await session.studio.discardChanges()
      expect(await nameOf()).toBe(name)

      for (const invalid of ['', 'x'.repeat(max), 'x'.repeat(max + 1)]) {
        await expect(session.studio.setLayerName(id, invalid, max)).rejects.toMatchObject({ code: 'INVALID_NAME' })
      }
      // An id past every layer the firmware has, and one it would narrow to a layer it has.
      const total = model.keymap.layers.length + model.keymap.availableLayers
      await expect(session.studio.setLayerName(total, 'x', max)).rejects.toMatchObject({ code: 'INVALID_ID' })
      await expect(session.studio.setLayerName(256 + id, 'x', max)).rejects.toMatchObject({ code: 'INVALID_ID' })
      expect(await nameOf()).toBe(name)
    })

    /** Skips a scenario on a keyboard with no reserved layer: it cannot add one. */
    const needReserved = (skip: () => never) => {
      if (model.keymap.availableLayers === 0) skip()
    }
    const idsOf = async () => (await session.studio.getKeymap()).layers.map((layer) => layer.id)

    it('adds a reserved layer at the end, with the lowest free id, in RAM until a discard takes it away', async ({ skip }) => {
      needReserved(skip)
      const before = await session.studio.getKeymap()
      const listed = before.layers.map((layer) => layer.id)
      const lowest = [...Array(listed.length + before.availableLayers).keys()].find((id) => !listed.includes(id))
      unsavedNotifications.length = 0

      const added = await session.studio.addLayer()
      expect(added.index).toBe(listed.length)
      expect(added.layer.id).toBe(lowest)
      expect(added.layer.bindings).toHaveLength(before.layers[0].bindings.length)
      const after = await session.studio.getKeymap()
      expect(after.layers.map((layer) => layer.id)).toEqual([...listed, lowest])
      expect(after.availableLayers).toBe(before.availableLayers - 1)
      expect(await session.studio.checkUnsavedChanges()).toBe(true)
      await until(() => unsavedNotifications.includes(true))

      await session.studio.discardChanges()
      expect(await idsOf()).toEqual(listed)
      expect((await session.studio.getKeymap()).availableLayers).toBe(before.availableLayers)
      expect(await session.studio.checkUnsavedChanges()).toBe(false)
    })

    it('moves a layer and removes one by position, keeping every id, and a discard puts back the saved order', async () => {
      const listed = await idsOf()
      const count = listed.length
      unsavedNotifications.length = 0

      await session.studio.moveLayer(count - 1, count - 2, count)
      expect(await idsOf()).toEqual([...listed.slice(0, -2), listed.at(-1), listed.at(-2)])
      expect(await session.studio.checkUnsavedChanges()).toBe(true)
      await until(() => unsavedNotifications.includes(true))
      await expect(session.studio.moveLayer(0, count, count)).rejects.toMatchObject({ code: 'INVALID_INDEX' })

      await session.studio.removeLayer(count - 2)
      expect(await idsOf()).toEqual([...listed.slice(0, -2), listed.at(-2)])
      expect((await session.studio.getKeymap()).availableLayers).toBe(model.keymap.availableLayers + 1)

      await session.studio.discardChanges()
      expect(await idsOf()).toEqual(listed)
      expect(await session.studio.checkUnsavedChanges()).toBe(false)
    })

    it('gives a removed layer\'s id to the next layer added, with the keys it held', async ({ skip }) => {
      const listed = await idsOf()
      const last = (await session.studio.getKeymap()).layers.at(-1)!
      // Its id is the lowest free one once it is removed, unless a reserved layer has a lower id.
      const free = [...Array(listed.length + model.keymap.availableLayers).keys()].filter((id) => !listed.includes(id))
      if (free.some((id) => id < last.id)) skip()
      try {
        await session.studio.removeLayer(listed.length - 1)
        const added = await session.studio.addLayer()
        expect(added.layer.id).toBe(last.id)
        expect(added.layer.bindings.map(({ behaviorId, param1, param2 }) => ({ behaviorId, param1, param2 }))).toEqual(
          last.bindings.map(({ behaviorId, param1, param2 }) => ({ behaviorId, param1, param2 })),
        )
        expect(await idsOf()).toEqual(listed)
      } finally {
        await session.studio.discardChanges()
      }
      expect(await idsOf()).toEqual(listed)
    })

    it.runIf(flashWrites)('keeps an added layer, a key on it and the order across a restart, and drops what was not saved', async ({ skip }) => {
      needReserved(skip)
      if (!restart) return skip()
      const listed = await idsOf()
      const { layer } = await session.studio.addLayer()
      const original = layer.bindings[0]
      // What the first layer's first key plays, which no fresh reserved layer has there.
      const { behaviorId, param1, param2 } = pickKey().original
      const replacement = { behaviorId, param1, param2 }
      try {
        await session.studio.setLayerBinding({ layerId: layer.id, keyPosition: 0, binding: replacement })
        await session.studio.moveLayer(listed.length, 1, listed.length + 1)
        await session.studio.saveChanges()
        // Left unsaved, so the restart is seen to happen: it must be gone afterwards.
        await session.studio.moveLayer(1, listed.length, listed.length + 1)
        await restartKeyboard()
        expect(await idsOf()).toEqual([listed[0], layer.id, ...listed.slice(1)])
        expect(await bindingAt(layer.id, 0)).toEqual(replacement)
        expect(await session.studio.checkUnsavedChanges()).toBe(false)
      } finally {
        // The layer goes back to reserved with what it held at first. Its name, had it been given
        // one, would stay: the firmware cannot clear a name once set.
        await session.studio.discardChanges()
        await session.studio.setLayerBinding({ layerId: layer.id, keyPosition: 0, binding: original })
        const at = (await idsOf()).indexOf(layer.id)
        if (at >= 0) await session.studio.removeLayer(at)
        await session.studio.saveChanges()
      }
      expect(await idsOf()).toEqual(listed)
    })

    it.runIf(flashWrites)('keeps a saved key edit across a discard', async () => {
      const { layerId, keyPosition, original, replacement } = pickKey()
      try {
        await session.studio.setLayerBinding({ layerId, keyPosition, binding: replacement })
        await session.studio.saveChanges()
        expect(await session.studio.checkUnsavedChanges()).toBe(false)
        await session.studio.discardChanges()
        expect(await bindingAt(layerId, keyPosition)).toEqual(replacement)
      } finally {
        await session.studio.setLayerBinding({ layerId, keyPosition, binding: original })
        await session.studio.saveChanges()
      }
      expect(await bindingAt(layerId, keyPosition)).toMatchObject({ behaviorId: original.behaviorId })
    })

    it('lists encoders with a binding pair for every layer of the keymap', async ({ skip }) => {
      need(skip, DAX_ENCODER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const encoders = await loadEncoders(encoderApi(session))
      expect(encoders.length).toBeGreaterThan(0)
      for (const encoder of encoders) {
        expect(encoder.layers).toHaveLength(layerCount())
        for (const { id } of model.keymap.layers) {
          expect(encoder.layers[id]).toMatchObject({ layer: id, cwBinding: expect.any(Object), ccwBinding: expect.any(Object) })
        }
      }
    })

    it('applies an encoder binding at once, reports it as unsaved, and reverts it on discard', async ({ skip }) => {
      need(skip, DAX_ENCODER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = encoderApi(session)
      const before = await loadEncoders(api)
      const turn = lastTurn(before)
      const original = before[0].layers[turn.layer].cwBinding!
      const changed = { ...original, param1: original.param1 + 1 }
      try {
        await writeEncoderBinding(api, turn, before.length, changed)
        const after = await loadEncoders(api)
        expect(after[0].layers[turn.layer].cwBinding).toEqual(changed)
        expect(after[0].layers[turn.layer].ccwBinding).toEqual(before[0].layers[turn.layer].ccwBinding)
        expect(after[0].states?.[turn.layer].cw).toMatchObject({ written: true, unsaved: true })
      } finally {
        await api.discard(DAX_ENCODER_IDENTIFIER)
      }
      expect(await loadEncoders(api)).toEqual(before)
    })

    it.runIf(flashWrites)('keeps a saved encoder binding across a restart, and drops what was not saved', async ({ skip }) => {
      need(skip, DAX_ENCODER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER, DAX_SYSTEM_IDENTIFIER)
      if (!restart) return skip()
      const before = await loadEncoders(encoderApi(session))
      const turn = lastTurn(before)
      const found = await encoderSlotListed(turn)
      const original = before[0].layers[turn.layer]
      const changed = { ...original.cwBinding!, param1: original.cwBinding!.param1 + 1 }
      try {
        await writeEncoderBinding(encoderApi(session), turn, before.length, changed)
        await encoderApi(session).save(DAX_ENCODER_IDENTIFIER)
        // Left unsaved, so the restart is seen to happen: it must be gone afterwards.
        await writeEncoderBinding(encoderApi(session), { ...turn, direction: 'ccw' }, before.length, { ...original.ccwBinding!, tapMs: original.ccwBinding!.tapMs + 1 })
        await restartKeyboard()
        const restarted = await loadEncoders(encoderApi(session))
        expect(restarted[0].layers[turn.layer]).toEqual({ ...original, cwBinding: changed })
        expect(restarted[0].states?.[turn.layer].cw).toMatchObject({ written: true, unsaved: false })
      } finally {
        await restoreEncoderSlot(found)
      }
      // A reboot waits up to 5 s for the port to go and 60 s for the keyboard to come back.
    }, 90_000)

    /** The modes as listed: Pointer and Scroll come with the firmware, and the rest are made at runtime. */
    const pointerModes = async () => (await listPointerModes(trackballApi(session))).modes

    it('applies a mode curve and a base curve at once, reports them as unsaved, and reverts them on discard', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = trackballApi(session)
      const before = await listPointerModes(api)
      expect(before.modes.length).toBeGreaterThan(0)
      // Every mode starts with both curves unchanged, Pointer and Scroll included; the base curves are flat.
      for (const mode of before.modes.filter((each) => !each.written)) expect(mode.curves).toEqual({ pointer: null, scroll: null })
      if (!before.base.written.pointer && !before.base.written.scroll) for (const curve of Object.values(before.base.curves)) expect(curve).toHaveLength(1)
      const [first] = before.modes
      try {
        await writeModeCurve(api, first.slot, 'pointer', precision)
        await writeBaseCurve(api, 'pointer', rising())
        const edited = await listPointerModes(api)
        expect(edited.modes[0]).toMatchObject({ curves: { pointer: precision, scroll: before.modes[0].curves.scroll }, written: true })
        // Changing the base curve leaves the mode's own as it was.
        expect(edited.base).toMatchObject({ curves: { pointer: rising(), scroll: before.base.curves.scroll }, written: { pointer: true, scroll: before.base.written.scroll } })
        expect(await pointerSetting(BASE_CURVE_KEYS.pointer)).toMatchObject({ unsaved: true })
        await writeModeCurve(api, first.slot, 'pointer', null)
        expect((await pointerModes())[0].curves.pointer).toBeNull()
        await resetBaseSpeed(api)
        const reset = (await listPointerModes(api)).base
        expect(reset.written).toEqual({ pointer: false, scroll: false })
        if (!before.base.written.pointer && !before.base.written.scroll) expect(reset).toEqual(before.base)
      } finally {
        await api.discard(DAX_POINTER_IDENTIFIER)
      }
      expect(await listPointerModes(api)).toEqual(before)
      expect(await pointerSetting(BASE_CURVE_KEYS.pointer)).toMatchObject({ unsaved: false })
    })

    it('refuses a curve the firmware cannot use', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = settingsApi()
      const { INVALID } = DaxSettingsErrorCode
      const point = (x: number, y: number) => ({ x, y })
      const refused: [string, Curve | Uint8Array][] = [
        ['x that does not rise', [point(50, 900), point(50, 1800)]],
        ['seven points', Array.from({ length: 7 }, (_, index) => point(index * 10, 1000))],
        ['a pointer speed under 100 CPI', [point(0, 99)]],
        ['a pointer speed over 4826 CPI', [point(0, 4827)]],
        ['a ball speed over 200 cm/s', [point(2001, 1000)]],
        ['part of a point', Uint8Array.of(0, 0, 0x78)],
      ]
      for (const [what, curve] of refused) {
        const bytes = curve instanceof Uint8Array ? curve : encodeCurve(curve)
        expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, BASE_CURVE_KEYS.pointer, 0, bytes)), what).toBe(INVALID)
        expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, CURVE_KEYS.pointer, 0, bytes)), what).toBe(INVALID)
      }
      expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, CURVE_KEYS.scroll, 0, encodeCurve([point(0, 4)])))).toBe(INVALID)
      expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, CURVE_KEYS.scroll, 0, encodeCurve([point(0, 2001)])))).toBe(INVALID)
      // The edges are taken: six points, the lowest and the highest speeds.
      try {
        const six = Array.from({ length: 6 }, (_, index) => point(index * 400, index === 5 ? 4826 : 100 + index))
        expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, CURVE_KEYS.pointer, 0, encodeCurve(six)))).toBe('accepted')
        expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, CURVE_KEYS.scroll, 0, encodeCurve([point(0, 5), point(2000, 2000)])))).toBe('accepted')
      } finally {
        await trackballApi(session).discard(DAX_POINTER_IDENTIFIER)
      }
      expect((await settingsApi().list(DAX_POINTER_IDENTIFIER)).filter((setting) => setting.unsaved)).toEqual([])
    })

    it('turns the speed reports on and off when asked, and turns them off on release', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = pointerApi(session)
      // Hardware reports only while the ball moves, and nobody rolls it here; the fake plays a roll.
      const reports: number[] = []
      const stop = api.onSpeedReport((report) => reports.push(report.speed))
      try {
        await api.setSpeedReports(true)
        await api.setSpeedReports(false)
      } finally {
        stop()
        await FEATURE_RELEASE[DAX_POINTER_IDENTIFIER](session)
      }
      for (const speed of reports) expect(speed).toBeLessThanOrEqual(2000)
    })

    it('keeps making, renaming and deleting a pointer mode in RAM, and takes each back on discard', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = trackballApi(session)
      const before = await listPointerModes(api)
      if (before.free.length === 0) return skip()
      const [slot] = before.free
      const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => (error instanceof DaxSettingsError ? error.code : error))
      try {
        await nameMode(api, slot, 'contract')
        const made = await listPointerModes(api)
        // A new mode starts off unless called, with both curves unchanged and no direction change.
        expect(made.modes.find((mode) => mode.slot === slot)).toMatchObject({ name: 'contract', builtIn: false, calledOnly: true, curves: { pointer: null, scroll: null }, rotationDegrees: 0 })
        expect(made.free).not.toContain(slot)
        // A name another mode shows, or one the firmware gives another mode, is refused.
        const other = before.free.find((each) => each !== slot)
        if (other !== undefined) expect(await refusal(nameMode(api, other, 'contract'))).toBe(DaxSettingsErrorCode.INVALID)
        const builtIn = before.modes.find((mode) => mode.builtIn)
        if (builtIn) {
          await nameMode(api, builtIn.slot, 'contract builtin')
          expect(await refusal(nameMode(api, slot, builtIn.name))).toBe(DaxSettingsErrorCode.INVALID)
        }
        await nameMode(api, slot, 'contract renamed')
        await writeModeCurve(api, slot, 'scroll', slowScroll)
        expect((await pointerModes()).find((mode) => mode.slot === slot)).toMatchObject({ name: 'contract renamed', curves: { pointer: null, scroll: slowScroll } })
        await resetMode(api, slot)
        const deleted = await listPointerModes(api)
        expect(deleted.free).toContain(slot)
        // Deleting forgets every value the mode held, so the next mode made in the slot starts afresh.
        expect((await settingsApi().list(DAX_POINTER_IDENTIFIER)).filter((setting) => setting.slot === slot && setting.written)).toEqual([])
        await api.discard(DAX_POINTER_IDENTIFIER)
        expect(await listPointerModes(api)).toEqual(before)
      } finally {
        await api.discard(DAX_POINTER_IDENTIFIER)
      }
    })

    it('applies the mouse layer at once and reverts it on discard', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = trackballApi(session)
      const { mouseLayer } = await listPointerModes(api)
      expect(mouseLayer.ranges.layer).toEqual({ min: 0, max: layerCount() - 1 })
      try {
        await writeMouseLayer(api, 'enabled', !mouseLayer.enabled)
        await writeMouseLayer(api, 'deactivationDelayMs', mouseLayer.deactivationDelayMs + 1)
        expect((await listPointerModes(api)).mouseLayer).toMatchObject({ enabled: !mouseLayer.enabled, deactivationDelayMs: mouseLayer.deactivationDelayMs + 1, written: true })
        // The mouse layer is no setting of a mode: the first mode stays as it was.
        expect((await pointerModes())[0].written).toBe((await listPointerModes(api)).modes[0].written)
        await resetMouseLayer(api)
        expect((await listPointerModes(api)).mouseLayer).toMatchObject({ enabled: false, written: false })
      } finally {
        await api.discard(DAX_POINTER_IDENTIFIER)
      }
      expect((await listPointerModes(api)).mouseLayer).toEqual(mouseLayer)
    })

    it.runIf(flashWrites)('brings the devicetree values back on a pointer reset, and the saved edit back on discard', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = trackballApi(session)
      const found = [await pointerSetting(CURVE_KEYS.pointer), await pointerSetting(BASE_CURVE_KEYS.pointer)]
      const devicetree = decodeCurve(found[1].defaultValue, 'pointer')
      expect(devicetree).not.toBeNull()
      try {
        await writeModeCurve(api, 0, 'pointer', precision)
        await writeBaseCurve(api, 'pointer', rising())
        await api.save(DAX_POINTER_IDENTIFIER)
        await resetMode(api, 0)
        await resetBaseSpeed(api)
        const reset = await listPointerModes(api)
        expect(reset.modes[0]).toMatchObject({ curves: { pointer: null }, written: false })
        expect(reset.base).toMatchObject({ curves: { pointer: devicetree }, written: { pointer: false } })
        expect(await pointerSetting(BASE_CURVE_KEYS.pointer)).toMatchObject({ unsaved: true })
        await api.discard(DAX_POINTER_IDENTIFIER)
        const back = await listPointerModes(api)
        expect(back.modes[0]).toMatchObject({ curves: { pointer: precision }, written: true })
        expect(back.base).toMatchObject({ curves: { pointer: rising() }, written: { pointer: true } })
        expect(await pointerSetting(BASE_CURVE_KEYS.pointer)).toMatchObject({ unsaved: false })
      } finally {
        await restorePointerSettings(...found)
      }
    })

    it.runIf(flashWrites)('keeps a saved pointer setting and a made mode across a restart, and drops what was not saved', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER, DAX_SYSTEM_IDENTIFIER)
      if (!restart) return skip()
      const found = [await pointerSetting(CURVE_KEYS.pointer), await pointerSetting(BASE_CURVE_KEYS.pointer), await pointerSetting(BASE_CURVE_KEYS.scroll)]
      const before = await listPointerModes(trackballApi(session))
      const [first] = before.modes
      const made = before.free[0]
      try {
        await writeModeCurve(trackballApi(session), 0, 'pointer', precision)
        await writeBaseCurve(trackballApi(session), 'pointer', rising())
        await writeBaseCurve(trackballApi(session), 'scroll', slowScroll)
        if (made !== undefined) {
          await nameMode(trackballApi(session), made, 'contract')
          await writeModeCurve(trackballApi(session), made, 'scroll', slowScroll)
        }
        await trackballApi(session).save(DAX_POINTER_IDENTIFIER)
        // Left unsaved, so the restart is seen to happen: it must be gone afterwards.
        await writeMode(trackballApi(session), 0, 'xInvert', !first.xInvert)
        await writeBaseCurve(trackballApi(session), 'pointer', rising(1000))
        await restartKeyboard()
        const after = await listPointerModes(trackballApi(session))
        expect(after.modes[0]).toMatchObject({ curves: { pointer: precision }, xInvert: first.xInvert })
        expect(after.base).toEqual({ curves: { pointer: rising(), scroll: slowScroll }, written: { pointer: true, scroll: true } })
        if (made !== undefined) expect(after.modes.find((mode) => mode.slot === made)).toMatchObject({ name: 'contract', curves: { pointer: null, scroll: slowScroll }, calledOnly: true })
        expect(await pointerSetting(BASE_CURVE_KEYS.pointer)).toMatchObject({ written: true, unsaved: false })
      } finally {
        if (made !== undefined) {
          const api = trackballApi(session)
          await api.discard(DAX_POINTER_IDENTIFIER).catch(() => undefined)
          await resetMode(api, made).catch(() => undefined)
          await api.save(DAX_POINTER_IDENTIFIER).catch(() => undefined)
        }
        await restorePointerSettings(...found)
      }
      // A reboot waits up to 5 s for the port to go and 60 s for the keyboard to come back.
    }, 90_000)

    it.runIf(flashWrites)('keeps a saved gesture across a restart, and drops what was not saved', async ({ skip }) => {
      need(skip, DAX_GESTURE_IDENTIFIER, DAX_SETTINGS_IDENTIFIER, DAX_SYSTEM_IDENTIFIER)
      const config = await gestureApi(session).load()
      const slot = await blankGestureSlot()
      const first = config.slots.find((gesture) => gesture !== null)
      if (!restart || slot === undefined || !first) return skip()
      const gesture: Gesture = { ...first, pattern: ['up', 'down', 'up'] }
      try {
        await gestureApi(session).setSlot(slot, gesture)
        await gestureApi(session).save()
        // Left unsaved, so the restart is seen to happen: it must be gone afterwards.
        await gestureApi(session).setTuning('strokeSize', config.tuning.strokeSize + 10)
        await restartKeyboard()
        const restarted = await gestureApi(session).load()
        expect(restarted.slots[slot]).toEqual(gesture)
        expect(restarted.tuning.strokeSize).toBe(config.tuning.strokeSize)
        const stored = (await settingsApi().list(DAX_GESTURE_IDENTIFIER)).find((setting) => setting.key === 'gesture' && setting.slot === slot)
        expect(stored).toMatchObject({ written: true, unsaved: false })
      } finally {
        // A discard first: if the restart never happened, the tuning edit must not be saved with the reset.
        await gestureApi(session).discard().catch(() => undefined)
        if (slot !== undefined) await settingsApi().reset(DAX_GESTURE_IDENTIFIER, 'gesture', slot).catch(() => undefined)
        await gestureApi(session).save().catch(() => undefined)
      }
      // A reboot waits up to 5 s for the port to go and 60 s for the keyboard to come back.
    }, 90_000)

    it('refuses what a setting cannot hold, and lists every setting past one page', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_GESTURE_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = settingsApi()
      const config = await gestureApi(session).load()
      const first = config.slots.find((gesture) => gesture !== null)
      expect(first).toBeDefined()
      const { INVALID, NOT_FOUND, READ_ONLY } = DaxSettingsErrorCode
      expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, 'rotation', 0, encodeInt32(361)))).toBe(INVALID)
      expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, 'rotation', 0, encodeBool(true)))).toBe(INVALID)
      expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, BASE_CURVE_KEYS.pointer, 1, encodeCurve(precision)))).toBe(NOT_FOUND)
      // The settings a ratio and the sensor's resolution were are gone.
      expect(await refusal(api.write(DAX_POINTER_IDENTIFIER, 'scale_mul', 0, encodeInt32(1)))).toBe(NOT_FOUND)
      expect(await refusal(api.list('dax_trackball'))).toBe(NOT_FOUND)
      expect(await refusal(api.write(DAX_GESTURE_IDENTIFIER, 'eager', 0, Uint8Array.of(2)))).toBe(INVALID)
      expect(await refusal(api.write(DAX_GESTURE_IDENTIFIER, 'profile_name', 0, new TextEncoder().encode('renamed')))).toBe(READ_ONLY)
      expect(await refusal(api.reset(DAX_GESTURE_IDENTIFIER, 'profile_name', 0))).toBe(READ_ONLY)
      const outside = encodeGesture({ ...first!, profile: config.profiles.length })
      expect(await refusal(api.write(DAX_GESTURE_IDENTIFIER, 'gesture', 0, outside))).toBe(INVALID)
      const repeated = encodeGesture({ ...first!, pattern: ['up', 'up'] })
      expect(await refusal(api.write(DAX_GESTURE_IDENTIFIER, 'gesture', 0, repeated))).toBe(INVALID)
      const unknownBehavior = encodeGesture({ ...first!, binding: { ...first!.binding, behaviorId: 0xfffe } })
      expect(await refusal(api.write(DAX_GESTURE_IDENTIFIER, 'gesture', 0, unknownBehavior))).toBe(INVALID)
      expect(await refusal(api.write(DAX_GESTURE_IDENTIFIER, 'no_such_key', 0, encodeBool(true)))).toBe(NOT_FOUND)
      expect(await refusal(api.write(DAX_GESTURE_IDENTIFIER, 'eager', 1, encodeBool(true)))).toBe(NOT_FOUND)
      expect(await refusal(api.list('no_such_owner'))).toBe(NOT_FOUND)
      // The combos are dax settings too, but untyped ones: only the combo subsystem reaches them.
      if (session.subsystemIdentifiers.includes(RUNTIME_COMBO_IDENTIFIER)) {
        expect(await refusal(api.list(RUNTIME_COMBO_IDENTIFIER))).toBe(NOT_FOUND)
      }

      const listed = await api.list(DAX_GESTURE_IDENTIFIER)
      expect(listed.length).toBeGreaterThan(16)
      expect(new Set(listed.map((setting) => `${setting.key}/${setting.slot}`)).size).toBe(listed.length)
      // Nothing above was taken.
      expect(listed.filter((setting) => setting.unsaved)).toEqual([])
    })

    it('lists the encoder settings in the shape the fake declares', async ({ skip }) => {
      need(skip, DAX_ENCODER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      // A fake whose keys or kinds drift from the firmware would pass the scenarios above while the app breaks.
      const shape = (settings: { key: string; kind: number; slots: number; readOnly: boolean; min: number; max: number }[]) =>
        settings.toSorted((a, b) => a.key.localeCompare(b.key))
      const listed = await settingsApi().list(DAX_ENCODER_IDENTIFIER)
      const listedShape = shape(
        [...new Set(listed.map((setting) => setting.key))].map((key) => {
          const slots = listed.filter((setting) => setting.key === key)
          const { kind, readOnly, min, max } = slots[0]
          return { key, kind, slots: slots.length, readOnly, min, max }
        }),
      )
      // The counts come from the keyboard, so daxs (one encoder) and dax6 (two) are both checked.
      const sensors = listed.filter((setting) => setting.key === ENCODER_SENSOR_NAME_KEY).map((setting) => new TextDecoder().decode(setting.value))
      expect(sensors.length).toBeGreaterThan(0)
      const declared = encoderSettings({ sensors, layerCount: layerCount() }).settings
      expect(listedShape).toEqual(shape(declared.map(({ key, kind, slots, readOnly, min, max }) => ({ key, kind, slots, readOnly: readOnly ?? false, min: min ?? 0, max: max ?? 0 }))))
    })

    it('declares the settings, macros and combos its snapshot records', async () => {
      // The fake keyboard plays a snapshot. A firmware that moved on from it would pass every scenario
      // above against the fake while the demo and the tests show a keyboard that no longer exists.
      const features = await readFeatures(session)
      const own = SNAPSHOTS.find((snapshot) => snapshot.identity.name === session.identity.name)
      if (own) {
        const refresh = `${session.identity.name} no longer declares what its snapshot records: run pnpm snapshot fixtures/${session.identity.name}.snapshot.json`
        expect(firmwareDeclarations(features), refresh).toEqual(firmwareDeclarations(fromSnapshot(own)))
        return
      }
      // Another keyboard's devicetree fills other slots with other defaults; the dax modules give it the same keys and ranges.
      for (const snapshot of SNAPSHOTS) {
        const seed = fromSnapshot(snapshot)
        const recorded = (seed.settings ?? []).filter(({ owner }) => session.subsystemIdentifiers.includes(owner))
        expect(moduleForm(features.settings ?? [], layerCount()), `the dax settings ${snapshot.identity.name} records`).toEqual(
          moduleForm(recorded, seed.keymap.layers.length + seed.keymap.availableLayers),
        )
      }
    })

    it('names every binding it holds by a behavior name no other behavior has, so a settings file can be made', async () => {
      const made = settingsFileOf(await readHeldSettings(session), { name: session.identity.name, behaviors: model.behaviors })
      expect('problems' in made ? made.problems : []).toEqual([])
      if (!('file' in made)) return
      expect(made.file.layers.map((layer) => layer.id)).toEqual(model.keymap.layers.map((layer) => layer.id))
      // Every owner the keyboard carries is in the file: a missing one would be left as it is by an import.
      const owners = (made.file.settings ?? []).map(({ owner }) => owner)
      for (const owner of [DAX_POINTER_IDENTIFIER, DAX_ENCODER_IDENTIFIER, DAX_GESTURE_IDENTIFIER]) {
        expect(owners.includes(owner), owner).toBe(session.subsystemIndex(owner) !== null && session.subsystem(DAX_SETTINGS_IDENTIFIER) !== null)
      }
    })

    it('refuses a settings file made before the speed curves, naming the settings this keyboard lacks', async ({ skip }) => {
      need(skip, DAX_POINTER_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const made = settingsFileOf(await readHeldSettings(session), { name: session.identity.name, behaviors: model.behaviors })
      if (!('file' in made)) throw new Error(made.problems.join(' '))
      // Such a file has the sensor's resolution and each mode's ratio where this one has curves.
      const curveKeys: string[] = [...Object.values(CURVE_KEYS), ...Object.values(BASE_CURVE_KEYS)]
      const old: SettingsFile = {
        ...made.file,
        settings: [
          { owner: 'dax_trackball', settings: [{ key: 'cpi', slot: 0, written: false, value: 1400 }] },
          ...(made.file.settings ?? []).map((group) => {
            if (group.owner !== DAX_POINTER_IDENTIFIER) return group
            const slots = group.settings.filter((setting) => setting.key === 'name').map((setting) => setting.slot)
            const ratios = slots.flatMap((slot) => ['scale_mul', 'scale_div'].map((key) => ({ key, slot, written: false, value: 1 })))
            return { ...group, settings: [...group.settings.filter((setting) => !curveKeys.includes(setting.key)), ...ratios] }
          }),
        ],
      }
      const planned = planImport(old, { name: session.identity.name, behaviors: model.behaviors, held: await readHeldSettings(session) })
      const problems = 'problems' in planned ? planned.problems : []
      expect(problems).toContain('The file has settings of dax_trackball, which this keyboard does not have.')
      expect(problems).toContain('The file has the setting dax_pointer scale_mul[0], which this keyboard does not have or cannot change.')
      expect(problems).toContain('This keyboard has the setting dax_pointer base_pointer_curve[0], which the file does not have.')
      expect(problems).toContain('This keyboard has the setting dax_pointer pointer_curve[0], which the file does not have.')
    })

    it('takes back a settings file made from it after edits to its layers, keys, settings, macros and combos, in RAM until a discard', async () => {
      const fileOf = async () => {
        const made = settingsFileOf(await readHeldSettings(session), { name: session.identity.name, behaviors: model.behaviors })
        if (!('file' in made)) throw new Error(made.problems.join(' '))
        return { ...made.file, exportedAt: '' } satisfies SettingsFile
      }
      const file = await fileOf()
      try {
        const { layerId, keyPosition, replacement } = pickKey()
        await session.studio.setLayerBinding({ layerId, keyPosition, binding: replacement })
        const count = (await idsOf()).length
        if (count >= 3) await session.studio.moveLayer(count - 1, 1, count)
        await session.studio.removeLayer(count >= 3 ? 1 : count - 1)
        const settings = session.subsystem(DAX_SETTINGS_IDENTIFIER) ? settingsApi() : null
        if (settings && session.subsystemIndex(DAX_POINTER_IDENTIFIER) !== null) {
          await writeBaseCurve(settings, 'pointer', rising())
          await writeModeCurve(settings, 0, 'scroll', slowScroll)
        }
        if (session.subsystem(DAX_MACRO_IDENTIFIER)) await macroApi(session).createMacro('import contract')
        if (session.subsystem(RUNTIME_COMBO_IDENTIFIER)) {
          const { settings: globals } = await comboApi(session).listSlots()
          await comboApi(session).setTimeoutMs(globals.timeoutMs === 1 ? 2 : 1)
        }
        expect(await fileOf()).not.toEqual(file)

        const planned = planImport(file, { name: session.identity.name, behaviors: model.behaviors, held: await readHeldSettings(session) })
        expect('problems' in planned ? planned.problems : []).toEqual([])
        if (!('plan' in planned)) return
        const result = await applyImport(session, planned.plan, await readHeldSettings(session))
        expect(result.keptNames).toEqual([])
        expect(await fileOf()).toEqual(file)
      } finally {
        await session.studio.discardChanges()
        expect(await discardFeatures()).toEqual([])
      }
      expect(await fileOf()).toEqual(file)
    })

    it('applies gesture edits at once and puts the defaults back on discard', async ({ skip }) => {
      need(skip, DAX_GESTURE_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = gestureApi(session)
      const config = await api.load()
      expect(config.profiles.length).toBeGreaterThan(0)
      const first = config.slots.find((gesture) => gesture !== null)
      const free = config.slots.findIndex((gesture) => gesture === null)
      expect(first).toBeDefined()
      expect(free).toBeGreaterThanOrEqual(0)
      const pattern: GestureDirection[] = ['up', 'down', 'up']
      try {
        await api.setTuning('strokeSize', config.tuning.strokeSize + 10)
        await api.setSlot(free, { ...first!, pattern })
        const edited = await api.load()
        expect(edited.tuning.strokeSize).toBe(config.tuning.strokeSize + 10)
        expect(edited.slots[free]).toMatchObject({ pattern })
      } finally {
        await api.discard()
      }
      // Read straight after the discard: the keyboard lists the defaults at once.
      expect(await api.load()).toEqual(config)
    })

    it('ends a cancelled gesture capture with an empty pattern', async ({ skip }) => {
      need(skip, DAX_GESTURE_IDENTIFIER, DAX_SETTINGS_IDENTIFIER)
      const api = gestureApi(session)
      // Hardware reports only the cancel while nobody draws; the fake plays a drawn pattern first.
      const finished: GestureDirection[][] = []
      const stop = api.onEvent((event) => {
        if (event.kind === 'captureDone') finished.push(event.pattern)
      })
      try {
        await api.setEvents(true)
        await api.beginCapture()
        await api.cancelCapture()
        await until(() => finished.at(-1)?.length === 0)
      } finally {
        stop()
        await FEATURE_RELEASE[DAX_GESTURE_IDENTIFIER](session)
      }
      expect(finished.at(-1)).toEqual([])
    })

    it('applies the combo timeout at once and reverts it on discard', async ({ skip }) => {
      need(skip, RUNTIME_COMBO_IDENTIFIER)
      const api = comboApi(session)
      const settings = await api.getGlobalSettings()
      expect(settings.maxCombo).toBeGreaterThan(0)
      try {
        await api.setTimeoutMs(settings.timeoutMs + 5)
        expect((await api.getGlobalSettings()).timeoutMs).toBe(settings.timeoutMs + 5)
      } finally {
        await api.discard()
      }
      expect((await api.getGlobalSettings()).timeoutMs).toBe(settings.timeoutMs)
    })

    it('applies a combo edit and a combo name at once and reverts both on discard', async ({ skip }) => {
      need(skip, RUNTIME_COMBO_IDENTIFIER)
      const api = comboApi(session)
      const { slots } = await api.listSlots()
      const original = slots.find((combo) => !isEmptyCombo(combo))
      // A keyboard with no combo at all has nothing to edit without writing one for good.
      if (!original) return skip()
      try {
        await api.setCombo(original.index, { ...comboConfigOf(original), enabled: !original.enabled })
        await api.setComboName(original.index, 'contract')
        expect(await comboAt(session, original.index)).toMatchObject({ enabled: !original.enabled, name: 'contract' })
        await api.discard()
        expect(await comboAt(session, original.index)).toMatchObject({ enabled: original.enabled, name: original.name })
      } finally {
        // Only after the discard was judged: if it did not undo the edit, the keyboard is not left renamed.
        await api.setCombo(original.index, comboConfigOf(original)).catch(() => undefined)
        await api.setComboName(original.index, original.name).catch(() => undefined)
        await api.discard()
      }
    })

    it.runIf(flashWrites)('writes only the changed record on save, and keeps a reset in RAM until the next one', async ({ skip }) => {
      need(skip, RUNTIME_COMBO_IDENTIFIER)
      const keyPress = model.behaviors.find((behavior) => behavior.displayName === 'Key Press')
      const api = comboApi(session)
      const slot = (await api.listSlots()).slots.findIndex((combo) => combo === null)
      if (!keyPress || slot < 0) return skip()
      const config = contractCombo(keyPress.id)
      try {
        await api.setCombo(slot, config)
        const started = performance.now()
        expect(await api.save()).toBe(1)
        // Rewriting every combo took over three seconds for eight of them; one changed record must not.
        expect(performance.now() - started).toBeLessThan(1000)
        await api.resetCombo(slot)
        expect(await comboAt(session, slot)).toBeNull()
        await api.discard()
        expect(await comboAt(session, slot)).toMatchObject({ keyPositions: config.keyPositions, behavior: config.binding })
      } finally {
        await api.resetCombo(slot).catch(() => undefined)
        await api.save().catch(() => undefined)
      }
    })

    it.runIf(flashWrites)('brings a default back on reset, and the saved override back on discard', async ({ skip }) => {
      need(skip, RUNTIME_COMBO_IDENTIFIER)
      const api = comboApi(session)
      const original = (await api.listSlots()).slots.find((combo) => combo?.source === ComboSource.DEFAULT)
      if (!original) return skip()
      // An override with the default's own contents: typing stays the same even if the scenario stops
      // before its clean-up, and the source alone tells the two apart.
      const override = comboConfigOf(original)
      try {
        await api.setCombo(original.index, override)
        await api.save()
        await api.resetCombo(original.index)
        expect(await comboAt(session, original.index)).toMatchObject({ source: ComboSource.DEFAULT })
        await api.discard()
        expect(await comboAt(session, original.index)).toMatchObject({ source: ComboSource.OVERRIDDEN, keyPositions: override.keyPositions })
      } finally {
        await api.resetCombo(original.index).catch(() => undefined)
        await api.save().catch(() => undefined)
      }
    })

    it.runIf(flashWrites)('keeps a saved combo and its binding across a restart, and drops what was not saved', async ({ skip }) => {
      need(skip, RUNTIME_COMBO_IDENTIFIER, DAX_SYSTEM_IDENTIFIER)
      const keyPress = model.behaviors.find((behavior) => behavior.displayName === 'Key Press')
      const slot = (await comboApi(session).listSlots()).slots.findIndex((combo) => combo === null)
      if (!restart || !keyPress || slot < 0) return skip()
      const config = contractCombo(keyPress.id)
      try {
        const api = comboApi(session)
        await api.setCombo(slot, config)
        await api.setComboName(slot, 'contract')
        await api.save()
        // Left unsaved, so the restart is seen to happen: it must be gone afterwards.
        await api.setComboName(slot, 'not saved')
        await restartKeyboard()
        expect(await comboAt(session, slot)).toMatchObject({
          keyPositions: config.keyPositions,
          name: 'contract',
          behavior: config.binding,
        })
        // The id names a behavior the restarted keyboard has, so the combo can fire.
        expect(await session.studio.listBehaviors()).toContain(config.binding.behaviorId)
      } finally {
        const api = comboApi(session)
        await api.resetCombo(slot).catch(() => undefined)
        await api.save().catch(() => undefined)
      }
      // A reboot waits up to 5 s for the port to go and 60 s for the keyboard to come back.
    }, 90_000)

    it('applies the macro tap time at once and reverts it on discard', async ({ skip }) => {
      need(skip, DAX_MACRO_IDENTIFIER)
      const api = macroApi(session)
      const settings = await api.getGlobalSettings()
      expect(settings.maxEntries).toBeGreaterThan(0)
      try {
        await api.setTapMs(settings.tapMs + 1)
        expect((await api.getGlobalSettings()).tapMs).toBe(settings.tapMs + 1)
      } finally {
        await api.discard()
      }
      expect((await api.getGlobalSettings()).tapMs).toBe(settings.tapMs)
    })

    it('reads every listed macro, applies a step added to one at once, and takes it back on discard', async ({ skip }) => {
      need(skip, DAX_MACRO_IDENTIFIER)
      const api = macroApi(session)
      const { macros } = await api.listMacros()
      for (const summary of macros) {
        expect(await api.getMacro(summary.slot)).toMatchObject({ slot: summary.slot, name: summary.name, encodedSize: summary.encodedSize })
      }
      // Nothing was edited in this visit, devicetree defaults included.
      expect(macros.filter((summary) => summary.unsaved)).toEqual([])
      const [macro] = macros
      if (!macro) return skip()
      const before = await api.getMacro(macro.slot)
      const summaryOf = async () => (await api.listMacros()).macros.find((summary) => summary.slot === macro.slot)
      try {
        await api.appendStep(macro.slot, { step: { case: 'delay', value: { delayMs: 100 } } })
        const edited = await api.getMacro(macro.slot)
        expect(edited.steps).toHaveLength(before.steps.length + 1)
        // An opcode and a one-byte varint.
        expect(edited.encodedSize).toBe(before.encodedSize + 2)
        expect(await summaryOf()).toMatchObject({ unsaved: true })
        // An opcode, a one-byte count and a byte per key: the Type text field counts on it to refuse a
        // text too long for the macro before the keyboard does.
        await api.appendStep(macro.slot, { step: { case: 'keyTapSequence', value: { packedKeys: Uint8Array.of(0x04, 0x05, 0x06) } } })
        expect((await api.getMacro(macro.slot)).encodedSize).toBe(edited.encodedSize + 2 + 3)
        // It also counts on a macro of exactly the listed size being taken, and no more.
        const { maxMacroBytes } = await api.listMacros()
        let left = maxMacroBytes - edited.encodedSize - 2 - 3
        if (left !== 1) {
          while (left > 0) {
            // A step takes 2 to 66 bytes; never leave the one byte no step fits.
            const most = Math.min(2 + MACRO_LIMITS.packedKeys, left)
            const size = left - most === 1 ? most - 1 : most
            await api.appendStep(macro.slot, { step: { case: 'keyTapSequence', value: { packedKeys: new Uint8Array(size - 2).fill(0x04) } } })
            left -= size
          }
          expect((await api.getMacro(macro.slot)).encodedSize).toBe(maxMacroBytes)
          const over = api.appendStep(macro.slot, { step: { case: 'keyTapSequence', value: { packedKeys: new Uint8Array() } } })
          expect(await over.then(() => null, macroErrorCode)).toBe(MacroErrorCode.TOO_LONG)
        }

        await api.discard()
        expect(await api.getMacro(macro.slot)).toEqual(before)
        expect(await summaryOf()).toMatchObject({ unsaved: false })
      } finally {
        await api.discard()
      }
    })

    it('keeps creating, renaming and deleting a macro in RAM, and takes each back on discard', async ({ skip }) => {
      need(skip, DAX_MACRO_IDENTIFIER)
      const api = macroApi(session)
      const before = (await api.listMacros()).macros
      const names = () => api.listMacros().then(({ macros }) => macros.map(({ slot, name }) => [slot, name]))
      const shown = before.map(({ slot, name }) => [slot, name])
      try {
        const slot = await api.createMacro('contract')
        expect(await names()).toContainEqual([slot, 'contract'])
        expect(await api.createMacro('contract').then(() => null, macroErrorCode)).toBe(MacroErrorCode.EXISTS)
        await api.discard()
        expect(await names()).toEqual(shown)
        const [first] = before
        if (first) {
          await api.renameMacro(first.slot, 'contract renamed')
          expect(await names()).toContainEqual([first.slot, 'contract renamed'])
          await api.discard()
        }
        // Every slot taken, in RAM only: the next one has no room.
        const { slotCount } = await api.listMacros()
        for (let made = before.length; made < slotCount; made++) await api.createMacro(`contract ${made}`)
        expect(await api.createMacro('contract more').then(() => null, macroErrorCode)).toBe(MacroErrorCode.NO_ROOM)
        await api.discard()
        expect(await names()).toEqual(shown)
        const created = await api.createMacro('contract')
        await api.deleteMacro(created)
        expect((await names()).map(([each]) => each)).not.toContain(created)
        // A macro that comes with the firmware is never deleted.
        const builtIn = before.find((summary) => summary.source === MacroSource.DEFAULT)
        if (builtIn) expect(await api.deleteMacro(builtIn.slot).then(() => null, macroErrorCode)).toBe(MacroErrorCode.INVALID)
        await api.discard()
        expect(await names()).toEqual(shown)
      } finally {
        await api.discard()
      }
    })

    it('refuses to reset a macro to its default while another macro has the default name', async ({ skip }) => {
      need(skip, DAX_MACRO_IDENTIFIER)
      const api = macroApi(session)
      const builtIn = (await api.listMacros()).macros.find((summary) => summary.source === MacroSource.DEFAULT)
      if (!builtIn) return skip()
      const names = () => api.listMacros().then(({ macros }) => macros.map(({ slot, name }) => [slot, name]))
      try {
        await api.renameMacro(builtIn.slot, 'contract renamed')
        const twin = await api.createMacro(builtIn.name)
        expect(await api.resetMacro(builtIn.slot).then(() => null, macroErrorCode)).toBe(MacroErrorCode.EXISTS)
        // The refused reset left both macros as they were.
        expect(await names()).toEqual(expect.arrayContaining([[builtIn.slot, 'contract renamed'], [twin, builtIn.name]]))
        await api.renameMacro(twin, 'contract twin')
        await api.resetMacro(builtIn.slot)
        expect(await names()).toContainEqual([builtIn.slot, builtIn.name])
      } finally {
        await api.discard()
      }
    })

    it.runIf(flashWrites)('keeps a saved macro and its steps across a restart, and drops what was not saved', async ({ skip }) => {
      need(skip, DAX_MACRO_IDENTIFIER, DAX_SYSTEM_IDENTIFIER)
      if (!restart) return skip()
      let slot: number | undefined
      try {
        const api = macroApi(session)
        slot = await api.createMacro('contract')
        await api.appendStep(slot, { step: { case: 'delay', value: { delayMs: 5 } } })
        await api.save()
        // Left unsaved, so the restart is seen to happen: it must be gone afterwards.
        await api.renameMacro(slot, 'not saved')
        await restartKeyboard()
        const restarted = await macroApi(session).getMacro(slot)
        expect(restarted).toMatchObject({ name: 'contract', steps: [{ step: { case: 'delay', value: { delayMs: 5 } } }] })
        expect((await macroApi(session).listMacros()).macros.find((summary) => summary.slot === slot)).toMatchObject({ unsaved: false })
      } finally {
        const api = macroApi(session)
        await api.discard().catch(() => undefined)
        if (slot !== undefined) await api.resetMacro(slot).catch(() => undefined)
        await api.save().catch(() => undefined)
      }
      // A reboot waits up to 5 s for the port to go and 60 s for the keyboard to come back.
    }, 90_000)
  })
}
