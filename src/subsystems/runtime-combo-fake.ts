import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import * as combo from '../gen/dax/combo/combo_pb.js'
import type { BindingValue } from '../keymap/params'
import type { FakeSubsystem } from './fake'
import { RUNTIME_COMBO_IDENTIFIER } from './runtime-combo'

/** One child of a `dax,runtime-combo-defaults` devicetree node. */
export interface FakeComboDefault {
  slot: number
  name: string
  keyPositions: number[]
  /** Positions in keymap order, as the devicetree `layers` property lists them. */
  layers: number[]
  behavior: BindingValue
  /** 0 or absent follows the global setting. */
  requirePriorIdleMs?: number
}

/** The five combos dax6 declares, bound to whatever ids the seeded keyboard gives their behaviors. */
export function dax6ComboDefaults(behaviors: { id: number; displayName: string }[]): FakeComboDefault[] {
  const idOf = (displayName: string) => behaviors.find((behavior) => behavior.displayName === displayName)?.id
  const momentary = idOf('Momentary Layer')
  const toggle = idOf('Toggle Layer')
  const keyPress = idOf('Key Press')
  const TAB = 0x07002b
  const declared: (Omit<FakeComboDefault, 'behavior' | 'layers'> & { behaviorId: number | undefined; param1: number })[] = [
    { slot: 0, name: 'to_device', keyPositions: [0, 29], behaviorId: momentary, param1: 7 },
    { slot: 1, name: 'kl_scroll', keyPositions: [20, 21], behaviorId: momentary, param1: 6 },
    { slot: 2, name: 'to_device_left', keyPositions: [0, 12, 24], behaviorId: toggle, param1: 7 },
    { slot: 3, name: 'to_device_right', keyPositions: [11, 23, 37], behaviorId: toggle, param1: 7 },
    { slot: 4, name: 'er_tab', keyPositions: [3, 4], behaviorId: keyPress, param1: TAB, requirePriorIdleMs: 150 },
  ]
  return declared.flatMap(({ behaviorId, param1, ...rest }) =>
    behaviorId === undefined ? [] : [{ ...rest, layers: [0, 1], behavior: { behaviorId, param1, param2: 0 } }],
  )
}

