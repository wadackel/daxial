import { comboSlots, gestureConfig, macroApi, macroList } from '../app/features'
import { settle } from '../app/settle'
import type { ConnectedKeyboard } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { type BindingValue, type ParamDescriptor, paramEditors } from '../keymap/params'
import { nodeLabel, sensorLabel } from '../keymap/names'
import { DAX_GESTURE_IDENTIFIER, type GestureDirection } from '../subsystems/dax-gesture'
import { DAX_MACRO_IDENTIFIER, type MacroDetail } from '../subsystems/dax-macro'
import { comboConfigOf, isEmptyCombo, RUNTIME_COMBO_IDENTIFIER } from '../subsystems/runtime-combo'
import type { LayerLabel } from './context'

/**
 * Where a slot that bindings name by number is used: a macro that keys play, a pointer mode that keys
 * call. Deleting either frees its number for the next one made, so whatever still names it would get
 * that one; a screen that deletes asks here first.
 */

export interface OtherBindings {
  combos: Awaited<ReturnType<typeof comboSlots>> | null
  gestures: Awaited<ReturnType<typeof gestureConfig>> | null
  /** The macros' steps by slot, when the caller does not read them itself. */
  macros: Map<number, MacroDetail> | null
  /** Features the keyboard has but would not list: what names a slot there is unknown. */
  unread: string[]
}

/** What else besides a key can name a slot. Null where the keyboard lacks the feature or would not list it; `unread` tells the two apart. */
export async function loadOtherBindings(session: DeviceSession, { macros: withMacros }: { macros: boolean }): Promise<OtherBindings> {
  const combos = session.subsystem(RUNTIME_COMBO_IDENTIFIER) ? await settle(comboSlots(session)) : null
  const gestures = session.subsystem(DAX_GESTURE_IDENTIFIER) ? await settle(gestureConfig(session)) : null
  const macros = withMacros && session.subsystem(DAX_MACRO_IDENTIFIER) ? await settle(readMacros(session)) : null
  return {
    combos: combos?.ok ? combos.value : null,
    gestures: gestures?.ok ? gestures.value : null,
    macros: macros?.ok ? macros.value : null,
    unread: [combos?.ok === false ? 'combos' : '', gestures?.ok === false ? 'gestures' : '', macros?.ok === false ? 'macros' : ''].filter(Boolean),
  }
}

async function readMacros(session: DeviceSession): Promise<Map<number, MacroDetail>> {
  const api = macroApi(session)
  const details = new Map<number, MacroDetail>()
  for (const { slot } of (await macroList(session)).macros) details.set(slot, await api.getMacro(slot))
  return details
}

const ARROWS: Record<GestureDirection, string> = { up: '↑', down: '↓', left: '←', right: '→' }

export interface SlotUses {
  /** Keys that name the slot, counted by layer: "2 on Base, 1 on Nav". Empty when none does. */
  keys: string
  /** How many keys name the slot, on every layer. */
  keyCount: number
  /** Combos, gestures, macros and encoder turns that name it, each as a few words. */
  others: string[]
}

/**
 * Finds what names `slot` through a parameter `matches` picks. `macros` are the macros' steps, and
 * `exceptMacro` the macro itself, which playing itself does not count.
 */
export function slotUses(params: {
  keyboard: ConnectedKeyboard
  layers: LayerLabel[]
  others: OtherBindings | undefined
  macros: Map<number, MacroDetail> | null | undefined
  matches: (descriptor: ParamDescriptor) => boolean
  slot: number
  exceptMacro?: number
}): SlotUses {
  const { keyboard, layers, others, macros, matches, slot } = params
  const behaviorsById = new Map(keyboard.behaviors.map((behavior) => [behavior.id, behavior]))
  const names = (binding: BindingValue | undefined) => {
    const behavior = binding && behaviorsById.get(binding.behaviorId)
    if (!binding || !behavior) return false
    const editors = paramEditors(behavior, binding, { layerIds: layers.map((layer) => layer.id) })
    return (['param1', 'param2'] as const).some((param) => {
      const editor = editors[param]
      return editor.kind === 'described' && editor.descriptors.some(matches) && binding[param] === slot
    })
  }
  const counts = new Map<string, number>()
  keyboard.keymap.layers.forEach((layer, position) => {
    const found = layer.bindings.filter((binding) => names(binding)).length
    if (found > 0) counts.set(layers[position]?.label ?? `layer ${position}`, found)
  })
  const layerName = (id: number) => layers.find((layer) => layer.id === id)?.label ?? `layer ${id}`
  const otherUses = [
    ...(others?.combos?.slots ?? []).flatMap((combo, index) =>
      combo && !isEmptyCombo(combo) && names(comboConfigOf(combo).binding) ? [`the combo ${combo.name || `in slot ${index}`}`] : [],
    ),
    ...(others?.gestures?.slots ?? []).flatMap((gesture) => {
      if (!gesture || !names(gesture.binding)) return []
      const set = others?.gestures?.profiles.find((profile) => profile.index === gesture.profile)?.name
      return [`the gesture ${gesture.pattern.map((direction) => ARROWS[direction]).join(' ')}${set ? ` in ${nodeLabel(set)}` : ''}`]
    }),
    ...[...(macros ?? [])].flatMap(([macroSlot, { name, steps }]) =>
      macroSlot !== params.exceptMacro && steps.some(({ step }) => (step.case === 'down' || step.case === 'up' || step.case === 'tap') && names(step.value)) ? [`the macro ${name}`] : [],
    ),
    ...(keyboard.encoders ?? []).flatMap((encoder) =>
      // A turn on a layer the keymap does not list, reserved or deleted, plays nowhere.
      encoder.layers.filter((turn) => keyboard.keymap.layers.some((layer) => layer.id === turn.layer)).flatMap((turn) =>
        ([['clockwise', turn.cwBinding], ['counterclockwise', turn.ccwBinding]] as const).flatMap(([direction, binding]) =>
          names(binding) ? [`the ${sensorLabel(encoder.sensor.name).toLowerCase()} turned ${direction} on ${layerName(turn.layer)}`] : [],
        ),
      ),
    ),
  ]
  return { keys: [...counts].map(([label, count]) => `${count} on ${label}`).join(', '), keyCount: [...counts.values()].reduce((sum, count) => sum + count, 0), others: otherUses }
}
