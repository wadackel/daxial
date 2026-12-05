import * as combo from '../gen/dax/combo/combo_pb.js'
import { cleanName } from '../rpc/clean-name'
import type { BindingValue } from '../keymap/params'
import { leavesNothing, type OneofCall, oneofCaller, type SubsystemChannel, SubsystemError, type UnsavedBy } from './channel'

export const RUNTIME_COMBO_IDENTIFIER = 'dax_combo'

export type Combo = combo.Combo
export type ComboGlobalSettings = combo.GlobalSettings
export const { ComboSource, SlowReleaseOverride } = combo
export type ComboSource = combo.ComboSource
export type SlowReleaseOverride = combo.SlowReleaseOverride

/**
 * Sizes the firmware's decoder is built with. A request past any of them is not refused with an
 * error but fails to decode, so each is checked before sending.
 */
export const COMBO_LIMITS = {
  /** `max_size:64` counts the terminator. */
  nameBytes: 63,
  minKeyPositions: 2,
  maxKeyPositions: 16,
  /** A list response holds this many; the firmware build refuses more slots than this. */
  combosPerList: 16,
  maxMs: 65535,
} as const

/** Everything a slot holds except its name, which is written separately. */
export interface ComboConfig {
  keyPositions: number[]
  binding: BindingValue
  /** Bit n is the layer with id n; 0 means every layer. */
  layerMask: number
  enabled: boolean
  /** 0 follows the global timeout. */
  timeoutMs: number
  /** 0 follows the global setting. */
  requirePriorIdleMs: number
  slowReleaseOverride: SlowReleaseOverride
}

export interface ComboSlots {
  settings: ComboGlobalSettings
  /** One entry per slot the firmware has; null where nothing is written and no default exists. */
  slots: (Combo | null)[]
}

const PREFIX = 'Combo request failed: '
const fail = (reason: string) => new SubsystemError(RUNTIME_COMBO_IDENTIFIER, PREFIX, reason)

export const comboConfigOf = (source: Combo): ComboConfig => ({
  keyPositions: [...source.keyPositions],
  binding: {
    behaviorId: source.behavior?.behaviorId ?? 0,
    param1: source.behavior?.param1 ?? 0,
    param2: source.behavior?.param2 ?? 0,
  },
  layerMask: source.layerMask,
  enabled: source.enabled,
  timeoutMs: source.timeoutMs,
  requirePriorIdleMs: source.requirePriorIdleMs,
  slowReleaseOverride: source.slowReleaseOverride,
})

/** A slot that holds no combo: nothing there, or a stored record this firmware cannot read. Either is free to use. */
export const isEmptyCombo = (source: Combo | null): boolean => !source || source.keyPositions.length === 0

const byteLength = (text: string) => new TextEncoder().encode(text).length

const isUint = (value: number, max: number) => Number.isInteger(value) && value >= 0 && value <= max

const comboUnsaved = () => RUNTIME_COMBO_IDENTIFIER

/** What each combo request leaves for Save: every change waits for it, a reset and a delete included. */
export const COMBO_UNSAVED: UnsavedBy<combo.Request> = {
  getGlobalSettings: leavesNothing,
  listCombos: leavesNothing,
  getCombo: leavesNothing,
  setCombo: comboUnsaved,
  setComboName: comboUnsaved,
  deleteCombo: comboUnsaved,
  resetCombo: comboUnsaved,
  setTimeoutMs: comboUnsaved,
  setSlowRelease: comboUnsaved,
  setRequirePriorIdleMs: comboUnsaved,
  save: leavesNothing,
  discard: leavesNothing,
}

/** Every request writes RAM only, a reset included; `save` persists and `discard` reverts, like the keymap. */
export class RuntimeComboApi {
  private readonly call: OneofCall<combo.Request, combo.Response>
  constructor(channel: SubsystemChannel) {
    this.call = oneofCaller({
      channel,
      subsystem: RUNTIME_COMBO_IDENTIFIER,
      prefix: PREFIX,
      request: combo.RequestSchema,
      response: combo.ResponseSchema,
      unsaved: COMBO_UNSAVED,
    })
  }

  async getGlobalSettings(): Promise<ComboGlobalSettings> {
    const { settings } = await this.call({ case: 'getGlobalSettings', value: {} }, 'getGlobalSettings')
    if (!settings) throw fail('the keyboard sent no global settings')
    return settings
  }

