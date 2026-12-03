import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import type { Keymap } from '../gen/keymap_pb.js'
import type { DeviceSession } from '../device/session'
import type { BindingValue } from '../keymap/params'
import { DAX_ENCODER_IDENTIFIER, decodeEncoderBinding, ENCODER_BINDING_KEY } from '../subsystems/dax-encoder'
import { DAX_GESTURE_IDENTIFIER, decodeGesture, type GestureDirection } from '../subsystems/dax-gesture'
import { DAX_MACRO_IDENTIFIER, DaxMacroApi, type MacroDetail, type MacroGlobalSettings, type MacroList, MacroSource, type MacroStep, unpackKeyTaps } from '../subsystems/dax-macro'
import { DAX_POINTER_IDENTIFIER } from '../subsystems/dax-pointer'
import { DAX_SETTINGS_IDENTIFIER, type DaxSetting, DaxSettingKind, DaxSettingsApi, decodeBool, decodeInt32 } from '../subsystems/dax-settings'
import { DAX_TRACKBALL_IDENTIFIER } from '../subsystems/dax-trackball'
import { type Combo, ComboSource, type ComboSlots, isEmptyCombo, RUNTIME_COMBO_IDENTIFIER, RuntimeComboApi, SlowReleaseOverride } from '../subsystems/runtime-combo'

export const SETTINGS_FILE_FORMAT = 'daxial-settings'
export const SETTINGS_FILE_VERSION = 1

/**
 * The dax settings owners a settings file holds: every one the app edits and saves. Another owner's
 * settings would be written by an import and never saved.
 */
export const FILE_SETTINGS_OWNERS = [DAX_TRACKBALL_IDENTIFIER, DAX_POINTER_IDENTIFIER, DAX_ENCODER_IDENTIFIER, DAX_GESTURE_IDENTIFIER] as const

/** A binding by its behavior's name: a local id means another behavior on another build, or after a settings reset. */
export interface FileBinding {
  behavior: string
  param1: number
  param2: number
}

/** Bytes as text where they are printable UTF-8, else in hex. */
export type FileBytes = string | { hex: string }

/** INT32, BOOL, bytes, or for the settings that hold a binding, that binding with the rest of the record. */
export type FileSettingValue = number | boolean | FileBytes | { binding: FileBinding; tapMs: number } | { profile: number; pattern: GestureDirection[]; binding: FileBinding }

export interface FileSetting {
  key: string
  slot: number
  /** Whether a value was written over the default, saved or not. */
  written: boolean
  value: FileSettingValue
}

export interface FileLayer {
  id: number
  name: string
  bindings: FileBinding[]
}

/** One step; the typed keys of a key-tap sequence are text where every one types a character. */
export type FileMacroStep = { tap: FileBinding } | { down: FileBinding } | { up: FileBinding } | { delayMs: number } | { keys: FileBytes }

export type FileSource = 'default' | 'overridden' | 'runtime'

export interface FileMacro {
  slot: number
  name: string
  source: FileSource
  steps: FileMacroStep[]
}

export interface FileCombo {
  slot: number
  name: string
  source: FileSource
  keyPositions: number[]
  binding: FileBinding
  /** Bit n is the layer with id n; 0 means every layer. */
  layerMask: number
  enabled: boolean
  timeoutMs: number
  requirePriorIdleMs: number
  slowRelease: 'inherit' | 'on' | 'off'
}

/** Everything daxial can change on a keyboard, to load onto one of the same model. */
export interface SettingsFile {
  format: typeof SETTINGS_FILE_FORMAT
  version: typeof SETTINGS_FILE_VERSION
  /** The model: the name the keyboard gives. The serial number is left out, so the file can be shared. */
  keyboard: string
  exportedAt: string
  /** In keymap order. */
  layers: FileLayer[]
  /** Null for a keyboard without dax settings. */
  settings: { owner: string; settings: FileSetting[] }[] | null
  macros: { tapMs: number; macros: FileMacro[] } | null
  combos: { timeoutMs: number; slowRelease: boolean; requirePriorIdleMs: number; combos: FileCombo[] } | null
}

/** What a settings file is made from, read from the keyboard whole: a part missing would make a file that cannot be loaded. */
export interface HeldSettings {
  at: Date
  keymap: Keymap
  /** Some of it is not saved: the firmware's answer for the keymap, and each setting's and macro's own. */
  unsaved: boolean
  settings: { owner: string; listed: DaxSetting[] }[] | null
  macros: { list: MacroList; settings: MacroGlobalSettings; details: MacroDetail[] } | null
  combos: ComboSlots | null
}

