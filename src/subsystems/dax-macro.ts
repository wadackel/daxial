import type { MessageInitShape } from '@bufbuild/protobuf'
import * as macro from '../gen/dax/macro/macro_pb.js'
import { cleanName } from '../rpc/clean-name'
import { leavesNothing, type OneofCall, oneofCaller, type SubsystemChannel, SubsystemError, type UnsavedBy } from './channel'

export const DAX_MACRO_IDENTIFIER = 'dax_macro'

export type MacroSummary = macro.MacroSummary
export type MacroDetail = macro.MacroDetail
export type MacroGlobalSettings = macro.MacroGlobalSettings
export type MacroStep = macro.MacroStep
export type MacroStepInit = MessageInitShape<typeof macro.MacroStepSchema>
export const { ErrorCode: MacroErrorCode, MacroSource } = macro
export type MacroErrorCode = macro.ErrorCode
export type MacroSource = macro.MacroSource

/**
 * Sizes the firmware's decoder is built with. A request past any of them is not refused with an
 * error but fails to decode, so each is checked before sending.
 */
export const MACRO_LIMITS = {
  /** `max_size:32` counts the terminator. */
  nameBytes: 31,
  packedKeys: 64,
  maxTapMs: 10000,
} as const

export interface MacroList {
  /** The slots that show a macro. */
  macros: MacroSummary[]
  maxMacroBytes: number
  /** What the firmware accepts as a name, in bytes; usually tighter than the decoder's limit. */
  maxNameLength: number
  slotCount: number
}

const PREFIX = 'Macro request failed: '
const fail = (reason: string) => new SubsystemError(DAX_MACRO_IDENTIFIER, PREFIX, reason)

/** The keyboard refused a request; `code` says why, so a caller never reads the sentence. */
export class DaxMacroError extends SubsystemError {
  readonly code: MacroErrorCode
  constructor(code: MacroErrorCode, reason: string) {
    super(DAX_MACRO_IDENTIFIER, PREFIX, reason)
    this.name = 'DaxMacroError'
    this.code = code
  }
}

export const macroErrorCode = (error: unknown): MacroErrorCode | null => (error instanceof DaxMacroError ? error.code : null)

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
  // oxlint-disable-next-line typescript/no-misused-spread -- the tables are ASCII, one code point per key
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
  if (name === '') throw fail('a macro needs a name')
  if (byteLength(name) > MACRO_LIMITS.nameBytes) throw fail(`a name can be at most ${MACRO_LIMITS.nameBytes} bytes`)
}

const checkStep = (step: MacroStepInit) => {
  const kind = step.step
  if (kind?.case === 'keyTapSequence' && (kind.value.packedKeys?.length ?? 0) > MACRO_LIMITS.packedKeys) {
    throw fail(`a key sequence holds at most ${MACRO_LIMITS.packedKeys} keys; split it into two steps`)
  }
}

const macroUnsaved = () => DAX_MACRO_IDENTIFIER

/** What each macro request leaves for Save: every change waits for it, creating and deleting included. */
export const MACRO_UNSAVED: UnsavedBy<macro.Request> = {
  listMacros: leavesNothing,
  getMacro: leavesNothing,
  getMacroGlobalSettings: leavesNothing,
  createMacro: macroUnsaved,
  renameMacro: macroUnsaved,
  deleteMacro: macroUnsaved,
  resetMacro: macroUnsaved,
  setMacroStep: macroUnsaved,
  appendMacroStep: macroUnsaved,
  setMacroStepCount: macroUnsaved,
  setTapMs: macroUnsaved,
  saveMacros: leavesNothing,
  discardMacros: leavesNothing,
}

/**
 * Macros live in fixed slots, the number a key binding plays. Every change, creating, renaming and
 * deleting a macro included, is written to RAM, then persisted by `save` or reverted by `discard`.
 */
