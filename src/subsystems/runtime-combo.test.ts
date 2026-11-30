import { describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import type { SubsystemChannel } from './channel'
import { type ComboConfig, ComboSource, isEmptyCombo, RuntimeComboApi, SlowReleaseOverride } from './runtime-combo'
import { createFakeRuntimeCombo } from './runtime-combo-fake'

/** dax6 as its snapshot records it: Key Press is behavior 1, Momentary Layer 13, Toggle Layer 30. */
const seed = fromSnapshot(snapshot as DeviceSnapshot)

function connect(maxCombos?: number, unreadable?: number[]) {
  const fake = createFakeRuntimeCombo({ behaviorIds: seed.behaviors.map(({ id }) => id), ...seed.combos!, maxCombos, unreadable })
  const channel: SubsystemChannel = {
    call: async (payload) => fake.handle(payload, () => undefined),
    onNotification: () => () => undefined,
  }
  return new RuntimeComboApi(channel)
}

const slot = async (api: RuntimeComboApi, index: number) => (await api.listSlots()).slots[index]

const config = (patch: Partial<ComboConfig> = {}): ComboConfig => ({
  keyPositions: [1, 2],
  binding: { behaviorId: 7, param1: 0x070004, param2: 0 },
  layerMask: 0,
  enabled: true,
  timeoutMs: 0,
  requirePriorIdleMs: 0,
  slowReleaseOverride: SlowReleaseOverride.INHERIT,
  ...patch,
})

describe('RuntimeComboApi against the fake', () => {
  it('lists a slot per combo the firmware can hold, with the devicetree defaults in theirs', async () => {
    const { settings, slots } = await connect().listSlots()
    expect(settings).toMatchObject({ timeoutMs: 50, slowRelease: false, requirePriorIdleMs: 0, maxCombo: 8 })
    expect(slots).toHaveLength(8)
    expect(slots.slice(0, 5).map((slot) => [slot?.name, slot?.keyPositions, slot?.source])).toEqual([
      ['to_device', [0, 29], ComboSource.DEFAULT],
      ['kl_scroll', [20, 21], ComboSource.DEFAULT],
      ['to_device_left', [0, 12, 24], ComboSource.DEFAULT],
      ['to_device_right', [11, 23, 37], ComboSource.DEFAULT],
      ['er_tab', [3, 4], ComboSource.DEFAULT],
    ])
    expect(slots[0]).toMatchObject({ enabled: true, layerMask: 0b11, timeoutMs: 0, behavior: { behaviorId: 13, param1: 7 } })
    expect(slots[2]?.behavior).toMatchObject({ behaviorId: 30, param1: 7 })
    expect(slots[4]).toMatchObject({ requirePriorIdleMs: 150, behavior: { behaviorId: 1, param1: 0x07002b } })
    expect(slots.slice(5)).toEqual([null, null, null])
  })

  it('refuses a keyboard with more slots than one list holds instead of showing the rest as free', async () => {
    await expect(connect(20).listSlots()).rejects.toThrow('20 combo slots, more than one list holds')
  })

  it('overrides a default at once and reverts it on discard', async () => {
    const api = connect()
    await api.setCombo(0, config({ keyPositions: [0, 28], layerMask: 0b100, timeoutMs: 80 }))
    await api.setComboName(0, 'device')
    expect(await slot(api, 0)).toMatchObject({
      name: 'device',
      keyPositions: [0, 28],
      layerMask: 0b100,
      timeoutMs: 80,
      source: ComboSource.OVERRIDDEN,
    })

    await api.discard()
    expect(await slot(api, 0)).toMatchObject({ name: 'to_device', keyPositions: [0, 29], source: ComboSource.DEFAULT })
  })

  it('adds a combo in a free slot and keeps it across a discard once saved', async () => {
    const api = connect()
    await api.setCombo(6, config({ slowReleaseOverride: SlowReleaseOverride.ON, requirePriorIdleMs: 120 }))
    await api.setComboName(6, 'jk')
    await api.save()
    await api.setCombo(6, config({ keyPositions: [3, 4] }))
    await api.discard()

    const { slots } = await api.listSlots()
    expect(slots[6]).toMatchObject({
      name: 'jk',
      keyPositions: [1, 2],
      source: ComboSource.RUNTIME,
      slowReleaseOverride: SlowReleaseOverride.ON,
      requirePriorIdleMs: 120,
    })
    // A slot nothing was written to, with no default, is not listed.
    expect(slots[5]).toBeNull()
  })

  it('turns a combo off on delete, keeping the slot, and brings the default back on reset', async () => {
    const api = connect()
    await api.deleteCombo(1)
    expect(await slot(api, 1)).toMatchObject({ enabled: false, keyPositions: [20, 21], source: ComboSource.OVERRIDDEN })

    await api.resetCombo(1)
    expect(await slot(api, 1)).toMatchObject({ enabled: true, source: ComboSource.DEFAULT })
  })

  it('keeps a reset in RAM until saved, like any other edit', async () => {
    const api = connect()
    await api.setCombo(5, config())
    await api.setCombo(0, config({ keyPositions: [5, 6] }))
    expect(await api.save()).toBe(2)
    await api.resetCombo(5)
    await api.resetCombo(0)
    expect(await slot(api, 5)).toBeNull()
    expect(await slot(api, 0)).toMatchObject({ keyPositions: [0, 29], source: ComboSource.DEFAULT })
    await api.discard()
    expect(await slot(api, 5)).toMatchObject({ keyPositions: [1, 2], source: ComboSource.RUNTIME })
    expect(await slot(api, 0)).toMatchObject({ keyPositions: [5, 6], source: ComboSource.OVERRIDDEN })
  })

  it('lists a record it cannot read as a free slot, which a write or a reset clears', async () => {
    const api = connect(undefined, [6, 7])
    const { slots } = await api.listSlots()
    expect(slots[6]).toMatchObject({ keyPositions: [], source: ComboSource.EMPTY })
    expect(isEmptyCombo(slots[6])).toBe(true)
    await expect(api.setComboName(6, 'jk')).rejects.toThrow('-74')
    await api.setCombo(6, config())
    expect(await slot(api, 6)).toMatchObject({ keyPositions: [1, 2], source: ComboSource.RUNTIME })
    await api.resetCombo(7)
    expect(await slot(api, 7)).toBeNull()
    expect(await api.save()).toBe(2)
  })

  it('counts only the records a save wrote', async () => {
    const api = connect()
    expect(await api.save()).toBe(0)
    await api.setCombo(6, config())
    await api.setComboName(6, 'jk')
    expect(await api.save()).toBe(1)
    await api.setTimeoutMs(80)
    expect(await api.save()).toBe(1)
  })

  it('changes the global settings in RAM until saved', async () => {
    const api = connect()
    await api.setTimeoutMs(70)
    await api.setSlowRelease(true)
    await api.setRequirePriorIdleMs(150)
    expect(await api.getGlobalSettings()).toMatchObject({ timeoutMs: 70, slowRelease: true, requirePriorIdleMs: 150 })
    await api.discard()
    expect(await api.getGlobalSettings()).toMatchObject({ timeoutMs: 50, slowRelease: false, requirePriorIdleMs: 0 })
  })

  it('refuses what the firmware could not decode before sending it', async () => {
    const api = connect()
    await expect(api.setCombo(5, config({ keyPositions: [1] }))).rejects.toThrow('2 to 16 keys')
    await expect(api.setCombo(5, config({ keyPositions: Array.from({ length: 17 }, (_, key) => key) }))).rejects.toThrow('2 to 16 keys')
    await expect(api.setCombo(5, config({ keyPositions: [1, 1] }))).rejects.toThrow('listed twice')
    await expect(api.setCombo(5, config({ timeoutMs: 70000 }))).rejects.toThrow('0 to 65535')
    await expect(api.setComboName(5, 'x'.repeat(64))).rejects.toThrow('at most 63 bytes')
    await expect(api.setTimeoutMs(0)).rejects.toThrow('1 to 65535')
    expect(await slot(api, 5)).toBeNull()
  })

  it('reports what the firmware refuses', async () => {
    const api = connect()
    await expect(api.setCombo(8, config())).rejects.toThrow('Runtime combo request failed: -22')
    await expect(api.setCombo(4, config({ binding: { behaviorId: 99, param1: 0, param2: 0 } }))).rejects.toThrow('failed: -19')
    await expect(api.deleteCombo(6)).rejects.toThrow('failed: -2')
    expect(await slot(api, 6)).toBeNull()
  })
})
