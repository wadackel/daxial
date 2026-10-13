import { clone, create, fromBinary, toBinary } from '@bufbuild/protobuf'
import * as macro from '../gen/cormoran/runtime_macro/runtime_macro_pb.js'
import { KEYCODES } from '../keys/keycodes'
import type { FakeSubsystem } from './fake'
import { type MacroStepInit, RUNTIME_MACRO_IDENTIFIER } from './runtime-macro'

/** A `cormoran,runtime-macro-default` node: the firmware creates it at boot and a reset returns to it. */
export interface FakeMacroDefault {
  name: string
  steps: MacroStepInit[]
}

const ESCAPE_USAGE = 0x29

/**
 * The one macro dax6 declares, as the firmware encodes it: a `&kp` tap inside the packed range
 * joins a key sequence, and one outside it (Lang2) stays a behavior step.
 */
export function dax6MacroDefaults(behaviors: { id: number; displayName: string }[]): FakeMacroDefault[] {
  const keyPress = behaviors.find((behavior) => behavior.displayName === 'Key Press')?.id
  const lang2 = KEYCODES.find((keycode) => keycode.names.includes('LANG2'))?.value
  if (keyPress === undefined || lang2 === undefined) return []
  return [
    {
      name: 'esc_lang2',
      steps: [
        { step: { case: 'keyTapSequence', value: { packedKeys: Uint8Array.of(ESCAPE_USAGE) } } },
        { step: { case: 'tap', value: { behaviorId: keyPress, param1: lang2, param2: 0 } } },
      ],
    },
  ]
}

interface FakeOptions {
  behaviorIds: Iterable<number>
  /** The id of `&kp`, which the firmware reports so a client can build key steps. */
  keyPressBehaviorId?: number
  defaults?: FakeMacroDefault[]
  /** CONFIG_ZMK_RUNTIME_MACRO_COUNT. */
  count?: number
  /** CONFIG_ZMK_RUNTIME_MACRO_POOL_BYTES. */
  poolBytes?: number
}

interface Stored {
  name: string
  steps: macro.MacroStep[]
}

interface Entry extends Stored {
  /** Not on flash as it is: written since the last save or discard, or a default that was never saved. */
  dirty: boolean
  /** The record on flash; null for a macro that was never stored. */
  persisted: Stored | null
}

const ENOENT = -2
const EEXIST = -17
const ENODEV = -19
const EINVAL = -22
const ENOSPC = -28
const ERANGE = -34
const ENAMETOOLONG = -91
const ENOTSUP = -134

const MAX_BYTES = 256
const NAME_MAX_LEN = 24
const QUEUE_SIZE = 64
const RPC_MAX_STEPS = 64
const KEY_PREFIX = 'macro/'
const DECODER_NAME_BYTES = 31
const DECODER_PACKED_KEYS = 64
const ERROR_BYTES = 95

const UNBOUND = 'No macro bound to that slot - create one first with CreateMacro, then read its assigned slot from the macro list'

const LIFECYCLE_ERRORS: Record<number, string> = {
  [EEXIST]: 'A macro with that name already exists',
  [ENOENT]: 'No macro with that name',
  [ENOSPC]: 'No space for another macro: delete one, or free the pool',
  [EINVAL]: 'Invalid macro name',
}

const byteLength = (text: string) => new TextEncoder().encode(text).length

const uvarSize = (value: number) => {
  let size = 1
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) size++
  return size
}

const bindingOf = ({ step }: macro.MacroStep) => (step.case === 'down' || step.case === 'up' || step.case === 'tap' ? step.value : null)

/** Bytes a step takes in the stored stream: an opcode, then varints (and the packed keys themselves). */
const stepSize = (each: macro.MacroStep): number => {
  const binding = bindingOf(each)
  if (binding) return 1 + uvarSize(binding.behaviorId) + uvarSize(binding.param1) + uvarSize(binding.param2)
  if (each.step.case === 'delay') return 1 + uvarSize(each.step.value.delayMs)
  if (each.step.case === 'keyTapSequence') return 1 + uvarSize(each.step.value.packedKeys.length) + each.step.value.packedKeys.length
  return 1
}

/** A stored macro always starts with a format version byte. */
const bodySize = (steps: macro.MacroStep[]) => steps.reduce((size, each) => size + stepSize(each), 1)

const copy = ({ name, steps }: Stored): Stored => ({ name, steps: steps.map((each) => clone(macro.MacroStepSchema, each)) })

/**
 * Macros live in a fixed set of slots; the slot number is what a key binding plays. Each entry is
 * `[key][body]` in one shared byte pool, with a record on flash once stored.
 */