export class DaxMacroApi {
  private readonly call: OneofCall<macro.Request, macro.Response>
  constructor(channel: SubsystemChannel) {
    this.call = oneofCaller({
      channel,
      subsystem: DAX_MACRO_IDENTIFIER,
      prefix: PREFIX,
      request: macro.RequestSchema,
      response: macro.ResponseSchema,
      unsaved: MACRO_UNSAVED,
      refusal: ({ code, message }) => new DaxMacroError(code, message),
    })
  }

  async listMacros(): Promise<MacroList> {
    const { macros, maxMacroBytes, maxNameLength, slotCount } = await this.call({ case: 'listMacros', value: {} }, 'listMacros')
    return { macros: macros.map((each) => ({ ...each, name: cleanName(each.name) })), maxMacroBytes, maxNameLength, slotCount }
  }

  async getMacro(slot: number): Promise<MacroDetail> {
    const { macro: detail } = await this.call({ case: 'getMacro', value: { slot } }, 'getMacro')
    if (!detail) throw fail('the keyboard sent no macro')
    return { ...detail, name: cleanName(detail.name) }
  }

  async getGlobalSettings(): Promise<MacroGlobalSettings> {
    const { settings } = await this.call({ case: 'getMacroGlobalSettings', value: {} }, 'getMacroGlobalSettings')
    if (!settings) throw fail('the keyboard sent no global settings')
    return settings
  }

  /** Resolves to the slot the keyboard gave the new macro. */
  async createMacro(typed: string): Promise<number> {
    const name = cleanName(typed)
    checkName(name)
    return (await this.call({ case: 'createMacro', value: { name } }, 'status')).affectedCount
  }

  /** The macro keeps its slot, so whatever plays it keeps playing it. */
  async renameMacro(slot: number, typed: string): Promise<void> {
    const name = cleanName(typed)
    checkName(name)
    await this.call({ case: 'renameMacro', value: { slot, name } }, 'status')
  }

  /** A macro that comes with the devicetree cannot be deleted, only reset. */
  async deleteMacro(slot: number): Promise<void> {
    await this.call({ case: 'deleteMacro', value: { slot } }, 'status')
  }

  /** Back to the slot's devicetree default, or to nothing. */
  async resetMacro(slot: number): Promise<void> {
    await this.call({ case: 'resetMacro', value: { slot } }, 'status')
  }

  async setStep(slot: number, stepIndex: number, step: MacroStepInit): Promise<void> {
    checkStep(step)
    await this.call({ case: 'setMacroStep', value: { slot, stepIndex, step } }, 'status')
  }

  async appendStep(slot: number, step: MacroStepInit): Promise<void> {
    checkStep(step)
    await this.call({ case: 'appendMacroStep', value: { slot, step } }, 'status')
  }

  /** Cuts the macro to its first `stepCount` steps. */
  async setStepCount(slot: number, stepCount: number): Promise<void> {
    await this.call({ case: 'setMacroStepCount', value: { slot, stepCount } }, 'status')
  }

  /**
   * Makes `steps` the macro's steps, given that the first `unchanged` of them are already in place.
   * Cutting before appending keeps the macro within its byte budget at every request in between.
   */
  async rewriteSteps(slot: number, steps: MacroStepInit[], unchanged: number): Promise<void> {
    const tail = steps.slice(unchanged)
    tail.forEach(checkStep)
    await this.setStepCount(slot, unchanged)
    for (const step of tail) await this.appendStep(slot, step)
  }

  async setTapMs(tapMs: number): Promise<void> {
    if (!Number.isInteger(tapMs) || tapMs < 0 || tapMs > MACRO_LIMITS.maxTapMs) {
      throw fail(`the tap time must be 0 to ${MACRO_LIMITS.maxTapMs} ms`)
    }
    await this.call({ case: 'setTapMs', value: { tapMs } }, 'status')
  }

  /** How many records it wrote: macro slots and the tap time. */
  async save(): Promise<number> {
    return (await this.call({ case: 'saveMacros', value: {} }, 'status')).affectedCount
  }

  /** How many records it put back: macro slots and the tap time. */
  async discard(): Promise<number> {
    return (await this.call({ case: 'discardMacros', value: {} }, 'status')).affectedCount
  }
}
