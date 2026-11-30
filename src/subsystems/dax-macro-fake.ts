import { clone, create, equals, fromBinary, toBinary } from '@bufbuild/protobuf'
import * as macro from '../gen/dax/macro/macro_pb.js'
import { KEYCODES } from '../keys/keycodes'
import { DAX_MACRO_IDENTIFIER, type MacroStepInit } from './dax-macro'
import type { FakeSubsystem } from './fake'

/** A child of a `dax,runtime-macro-defaults` node: what its slot shows until something is written there. */
export interface FakeMacroDefault {
  slot: number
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
      slot: 0,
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
  /** CONFIG_ZMK_DAX_MACRO_COUNT. */
  count?: number
}

interface Stored {
  name: string
  steps: macro.MacroStep[]
}

/** What a slot holds: nothing written (null), or a macro. */
type Written = Stored | null

const { ErrorCode, MacroSource } = macro

const MAX_BYTES = 256
const NAME_MAX = 24
const DECODER_NAME_BYTES = 31
const DECODER_PACKED_KEYS = 64

const byteLength = (text: string) => new TextEncoder().encode(text).length

const uvarSize = (value: number) => {
  let size = 1
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) size++
  return size
}

const bindingOf = ({ step }: macro.MacroStep) => (step.case === 'down' || step.case === 'up' || step.case === 'tap' ? step.value : null)

/** Bytes a step takes in the stored body: an opcode, then varints (and the packed keys themselves). */
const stepSize = (each: macro.MacroStep): number => {
  const binding = bindingOf(each)
  if (binding) return 1 + uvarSize(binding.behaviorId) + uvarSize(binding.param1) + uvarSize(binding.param2)
  if (each.step.case === 'delay') return 1 + uvarSize(each.step.value.delayMs)
  if (each.step.case === 'keyTapSequence') return 1 + uvarSize(each.step.value.packedKeys.length) + each.step.value.packedKeys.length
  return 1
}

/** A body always starts with its format version byte. */
const bodySize = (steps: macro.MacroStep[]) => steps.reduce((size, each) => size + stepSize(each), 1)

const copy = ({ name, steps }: Stored): Stored => ({ name, steps: steps.map((each) => clone(macro.MacroStepSchema, each)) })

const sameWritten = (left: Written, right: Written) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.name === right.name &&
    left.steps.length === right.steps.length &&
    left.steps.every((step, index) => equals(macro.MacroStepSchema, step, right.steps[index])))

/**
 * Macros in fixed slots, each one record in the dax settings layer: RAM until saved, every change
 * included. A slot nothing was written to shows its devicetree default.
 */