export function createFakeRuntimeMacro(options: FakeOptions): FakeSubsystem {
  const behaviorIds = new Set(options.behaviorIds)
  const poolBytes = options.poolBytes ?? 1024
  const slots: (Entry | null)[] = Array.from({ length: options.count ?? 8 }, () => null)
  const moduleTapMs = 30
  let tapMs = moduleTapMs
  let savedTapMs = moduleTapMs

  const poolUsed = (entries: Stored[]) =>
    entries.reduce((used, each) => used + KEY_PREFIX.length + byteLength(each.name) + 1 + bodySize(each.steps), 0)
  const live = () => slots.filter((entry) => entry !== null)
  const slotNamed = (name: string) => slots.findIndex((entry) => entry?.name === name)

  /** What the firmware checks before it stores a body. */
  const validate = (steps: macro.MacroStep[]): number => {
    let queued = 0
    for (const each of steps) {
      const binding = bindingOf(each)
      if (binding) {
        if (binding.behaviorId > 0xffff) return ERANGE
        if (!behaviorIds.has(binding.behaviorId)) return ENODEV
      } else if (each.step.case === 'keyTapSequence') {
        for (const packed of each.step.value.packedKeys) {
          const usage = packed & 0x7f
          if (usage < 0x04 || usage > 0x38) return EINVAL
        }
        queued += each.step.value.packedKeys.length - 1
      } else if (each.step.case !== 'delay') {
        return EINVAL
      }
      if (++queued > QUEUE_SIZE) return ENOSPC
    }
    return bodySize(steps) > MAX_BYTES ? ENOSPC : 0
  }

  const store = (entry: Entry, steps: macro.MacroStep[], persist: boolean): number => {
    const invalid = validate(steps)
    if (invalid) return invalid
    const others = live().filter((each) => each !== entry)
    if (poolUsed([...others, { name: entry.name, steps }]) > poolBytes) return ENOSPC
    entry.steps = steps
    entry.dirty = !persist
    if (persist) entry.persisted = copy(entry)
    return 0
  }

  const createEntry = (name: string, steps: macro.MacroStep[], persist: boolean): number => {
    if (name === '') return EINVAL
    const invalid = validate(steps)
    if (invalid) return invalid
    if (byteLength(name) > NAME_MAX_LEN) return ENAMETOOLONG
    if (slotNamed(name) >= 0) return EEXIST
    const free = slots.indexOf(null)
    if (free < 0) return ENOSPC
    const entry: Entry = { name, steps: [], dirty: !persist, persisted: null }
    if (poolUsed([...live(), entry]) > poolBytes) return ENOSPC
    slots[free] = entry
    const stored = store(entry, steps, persist)
    if (stored) slots[free] = null
    return stored
  }

  const defaultSteps = new Map((options.defaults ?? []).map(({ name, steps }) => [name, steps.map((each) => create(macro.MacroStepSchema, each))]))
  for (const [name, steps] of defaultSteps) {
    const failed = createEntry(name, steps.map((each) => clone(macro.MacroStepSchema, each)), false)
    if (failed) throw new Error(`default macro "${name}" does not fit this fake: ${failed}`)
  }

  /** A number is an errno; a string is an error the firmware words itself. */
  const entryAt = (slot: number): Entry | string => {
    if (slot >= slots.length) return 'Slot out of range'
    return slots[slot] ?? UNBOUND
  }

  const status = (message: string, affectedCount = 1): macro.Response['responseType'] => ({
    case: 'status',
    value: create(macro.StatusResponseSchema, { message, affectedCount }),
  })

  const respond = (request: macro.Request): macro.Response['responseType'] | number | string => {
    const type = request.requestType
    switch (type.case) {
      case 'listMacros': {
        const macros = slots.flatMap((entry, slot) =>
          entry ? [{ slot, name: entry.name, encodedSize: bodySize(entry.steps), hasUnsavedChanges: entry.dirty }] : [],
        )
        const list = { macros, maxMacroBytes: MAX_BYTES, maxNameLength: NAME_MAX_LEN }
        return { case: 'listMacros', value: create(macro.ListMacrosResponseSchema, list) }
      }
      case 'getMacro': {
        const entry = entryAt(type.value.slot)
        if (typeof entry === 'string') return entry
        const detail = { slot: type.value.slot, ...copy(entry), encodedSize: bodySize(entry.steps) }
        return { case: 'getMacro', value: create(macro.GetMacroResponseSchema, { macro: detail }) }
      }
      case 'getMacroGlobalSettings': {
        const settings = {
          tapMs,
          maxEntries: slots.length,
          keyPressBehaviorId: options.keyPressBehaviorId ?? 0,
          poolBytesTotal: poolBytes,
          poolBytesUsed: poolUsed(live()),
        }
        return { case: 'getMacroGlobalSettings', value: create(macro.GetMacroGlobalSettingsResponseSchema, { settings }) }
      }
      case 'setTapMs':
        if (type.value.tapMs > 10000) return ERANGE
        tapMs = type.value.tapMs
        if (type.value.persist) savedTapMs = tapMs
        return status('Runtime macro tap_ms updated')
      case 'setMacroStepCount': {
        const { slot, stepCount, persist } = type.value
        if (stepCount > RPC_MAX_STEPS) return ERANGE
        const entry = entryAt(slot)
        if (typeof entry === 'string') return entry
        const steps = entry.steps.slice(0, stepCount)
        while (steps.length < stepCount) steps.push(create(macro.MacroStepSchema, { step: { case: 'delay', value: { delayMs: 0 } } }))
        return store(entry, steps, persist) || status(`Macro "${entry.name}" (slot ${slot}) step count updated`)
      }
      case 'setMacroStep': {
        const { slot, stepIndex, step, persist } = type.value
        if (!step) return EINVAL
        const entry = entryAt(slot)
        if (typeof entry === 'string') return entry
        if (stepIndex >= entry.steps.length) return ERANGE
        const steps = entry.steps.map((each, index) => (index === stepIndex ? clone(macro.MacroStepSchema, step) : each))
        return store(entry, steps, persist) || status(`Macro "${entry.name}" (slot ${slot}) step ${stepIndex} updated`)
      }
      case 'appendMacroStep': {
        const { slot, step, persist } = type.value
        if (!step) return EINVAL
        const entry = entryAt(slot)
        if (typeof entry === 'string') return entry
        const steps = [...entry.steps, clone(macro.MacroStepSchema, step)]
        return store(entry, steps, persist) || status(`Macro "${entry.name}" (slot ${slot}) step appended`, steps.length)
      }
      case 'createMacro': {
        const { name, persist } = type.value
        if (name === '') return 'Macro name must not be empty'
        const failed = createEntry(name, [], persist)
        if (failed) return LIFECYCLE_ERRORS[failed] ?? failed
        return status(`Macro "${name}" created (slot ${slotNamed(name)})`)
      }
      case 'deleteMacro': {
        const { name } = type.value
        if (name === '') return 'Macro name must not be empty'
        const slot = slotNamed(name)
        if (slot < 0) return byteLength(name) > NAME_MAX_LEN ? ENAMETOOLONG : LIFECYCLE_ERRORS[ENOENT]
        slots[slot] = null
        return status(`Macro "${name}" deleted`)
      }
      case 'renameMacro': {
        const { oldName, newName, persist } = type.value
        if (oldName === '' || newName === '') return 'Macro name must not be empty'
        const from = slotNamed(oldName)
        if (from < 0) return LIFECYCLE_ERRORS[ENOENT]
        const failed = createEntry(newName, copy(slots[from]!).steps, persist)
        if (failed) return LIFECYCLE_ERRORS[failed] ?? failed
        slots[from] = null
        return status(`Macro renamed to "${newName}"`)
      }
      case 'resetMacro': {
        const { slot } = type.value
        const entry = entryAt(slot)
        if (typeof entry === 'string') return entry
        const declared = defaultSteps.get(entry.name)
        if (declared) {
          const steps = declared.map((each) => clone(macro.MacroStepSchema, each))
          return store(entry, steps, type.value.persist) || status(`Macro "${entry.name}" (slot ${slot}) reset to compile-time default`)
        }
        slots[slot] = null
        return status(`Macro "${entry.name}" (slot ${slot}) has no compile-time default; deleted`)
      }
      case 'saveMacros':
        for (const entry of live()) {
          entry.persisted = copy(entry)
          entry.dirty = false
        }
        savedTapMs = tapMs
        return status('Runtime macro settings saved', live().length + 1)
      case 'discardMacros':
        // Without a record on flash, a macro goes back to its devicetree body; one created at
        // runtime has neither and is left as it is. Both stop being reported as unsaved.
        for (const entry of live()) {
          const declared = defaultSteps.get(entry.name)
          if (entry.persisted) entry.steps = copy(entry.persisted).steps
          else if (declared) entry.steps = declared.map((each) => clone(macro.MacroStepSchema, each))
          entry.dirty = false
        }
        tapMs = savedTapMs
        return status('Runtime macro settings discarded', live().length + 1)
      default:
        return ENOTSUP
    }
  }

  const failure = (result: number) => {
    if (result === ENOSPC) return 'Macro pool full: delete or shrink another macro'
    if (result === ENOENT) return UNBOUND
    return `Runtime macro RPC failed: ${result}`
  }

  /** What the firmware's fixed-size decoder cannot hold never reaches a handler. */
  const decodes = ({ requestType: type }: macro.Request) => {
    const names =
      type.case === 'createMacro' || type.case === 'deleteMacro'
        ? [type.value.name]
        : type.case === 'renameMacro'
          ? [type.value.oldName, type.value.newName]
          : []
    const step = type.case === 'setMacroStep' || type.case === 'appendMacroStep' ? type.value.step?.step : undefined
    const packed = step?.case === 'keyTapSequence' ? step.value.packedKeys.length : 0
    return names.every((name) => byteLength(name) <= DECODER_NAME_BYTES) && packed <= DECODER_PACKED_KEYS
  }

  return {
    identifier: RUNTIME_MACRO_IDENTIFIER,
    handle: (payload) => {
      const request = fromBinary(macro.RequestSchema, payload)
      const result = decodes(request) ? respond(request) : 'Failed to decode request'
      const message = typeof result === 'number' ? failure(result) : result
      const responseType: macro.Response['responseType'] =
        typeof message === 'string'
          ? { case: 'error', value: create(macro.ErrorResponseSchema, { message: message.slice(0, ERROR_BYTES) }) }
          : message
      return toBinary(macro.ResponseSchema, create(macro.ResponseSchema, { responseType }))
    },
  }
}
