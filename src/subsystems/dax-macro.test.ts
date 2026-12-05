import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { SubsystemChannel } from './channel'
import { DaxMacroApi, MacroErrorCode, macroErrorCode, MacroSource, type MacroStepInit, packKeyTaps, unpackKeyTaps } from './dax-macro'
import { createFakeDaxMacro, type FakeMacroDefault } from './dax-macro-fake'

const KEY_PRESS = 7
const KEY_A = 0x070004

function connect(options: { count?: number; defaults?: FakeMacroDefault[] } = {}) {
  const fake = createFakeDaxMacro({ behaviorIds: [KEY_PRESS], keyPressBehaviorId: KEY_PRESS, ...options })
  const channel: SubsystemChannel = {
    call: async (payload) => fake.handle(payload, () => undefined),
    onNotification: () => () => undefined,
  }
  return { api: new DaxMacroApi(channel), restart: () => fake.restart?.() }
}

const tap = (param1: number): MacroStepInit => ({ step: { case: 'tap', value: { behaviorId: KEY_PRESS, param1, param2: 0 } } })
const delay = (delayMs: number): MacroStepInit => ({ step: { case: 'delay', value: { delayMs } } })
const keys = (text: string): MacroStepInit => ({ step: { case: 'keyTapSequence', value: { packedKeys: packKeyTaps(text)! } } })

const kinds = async (api: DaxMacroApi, slot: number) => (await api.getMacro(slot)).steps.map((each) => each.step.case)
const codeOf = (request: Promise<unknown>) => request.then(() => null, macroErrorCode)

const greeting: FakeMacroDefault = { slot: 2, name: 'greeting', steps: [keys('hi')] }

/** Every character a US keyboard types with one key, shifted or not. */
const PRINTABLE = Array.from({ length: 95 }, (_, index) => String.fromCharCode(0x20 + index))

