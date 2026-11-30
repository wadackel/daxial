import type { BehaviorParameterValueDescription, GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import { HID_PAGE_CONSUMER, HID_PAGE_KEYBOARD, splitModifiers } from '../keys/keycodes'

export interface BindingValue {
  behaviorId: number
  param1: number
  param2: number
}

/**
 * What one change in an editor does to a binding. The writer applies it to each binding it changes,
 * as the keyboard holds that binding when the write runs, so a change carries nothing else with it.
 */
export type BindingEdit = (binding: BindingValue) => BindingValue

export const sameBinding = (a: BindingValue, b: BindingValue) => a.behaviorId === b.behaviorId && a.param1 === b.param1 && a.param2 === b.param2

export type ParamDescriptor = BehaviorParameterValueDescription
export type ParamSlot = 'param1' | 'param2'

/**
 * How one parameter is edited. `raw` is a behavior that publishes no metadata
 * (pointer movement, custom behaviors): the firmware accepts any number, so
 * the app can only offer a number field.
 */
export type ParamEditor =
  | { kind: 'none' }
  | { kind: 'raw' }
  | { kind: 'described'; descriptors: ParamDescriptor[] }

export interface ParamContext {
  layerIds: number[]
}

const KEY_A = 0x070004

// ZMK publishes no metadata for these either, which makes them indistinguishable from a behavior whose
// parameters are merely undescribed. Their names are fixed by ZMK, so they are listed.
const PARAMETERLESS = new Set([
  'Transparent',
  'None',
  'Caps Word',
  'Grave/Escape',
  'Key Repeat',
  'Studio Unlock',
  'Reset',
  'Bootloader',
])

export function accepts(descriptor: ParamDescriptor, value: number, context: ParamContext): boolean {
  const type = descriptor.valueType
  switch (type.case) {
    case 'nil':
      return value === 0
    case 'constant':
      return value === type.value
    case 'range':
      // Parameters travel as uint32 while a range is declared in int32.
      return (value | 0) >= type.value.min && (value | 0) <= type.value.max
    case 'layerId':
      return context.layerIds.includes(value)
    case 'hidUsage': {
      const { usage } = splitModifiers(value)
      const page = usage >>> 16
      const id = usage & 0xffff
      if (page === HID_PAGE_KEYBOARD) return id <= type.value.keyboardMax
      if (page === HID_PAGE_CONSUMER) return id <= type.value.consumerMax
      return false
    }
    case undefined:
      return false
  }
}

/** The dax macro behaviors name the parameter that holds a macro's slot "Macro". */
export const isMacroSlot = (descriptor: ParamDescriptor) => descriptor.valueType.case === 'range' && descriptor.name === 'Macro'

/** The dax pointer mode behaviors name the parameter that holds a mode's slot "Mode". */
export const isModeSlot = (descriptor: ParamDescriptor) => descriptor.valueType.case === 'range' && descriptor.name === 'Mode'

/**
 * The behavior that keeps a pointer mode on while it is pressed. An encoder turn or a gesture presses
 * and releases at once, so there it would be on for an instant; they offer the toggle instead.
 */
export const isHeldModeCall = (displayName: string) => displayName === 'Hold Pointer Mode'

// ZMK's Bluetooth behavior takes 0 for Clear Selected Profile, and its "Clear" actions forget pairings
// for good, so a parameter that falls back to a default never lands on one, whatever the order of the
// choices the firmware lists.
const forgetsPairing = (descriptor: ParamDescriptor) => descriptor.valueType.case === 'constant' && descriptor.name.startsWith('Clear ')

function defaultFor(descriptors: ParamDescriptor[], context: ParamContext): number {
  const descriptor = descriptors.find((candidate) => !forgetsPairing(candidate)) ?? descriptors[0]
  const type = descriptor.valueType
  switch (type.case) {
    case 'constant':
      return type.value
    case 'range':
      return type.value.min >>> 0
    case 'layerId':
      return context.layerIds[0] ?? 0
    case 'hidUsage':
      return KEY_A
    case 'nil':
    case undefined:
      return 0
  }
}

const isReal = (descriptor: ParamDescriptor) => descriptor.valueType.case !== undefined && descriptor.valueType.case !== 'nil'

/**
 * A behavior publishes one or more parameter sets; the second parameter's
 * choices depend on which sets the first parameter's value falls in
 * (Bluetooth: "Select Profile" takes an index, "Next Profile" takes nothing).
 */
export function paramEditors(
  behavior: GetBehaviorDetailsResponse,
  binding: BindingValue,
  context: ParamContext,
): Record<ParamSlot, ParamEditor> {
  if (PARAMETERLESS.has(behavior.displayName)) return { param1: { kind: 'none' }, param2: { kind: 'none' } }
  if (behavior.metadata.length === 0) return { param1: { kind: 'raw' }, param2: { kind: 'raw' } }

  const first = behavior.metadata.flatMap((set) => set.param1).filter(isReal)
  if (first.length === 0) return { param1: { kind: 'none' }, param2: { kind: 'none' } }

  const matching = behavior.metadata.filter((set) =>
    set.param1.some((descriptor) => accepts(descriptor, binding.param1, context)),
  )
  const second = matching.flatMap((set) => set.param2).filter(isReal)
  return {
    param1: { kind: 'described', descriptors: first },
    param2: second.length === 0 ? { kind: 'none' } : { kind: 'described', descriptors: second },
  }
}

function settle(editor: ParamEditor, value: number, context: ParamContext): number {
  if (editor.kind === 'raw') return value
  if (editor.kind === 'none') return 0
  if (editor.descriptors.some((descriptor) => accepts(descriptor, value, context))) return value
  return defaultFor(editor.descriptors, context)
}

/** Keeps every parameter the behavior still accepts and replaces the rest with a valid default. */
export function normalizeBinding(
  behavior: GetBehaviorDetailsResponse,
  binding: BindingValue,
  context: ParamContext,
): BindingValue {
  const param1 = settle(paramEditors(behavior, binding, context).param1, binding.param1, context)
  const withFirst = { behaviorId: behavior.id, param1, param2: binding.param2 }
  const param2 = settle(paramEditors(behavior, withFirst, context).param2, binding.param2, context)
  return { behaviorId: behavior.id, param1, param2 }
}

/** What a parameter is, as far as it means the same thing in every behavior that takes it. */
type ParamMeaning = 'layer' | 'key' | 'macro' | 'mode'

function meaningOf(editor: ParamEditor): ParamMeaning | undefined {
  if (editor.kind !== 'described') return undefined
  if (editor.descriptors.some((descriptor) => descriptor.valueType.case === 'layerId')) return 'layer'
  if (editor.descriptors.some((descriptor) => descriptor.valueType.case === 'hidUsage')) return 'key'
  if (editor.descriptors.some(isMacroSlot)) return 'macro'
  if (editor.descriptors.some(isModeSlot)) return 'mode'
  return undefined
}

const SLOTS: ParamSlot[] = ['param1', 'param2']

function pick(editor: ParamEditor, kept: Map<ParamMeaning, number>, context: ParamContext, taken?: ParamMeaning): number {
  if (editor.kind !== 'described') return 0
  const meaning = meaningOf(editor)
  return (meaning !== taken && meaning !== undefined ? kept.get(meaning) : undefined) ?? defaultFor(editor.descriptors, context)
}

/**
 * The binding a key starts from when it switches to `to`. A layer stays a layer, a key stays a key
 * and a macro stays a macro; every other number means something of its own in each behavior (a mouse
 * button is not a Bluetooth action), so the rest start from the new behavior's default. A key goes to
 * the tapped half of a hold-tap, and from a hold-tap the tapped key is the one kept. A mode stays a
 * mode, so a hold of one becomes a toggle of the same.
 */
export function switchBinding(
  from: GetBehaviorDetailsResponse | undefined,
  binding: BindingValue,
  to: GetBehaviorDetailsResponse,
  context: ParamContext,
): BindingValue {
  const kept = new Map<ParamMeaning, number>()
  if (from) {
    const editors = paramEditors(from, binding, context)
    for (const slot of SLOTS) {
      const meaning = meaningOf(editors[slot])
      if (meaning) kept.set(meaning, binding[slot])
    }
  }
  const blank = { behaviorId: to.id, param1: 0, param2: 0 }
  const first = paramEditors(to, blank, context).param1
  // The second parameter's choices follow the first, so they are read with a first the behavior accepts.
  const firstDefault = first.kind === 'described' ? defaultFor(first.descriptors, context) : 0
  const second = paramEditors(to, { ...blank, param1: firstDefault }, context).param2
  const param1 = pick(first, kept, context, meaningOf(second))
  const param2 = pick(paramEditors(to, { ...blank, param1 }, context).param2, kept, context)
  return normalizeBinding(to, { ...blank, param1, param2 }, context)
}