export function createFakeDaxMacro(options: FakeOptions): FakeSubsystem {
  const behaviorIds = new Set(options.behaviorIds)
  const count = options.count ?? 8
  const defaults = new Map((options.defaults ?? []).map(({ slot, name, steps }) => [slot, { name, steps: steps.map((each) => create(macro.MacroStepSchema, each)) }]))
  const slots = Array.from({ length: count }, () => ({ live: null as Written, saved: null as Written }))
  const moduleTapMs = 30
  let tapMs = { live: moduleTapMs, saved: moduleTapMs }

  /** What the slot plays, or null when it shows nothing. */
  const shown = (slot: number): Stored | null => slots[slot].live ?? defaults.get(slot) ?? null
  const sourceOf = (slot: number) => {
    if (slots[slot].live === null) return defaults.has(slot) ? MacroSource.DEFAULT : MacroSource.EMPTY
    return defaults.has(slot) ? MacroSource.OVERRIDDEN : MacroSource.RUNTIME
  }
  const unsaved = (slot: number) => !sameWritten(slots[slot].live, slots[slot].saved)

  const refuse = (code: macro.ErrorCode, message: string): macro.Response['responseType'] => ({
    case: 'error',
    value: create(macro.ErrorResponseSchema, { code, message }),
  })
  const status = (affectedCount = 1): macro.Response['responseType'] => ({
    case: 'status',
    value: create(macro.StatusResponseSchema, { affectedCount }),
  })

  /** A refusal, or null when this build can play the step. */
  const checkStep = (each: macro.MacroStep): macro.Response['responseType'] | null => {
    const binding = bindingOf(each)
    if (binding) return behaviorIds.has(binding.behaviorId) ? null : refuse(ErrorCode.INVALID, 'No such behavior')
    if (each.step.case === 'keyTapSequence') {
      const playable = each.step.value.packedKeys.every((packed) => (packed & 0x7f) >= 0x04 && (packed & 0x7f) <= 0x38)
      return playable ? null : refuse(ErrorCode.INVALID, 'Not a key a sequence can tap')
    }
    return each.step.case === 'delay' ? null : refuse(ErrorCode.INVALID, 'Unknown step')
  }
  const checkName = (name: string, slot: number | null): macro.Response['responseType'] | null => {
    if (name === '') return refuse(ErrorCode.INVALID, 'A macro needs a name')
    if (byteLength(name) > NAME_MAX) return refuse(ErrorCode.TOO_LONG, 'Name too long')
    const taken = slots.some((_, other) => other !== slot && shown(other)?.name === name)
    return taken ? refuse(ErrorCode.EXISTS, 'Name taken') : null
  }

  /** As the firmware, a write that changes nothing the slot shows leaves it as it was, so a default stays saved. */
  const write = (slot: number, next: Stored) => {
    if (!sameWritten(shown(slot), next)) slots[slot].live = next
  }

  /** Writes new steps into a slot that shows a macro. As in the firmware, only their size is checked: the caller checked the step that changed. */
  const rewrite = (slot: number, steps: macro.MacroStep[]): macro.Response['responseType'] => {
    const current = shown(slot)
    if (!current) return refuse(ErrorCode.NOT_FOUND, 'No macro in that slot')
    if (bodySize(steps) > MAX_BYTES) return refuse(ErrorCode.TOO_LONG, 'Macro too long')
    write(slot, { name: current.name, steps })
    return status()
  }

  const respond = (request: macro.Request): macro.Response['responseType'] => {
    const type = request.requestType
    const inRange = (slot: number) => slot < count
    switch (type.case) {
      case 'listMacros': {
        const macros = slots.flatMap((_, slot) => {
          const entry = shown(slot)
          return entry ? [{ slot, name: entry.name, encodedSize: bodySize(entry.steps), unsaved: unsaved(slot), source: sourceOf(slot) }] : []
        })
        const list = { macros, maxMacroBytes: MAX_BYTES, maxNameLength: NAME_MAX, slotCount: count }
        return { case: 'listMacros', value: create(macro.ListMacrosResponseSchema, list) }
      }
      case 'getMacro': {
        const { slot } = type.value
        const entry = inRange(slot) ? shown(slot) : null
        if (!entry) return refuse(ErrorCode.NOT_FOUND, 'No macro in that slot')
        const detail = { slot, ...copy(entry), encodedSize: bodySize(entry.steps), source: sourceOf(slot) }
        return { case: 'getMacro', value: create(macro.GetMacroResponseSchema, { macro: detail }) }
      }
      case 'getMacroGlobalSettings': {
        const settings = { tapMs: tapMs.live, maxEntries: count, keyPressBehaviorId: options.keyPressBehaviorId ?? 0 }
        return { case: 'getMacroGlobalSettings', value: create(macro.GetMacroGlobalSettingsResponseSchema, { settings }) }
      }
      case 'createMacro': {
        const refused = checkName(type.value.name, null)
        if (refused) return refused
        const free = slots.findIndex((_, slot) => shown(slot) === null)
        if (free < 0) return refuse(ErrorCode.NO_ROOM, 'No free slot')
        slots[free].live = { name: type.value.name, steps: [] }
        return status(free)
      }
      case 'renameMacro': {
        const { slot, name } = type.value
        const current = inRange(slot) ? shown(slot) : null
        if (!current) return refuse(ErrorCode.NOT_FOUND, 'No macro in that slot')
        const refused = checkName(name, slot)
        if (refused) return refused
        write(slot, { ...copy(current), name })
        return status()
      }
      case 'deleteMacro': {
        const { slot } = type.value
        if (!inRange(slot) || !shown(slot)) return refuse(ErrorCode.NOT_FOUND, 'No macro in that slot')
        if (defaults.has(slot)) return refuse(ErrorCode.INVALID, 'A macro that comes with the firmware cannot be deleted')
        slots[slot].live = null
        return status()
      }
      case 'resetMacro': {
        const { slot } = type.value
        if (!inRange(slot)) return refuse(ErrorCode.NOT_FOUND, 'No such slot')
        const fallback = defaults.get(slot)
        if (fallback && slots.some((_, other) => other !== slot && shown(other)?.name === fallback.name)) return refuse(ErrorCode.EXISTS, 'Name taken')
        slots[slot].live = null
        return status()
      }
      case 'setMacroStep': {
        const { slot, stepIndex, step } = type.value
        // In the firmware's order: a missing or unknown step, then the slot, then a step this
        // build cannot play, then the step's place.
        if (!step?.step.case) return refuse(ErrorCode.INVALID, 'No step')
        const current = inRange(slot) ? shown(slot) : null
        if (!current) return refuse(ErrorCode.NOT_FOUND, 'No macro in that slot')
        const refused = checkStep(step)
        if (refused) return refused
        if (stepIndex >= current.steps.length) return refuse(ErrorCode.NOT_FOUND, 'No such step')
        return rewrite(slot, current.steps.map((each, index) => (index === stepIndex ? clone(macro.MacroStepSchema, step) : clone(macro.MacroStepSchema, each))))
      }
      case 'appendMacroStep': {
        const { slot, step } = type.value
        if (!step?.step.case) return refuse(ErrorCode.INVALID, 'No step')
        const current = inRange(slot) ? shown(slot) : null
        if (!current) return refuse(ErrorCode.NOT_FOUND, 'No macro in that slot')
        const refused = checkStep(step)
        if (refused) return refused
        return rewrite(slot, [...copy(current).steps, clone(macro.MacroStepSchema, step)])
      }
      case 'setMacroStepCount': {
        const { slot, stepCount } = type.value
        const current = inRange(slot) ? shown(slot) : null
        if (!current) return refuse(ErrorCode.NOT_FOUND, 'No macro in that slot')
        if (stepCount > current.steps.length) return refuse(ErrorCode.INVALID, 'More steps than the macro has')
        return rewrite(slot, copy(current).steps.slice(0, stepCount))
      }
      case 'setTapMs':
        if (type.value.tapMs > 10000) return refuse(ErrorCode.INVALID, 'Tap time out of range')
        tapMs = { ...tapMs, live: type.value.tapMs }
        return status()
      case 'saveMacros': {
        const changed = slots.filter((_, slot) => unsaved(slot))
        for (const each of changed) each.saved = each.live === null ? null : copy(each.live)
        const tapChanged = tapMs.live !== tapMs.saved
        tapMs = { ...tapMs, saved: tapMs.live }
        return status(changed.length + (tapChanged ? 1 : 0))
      }
      case 'discardMacros': {
        const changed = slots.filter((_, slot) => unsaved(slot))
        for (const each of changed) each.live = each.saved === null ? null : copy(each.saved)
        const tapChanged = tapMs.live !== tapMs.saved
        tapMs = { ...tapMs, live: tapMs.saved }
        return status(changed.length + (tapChanged ? 1 : 0))
      }
      case undefined:
        return refuse(ErrorCode.INVALID, 'Unknown request')
    }
  }

  /** What the firmware's fixed-size decoder cannot hold never reaches a handler. */
  const decodes = ({ requestType: type }: macro.Request) => {
    const name = type.case === 'createMacro' || type.case === 'renameMacro' ? type.value.name : ''
    const step = type.case === 'setMacroStep' || type.case === 'appendMacroStep' ? type.value.step?.step : undefined
    const packed = step?.case === 'keyTapSequence' ? step.value.packedKeys.length : 0
    return byteLength(name) <= DECODER_NAME_BYTES && packed <= DECODER_PACKED_KEYS
  }

  return {
    identifier: DAX_MACRO_IDENTIFIER,
    handle: (payload) => {
      const request = fromBinary(macro.RequestSchema, payload)
      const responseType = decodes(request) ? respond(request) : refuse(ErrorCode.INVALID, 'Failed to decode request')
      return toBinary(macro.ResponseSchema, create(macro.ResponseSchema, { responseType }))
    },
    restart: () => {
      for (const each of slots) each.live = each.saved === null ? null : copy(each.saved)
      tapMs = { ...tapMs, live: tapMs.saved }
    },
  }
}
