import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import * as combo from '../gen/dax/combo/combo_pb.js'
import type { BindingValue } from '../keymap/params'
import type { FakeSubsystem } from './fake'
import { RUNTIME_COMBO_IDENTIFIER } from './runtime-combo'

interface FakeOptions {
  behaviorIds: Iterable<number>
  /**
   * The combos as a keyboard lists them, played back as listed. One listed as a default is a
   * devicetree default; one written at runtime is a saved record. An overridden one is both, the body
   * shown standing in for the devicetree's, which the keyboard does not list. One listed as empty
   * holds a record this firmware cannot read.
   */
  combos?: combo.Combo[]
  /** The module's global settings; CONFIG_ZMK_DAX_COMBO_MAX_COMBOS is `maxCombo`. */
  settings?: Omit<combo.GlobalSettings, '$typeName'>
  /** Overrides `settings.maxCombo`. */
  maxCombos?: number
  /** Slots holding a saved record this firmware cannot read, as one written by another version would be. */
  unreadable?: number[]
}

interface Body {
  enabled: boolean
  keyPositions: number[]
  layerMask: number
  timeoutMs: number
  requirePriorIdleMs: number
  slowReleaseOverride: combo.SlowReleaseOverride
}

const EINVAL = -22
const ENOENT = -2
const ENODEV = -19
const ERANGE = -34
const EBADMSG = -74
const ENOTSUP = -134

const MAX_POSITIONS = 16
const NAME_BYTES = 63

const truncate = (text: string, maxBytes: number) => {
  let out = text
  while (new TextEncoder().encode(out).length > maxBytes) out = out.slice(0, -1)
  return out
}

/** Everything one slot holds, as the firmware keeps it in a single record. */
interface ComboRecord {
  body: Body
  behavior: BindingValue
  /** Empty shows the default's name, where the slot has a default. */
  name: string
}

/** The three global settings; one nothing was written to follows its default. */
interface Globals {
  timeoutMs?: number
  slowRelease?: boolean
  requirePriorIdleMs?: number
}

const bodyOf = (each: combo.Combo): Body => ({
  enabled: each.enabled,
  keyPositions: [...each.keyPositions],
  layerMask: each.layerMask,
  timeoutMs: each.timeoutMs,
  requirePriorIdleMs: each.requirePriorIdleMs,
  slowReleaseOverride: each.slowReleaseOverride,
})

const bindingOf = ({ behavior }: combo.Combo): BindingValue => ({ behaviorId: behavior?.behaviorId ?? 0, param1: behavior?.param1 ?? 0, param2: behavior?.param2 ?? 0 })

/** A record the firmware keeps but cannot decode: listed as an empty slot until it is written or reset. */
const UNREADABLE = 'unreadable'
type Slot = ComboRecord | typeof UNREADABLE | undefined

const sameSlot = (a: Slot, b: Slot) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The firmware keeps one record per slot (keys, binding and name together) plus three global settings,
 * each in RAM until a save. A slot nothing was written to shows its compile-time default; a reset
 * forgets what was written, and like every other write it waits for the save.
 */
