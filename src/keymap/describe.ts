import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import { baseKeycode, keycodeLabel, MODIFIERS, splitModifiers } from '../keys/keycodes'
import { humanize } from './names'
import { accepts, type BindingValue, isMacroSlot, isModeSlot, type ParamDescriptor, type ParamEditor, paramEditors } from './params'
import { decodeTwoAxis, type TwoAxisKind, twoAxisKind } from './two-axis'

export interface DescribeContext {
  behaviors: Map<number, GetBehaviorDetailsResponse>
  /** Layer ids in display order, with the names to show. */
  layers: { id: number; label: string }[]
  /** Macro names by slot, when the keyboard has runtime macros and listed them. Without them a macro shows its number. */
  macros?: Map<number, string>
  /** Pointer mode names by slot, when the keyboard has pointer modes and listed them. Without them a mode shows its number. */
  modes?: Map<number, string>
}

const NO_MACRO = 'No macro'
const NO_MODE = 'No mode'

export const macroLabel = (slot: number, macros: Map<number, string> | undefined) => (macros ? macros.get(slot) || NO_MACRO : String(slot))
export const modeLabel = (slot: number, modes: Map<number, string> | undefined) => (modes ? modes.get(slot) || NO_MODE : String(slot))

export type BindingTone = 'key' | 'layer' | 'action' | 'transparent' | 'none' | 'unknown'

export interface BindingDescription {
  /** The legend on the key. */
  primary: string
  /** A smaller second line: the hold half of a hold-tap, or the behavior name. */
  secondary?: string
  tone: BindingTone
  /** A tap and a hold of one key, each a key or a layer: drawn as two halves of the key. */
  holdTap?: true
}

const SHORT_NAMES: Record<string, string> = {
  'Momentary Layer': 'Hold',
  'Toggle Layer': 'Toggle',
  'To Layer': 'Go to',
  'Sticky Layer': 'Sticky',
  'Sticky Key': 'Sticky',
  'Key Toggle': 'Toggle',
  'Mouse Key Press': 'Click',
  Bluetooth: 'BT',
  'Output Selection': 'Out',
  'External Power': 'Ext Pwr',
  Bootloader: 'Boot',
  'Runtime Macro': 'Macro',
  'Hold Pointer Mode': 'Hold mode',
  'Toggle Pointer Mode': 'Toggle mode',
}

function matchDescriptor(editor: ParamEditor, value: number, params: { layerIds: number[] }): ParamDescriptor | undefined {
  if (editor.kind === 'none' || editor.kind === 'raw') return undefined
  return editor.descriptors.find((descriptor) => accepts(descriptor, value, params))
}

function formatParam(editor: ParamEditor, value: number, context: DescribeContext): string | null {
  if (editor.kind === 'none') return null
  if (editor.kind === 'raw') return value === 0 ? null : String(value)
  const match = matchDescriptor(editor, value, { layerIds: context.layers.map((layer) => layer.id) })
  switch (match?.valueType.case) {
    case 'constant':
      return match.name
    case 'hidUsage':
      return keycodeLabel(value)
    case 'layerId':
      return context.layers.find((layer) => layer.id === value)?.label ?? `Layer ${value}`
    case 'range':
      return isMacroSlot(match) ? macroLabel(value, context.macros) : isModeSlot(match) ? modeLabel(value, context.modes) : String(value)
    case 'nil':
    case undefined:
      return String(value)
  }
}

const arrow = ({ x, y }: { x: number; y: number }, kind: TwoAxisKind) => {
  const [positive, negative] = kind.positiveY === 'up' ? ['↑', '↓'] : ['↓', '↑']
  const parts = [x > 0 && `→${x}`, x < 0 && `←${-x}`, y > 0 && `${positive}${y}`, y < 0 && `${negative}${-y}`].filter(Boolean)
  return parts.join(' ') || '0'
}