/** Only reads: nothing is written, so the store's copies and the keyboard's unsaved state stay as they were. */
export async function readHeldSettings(session: DeviceSession): Promise<HeldSettings> {
  const keymap = await session.studio.getKeymap()
  const keymapUnsaved = await session.studio.checkUnsavedChanges()

  const settingsChannel = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  let settings: HeldSettings['settings'] = null
  if (settingsChannel) {
    const api = new DaxSettingsApi(settingsChannel)
    settings = []
    for (const owner of FILE_SETTINGS_OWNERS) {
      if (session.subsystemIndex(owner) !== null) settings.push({ owner, listed: await api.list(owner) })
    }
  }

  const macroChannel = session.subsystem(DAX_MACRO_IDENTIFIER)
  let macros: HeldSettings['macros'] = null
  if (macroChannel) {
    const api = new DaxMacroApi(macroChannel)
    const list = await api.listMacros()
    const details: MacroDetail[] = []
    for (const { slot } of list.macros) details.push(await api.getMacro(slot))
    macros = { list, settings: await api.getGlobalSettings(), details }
  }

  const comboChannel = session.subsystem(RUNTIME_COMBO_IDENTIFIER)
  const combos = comboChannel ? await new RuntimeComboApi(comboChannel).listSlots() : null

  const unsaved =
    keymapUnsaved || (settings ?? []).some(({ listed }) => listed.some((setting) => setting.unsaved)) || (macros?.list.macros.some((macro) => macro.unsaved) ?? false)
  return { at: new Date(), keymap, unsaved, settings, macros, combos }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/** The bytes as text when they are UTF-8 and every character is printable, as a name is. */
const fileBytes = (bytes: Uint8Array): FileBytes => {
  // Not fatal: a byte that is no UTF-8 decodes to U+FFFD, which the test below refuses.
  const text = new TextDecoder().decode(bytes)
  return /^[^\p{Cc}�]+$/u.test(text) ? text : { hex: hex(bytes) }
}

/** Macros and combos number their sources alike. A slot listed as empty holds nothing to load and is left out. */
const SOURCES = new Map<MacroSource | ComboSource, FileSource>([
  [MacroSource.DEFAULT, 'default'],
  [MacroSource.OVERRIDDEN, 'overridden'],
  [MacroSource.RUNTIME, 'runtime'],
])

const SLOW_RELEASE: Record<SlowReleaseOverride, FileCombo['slowRelease']> = {
  [SlowReleaseOverride.INHERIT]: 'inherit',
  [SlowReleaseOverride.ON]: 'on',
  [SlowReleaseOverride.OFF]: 'off',
}

/** Builds the file, or says every binding it could not name. */
class Namer {
  readonly problems = new Set<string>()
  private readonly names: Map<number, string>
  private readonly shared: Set<string>

  constructor(behaviors: readonly GetBehaviorDetailsResponse[]) {
    this.names = new Map(behaviors.map((behavior) => [behavior.id, behavior.displayName]))
    const seen = new Set<string>()
    this.shared = new Set(behaviors.map((behavior) => behavior.displayName).filter((name) => seen.has(name) || !seen.add(name)))
  }

  binding({ behaviorId, param1, param2 }: BindingValue, where: string): FileBinding {
    const behavior = this.names.get(behaviorId)
    if (behavior === undefined) this.problems.add(`${where} plays behavior ${behaviorId}, which the keyboard does not list.`)
    else if (behavior === '') this.problems.add(`${where} plays behavior ${behaviorId}, which has no name.`)
    else if (this.shared.has(behavior)) this.problems.add(`${where} plays ${behavior}, a name two behaviors of this keyboard share.`)
    return { behavior: behavior ?? '', param1, param2 }
  }
}

function settingValue(owner: string, setting: DaxSetting, namer: Namer): FileSettingValue {
  const where = `${owner} ${setting.key} ${setting.slot}`
  if (setting.kind === DaxSettingKind.INT32) {
    const value = decodeInt32(setting.value)
    if (value !== null) return value
  } else if (setting.kind === DaxSettingKind.BOOL) {
    const value = decodeBool(setting.value)
    if (value !== null) return value
  } else if (owner === DAX_ENCODER_IDENTIFIER && setting.key === ENCODER_BINDING_KEY) {
    const binding = decodeEncoderBinding(setting.value)
    if (binding) return { binding: namer.binding(binding, `Encoder turn ${setting.slot}`), tapMs: binding.tapMs }
  } else if (owner === DAX_GESTURE_IDENTIFIER && setting.key === 'gesture') {
    const gesture = decodeGesture(setting.value)
    if (gesture && gesture.pattern.length > 0) return { profile: gesture.profile, pattern: gesture.pattern, binding: namer.binding(gesture.binding, `Gesture ${setting.slot}`) }
  }
  if (setting.kind !== DaxSettingKind.BYTES) namer.problems.add(`${where} holds ${setting.value.length} bytes, not a value of its kind.`)
  return setting.value.length === 0 ? { hex: '' } : fileBytes(setting.value)
}

function macroStep({ step }: MacroStep, where: string, namer: Namer): FileMacroStep {
  switch (step.case) {
    case 'tap':
      return { tap: namer.binding(step.value, where) }
    case 'down':
      return { down: namer.binding(step.value, where) }
    case 'up':
      return { up: namer.binding(step.value, where) }
    case 'delay':
      return { delayMs: step.value.delayMs }
    case 'keyTapSequence': {
      const text = unpackKeyTaps(step.value.packedKeys)
      return { keys: text ?? { hex: hex(step.value.packedKeys) } }
    }
    case undefined:
      namer.problems.add(`${where} is a step this app does not know.`)
      return { delayMs: 0 }
  }
}

function fileCombo(combo: Combo, slot: number, namer: Namer): FileCombo {
  return {
    slot,
    name: combo.name,
    source: SOURCES.get(combo.source) ?? 'runtime',
    keyPositions: [...combo.keyPositions],
    binding: namer.binding({ behaviorId: combo.behavior?.behaviorId ?? 0, param1: combo.behavior?.param1 ?? 0, param2: combo.behavior?.param2 ?? 0 }, `Combo ${combo.name || slot}`),
    layerMask: combo.layerMask,
    enabled: combo.enabled,
    timeoutMs: combo.timeoutMs,
    requirePriorIdleMs: combo.requirePriorIdleMs,
    slowRelease: SLOW_RELEASE[combo.slowReleaseOverride] ?? 'inherit',
  }
}

/**
 * The file for what the keyboard holds, or why it cannot be made: a binding whose behavior has no
 * name of its own could not be found again on the keyboard it is loaded onto.
 */
export function settingsFileOf(held: HeldSettings, { name, behaviors }: { name: string; behaviors: readonly GetBehaviorDetailsResponse[] }): { file: SettingsFile } | { problems: string[] } {
  const namer = new Namer(behaviors)
  const layers = held.keymap.layers.map((layer, position) => ({
    id: layer.id,
    name: layer.name,
    bindings: layer.bindings.map((binding, key) => namer.binding(binding, `Key ${key} on layer ${layer.name || position}`)),
  }))
  const settings =
    held.settings?.map(({ owner, listed }) => ({
      owner,
      // A read-only setting describes the build (a sensor's or a gesture set's node name): nothing to load.
      settings: listed.filter((setting) => !setting.readOnly).map((setting) => ({ key: setting.key, slot: setting.slot, written: setting.written, value: settingValue(owner, setting, namer) })),
    })) ?? null
  const macros = held.macros && {
    tapMs: held.macros.settings.tapMs,
    macros: held.macros.details.map((macro) => ({
      slot: macro.slot,
      name: macro.name,
      source: SOURCES.get(macro.source) ?? 'runtime',
      steps: macro.steps.map((step, index) => macroStep(step, `Step ${index + 1} of macro ${macro.name}`, namer)),
    })),
  }
  const combos = held.combos && {
    timeoutMs: held.combos.settings.timeoutMs,
    slowRelease: held.combos.settings.slowRelease,
    requirePriorIdleMs: held.combos.settings.requirePriorIdleMs,
    // A slot that holds nothing this firmware can read is free, as the combos screen shows it.
    combos: held.combos.slots.flatMap((combo, slot) => (combo && !isEmptyCombo(combo) ? [fileCombo(combo, slot, namer)] : [])),
  }
  if (namer.problems.size > 0) return { problems: [...namer.problems] }
  return { file: { format: SETTINGS_FILE_FORMAT, version: SETTINGS_FILE_VERSION, keyboard: name, exportedAt: held.at.toISOString(), layers, settings, macros, combos } }
}

/**
 * The file as JSON a person can read against the debug text: an object or array that holds no other
 * goes on one line, so a key's binding is one line rather than five.
 */
export function settingsFileText(file: SettingsFile): string {
  const write = (value: unknown, indent: string): string => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value)
    const entries: [string | null, unknown][] = Array.isArray(value) ? value.map((each) => [null, each]) : Object.entries(value)
    const open = Array.isArray(value) ? '[' : '{'
    const close = Array.isArray(value) ? ']' : '}'
    const item = ([key, each]: [string | null, unknown], inner: string) => `${key === null ? '' : `${JSON.stringify(key)}: `}${write(each, inner)}`
    if (entries.length === 0) return `${open}${close}`
    if (entries.every(([, each]) => each === null || typeof each !== 'object')) return `${open}${entries.map((entry) => item(entry, indent)).join(', ')}${close}`
    const inner = `${indent}  `
    return `${open}\n${entries.map((entry) => `${inner}${item(entry, inner)}`).join(',\n')}\n${indent}${close}`
  }
  return `${write(file, '')}\n`
}
