import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import type { SubsystemChannel } from '../device/session'
import * as macro from '../gen/cormoran/runtime_macro/runtime_macro_pb.js'

export const RUNTIME_MACRO_IDENTIFIER = 'cormoran__runtime_macro'

export type MacroSummary = macro.MacroSummary
export type MacroDetail = macro.MacroDetail
export type MacroGlobalSettings = macro.MacroGlobalSettings
export type MacroStep = macro.MacroStep
export type MacroStepInit = MessageInitShape<typeof macro.MacroStepSchema>

/**
 * Sizes the firmware's decoder is built with. A request past any of them is not refused with an
 * error but fails to decode, so each is checked before sending.
 */
export const MACRO_LIMITS = {
  /** `max_size:32` counts the terminator. */
  nameBytes: 31,
  packedKeys: 64,
  /** The most steps `set_macro_step_count` accepts. */
  steps: 64,
  /**
   * The most actions one macro plays, where a key sequence is one action per key. This is the default of
   * CONFIG_ZMK_RUNTIME_MACRO_QUEUE_SIZE; the keyboard does not report the value it was built with.
   */
  actions: 64,
  maxTapMs: 10000,
} as const

export interface MacroList {
  macros: MacroSummary[]
  maxMacroBytes: number
  /** What the firmware accepts as a name, in bytes; usually tighter than the decoder's limit. */
  maxNameLength: number
}

export class RuntimeMacroError extends Error {
  constructor(message: string) {
    super(`Macro request failed: ${message}`)
    this.name = 'RuntimeMacroError'
  }
}

/**
 * The firmware refuses a macro with too many actions, one with too many bytes, and one the shared
 * pool has no room for with the same sentence, so the three cannot be told apart.
 */
export const isMacroOutOfRoom = (error: unknown): boolean => error instanceof RuntimeMacroError && error.message.includes('Macro pool full')

const KEY_TAP_SHIFT = 0x80

// HID keyboard usages 0x04 to 0x38 on a US layout, unshifted then shifted. A space marks a usage that
// types no printable character (Enter, Escape, Backspace, Tab, Non-US #) or has no shifted form.
const UNSHIFTED = "abcdefghijklmnopqrstuvwxyz1234567890     -=[]\\ ;'`,./"
const SHIFTED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()     _+{}| :"~<>?'
const FIRST_USAGE = 0x04
const SPACE_USAGE = 0x2c

const PACKED_BY_CHARACTER = new Map<string, number>([[' ', SPACE_USAGE]])
const CHARACTER_BY_PACKED = new Map<number, string>([[SPACE_USAGE, ' ']])
for (const [table, shift] of [
  [UNSHIFTED, 0],
  [SHIFTED, KEY_TAP_SHIFT],
] as const) {
  ;[...table].forEach((character, offset) => {
    if (character === ' ') return
    PACKED_BY_CHARACTER.set(character, (FIRST_USAGE + offset) | shift)
    CHARACTER_BY_PACKED.set((FIRST_USAGE + offset) | shift, character)
  })
}

/**
 * A key-tap sequence is one byte per tap: the HID keyboard usage (0x04 to 0x38) with bit 7 set for
 * left shift. Null when the text has a character outside that range or is too long for one step.
 */
export function packKeyTaps(text: string): Uint8Array | null {
  const packed = Array.from(text, (character) => PACKED_BY_CHARACTER.get(character))
  if (packed.length > MACRO_LIMITS.packedKeys || packed.some((byte) => byte === undefined)) return null
  return Uint8Array.from(packed as number[])
}

/** Null when the sequence taps a key that types no printable character, such as Enter or Backspace. */
export function unpackKeyTaps(packed: Uint8Array): string | null {
  const characters = Array.from(packed, (byte) => CHARACTER_BY_PACKED.get(byte))
  return characters.some((character) => character === undefined) ? null : characters.join('')
}

const byteLength = (text: string) => new TextEncoder().encode(text).length

const checkName = (name: string) => {
  if (name === '') throw new RuntimeMacroError('a macro needs a name')
  if (byteLength(name) > MACRO_LIMITS.nameBytes) throw new RuntimeMacroError(`a name can be at most ${MACRO_LIMITS.nameBytes} bytes`)
}

const checkStep = (step: MacroStepInit) => {
  const kind = step.step
  if (kind?.case === 'keyTapSequence' && (kind.value.packedKeys?.length ?? 0) > MACRO_LIMITS.packedKeys) {
    throw new RuntimeMacroError(`a key sequence holds at most ${MACRO_LIMITS.packedKeys} keys; split it into two steps`)
  }
}

type RequestType = NonNullable<MessageInitShape<typeof macro.RequestSchema>['requestType']>

/**
 * A macro's steps and the tap time are written to RAM, then persisted by `save` or reverted by
 * `discard`. Creating, renaming and deleting a macro go to flash at once: the firmware erases a
 * deleted or renamed macro's stored record immediately, and its discard leaves a never-stored macro
 * as it is, so a RAM-only create or rename could be neither undone nor trusted to survive.
 */