export function createFakeRuntimeCombo(options: FakeOptions): FakeSubsystem {
  const behaviorIds = new Set(options.behaviorIds)
  const maxCombos = options.maxCombos ?? options.settings?.maxCombo ?? 8
  const fromDevicetree = (each: combo.Combo) => each.source === combo.ComboSource.DEFAULT || each.source === combo.ComboSource.OVERRIDDEN
  const defaults = new Map((options.combos ?? []).filter(fromDevicetree).map((each) => [each.index, each]))

  let saved: Slot[] = []
  for (const each of options.combos ?? []) {
    if (each.source === combo.ComboSource.RUNTIME || each.source === combo.ComboSource.OVERRIDDEN) {
      saved[each.index] = { body: bodyOf(each), behavior: bindingOf(each), name: each.name }
    }
    if (each.source === combo.ComboSource.EMPTY) saved[each.index] = UNREADABLE
  }
  for (const slot of options.unreadable ?? []) saved[slot] = UNREADABLE
  let live = [...saved]
  const moduleGlobals = {
    timeoutMs: options.settings?.timeoutMs ?? 50,
    slowRelease: options.settings?.slowRelease ?? false,
    requirePriorIdleMs: options.settings?.requirePriorIdleMs ?? 0,
  }
  let globals: Globals = {}
  let savedGlobals: Globals = {}

  /** A number is the errno the firmware would report. */
  const read = (index: number): ComboRecord | number => {
    if (index >= maxCombos) return EINVAL
    const written = live[index]
    if (written === UNREADABLE) return EBADMSG
    if (written) return written
    const fallback = defaults.get(index)
    return fallback ? { body: bodyOf(fallback), behavior: bindingOf(fallback), name: '' } : ENOENT
  }

  const write = (index: number, record: ComboRecord): number => {
    if (index >= maxCombos) return EINVAL
    if (!behaviorIds.has(record.behavior.behaviorId)) return ENODEV
    if (record.body.keyPositions.some((position) => position > 0xffff)) return ERANGE
    live[index] = record
    return 0
  }

  const message = (index: number): MessageInitShape<typeof combo.ComboSchema> | number => {
    const found = read(index)
    if (found === EBADMSG) return { index, behavior: {}, source: combo.ComboSource.EMPTY }
    if (typeof found === 'number') return found
    const fallback = defaults.get(index)
    const written = !!live[index]
    const { ComboSource } = combo
    const source = fallback ? (written ? ComboSource.OVERRIDDEN : ComboSource.DEFAULT) : written ? ComboSource.RUNTIME : ComboSource.EMPTY
    return {
      index,
      name: truncate(found.name || fallback?.name || '', NAME_BYTES),
      keyPositions: found.body.keyPositions,
      behavior: found.behavior,
      layerMask: found.body.layerMask,
      enabled: found.body.enabled,
      timeoutMs: found.body.timeoutMs,
      requirePriorIdleMs: found.body.requirePriorIdleMs,
      slowReleaseOverride: found.body.slowReleaseOverride,
      source,
    }
  }

  /** What the firmware's fixed-size decoder cannot hold never reaches a handler. */
  const decodes = ({ requestType: type }: combo.Request) =>
    !(type.case === 'setCombo' && type.value.keyPositions.length > MAX_POSITIONS) &&
    !(type.case === 'setComboName' && new TextEncoder().encode(type.value.name).length > NAME_BYTES)

  const status = (text: string, affectedCount = 1): combo.Response['responseType'] => ({
    case: 'status',
    value: create(combo.StatusResponseSchema, { message: text, affectedCount }),
  })

  /** The records and global settings that differ between two states, as the firmware counts them. */
  const differences = (a: Slot[], b: Slot[], ga: Globals, gb: Globals) => {
    let count = 0
    for (let index = 0; index < maxCombos; index++) if (!sameSlot(a[index], b[index])) count++
    for (const key of Object.keys(moduleGlobals) as (keyof Globals)[]) if (ga[key] !== gb[key]) count++
    return count
  }

  const respond = (request: combo.Request): combo.Response['responseType'] | number => {
    const type = request.requestType
    switch (type.case) {
      case 'listCombos': {
        const combos: MessageInitShape<typeof combo.ComboSchema>[] = []
        for (let index = 0; index < maxCombos; index++) {
          const each = message(index)
          if (each === ENOENT) continue
          if (typeof each === 'number') return each
          combos.push(each)
        }
        return { case: 'listCombos', value: create(combo.ListCombosResponseSchema, { combos }) }
      }
      case 'getCombo': {
        const each = message(type.value.index)
        if (typeof each === 'number') return each
        return { case: 'getCombo', value: create(combo.GetComboResponseSchema, { combo: each }) }
      }
      case 'setCombo': {
        const value = type.value
        if (
          value.index >= maxCombos ||
          value.keyPositions.length < 2 ||
          !value.behavior ||
          value.behavior.behaviorId > 0xffff ||
          value.timeoutMs > 0xffff ||
          value.requirePriorIdleMs > 0xffff
        ) {
          return EINVAL
        }
        const body: Body = {
          enabled: value.enabled,
          keyPositions: [...value.keyPositions],
          layerMask: value.layerMask,
          timeoutMs: value.timeoutMs,
          requirePriorIdleMs: value.requirePriorIdleMs,
          slowReleaseOverride: value.slowReleaseOverride,
        }
        const { behaviorId, param1, param2 } = value.behavior
        // The name stays: it is written on its own.
        const current = live[value.index]
        const name = current && current !== UNREADABLE ? current.name : ''
        return write(value.index, { body, behavior: { behaviorId, param1, param2 }, name }) || status('Combo written')
      }
      case 'setComboName': {
        const found = read(type.value.index)
        if (typeof found === 'number') return found
        return write(type.value.index, { ...found, name: type.value.name }) || status('Combo name written')
      }
      case 'deleteCombo': {
        const found = read(type.value.index)
        if (typeof found === 'number') return found
        return write(type.value.index, { ...found, body: { ...found.body, enabled: false } }) || status('Combo disabled')
      }
      case 'resetCombo':
        if (type.value.index >= maxCombos) return EINVAL
        live[type.value.index] = undefined
        return status('Combo reset to default')
      case 'getGlobalSettings': {
        const settings = { ...moduleGlobals, ...globals, maxCombo: maxCombos }
        return { case: 'getGlobalSettings', value: create(combo.GetGlobalSettingsResponseSchema, { settings }) }
      }
      case 'setTimeoutMs':
        if (type.value.timeoutMs === 0 || type.value.timeoutMs > 0xffff) return EINVAL
        globals = { ...globals, timeoutMs: type.value.timeoutMs }
        return status('Runtime combo timeout written')
      case 'setSlowRelease':
        globals = { ...globals, slowRelease: type.value.slowRelease }
        return status('Runtime combo slow release written')
      case 'setRequirePriorIdleMs':
        if (type.value.requirePriorIdleMs > 0xffff) return EINVAL
        globals = { ...globals, requirePriorIdleMs: type.value.requirePriorIdleMs }
        return status('Runtime combo require-prior-idle written')
      case 'save': {
        const written = differences(live, saved, globals, savedGlobals)
        saved = [...live]
        savedGlobals = { ...globals }
        return status('Runtime combo settings saved', written)
      }
      case 'discard': {
        const changed = differences(live, saved, globals, savedGlobals)
        live = [...saved]
        globals = { ...savedGlobals }
        return status('Runtime combo settings discarded', changed)
      }
      case undefined:
        return ENOTSUP
    }
  }

  return {
    identifier: RUNTIME_COMBO_IDENTIFIER,
    restart: () => {
      live = [...saved]
      globals = { ...savedGlobals }
    },
    handle: (payload) => {
      const request = fromBinary(combo.RequestSchema, payload)
      const result = decodes(request) ? respond(request) : 'Failed to decode request'
      const failure = typeof result === 'number' ? `Runtime combo request failed: ${result}` : result
      const responseType: combo.Response['responseType'] =
        typeof failure === 'string' ? { case: 'error', value: create(combo.ErrorResponseSchema, { message: failure }) } : failure
      return toBinary(combo.ResponseSchema, create(combo.ResponseSchema, { responseType }))
    },
  }
}
