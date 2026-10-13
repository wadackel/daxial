import { describe, expect, it } from 'vitest'
import type { SubsystemChannel } from './channel'
import { type MacroStepInit, packKeyTaps, RuntimeMacroApi, unpackKeyTaps } from './runtime-macro'
import { createFakeRuntimeMacro, type FakeMacroDefault } from './runtime-macro-fake'

const KEY_PRESS = 7
const KEY_A = 0x070004

function connect(options: { poolBytes?: number; count?: number; defaults?: FakeMacroDefault[] } = {}) {
  const fake = createFakeRuntimeMacro({ behaviorIds: [KEY_PRESS], keyPressBehaviorId: KEY_PRESS, ...options })
  const channel: SubsystemChannel = {
    call: async (payload) => fake.handle(payload, () => undefined),
    onNotification: () => () => undefined,
  }
  return new RuntimeMacroApi(channel)
}

const tap = (param1: number): MacroStepInit => ({ step: { case: 'tap', value: { behaviorId: KEY_PRESS, param1, param2: 0 } } })
const delay = (delayMs: number): MacroStepInit => ({ step: { case: 'delay', value: { delayMs } } })
const keys = (text: string): MacroStepInit => ({ step: { case: 'keyTapSequence', value: { packedKeys: packKeyTaps(text)! } } })

const kinds = async (api: RuntimeMacroApi, slot: number) => (await api.getMacro(slot)).steps.map((each) => each.step.case)

describe('packed key taps', () => {
  it('packs a character as its HID usage, with bit 7 for shift', () => {
    expect([...packKeyTaps('aZ1! /?')!]).toEqual([0x04, 0x9d, 0x1e, 0x9e, 0x2c, 0x38, 0xb8])
    expect(unpackKeyTaps(packKeyTaps('Hello, world_42 {~}')!)).toBe('Hello, world_42 {~}')
  })

  it('has no packing for a character outside the US key range or a text longer than one step', () => {
    expect(packKeyTaps('é')).toBeNull()
    expect(packKeyTaps('a\n')).toBeNull()
    expect(packKeyTaps('a'.repeat(65))).toBeNull()
    expect(packKeyTaps('a'.repeat(64))).toHaveLength(64)
  })

  it('has no text for a tap of Enter or Backspace', () => {
    expect(unpackKeyTaps(Uint8Array.of(0x04, 0x28))).toBeNull()
    expect(unpackKeyTaps(Uint8Array.of(0x2a))).toBeNull()
  })
})

