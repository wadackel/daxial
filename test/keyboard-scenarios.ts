import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type KeyboardModel, loadKeyboard } from '../src/device/model'
import { DeviceSession } from '../src/device/session'
import { StudioRequestError } from '../src/rpc/studio'
import type { Transport } from '../src/rpc/transport'

export interface ScenarioOptions {
  open(): Promise<Transport>
  /** Saving the keymap and setting an encoder binding write to flash; real hardware opts in. */
  flashWrites: boolean
}

const until = async (condition: () => boolean, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
}

/** The contract the app relies on, checked identically against the fake keyboard and real hardware. */
export function describeKeyboard(name: string, { open, flashWrites }: ScenarioOptions): void {
  describe(name, () => {
    let session: DeviceSession
    let model: KeyboardModel
    const unsavedNotifications: boolean[] = []

    beforeAll(async () => {
      session = await DeviceSession.open(await open())
      session.studio.onUnsavedChanged((unsaved) => unsavedNotifications.push(unsaved))
      await session.studio.discardChanges()
      model = await loadKeyboard(session)
    })

    afterAll(async () => {
      await session?.studio.discardChanges().catch(() => undefined)
      await session?.close()
    })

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

    it('lists encoders with a binding pair for every layer', async () => {
      const { rsr } = session
      if (!rsr) return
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

    it.runIf(flashWrites)('stores an encoder binding per layer and direction', async () => {
      const { rsr } = session
      if (!rsr) return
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
  })
}