  /**
   * Every slot from one list. The firmware also answers for a single slot, but it refuses an empty one
   * with a sentence and no code, which cannot be told from any other refusal.
   */
  async listSlots(): Promise<ComboSlots> {
    const settings = await this.getGlobalSettings()
    if (settings.maxCombo > COMBO_LIMITS.combosPerList) {
      throw fail(`the keyboard has ${settings.maxCombo} combo slots, more than one list holds`)
    }
    const { combos } = await this.call({ case: 'listCombos', value: {} }, 'listCombos')
    const slots: (Combo | null)[] = Array.from({ length: settings.maxCombo }, () => null)
    for (const each of combos) {
      if (each.index < slots.length) slots[each.index] = { ...each, name: cleanName(each.name) }
    }
    return { settings, slots }
  }

  async setCombo(index: number, config: ComboConfig): Promise<void> {
    const { keyPositions, binding, timeoutMs, requirePriorIdleMs } = config
    if (keyPositions.length < COMBO_LIMITS.minKeyPositions || keyPositions.length > COMBO_LIMITS.maxKeyPositions) {
      throw fail(
        `a combo takes ${COMBO_LIMITS.minKeyPositions} to ${COMBO_LIMITS.maxKeyPositions} keys, not ${keyPositions.length}`,
      )
    }
    if (new Set(keyPositions).size !== keyPositions.length) throw fail('a key is listed twice')
    if (!keyPositions.every((position) => isUint(position, 0xffff))) throw fail('a key position is out of range')
    if (!isUint(timeoutMs, COMBO_LIMITS.maxMs) || !isUint(requirePriorIdleMs, COMBO_LIMITS.maxMs)) {
      throw fail(`a time must be 0 to ${COMBO_LIMITS.maxMs} ms`)
    }
    await this.call(
      {
        case: 'setCombo',
        value: {
          index,
          keyPositions,
          behavior: binding,
          layerMask: config.layerMask,
          enabled: config.enabled,
          timeoutMs,
          requirePriorIdleMs,
          slowReleaseOverride: config.slowReleaseOverride,
        },
      },
      'status',
    )
  }

  /** An empty name shows the firmware default's name again, where the slot has one. */
  async setComboName(index: number, typed: string): Promise<void> {
    const name = cleanName(typed)
    if (byteLength(name) > COMBO_LIMITS.nameBytes) {
      throw fail(`a name can be at most ${COMBO_LIMITS.nameBytes} bytes`)
    }
    await this.call({ case: 'setComboName', value: { index, name } }, 'status')
  }

  /** The firmware keeps the slot and turns the combo off, so a default underneath stays hidden. */
  async deleteCombo(index: number): Promise<void> {
    await this.call({ case: 'deleteCombo', value: { index } }, 'status')
  }

  /** Forgets what was written to the slot, so its firmware default (or nothing) shows again. */
  async resetCombo(index: number): Promise<void> {
    await this.call({ case: 'resetCombo', value: { index } }, 'status')
  }

  async setTimeoutMs(timeoutMs: number): Promise<void> {
    if (!isUint(timeoutMs, COMBO_LIMITS.maxMs) || timeoutMs === 0) throw fail(`the timeout must be 1 to ${COMBO_LIMITS.maxMs} ms`)
    await this.call({ case: 'setTimeoutMs', value: { timeoutMs } }, 'status')
  }

  async setSlowRelease(slowRelease: boolean): Promise<void> {
    await this.call({ case: 'setSlowRelease', value: { slowRelease } }, 'status')
  }

  async setRequirePriorIdleMs(requirePriorIdleMs: number): Promise<void> {
    if (!isUint(requirePriorIdleMs, COMBO_LIMITS.maxMs)) throw fail(`the idle time must be 0 to ${COMBO_LIMITS.maxMs} ms`)
    await this.call({ case: 'setRequirePriorIdleMs', value: { requirePriorIdleMs } }, 'status')
  }

  /** Resolves with the number of records the keyboard wrote: only what changed since the last save. */
  async save(): Promise<number> {
    return (await this.call({ case: 'save', value: {} }, 'status')).affectedCount
  }

  async discard(): Promise<void> {
    await this.call({ case: 'discard', value: {} }, 'status')
  }
}