describe('RuntimeMacroApi against the fake', () => {
  it('starts with no macros and the module limits', async () => {
    const api = connect()
    expect(await api.listMacros()).toEqual({ macros: [], maxMacroBytes: 256, maxNameLength: 24 })
    expect(await api.getGlobalSettings()).toMatchObject({
      tapMs: 30,
      maxEntries: 8,
      keyPressBehaviorId: KEY_PRESS,
      poolBytesTotal: 1024,
      poolBytesUsed: 0,
    })
  })

  it('gives a new macro the lowest free slot and stores it at once', async () => {
    const api = connect()
    expect(await api.createMacro('hello')).toBe(0)
    expect(await api.createMacro('bye')).toBe(1)
    await api.deleteMacro('hello')
    expect(await api.createMacro('again')).toBe(0)

    const { macros } = await api.listMacros()
    expect(macros.map(({ slot, name, encodedSize, hasUnsavedChanges }) => [slot, name, encodedSize, hasUnsavedChanges])).toEqual([
      [0, 'again', 1, false],
      [1, 'bye', 1, false],
    ])
    // Each entry costs its key ("macro/" + name), a terminator and its body.
    expect((await api.getGlobalSettings()).poolBytesUsed).toBe(6 + 5 + 1 + 1 + (6 + 3 + 1 + 1))
  })

  it('edits steps in RAM and reverts them on discard', async () => {
    const api = connect()
    const slot = await api.createMacro('m')
    await api.appendStep(slot, tap(KEY_A))
    await api.appendStep(slot, delay(200))
    await api.appendStep(slot, keys('Hi'))
    expect(await kinds(api, slot)).toEqual(['tap', 'delay', 'keyTapSequence'])
    // Version byte, then tap (opcode + id + 3-byte keycode + 0), delay (opcode + 2-byte 200), keys (opcode + length + 2).
    expect((await api.listMacros()).macros[0]).toMatchObject({ encodedSize: 1 + 6 + 3 + 4, hasUnsavedChanges: true })

    await api.setStep(slot, 1, delay(5))
    expect((await api.getMacro(slot)).steps[1].step).toMatchObject({ case: 'delay', value: { delayMs: 5 } })

    await api.discard()
    expect(await kinds(api, slot)).toEqual([])
    expect((await api.listMacros()).macros[0].hasUnsavedChanges).toBe(false)
  })

  it('keeps saved steps across a discard', async () => {
    const api = connect()
    const slot = await api.createMacro('m')
    await api.appendStep(slot, tap(KEY_A))
    await api.save()
    expect((await api.listMacros()).macros[0].hasUnsavedChanges).toBe(false)
    await api.appendStep(slot, delay(1))
    await api.discard()
    expect(await kinds(api, slot)).toEqual(['tap'])
  })

  it('removes and reorders steps by cutting the macro and appending the new tail', async () => {
    const api = connect()
    const slot = await api.createMacro('m')
    for (const step of [tap(KEY_A), delay(1), keys('x'), delay(2)]) await api.appendStep(slot, step)

    await api.rewriteSteps(slot, [tap(KEY_A), keys('x'), delay(2)], 1)
    expect(await kinds(api, slot)).toEqual(['tap', 'keyTapSequence', 'delay'])

    await api.rewriteSteps(slot, [delay(2), tap(KEY_A)], 0)
    expect(await kinds(api, slot)).toEqual(['delay', 'tap'])

    await api.setStepCount(slot, 3)
    expect((await api.getMacro(slot)).steps[2].step).toMatchObject({ case: 'delay', value: { delayMs: 0 } })
  })

  it('moves a renamed macro to another slot and stores its steps', async () => {
    const api = connect()
    const slot = await api.createMacro('old')
    await api.appendStep(slot, tap(KEY_A))
    const renamed = await api.renameMacro('old', 'new')
    expect(renamed).toBe(1)
    expect((await api.listMacros()).macros).toMatchObject([{ slot: 1, name: 'new', hasUnsavedChanges: false }])
    await api.discard()
    expect(await kinds(api, renamed)).toEqual(['tap'])
  })

  it('deletes for good, and resets a macro without a default by deleting it', async () => {
    const api = connect()
    await api.createMacro('a')
    const slot = await api.createMacro('b')
    await api.deleteMacro('a')
    await api.discard()
    expect((await api.listMacros()).macros.map(({ name }) => name)).toEqual(['b'])

    await api.resetMacro(slot)
    expect((await api.listMacros()).macros).toEqual([])
  })

  it('changes the tap time in RAM until saved', async () => {
    const api = connect()
    await api.setTapMs(45)
    expect((await api.getGlobalSettings()).tapMs).toBe(45)
    await api.discard()
    expect((await api.getGlobalSettings()).tapMs).toBe(30)
  })

  it('refuses what the firmware could not decode before sending it', async () => {
    const api = connect()
    const slot = await api.createMacro('m')
    await expect(api.createMacro('')).rejects.toThrow('needs a name')
    await expect(api.createMacro('x'.repeat(32))).rejects.toThrow('at most 31 bytes')
    await expect(api.renameMacro('m', 'x'.repeat(32))).rejects.toThrow('at most 31 bytes')
    const long: MacroStepInit = { step: { case: 'keyTapSequence', value: { packedKeys: new Uint8Array(65).fill(4) } } }
    await expect(api.appendStep(slot, long)).rejects.toThrow('at most 64 keys')
    await expect(api.setStepCount(slot, 65)).rejects.toThrow('at most 64 steps')
    await expect(api.setTapMs(10001)).rejects.toThrow('0 to 10000')
    expect((await api.listMacros()).macros).toHaveLength(1)
  })

  it('reports what the firmware refuses', async () => {
    const api = connect({ count: 2 })
    const slot = await api.createMacro('m')
    await expect(api.createMacro('m')).rejects.toThrow('A macro with that name already exists')
    await expect(api.createMacro('x'.repeat(25))).rejects.toThrow('Runtime macro RPC failed: -91')
    await expect(api.deleteMacro('nope')).rejects.toThrow('No macro with that name')
    await expect(api.getMacro(1)).rejects.toThrow('No macro bound to that slot')
    await expect(api.getMacro(2)).rejects.toThrow('Slot out of range')
    await expect(api.setStep(slot, 0, delay(1))).rejects.toThrow('failed: -34')
    await expect(api.appendStep(slot, { step: { case: 'tap', value: { behaviorId: 99 } } })).rejects.toThrow('failed: -19')
    const escape: MacroStepInit = { step: { case: 'keyTapSequence', value: { packedKeys: Uint8Array.of(0x39) } } }
    await expect(api.appendStep(slot, escape)).rejects.toThrow('failed: -22')

    await api.createMacro('n')
    await expect(api.createMacro('o')).rejects.toThrow('No space for another macro')
    await expect(api.renameMacro('m', 'p')).rejects.toThrow('No space for another macro')
  })

  it('reports a macro that outgrows its byte budget, its action queue, or the shared pool', async () => {
    const api = connect()
    const slot = await api.createMacro('m')
    await api.appendStep(slot, keys('a'.repeat(64)))
    await expect(api.appendStep(slot, keys('b'))).rejects.toThrow('Macro pool full')

    const small = connect({ poolBytes: 12 })
    const only = await small.createMacro('m')
    await small.appendStep(only, delay(1))
    await expect(small.appendStep(only, delay(1))).rejects.toThrow('Macro pool full')
    await expect(small.createMacro('n')).rejects.toThrow('No space for another macro')
  })
})