export function describeBinding(binding: BindingValue, context: DescribeContext): BindingDescription {
  const behavior = context.behaviors.get(binding.behaviorId)
  if (!behavior) return { primary: `#${binding.behaviorId}`, tone: 'unknown' }

  const name = behavior.displayName
  if (name === 'Transparent') return { primary: '▽', tone: 'transparent' }
  if (name === 'None') return { primary: '', tone: 'none' }
  const twoAxis = twoAxisKind(name)
  if (twoAxis) return { primary: arrow(decodeTwoAxis(binding.param1), twoAxis), secondary: twoAxis.label, tone: 'action' }

  const params = { layerIds: context.layers.map((layer) => layer.id) }
  const editors = paramEditors(behavior, binding, params)
  const first = formatParam(editors.param1, binding.param1, context)
  const second = formatParam(editors.param2, binding.param2, context)
  const usesLayer =
    editors.param1.kind === 'described' && editors.param1.descriptors.some((d) => d.valueType.case === 'layerId')

  if (name === 'Key Press') return { primary: first ?? '?', tone: 'key' }
  if (first !== null && second !== null) {
    const hold = matchDescriptor(editors.param1, binding.param1, params)?.valueType.case
    const tap = matchDescriptor(editors.param2, binding.param2, params)?.valueType.case
    const holdTap = tap === 'hidUsage' && (hold === 'hidUsage' || hold === 'layerId')
    return { primary: second, secondary: first, tone: usesLayer ? 'layer' : 'key', ...(holdTap && { holdTap: true }) }
  }
  const short = SHORT_NAMES[name] ?? humanize(name)
  if (first !== null) return { primary: first, secondary: short, tone: usesLayer ? 'layer' : 'action' }
  return { primary: short, tone: 'action' }
}

/**
 * Fuller words for a binding than a legend has room for, to search by and never to show: "PrtSc" is
 * found as "printscreen", "⇧PgUp" as "page up" and "left shift", a hold-tap also by its behavior.
 */
export function bindingKeywords(binding: BindingValue, context: DescribeContext): string {
  const behavior = context.behaviors.get(binding.behaviorId)
  if (!behavior) return ''
  const params = { layerIds: context.layers.map((layer) => layer.id) }
  const editors = paramEditors(behavior, binding, params)
  const keyWords = (editor: ParamEditor, value: number) => {
    if (editor.kind !== 'described') return []
    if (editor.descriptors.find((descriptor) => accepts(descriptor, value, params))?.valueType.case !== 'hidUsage') return []
    const { mods } = splitModifiers(value)
    return [...(baseKeycode(value)?.names ?? []), ...MODIFIERS.filter((modifier) => mods & modifier.bit).map((modifier) => modifier.name)]
  }
  return [humanize(behavior.displayName), ...keyWords(editors.param1, binding.param1), ...keyWords(editors.param2, binding.param2)]
    .join(' ')
    .replaceAll('_', ' ')
    .toLowerCase()
}

/** The layers a binding's parameters name, each once. */
export function layersOf(binding: BindingValue, context: DescribeContext): number[] {
  const behavior = context.behaviors.get(binding.behaviorId)
  if (!behavior) return []
  const params = { layerIds: context.layers.map((layer) => layer.id) }
  const editors = paramEditors(behavior, binding, params)
  const named = (['param1', 'param2'] as const).flatMap((slot) => {
    const editor = editors[slot]
    if (editor.kind !== 'described') return []
    const match = editor.descriptors.find((descriptor) => accepts(descriptor, binding[slot], params))
    return match?.valueType.case === 'layerId' ? [binding[slot]] : []
  })
  return [...new Set(named)]
}

/** A binding as words in a list or a heading: what kind, then what. "Hold Layer 7", "Scroll ↑120", "Nothing". */
export function bindingPhrase(binding: BindingValue, context: DescribeContext): string {
  return phraseOf(describeBinding(binding, context))
}

export function phraseOf({ primary, secondary }: BindingDescription): string {
  // "Macro" before "No macro" would say the word twice.
  if (primary === NO_MACRO || primary === NO_MODE) return primary
  return [secondary, primary].filter(Boolean).join(' ') || 'Nothing'
}
