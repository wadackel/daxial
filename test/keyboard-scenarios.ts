import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { comboApi, FEATURE_CHANGES, FEATURE_RELEASE, gestureApi, macroApi, sensorSettings, trackballApi } from '../src/app/features'
import { type KeyboardModel, loadKeyboard } from '../src/device/model'
import { DeviceSession } from '../src/device/session'
import { StudioRequestError } from '../src/rpc/studio'
import type { Transport } from '../src/rpc/transport'
import { CUSTOM_SETTINGS_IDENTIFIER } from '../src/subsystems/custom-settings'
import { DAX_GESTURE_IDENTIFIER, type GestureConfig, type GestureDirection } from '../src/subsystems/dax-gesture'
import { DAX_TRACKBALL_CPI_KEY, DAX_TRACKBALL_IDENTIFIER } from '../src/subsystems/dax-trackball'
import { RIP_IDENTIFIER } from '../src/subsystems/rip'
import { RSR_IDENTIFIER } from '../src/subsystems/rsr'
import { DAX_SYSTEM_IDENTIFIER } from '../src/subsystems/dax-system'
import { type ComboConfig, ComboSource, comboConfigOf, isEmptyCombo, RUNTIME_COMBO_IDENTIFIER, SlowReleaseOverride } from '../src/subsystems/runtime-combo'
import { RUNTIME_MACRO_IDENTIFIER } from '../src/subsystems/runtime-macro'

export interface ScenarioOptions {
  open(): Promise<Transport>
  /** Saving the keymap and setting an encoder binding write to flash; real hardware opts in. */
  flashWrites: boolean
  /**
   * Identifiers of the custom subsystems the keyboard is known to carry. A missing subsystem named
   * here fails its scenarios; any other missing one skips them, and a skip is easy to overlook.
   */
  requiredSubsystems: readonly string[]
  /**
   * Restarts the keyboard, whose port the scenario has already closed, and opens it again. Hardware
   * reboots over dax_system; the fake drops what was not saved. Without it, the scenarios that need
   * a restart are skipped.
   */
  restart?(keyboardName: string): Promise<Transport>
}

/** Every custom subsystem the scenarios cover. */
export const FEATURE_SUBSYSTEMS = [
  RSR_IDENTIFIER,
  RIP_IDENTIFIER,
  CUSTOM_SETTINGS_IDENTIFIER,
  DAX_TRACKBALL_IDENTIFIER,
  DAX_GESTURE_IDENTIFIER,
  RUNTIME_COMBO_IDENTIFIER,
  RUNTIME_MACRO_IDENTIFIER,
  DAX_SYSTEM_IDENTIFIER,
] as const

