import { toJson } from '@bufbuild/protobuf'
import type { DebugRead, OwnerSettings } from '../app/debug-read'
import type { ConnectedKeyboard, NamedSlot, StoreState } from '../app/keyboard-store'
import type { Settled } from '../app/settle'
import { ComboSchema, GlobalSettingsSchema } from '../gen/dax/combo/combo_pb.js'
import { MacroDetailSchema, MacroGlobalSettingsSchema } from '../gen/dax/macro/macro_pb.js'
import type { Keymap } from '../gen/keymap_pb.js'
import { bindingPhrase, type DescribeContext } from '../keymap/describe'
import { type BindingValue, sameBinding } from '../keymap/params'
import { DAX_ENCODER_IDENTIFIER, decodeEncoderBinding, ENCODER_BINDING_KEY } from '../subsystems/dax-encoder'
import { DAX_GESTURE_IDENTIFIER, decodeGesture } from '../subsystems/dax-gesture'
import { BASE_CURVE_KEYS, CURVE_KEYS, DAX_POINTER_IDENTIFIER } from '../subsystems/dax-pointer'
import { type DaxSetting, DaxSettingKind, decodeBool, decodeInt32 } from '../subsystems/dax-settings'
import { type CurveKind, curveText, decodeCurve } from '../subsystems/speed-curve'
import { describeContext } from './context'

/** What the app remembers beside what the keyboard holds; see `StoreState`. */
export type DebugAppState = Pick<StoreState, 'pending' | 'pendingFeatures' | 'reconciled' | 'error' | 'readBack'>

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const hex32 = (value: number) => `0x${(value >>> 0).toString(16).padStart(8, '0')}`
const yesNo = (value: boolean) => (value ? 'yes' : 'no')
const failure = (error: unknown) => `failed: ${error instanceof Error ? error.message : String(error)}`
const json = (value: unknown) => JSON.stringify(value)

/** The bytes as text when they are UTF-8 and every character is printable, as a name is. */
const asText = (bytes: Uint8Array): string | null => {
  // Not fatal: a byte that is no UTF-8 decodes to U+FFFD, which the test below refuses.
  const text = new TextDecoder().decode(bytes)
  return /^[^\p{Cc}�]+$/u.test(text) ? text : null
}

const bindingText = (binding: BindingValue, keyboard: ConnectedKeyboard, context: DescribeContext) => {
  const behavior = keyboard.behaviors.find((each) => each.id === binding.behaviorId)
  return `${behavior?.displayName || '?'}#${binding.behaviorId} ${hex32(binding.param1)} ${hex32(binding.param2)} (${bindingPhrase(binding, context)})`
}

const curveDecoders = Object.fromEntries(
  (['pointer', 'scroll'] as CurveKind[]).flatMap((kind) =>
    [CURVE_KEYS[kind], BASE_CURVE_KEYS[kind]].map((key) => [`${DAX_POINTER_IDENTIFIER}.${key}`, (bytes: Uint8Array) => {
      const curve = decodeCurve(bytes, kind)
      return curve && curveText(curve, kind)
    }]),
  ),
)

/** A binding or a curve the firmware packs into a setting's bytes, shown as a key's binding is. */
const DECODED: Record<string, (bytes: Uint8Array, keyboard: ConnectedKeyboard, context: DescribeContext) => string | null> = {
  [`${DAX_ENCODER_IDENTIFIER}.${ENCODER_BINDING_KEY}`]: (bytes, keyboard, context) => {
    const binding = decodeEncoderBinding(bytes)
    return binding ? `${bindingText(binding, keyboard, context)} tap ${binding.tapMs} ms` : null
  },
  [`${DAX_GESTURE_IDENTIFIER}.gesture`]: (bytes, keyboard, context) => {
    const gesture = decodeGesture(bytes)
    return gesture ? `profile ${gesture.profile}, ${gesture.pattern.join(' ') || 'no strokes'}, ${bindingText(gesture.binding, keyboard, context)}` : null
  },
  ...curveDecoders,
}

const valueText = (kind: DaxSettingKind, bytes: Uint8Array): string => {
  if (kind === DaxSettingKind.INT32) return String(decodeInt32(bytes) ?? `0x${hex(bytes)}`)
  if (kind === DaxSettingKind.BOOL) return String(decodeBool(bytes) ?? `0x${hex(bytes)}`)
  const text = asText(bytes)
  return text === null ? `0x${hex(bytes)}` : `${json(text)} 0x${hex(bytes)}`
}

const settingLine = (owner: string, setting: DaxSetting, keyboard: ConnectedKeyboard, context: DescribeContext) => {
  const kind = { [DaxSettingKind.INT32]: 'int32', [DaxSettingKind.BOOL]: 'bool', [DaxSettingKind.BYTES]: 'bytes' }[setting.kind] ?? `kind ${setting.kind}`
  const flags = (['written', 'unsaved', 'readOnly', 'unreadable'] as const).filter((flag) => setting[flag])
  const decoded = DECODED[`${owner}.${setting.key}`]?.(setting.value, keyboard, context)
  return [
    `${setting.key}[${setting.slot}]`,
    kind,
    `= ${setting.value.length === 0 ? '(empty)' : valueText(setting.kind, setting.value)}`,
    decoded && `→ ${decoded}`,
    setting.defaultValue === null ? 'no default' : `default ${valueText(setting.kind, setting.defaultValue)}`,
    setting.kind === DaxSettingKind.INT32 && `range ${setting.min}..${setting.max}`,
    flags.length > 0 && `[${flags.join(' ')}]`,
  ]
    .filter(Boolean)
    .join('  ')
}