export class RuntimeMacroApi {
  private readonly channel: SubsystemChannel
  constructor(channel: SubsystemChannel) {
    this.channel = channel
  }

  async listMacros(): Promise<MacroList> {
    const response = await this.call({ case: 'listMacros', value: {} })
    if (response.case !== 'listMacros') throw new RuntimeMacroError('the keyboard sent no macro list')
    const { macros, maxMacroBytes, maxNameLength } = response.value
    return { macros, maxMacroBytes, maxNameLength }
  }

  async getMacro(slot: number): Promise<MacroDetail> {
    const response = await this.call({ case: 'getMacro', value: { slot } })
    if (response.case !== 'getMacro' || !response.value.macro) throw new RuntimeMacroError('the keyboard sent no macro')
    return response.value.macro
  }

  async getGlobalSettings(): Promise<MacroGlobalSettings> {
    const response = await this.call({ case: 'getMacroGlobalSettings', value: {} })
    if (response.case !== 'getMacroGlobalSettings' || !response.value.settings) {
      throw new RuntimeMacroError('the keyboard sent no global settings')
    }
    return response.value.settings
  }

  /** Resolves to the slot the firmware gave the new macro: the lowest free one. */
  async createMacro(name: string): Promise<number> {
    checkName(name)
    await this.call({ case: 'createMacro', value: { name, persist: true } })
    return this.slotOf(name)
  }

  /**
   * The firmware renames by creating the new entry while the old one still holds its slot, so the
   * macro lands in a different slot; the new slot is the result. The steps as they are in RAM are
   * stored with it.
   */
  async renameMacro(oldName: string, newName: string): Promise<number> {
    checkName(oldName)
    checkName(newName)
    await this.call({ case: 'renameMacro', value: { oldName, newName, persist: true } })
    return this.slotOf(newName)
  }

  async deleteMacro(name: string): Promise<void> {
    checkName(name)
    await this.call({ case: 'deleteMacro', value: { name } })
  }

  /** Back to the macro's devicetree default; one that has none is deleted. */
  async resetMacro(slot: number): Promise<void> {
    await this.call({ case: 'resetMacro', value: { slot, persist: false } })
  }

  async setStep(slot: number, stepIndex: number, step: MacroStepInit): Promise<void> {
    checkStep(step)
    await this.call({ case: 'setMacroStep', value: { slot, stepIndex, step, persist: false } })
  }

  async appendStep(slot: number, step: MacroStepInit): Promise<void> {
    checkStep(step)
    await this.call({ case: 'appendMacroStep', value: { slot, step, persist: false } })
  }

  /** Cuts the macro to its first `stepCount` steps, or pads it with zero delays. */
  async setStepCount(slot: number, stepCount: number): Promise<void> {
    if (stepCount > MACRO_LIMITS.steps) throw new RuntimeMacroError(`a macro holds at most ${MACRO_LIMITS.steps} steps`)
    await this.call({ case: 'setMacroStepCount', value: { slot, stepCount, persist: false } })
  }

  /**
   * Makes `steps` the macro's steps, given that the first `unchanged` of them are already in place.
   * Cutting before appending keeps the macro within its byte budget at every request in between.
   */
  async rewriteSteps(slot: number, steps: MacroStepInit[], unchanged: number): Promise<void> {
    const keep = Math.min(unchanged, MACRO_LIMITS.steps)
    const tail = steps.slice(keep)
    tail.forEach(checkStep)
    await this.setStepCount(slot, keep)
    for (const step of tail) await this.appendStep(slot, step)
  }

  async setTapMs(tapMs: number): Promise<void> {
    if (!Number.isInteger(tapMs) || tapMs < 0 || tapMs > MACRO_LIMITS.maxTapMs) {
      throw new RuntimeMacroError(`the tap time must be 0 to ${MACRO_LIMITS.maxTapMs} ms`)
    }
    await this.call({ case: 'setTapMs', value: { tapMs, persist: false } })
  }

  async save(): Promise<void> {
    await this.call({ case: 'saveMacros', value: {} })
  }

  async discard(): Promise<void> {
    await this.call({ case: 'discardMacros', value: {} })
  }

  private async slotOf(name: string): Promise<number> {
    const found = (await this.listMacros()).macros.find((each) => each.name === name)
    if (!found) throw new RuntimeMacroError(`the keyboard does not list "${name}"`)
    return found.slot
  }

  private async call(requestType: RequestType) {
    const request = create(macro.RequestSchema, { requestType })
    const payload = await this.channel.call(toBinary(macro.RequestSchema, request))
    const { responseType } = fromBinary(macro.ResponseSchema, payload)
    if (responseType.case === 'error') throw new RuntimeMacroError(responseType.value.message)
    return responseType
  }
}