describe('packed key taps', () => {
  it.prop([fc.string({ unit: fc.constantFrom(...PRINTABLE), maxLength: 64 })])('packs every printable ASCII text that fits one step, and unpacks it back', (text) => {
    expect(unpackKeyTaps(packKeyTaps(text)!)).toBe(text)
  })

  it.prop([fc.uint8Array({ maxLength: 64 })])('packs back the taps of every sequence it unpacks', (packed) => {
    const text = unpackKeyTaps(packed)
    if (text !== null) expect(packKeyTaps(text)).toEqual(packed)
  })

  it('packs a character as its HID usage, with bit 7 for shift', () => {
    expect([...packKeyTaps('aZ1! /?')!]).toEqual([0x04, 0x9d, 0x1e, 0x9e, 0x2c, 0x38, 0xb8])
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

describe('DaxMacroApi against the fake', () => {
  it('lists a default from boot as saved, and the module limits', async () => {
    const { api } = connect({ defaults: [greeting] })
    expect(await api.listMacros()).toEqual({
      macros: [expect.objectContaining({ slot: 2, name: 'greeting', unsaved: false, source: MacroSource.DEFAULT })],
      maxMacroBytes: 256,
      maxNameLength: 24,
      slotCount: 8,
    })
    expect(await api.getGlobalSettings()).toMatchObject({ tapMs: 30, maxEntries: 8, keyPressBehaviorId: KEY_PRESS })
  })

  it('keeps a create, a rename and a delete in RAM until saved, and takes them back on discard', async () => {
    const { api } = connect()
    expect(await api.createMacro('hello')).toBe(0)
    await api.appendStep(0, tap(KEY_A))
    expect((await api.listMacros()).macros).toEqual([expect.objectContaining({ slot: 0, name: 'hello', unsaved: true, source: MacroSource.RUNTIME })])
    expect(await api.discard()).toBe(1)
    expect((await api.listMacros()).macros).toEqual([])

    await api.createMacro('hello')
    expect(await api.save()).toBe(1)
    await api.renameMacro(0, 'bye')
    expect((await api.listMacros()).macros).toEqual([expect.objectContaining({ slot: 0, name: 'bye', unsaved: true })])
    await api.discard()
    await api.deleteMacro(0)
    expect((await api.listMacros()).macros).toEqual([])
    await api.discard()
    expect((await api.listMacros()).macros).toEqual([expect.objectContaining({ slot: 0, name: 'hello', unsaved: false })])
  })

  it('keeps a renamed macro in its slot', async () => {
    const { api } = connect()
    await api.createMacro('first')
    await api.createMacro('second')
    await api.renameMacro(0, 'renamed')
    expect((await api.listMacros()).macros.map(({ slot, name }) => [slot, name])).toEqual([
      [0, 'renamed'],
      [1, 'second'],
    ])
  })

  it('refuses to delete a default, and has no room once every slot shows a macro', async () => {
    const { api } = connect({ defaults: [{ ...greeting, slot: 0 }], count: 2 })
    expect(await codeOf(api.deleteMacro(0))).toBe(MacroErrorCode.INVALID)
    expect(await api.createMacro('mine')).toBe(1)
    expect(await codeOf(api.createMacro('more'))).toBe(MacroErrorCode.NO_ROOM)
    await api.deleteMacro(1)
    expect(await api.createMacro('more')).toBe(1)
  })

  it('shows an edited default as overridden, and a reset brings the default back', async () => {
    const { api } = connect({ defaults: [greeting] })
    await api.appendStep(2, delay(5))
    expect((await api.getMacro(2)).source).toBe(MacroSource.OVERRIDDEN)
    expect(await kinds(api, 2)).toEqual(['keyTapSequence', 'delay'])
    await api.resetMacro(2)
    expect(await kinds(api, 2)).toEqual(['keyTapSequence'])
    expect((await api.listMacros()).macros[0]).toMatchObject({ unsaved: false, source: MacroSource.DEFAULT })
  })

  it('edits, cuts and rewrites steps', async () => {
    const { api } = connect()
    const slot = await api.createMacro('steps')
    await api.appendStep(slot, tap(KEY_A))
    await api.appendStep(slot, delay(10))
    await api.appendStep(slot, keys('ok'))
    await api.setStep(slot, 1, delay(20))
    expect((await api.getMacro(slot)).steps[1].step).toMatchObject({ case: 'delay', value: { delayMs: 20 } })
    await api.rewriteSteps(slot, [tap(KEY_A), keys('ok')], 1)
    expect(await kinds(api, slot)).toEqual(['tap', 'keyTapSequence'])
    expect(await codeOf(api.setStepCount(slot, 5))).toBe(MacroErrorCode.INVALID)
  })

  it('refuses each problem with its own code', async () => {
    const { api } = connect()
    await api.createMacro('taken')
    expect(await codeOf(api.createMacro('taken'))).toBe(MacroErrorCode.EXISTS)
    expect(await codeOf(api.createMacro('x'.repeat(25)))).toBe(MacroErrorCode.TOO_LONG)
    expect(await codeOf(api.getMacro(5))).toBe(MacroErrorCode.NOT_FOUND)
    expect(await codeOf(api.appendStep(0, { step: { case: 'tap', value: { behaviorId: 99, param1: 0, param2: 0 } } }))).toBe(MacroErrorCode.INVALID)
    for (let index = 0; index < 4; index++) await api.appendStep(0, keys('a'.repeat(60)))
    expect(await codeOf(api.appendStep(0, keys('a'.repeat(60))))).toBe(MacroErrorCode.TOO_LONG)
  })

  it('refuses before sending what the firmware could not decode', async () => {
    const { api } = connect()
    await expect(api.createMacro('')).rejects.toThrow('needs a name')
    await expect(api.createMacro('x'.repeat(32))).rejects.toThrow('at most 31 bytes')
    await expect(api.setTapMs(10001)).rejects.toThrow('0 to 10000 ms')
  })

  it('keeps the tap time in RAM until saved', async () => {
    const { api } = connect()
    await api.setTapMs(50)
    expect((await api.getGlobalSettings()).tapMs).toBe(50)
    await api.discard()
    expect((await api.getGlobalSettings()).tapMs).toBe(30)
  })

  it('drops what was not saved on a restart', async () => {
    const { api, restart } = connect()
    await api.createMacro('kept')
    await api.save()
    await api.createMacro('lost')
    restart()
    expect((await api.listMacros()).macros.map(({ name }) => name)).toEqual(['kept'])
  })
})