const ownerSection = ({ owner, listed }: OwnerSettings, keyboard: ConnectedKeyboard, context: DescribeContext) => [
  `## Settings: ${owner}`,
  ...(listed.ok ? listed.value.map((setting) => settingLine(owner, setting, keyboard, context)) : [failure(listed.error)]),
]

const keymapSection = (read: Settled<Keymap>, keyboard: ConnectedKeyboard, context: DescribeContext) => {
  if (!read.ok) return ['## Keymap', failure(read.error)]
  const keymap = read.value
  const shown = new Map(keyboard.keymap.layers.map((layer) => [layer.id, layer]))
  const saved = keyboard.savedKeymap && new Map(keyboard.savedKeymap.layers.map((layer) => [layer.id, layer]))
  const lines = [
    '## Keymap',
    `${keymap.layers.length} layers, ${keymap.availableLayers} more available, names up to ${keymap.maxLayerNameLength} bytes`,
    `marks: * differs from the keymap as last known saved, ! differs from what the app shows`,
  ]
  keymap.layers.forEach((layer, position) => {
    const app = shown.get(layer.id)
    const appName = app && app.name !== layer.name ? `  ! the app shows ${json(app.name)}` : ''
    lines.push('', `layer ${position} id ${layer.id} ${json(layer.name)}${app ? '' : '  ! not in the app'}${appName}`)
    layer.bindings.forEach((binding, index) => {
      const shownBinding = app?.bindings[index]
      const savedBinding = saved?.get(layer.id)?.bindings[index]
      const marks = `${savedBinding && !sameBinding(savedBinding, binding) ? '*' : ' '}${shownBinding && !sameBinding(shownBinding, binding) ? '!' : ' '}`
      lines.push(`${marks}${String(index).padStart(3)}  ${bindingText(binding, keyboard, context)}`)
    })
  })
  return lines
}

const macrosSection = (read: NonNullable<DebugRead['macros']>) => {
  if (!read.ok) return ['## Macros', failure(read.error)]
  const { list, settings, details } = read.value
  return [
    '## Macros',
    `slots ${list.slotCount}, up to ${list.maxMacroBytes} bytes, names up to ${list.maxNameLength} bytes`,
    `settings ${json(toJson(MacroGlobalSettingsSchema, settings))}`,
    ...details.map((detail, index) =>
      detail.ok ? `slot ${detail.value.slot} ${json(toJson(MacroDetailSchema, detail.value))}` : `slot ${list.macros[index]?.slot} ${failure(detail.error)}`,
    ),
  ]
}

const combosSection = (read: NonNullable<DebugRead['combos']>) => {
  if (!read.ok) return ['## Combos', failure(read.error)]
  const { settings, slots } = read.value
  return [
    '## Combos',
    `settings ${json(toJson(GlobalSettingsSchema, settings))}`,
    ...slots.flatMap((combo, slot) => (combo ? [`slot ${slot} ${json(toJson(ComboSchema, combo))}`] : [])),
  ]
}

const slotNames = (names: readonly NamedSlot[] | null) => (names ? names.map(({ slot, name }) => `${slot} ${json(name)}`).join(', ') || 'none' : 'not listed')

const appSection = (keyboard: ConnectedKeyboard, app: DebugAppState, unsaved: Settled<boolean>) => {
  // The part '' is the feature as a whole, which `markPending` marks when given no part.
  const pending = [...app.pending].map(([subsystem, parts]) => [subsystem, [...parts].filter(Boolean).join(', ')].filter(Boolean).join(': '))
  return [
    '## App',
    `unsaved shown       ${yesNo(keyboard.unsaved || app.pendingFeatures)} (keymap ${yesNo(keyboard.unsaved)}, features ${yesNo(app.pendingFeatures)})`,
    `keyboard unsaved    ${unsaved.ok ? yesNo(unsaved.value) : failure(unsaved.error)} (asked now; the firmware counts the keymap only)`,
    `pending             ${pending.length > 0 ? pending.join('; ') : 'none'}`,
    `reconciled          ${yesNo(app.reconciled)}`,
    `saved keymap        ${keyboard.savedKeymap ? 'known' : 'unknown'}`,
    `macro names         ${slotNames(keyboard.macros)}`,
    `mode names          ${slotNames(keyboard.modes)}`,
    `error               ${app.error === null ? 'none' : `${json(app.error)}${app.readBack ? ' (read back only)' : ''}`}`,
  ]
}

/**
 * Everything the keyboard holds and the app remembers, as text to paste into an issue. Values are
 * as the firmware spells them, with what the app makes of a binding beside it. The serial number is
 * left out: the text is meant to be shared, and nothing in it needs the unit.
 */
export function debugText({ read, keyboard, app }: { read: DebugRead; keyboard: ConnectedKeyboard; app: DebugAppState }): string {
  const context = describeContext(keyboard)
  const sections = [
    [
      'daxial debug text',
      `read at     ${read.at.toISOString()}`,
      `keyboard    ${keyboard.identity.name}${keyboard.simulated ? ' (demo)' : ''}`,
      `subsystems  ${keyboard.subsystems.join(', ') || 'none'}`,
    ],
    appSection(keyboard, app, read.unsaved),
    ...(read.settings ?? []).map((owner) => ownerSection(owner, keyboard, context)),
    read.macros && macrosSection(read.macros),
    read.combos && combosSection(read.combos),
    keymapSection(read.keymap, keyboard, context),
  ]
  return `${sections
    .filter((section) => section !== null)
    .map((section) => section.join('\n'))
    .join('\n\n')}\n`
}