const until = async (condition: () => boolean, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
}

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

    /**
     * The firmware writes its default gestures back from a work item after a discard, so a read
     * straight after one can find slots empty. This reads until `settled` holds, or gives up and
     * returns what it last read for the caller's assertion to judge.
     */
    const loadGestures = async (settled: (config: GestureConfig) => boolean): Promise<GestureConfig> => {
      const api = gestureApi(session)
      const deadline = Date.now() + 2000
      for (;;) {
        const config = await api.load()
        if (settled(config) || Date.now() >= deadline) return config
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    const hasGestures = (config: GestureConfig) => config.slots.some((gesture) => gesture !== null)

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
      // The name the app shows for an unnamed layer anyway, so hardware is left looking the same.
      const name = `Layer ${index}`
      const nameOf = async () => (await session.studio.getKeymap()).layers.find((layer) => layer.id === id)!.name

      await session.studio.setLayerName(id, name, max)
      expect(await nameOf()).toBe(name)
      expect(await session.studio.checkUnsavedChanges()).toBe(false)
      await session.studio.discardChanges()
      expect(await nameOf()).toBe(name)

      for (const invalid of ['', 'x'.repeat(max), 'x'.repeat(max + 1)]) {
        await expect(session.studio.setLayerName(id, invalid, max)).rejects.toMatchObject({ code: 'INVALID_NAME' })
      }
      await expect(session.studio.setLayerName(9999, 'x', max)).rejects.toMatchObject({ code: 'INVALID_ID' })
      expect(await nameOf()).toBe(name)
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

    it('lists encoders with a binding pair for every layer', async ({ skip }) => {
      need(skip, RSR_IDENTIFIER)
      const rsr = session.rsr!
      const layerIds = model.keymap.layers.map((layer) => layer.id).sort()
      const sensors = await rsr.getSensors()
      expect(sensors.length).toBeGreaterThan(0)
      for (const sensor of sensors) {
        const bindings = await rsr.getAllLayerBindings(sensor.index)
        expect(bindings.map((binding) => binding.layer).sort()).toEqual(layerIds)
        for (const binding of bindings) {
          expect(binding.cwBinding).toBeDefined()
          expect(binding.ccwBinding).toBeDefined()
        }
      }
    })

    it.runIf(flashWrites)('stores an encoder binding per layer and direction', async ({ skip }) => {
      need(skip, RSR_IDENTIFIER)
      const rsr = session.rsr!
      const [sensor] = await rsr.getSensors()
      const read = async () => (await rsr.getAllLayerBindings(sensor.index)).at(-1)!
      const before = await read()
      const original = before.cwBinding!
      const changed = { behaviorId: original.behaviorId, param1: original.param1 + 1, param2: original.param2, tapMs: original.tapMs }
      try {
        await rsr.setBinding({ sensorIndex: sensor.index, layer: before.layer, direction: 'cw', binding: changed })
        const after = await read()
        expect(after.cwBinding).toMatchObject(changed)
        expect(after.ccwBinding).toEqual(before.ccwBinding)
      } finally {
        await rsr.setBinding({ sensorIndex: sensor.index, layer: before.layer, direction: 'cw', binding: original })
      }
      expect(await read()).toEqual(before)
    })

    it('applies a trackball setting at once and reverts it on discard', async ({ skip }) => {
      need(skip, RIP_IDENTIFIER)
      const api = trackballApi(session)
      const processors = await api.listProcessors()
      expect(processors.length).toBeGreaterThan(0)
      const [first] = processors
      try {
        await api.set(first.id, 'scaleMultiplier', first.scaleMultiplier + 1)
        expect(await api.getProcessor(first.id)).toMatchObject({ scaleMultiplier: first.scaleMultiplier + 1 })
      } finally {
        await api.discardAll()
      }
      expect(await api.getProcessor(first.id)).toMatchObject({ scaleMultiplier: first.scaleMultiplier })
    })

    it('applies a sensor resolution at once, reports it as unsaved, and reverts it on discard', async ({ skip }) => {
      need(skip, DAX_TRACKBALL_IDENTIFIER, CUSTOM_SETTINGS_IDENTIFIER)
      const { api, owner } = sensorSettings(session)
      const cpi = await api.getNumber(owner, DAX_TRACKBALL_CPI_KEY)
      expect(cpi).toMatchObject({ unsaved: false, min: expect.any(Number), max: expect.any(Number) })
      expect(cpi.value).toBeGreaterThanOrEqual(cpi.min!)
      expect(cpi.value).toBeLessThanOrEqual(cpi.max!)
      // The keyboard names the default only while the value is away from it.
      expect(cpi.defaultValue).not.toBe(cpi.value)
      const next = cpi.value === cpi.min ? cpi.max! : cpi.min!
      try {
        await api.writeNumber(owner, DAX_TRACKBALL_CPI_KEY, next)
        const fallback = cpi.defaultValue ?? cpi.value
        expect(await api.getNumber(owner, DAX_TRACKBALL_CPI_KEY)).toMatchObject({
          value: next,
          unsaved: true,
          defaultValue: next === fallback ? null : fallback,
        })
      } finally {
        await api.discard(owner)
      }
      expect(await api.getNumber(owner, DAX_TRACKBALL_CPI_KEY)).toMatchObject({
        value: cpi.value,
        unsaved: false,
        defaultValue: cpi.defaultValue,
      })
    })

    it('applies gesture edits at once and puts the defaults back on discard', async ({ skip }) => {
      need(skip, DAX_GESTURE_IDENTIFIER, CUSTOM_SETTINGS_IDENTIFIER)
      const api = gestureApi(session)
      const config = await loadGestures(hasGestures)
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
      const same = JSON.stringify(config)
      expect(await loadGestures((read) => JSON.stringify(read) === same)).toEqual(config)
    })

    it('ends a cancelled gesture capture with an empty pattern', async ({ skip }) => {
      need(skip, DAX_GESTURE_IDENTIFIER, CUSTOM_SETTINGS_IDENTIFIER)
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
      const { settings, slots } = await api.listSlots()
      expect(await api.getCombo(settings.maxCombo)).toBeNull()
      const original = slots.find((combo) => !isEmptyCombo(combo))
      // A keyboard with no combo at all has nothing to edit without writing one for good.
      if (!original) return skip()
      try {
        await api.setCombo(original.index, { ...comboConfigOf(original), enabled: !original.enabled })
        await api.setComboName(original.index, 'contract')
        expect(await api.getCombo(original.index)).toMatchObject({ enabled: !original.enabled, name: 'contract' })
        await api.discard()
        expect(await api.getCombo(original.index)).toMatchObject({ enabled: original.enabled, name: original.name })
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
        expect(await api.getCombo(slot)).toBeNull()
        await api.discard()
        expect(await api.getCombo(slot)).toMatchObject({ keyPositions: config.keyPositions, behavior: config.binding })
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
        expect(await api.getCombo(original.index)).toMatchObject({ source: ComboSource.DEFAULT })
        await api.discard()
        expect(await api.getCombo(original.index)).toMatchObject({ source: ComboSource.OVERRIDDEN, keyPositions: override.keyPositions })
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
        expect(await comboApi(session).getCombo(slot)).toMatchObject({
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
      need(skip, RUNTIME_MACRO_IDENTIFIER)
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
      need(skip, RUNTIME_MACRO_IDENTIFIER)
      const api = macroApi(session)
      const { macros } = await api.listMacros()
      for (const summary of macros) {
        expect(await api.getMacro(summary.slot)).toMatchObject({ slot: summary.slot, name: summary.name, encodedSize: summary.encodedSize })
      }
      const [macro] = macros
      // A keyboard with no macro at all has nothing to edit without creating one for good.
      if (!macro) return skip()
      const before = await api.getMacro(macro.slot)
      const summaryOf = async () => (await api.listMacros()).macros.find((summary) => summary.slot === macro.slot)
      try {
        await api.appendStep(macro.slot, { step: { case: 'delay', value: { delayMs: 100 } } })
        const edited = await api.getMacro(macro.slot)
        expect(edited.steps).toHaveLength(before.steps.length + 1)
        // An opcode and a one-byte varint.
        expect(edited.encodedSize).toBe(before.encodedSize + 2)
        expect(await summaryOf()).toMatchObject({ hasUnsavedChanges: true })

        await api.discard()
        expect(await api.getMacro(macro.slot)).toEqual(before)
        expect(await summaryOf()).toMatchObject({ hasUnsavedChanges: false })
      } finally {
        // A firmware without zmk-dax-modules' macro defaults leaves a never-stored macro as edited.
        await api.setStepCount(macro.slot, before.steps.length).catch(() => undefined)
        await api.discard()
      }
    })
  })
}