describe('a fake with compile-time default macros', () => {
  const LANG2 = 0x070091
  const declared = [{ name: 'esc_lang2', steps: [{ step: { case: 'keyTapSequence' as const, value: { packedKeys: Uint8Array.of(0x29) } } }, tap(LANG2)] }]

  it('starts with each default in the first slots, not stored yet', async () => {
    const api = connect({ defaults: declared })
    expect((await api.listMacros()).macros).toMatchObject([{ slot: 0, name: 'esc_lang2', hasUnsavedChanges: true }])
    expect(await kinds(api, 0)).toEqual(['keyTapSequence', 'tap'])
    expect(await api.createMacro('mine')).toBe(1)
  })

  it('puts a default that was never stored back to its declared steps on discard', async () => {
    const api = connect({ defaults: declared })
    await api.appendStep(0, delay(5))
    await api.discard()
    expect(await kinds(api, 0)).toEqual(['keyTapSequence', 'tap'])
    expect((await api.listMacros()).macros).toMatchObject([{ slot: 0, name: 'esc_lang2', hasUnsavedChanges: false }])
  })

  it('puts a stored default back to what was stored, not to its declared steps', async () => {
    const api = connect({ defaults: declared })
    await api.appendStep(0, delay(5))
    await api.save()
    await api.appendStep(0, delay(7))
    await api.discard()
    expect(await kinds(api, 0)).toEqual(['keyTapSequence', 'tap', 'delay'])
  })

  it('resets a default to its declared steps instead of deleting it', async () => {
    const api = connect({ defaults: declared })
    await api.appendStep(0, delay(5))
    await api.resetMacro(0)
    expect(await kinds(api, 0)).toEqual(['keyTapSequence', 'tap'])
    expect((await api.listMacros()).macros).toMatchObject([{ slot: 0, name: 'esc_lang2', hasUnsavedChanges: true }])
  })
})
