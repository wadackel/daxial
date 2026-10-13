import * as combo from '../gen/cormoran/runtime_combo/runtime_combo_pb.js'
import type { BindingValue } from '../keymap/params'
import { oneofCaller, refusedAsNull, type SubsystemChannel, SubsystemError } from './channel'

export const RUNTIME_COMBO_IDENTIFIER = 'cormoran__runtime_combo'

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
  /** A list response holds this many; the firmware does not check before filling it. */
  combosPerList: 16,
  maxMs: 65535,
} as const

/** Everything a slot holds except its name, which is written separately. */
export interface ComboConfig {
  keyPositions: number[]
  binding: BindingValue
  /** Bit n is the nth layer in keymap order; 0 means every layer. */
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
  /** One entry per slot the firmware has; null where nothing was ever stored and no default exists. */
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

/** A slot the firmware lists but that holds no combo: an erased record with no default behind it. */
export const isEmptyCombo = (source: Combo | null): boolean => !source || source.keyPositions.length === 0

const byteLength = (text: string) => new TextEncoder().encode(text).length

const isUint = (value: number, max: number) => Number.isInteger(value) && value >= 0 && value <= max

/** Every setter writes RAM only; `save` persists and `discard` reverts, like the keymap. */
export class RuntimeComboApi {
  private readonly call: ReturnType<typeof oneofCaller<combo.Request, combo.Response>>
  constructor(channel: SubsystemChannel) {
    this.call = oneofCaller({ channel, subsystem: RUNTIME_COMBO_IDENTIFIER, prefix: PREFIX, request: combo.RequestSchema, response: combo.ResponseSchema })
  }

  async getGlobalSettings(): Promise<ComboGlobalSettings> {
    const response = await this.call({ case: 'getGlobalSettings', value: {} })
    if (response.case !== 'getGlobalSettings' || !response.value.settings) {
      throw fail('the keyboard sent no global settings')
    }
    return response.value.settings
  }

  async listSlots(): Promise<ComboSlots> {
    const settings = await this.getGlobalSettings()
    const slots: (Combo | null)[] = Array.from({ length: settings.maxCombo }, () => null)
    for (const each of await this.listCombos(settings.maxCombo)) {
      if (each.index < slots.length) slots[each.index] = each
    }
    return { settings, slots }
  }

  async getCombo(index: number): Promise<Combo | null> {
    const response = await refusedAsNull(this.call({ case: 'getCombo', value: { index } }))
    return response?.case === 'getCombo' ? (response.value.combo ?? null) : null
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
    await this.call({
      case: 'setCombo',
      value: {
        index,
        keyPositions,
        behavior: binding,
        layerMask: config.layerMask,
        enabled: config.enabled,
        persist: false,
        timeoutMs,
        requirePriorIdleMs,
        slowReleaseOverride: config.slowReleaseOverride,
      },
    })
  }

  /** An empty name shows the firmware default's name again, where the slot has one. */
  async setComboName(index: number, name: string): Promise<void> {
    if (byteLength(name) > COMBO_LIMITS.nameBytes) {
      throw fail(`a name can be at most ${COMBO_LIMITS.nameBytes} bytes`)
    }
    await this.call({ case: 'setComboName', value: { index, name, persist: false } })
  }

  /** The firmware keeps the slot and turns the combo off, so a default underneath stays hidden. */
  async deleteCombo(index: number): Promise<void> {
    await this.call({ case: 'deleteCombo', value: { index, persist: false } })
  }

  /**
   * Erases what is stored for the slot, leaving its firmware default or nothing. The firmware writes
   * this to flash at once, and with it every combo's keys and name as they are in RAM, but not the
   * bindings. A discard after that would leave edited combos without a binding and unreadable, so
   * the rest is saved too: a reset stores every combo edit made so far.
   */
  async resetCombo(index: number): Promise<void> {
    await this.call({ case: 'resetCombo', value: { index } })
    await this.save()
  }

  async setTimeoutMs(timeoutMs: number): Promise<void> {
    if (!isUint(timeoutMs, COMBO_LIMITS.maxMs) || timeoutMs === 0) throw fail(`the timeout must be 1 to ${COMBO_LIMITS.maxMs} ms`)
    await this.call({ case: 'setTimeoutMs', value: { timeoutMs, persist: false } })
  }

  async setSlowRelease(slowRelease: boolean): Promise<void> {
    await this.call({ case: 'setSlowRelease', value: { slowRelease, persist: false } })
  }

  async setRequirePriorIdleMs(requirePriorIdleMs: number): Promise<void> {
    if (!isUint(requirePriorIdleMs, COMBO_LIMITS.maxMs)) throw fail(`the idle time must be 0 to ${COMBO_LIMITS.maxMs} ms`)
    await this.call({ case: 'setRequirePriorIdleMs', value: { requirePriorIdleMs, persist: false } })
  }

  async save(): Promise<void> {
    await this.call({ case: 'save', value: {} })
  }

  async discard(): Promise<void> {
    await this.call({ case: 'discard', value: {} })
  }

  private async listCombos(maxCombo: number): Promise<Combo[]> {
    if (maxCombo <= COMBO_LIMITS.combosPerList) {
      const response = await this.call({ case: 'listCombos', value: {} })
      return response.case === 'listCombos' ? response.value.combos : []
    }
    const combos: Combo[] = []
    for (let index = 0; index < maxCombo; index++) {
      const each = await this.getCombo(index)
      if (each) combos.push(each)
    }
    return combos
  }

}