interface FakeOptions {
  behaviorIds: Iterable<number>
  defaults?: FakeComboDefault[]
  /** CONFIG_ZMK_DAX_COMBO_MAX_COMBOS. */
  maxCombos?: number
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
const ENOTSUP = -134

const MAX_POSITIONS = 16
const NAME_BYTES = 63

/**
 * A custom-settings array: it starts empty, grows to cover the highest index written, and a persisting
 * write or a save stores the whole array, not one element.
 */
function settingArray<T>(empty: T) {
  let live: T[] = []
  let saved: T[] = []
  return {
    size: () => live.length,
    /** Undefined past the end, which the firmware reports as "no such entry". */
    read: (index: number): T | undefined => live[index],
    write(index: number, value: T, persist: boolean) {
      while (live.length <= index) live.push(empty)
      live[index] = value
      if (persist) saved = [...live]
    },
    save: () => void (saved = [...live]),
    discard: () => void (live = [...saved]),
  }
}

const truncate = (text: string, maxBytes: number) => {
  let out = text
  while (new TextEncoder().encode(out).length > maxBytes) out = out.slice(0, -1)
  return out
}

/**
 * The firmware keeps a combo in three parallel arrays (body, name, behavior) plus three global
 * settings, each with a live and a saved copy. Compile-time defaults sit underneath and show through
 * wherever the body is absent or erased.
 */
export function createFakeRuntimeCombo(options: FakeOptions): FakeSubsystem {
  const behaviorIds = new Set(options.behaviorIds)
  const maxCombos = options.maxCombos ?? 8
  const defaults = new Map((options.defaults ?? []).map((each) => [each.slot, each]))
  const defaultUpperBound = Math.max(0, ...[...defaults.keys()].map((slot) => slot + 1))

  const bodies = settingArray<Body | null>(null)
  const names = settingArray('')
  const behaviors = settingArray<BindingValue>({ behaviorId: 0, param1: 0, param2: 0 })
  const moduleGlobals = { timeoutMs: 50, slowRelease: false, requirePriorIdleMs: 0 }
  let globals = { ...moduleGlobals }
  let savedGlobals = { ...moduleGlobals }

  const defaultBody = (each: FakeComboDefault): Body => ({
    enabled: true,
    keyPositions: each.keyPositions,
    layerMask: each.layers.reduce((mask, layer) => mask + 2 ** layer, 0),
    timeoutMs: 0,
    requirePriorIdleMs: each.requirePriorIdleMs ?? 0,
    slowReleaseOverride: combo.SlowReleaseOverride.INHERIT,
  })

  /** A number is the errno the firmware would report. */
  const read = (index: number): { body: Body | null; behavior: BindingValue | null } | number => {
    if (index >= maxCombos) return EINVAL
    const fallback = defaults.get(index)
    const body = bodies.read(index)
    if (body === undefined && !fallback) return ENOENT
    if (!body) return fallback ? { body: defaultBody(fallback), behavior: fallback.behavior } : { body: null, behavior: null }
    // The behavior array is saved and discarded on its own, so it can end up shorter than the bodies.
    const behavior = behaviors.read(index)
    if (!behavior) return ENOENT
    if (!behaviorIds.has(behavior.behaviorId)) return ENODEV
    return { body, behavior }
  }

  const write = (index: number, body: Body, behavior: BindingValue | null, persist: boolean): number => {
    if (index >= maxCombos) return EINVAL
    if (!behavior || !behaviorIds.has(behavior.behaviorId)) return ENODEV
    if (body.keyPositions.some((position) => position > 0xffff)) return ERANGE
    bodies.write(index, body, persist)
    behaviors.write(index, behavior, persist)
    if (names.size() <= index) names.write(index, '', persist)
    return 0
  }

  const message = (index: number): MessageInitShape<typeof combo.ComboSchema> | number => {
    const found = read(index)
    if (typeof found === 'number') return found
    const fallback = defaults.get(index)
    const stored = !!bodies.read(index)
    const { ComboSource } = combo
    const source = fallback ? (stored ? ComboSource.OVERRIDDEN : ComboSource.DEFAULT) : stored ? ComboSource.RUNTIME : ComboSource.EMPTY
    return {
      index,
      name: truncate(names.read(index) || fallback?.name || '', NAME_BYTES),
      keyPositions: found.body?.keyPositions ?? [],
      behavior: found.behavior ?? {},
      layerMask: found.body?.layerMask ?? 0,
      enabled: found.body?.enabled ?? false,
      timeoutMs: found.body?.timeoutMs ?? 0,
      requirePriorIdleMs: found.body?.requirePriorIdleMs ?? 0,
      slowReleaseOverride: found.body?.slowReleaseOverride ?? combo.SlowReleaseOverride.INHERIT,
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

  const respond = (request: combo.Request): combo.Response['responseType'] | number => {
    const type = request.requestType
    switch (type.case) {
      case 'listCombos': {
        const combos: MessageInitShape<typeof combo.ComboSchema>[] = []
        const count = Math.min(Math.max(bodies.size(), defaultUpperBound), maxCombos)
        for (let index = 0; index < count; index++) {
          const each = message(index)
          if (each === ENOENT) continue
          if (typeof each === 'number') return each
          combos.push(each)
        }
        // The firmware fills a 16-entry response without checking; past that it corrupts memory.
        if (combos.length > 16) throw new Error('The fake combo list overflowed, as the firmware would.')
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
        return write(value.index, body, { behaviorId, param1, param2 }, value.persist) || status('Combo written')
      }
      case 'setComboName':
        if (type.value.index >= maxCombos) return EINVAL
        names.write(type.value.index, type.value.name, type.value.persist)
        return status('Combo name written')
      case 'deleteCombo': {
        const found = read(type.value.index)
        if (typeof found === 'number') return found
        if (!found.body) return ENODEV
        return write(type.value.index, { ...found.body, enabled: false }, found.behavior, type.value.persist) || status('Combo disabled')
      }
      case 'resetCombo':
        if (type.value.index >= maxCombos) return EINVAL
        bodies.write(type.value.index, null, true)
        names.write(type.value.index, '', true)
        return status('Combo reset to default')
      case 'getGlobalSettings': {
        const settings = { ...globals, maxCombo: maxCombos }
        return { case: 'getGlobalSettings', value: create(combo.GetGlobalSettingsResponseSchema, { settings }) }
      }
      case 'setTimeoutMs':
        if (type.value.timeoutMs === 0 || type.value.timeoutMs > 0xffff) return EINVAL
        globals = { ...globals, timeoutMs: type.value.timeoutMs }
        if (type.value.persist) savedGlobals = { ...savedGlobals, timeoutMs: type.value.timeoutMs }
        return status('Runtime combo timeout written')
      case 'setSlowRelease':
        globals = { ...globals, slowRelease: type.value.slowRelease }
        if (type.value.persist) savedGlobals = { ...savedGlobals, slowRelease: type.value.slowRelease }
        return status('Runtime combo slow release written')
      case 'setRequirePriorIdleMs':
        if (type.value.requirePriorIdleMs > 0xffff) return EINVAL
        globals = { ...globals, requirePriorIdleMs: type.value.requirePriorIdleMs }
        if (type.value.persist) savedGlobals = { ...savedGlobals, requirePriorIdleMs: type.value.requirePriorIdleMs }
        return status('Runtime combo require-prior-idle written')
      case 'save':
        for (const array of [bodies, names, behaviors]) array.save()
        savedGlobals = { ...globals }
        return status('Runtime combo settings saved', bodies.size() + names.size() + behaviors.size() + 3)
      case 'discard':
        for (const array of [bodies, names, behaviors]) array.discard()
        globals = { ...savedGlobals }
        return status('Runtime combo settings discarded', bodies.size() + names.size() + behaviors.size() + 3)
      default:
        return ENOTSUP
    }
  }

  return {
    identifier: RUNTIME_COMBO_IDENTIFIER,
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
