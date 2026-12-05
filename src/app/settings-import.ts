import { create, equals } from '@bufbuild/protobuf'
import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import { MacroStepSchema } from '../gen/dax/macro/macro_pb.js'
import type { DeviceSession } from '../device/session'
import { layerLabelsOf } from '../keymap/names'
import { cleanName } from '../rpc/clean-name'
import { type BindingValue, sameBinding } from '../keymap/params'
import { DAX_ENCODER_IDENTIFIER, ENCODER_BINDING_KEY, ENCODER_MAX_TAP_MS, encodeEncoderBinding } from '../subsystems/dax-encoder'
import { DAX_GESTURE_IDENTIFIER, encodeGesture, GESTURE_DIRECTIONS, isValidPattern } from '../subsystems/dax-gesture'
import { DaxMacroApi, MACRO_LIMITS, MacroSource, type MacroStepInit, packKeyTaps } from '../subsystems/dax-macro'
import { DAX_POINTER_IDENTIFIER, MODE_NAME_BYTES, POINTER_NAME_KEY } from '../subsystems/dax-pointer'
import { DAX_SETTINGS_IDENTIFIER, type DaxSetting, DaxSettingKind, DaxSettingsApi, encodeBool, encodeInt32 } from '../subsystems/dax-settings'
import { COMBO_LIMITS, type Combo, type ComboConfig, ComboSource, isEmptyCombo, RUNTIME_COMBO_IDENTIFIER, RuntimeComboApi, SlowReleaseOverride } from '../subsystems/runtime-combo'
import { DAX_MACRO_IDENTIFIER } from '../subsystems/dax-macro'
import {
  type FileBinding,
  type FileBytes,
  type FileCombo,
  type FileMacroStep,
  type FileSettingValue,
  type HeldSettings,
  SETTINGS_FILE_FORMAT,
  SETTINGS_FILE_VERSION,
  type SettingsFile,
} from './settings-file'

/** The keyboard a file is loaded onto: its model, its behaviors, and what it holds now. */
export interface ImportTarget {
  name: string
  behaviors: readonly GetBehaviorDetailsResponse[]
  held: HeldSettings
}

// ---------------------------------------------------------------------------------------------
// Reading the file

type Json = unknown
const isObject = (value: Json): value is Record<string, Json> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isUint = (value: Json, max = 0xffffffff): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max
const isInt32 = (value: Json): value is number => Number.isInteger(value) && (value as number) >= -0x80000000 && (value as number) <= 0x7fffffff

class Shape {
  readonly problems: string[] = []
  check(ok: boolean, where: string, what: string): boolean {
    if (!ok) this.problems.push(`${where} is not ${what}.`)
    return ok
  }
}

const isBinding = (value: Json): value is FileBinding => isObject(value) && typeof value.behavior === 'string' && isUint(value.param1) && isUint(value.param2)
const isBytes = (value: Json): value is FileBytes => typeof value === 'string' || (isObject(value) && typeof value.hex === 'string' && /^(?:[0-9a-f]{2})*$/i.test(value.hex))
const STEP_KINDS = ['tap', 'down', 'up'] as const
const isStep = (value: Json): value is FileMacroStep =>
  isObject(value) &&
  Object.keys(value).length === 1 &&
  (STEP_KINDS.some((kind) => isBinding(value[kind])) || isUint(value.delayMs) || ('keys' in value && isBytes(value.keys)))
const isSource = (value: Json) => value === 'default' || value === 'overridden' || value === 'runtime'
const isSettingValue = (value: Json): value is FileSettingValue =>
  typeof value === 'number' ||
  typeof value === 'boolean' ||
  isBytes(value) ||
  (isObject(value) && isBinding(value.binding) && (isUint(value.tapMs, 0xffff) || (isUint(value.profile, 0xff) && Array.isArray(value.pattern))))

/**
 * The file, or what is wrong with its shape. Only the shape: whether the keyboard can take what it
 * holds is `checkImport`'s to say.
 */
export function parseSettingsFile(text: string): { file: SettingsFile } | { problems: string[] } {
  let value: Json
  try {
    value = JSON.parse(text)
  } catch {
    return { problems: ['The file is not JSON. Choose a file that Export settings made.'] }
  }
  if (!isObject(value) || value.format !== SETTINGS_FILE_FORMAT) return { problems: ['The file is not a daxial settings file. Choose a file that Export settings made.'] }
  if (value.version !== SETTINGS_FILE_VERSION) return { problems: [`The file is of version ${String(value.version)}, which this version of daxial cannot read.`] }
  const shape = new Shape()
  shape.check(typeof value.keyboard === 'string', 'The keyboard name', 'text')
  if (shape.check(Array.isArray(value.layers) && value.layers.length > 0, 'The layers', 'a list')) {
    ;(value.layers as Json[]).forEach((layer, index) => {
      const where = `Layer ${index}`
      if (!shape.check(isObject(layer) && isUint(layer.id, 0xff) && typeof layer.name === 'string' && Array.isArray(layer.bindings), where, 'a layer')) return
      ;((layer as Record<string, Json[]>).bindings).forEach((binding, key) => shape.check(isBinding(binding), `Key ${key} of ${where.toLowerCase()}`, 'a binding'))
    })
  }
  if (value.settings !== null && shape.check(Array.isArray(value.settings), 'The settings', 'a list')) {
    for (const group of value.settings as Json[]) {
      if (!isObject(group) || typeof group.owner !== 'string' || !Array.isArray(group.settings)) {
        shape.check(false, 'A settings group', 'an owner and its settings')
        continue
      }
      for (const setting of group.settings as Json[]) {
        shape.check(isObject(setting) && typeof setting.key === 'string' && isUint(setting.slot) && typeof setting.written === 'boolean' && isSettingValue(setting.value), `A setting of ${group.owner}`, 'a setting')
      }
    }
  }
  const macros = value.macros
  if (macros !== null && shape.check(isObject(macros) && isUint(macros.tapMs) && Array.isArray(macros.macros), 'The macros', 'a tap time and a list')) {
    for (const macro of (macros as Record<string, Json[]>).macros) {
      shape.check(isObject(macro) && isUint(macro.slot) && typeof macro.name === 'string' && isSource(macro.source) && Array.isArray(macro.steps) && macro.steps.every(isStep), 'A macro', 'a macro')
    }
  }
  const combos = value.combos
  if (
    combos !== null &&
    shape.check(isObject(combos) && isUint(combos.timeoutMs) && typeof combos.slowRelease === 'boolean' && isUint(combos.requirePriorIdleMs) && Array.isArray(combos.combos), 'The combos', 'combo settings and a list')
  ) {
    for (const combo of (combos as Record<string, Json[]>).combos) {
      shape.check(
        isObject(combo) &&
          isUint(combo.slot) &&
          typeof combo.name === 'string' &&
          isSource(combo.source) &&
          Array.isArray(combo.keyPositions) &&
          combo.keyPositions.every((position) => isUint(position, 0xffff)) &&
          isBinding(combo.binding) &&
          isUint(combo.layerMask) &&
          typeof combo.enabled === 'boolean' &&
          isUint(combo.timeoutMs) &&
          isUint(combo.requirePriorIdleMs) &&
          (combo.slowRelease === 'inherit' || combo.slowRelease === 'on' || combo.slowRelease === 'off'),
        'A combo',
        'a combo',
      )
    }
  }
  return shape.problems.length > 0 ? { problems: shape.problems } : { file: value as unknown as SettingsFile }
}

// ---------------------------------------------------------------------------------------------
// What the file means on this keyboard

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
const bytesOf = (value: FileBytes) => (typeof value === 'string' ? new TextEncoder().encode(value) : fromHex(value.hex))
const sameBytes = (a: Uint8Array, b: Uint8Array | null) => b !== null && a.length === b.length && a.every((byte, index) => byte === b[index])
const byteLength = (text: string) => new TextEncoder().encode(text).length

/** Turns the file's names into this keyboard's local ids, noting each name it cannot place. */
class Resolver {
  readonly problems = new Set<string>()
  private readonly ids = new Map<string, number[]>()
  constructor(behaviors: readonly GetBehaviorDetailsResponse[]) {
    for (const behavior of behaviors) this.ids.set(behavior.displayName, [...(this.ids.get(behavior.displayName) ?? []), behavior.id])
  }

  binding({ behavior, param1, param2 }: FileBinding): BindingValue {
    const ids = this.ids.get(behavior) ?? []
    if (ids.length === 0) this.problems.add(`The file plays ${behavior}, which this keyboard does not have.`)
    else if (ids.length > 1) this.problems.add(`The file plays ${behavior}, a name two behaviors of this keyboard share.`)
    return { behaviorId: ids[0] ?? 0, param1, param2 }
  }
}

/** The bytes a setting of the file stands for on this keyboard, or why it has none. */
function settingBytes(owner: string, target: DaxSetting, value: FileSettingValue, resolver: Resolver): Uint8Array | string {
  if (target.kind === DaxSettingKind.INT32) {
    if (!isInt32(value)) return 'is not a number'
    if (value < target.min || value > target.max) return `is ${value}, outside ${target.min} to ${target.max}`
    return encodeInt32(value)
  }
  if (target.kind === DaxSettingKind.BOOL) return typeof value === 'boolean' ? encodeBool(value) : 'is not on or off'
  if (isBytes(value)) return bytesOf(value)
  if (typeof value !== 'object') return 'is not bytes'
  if (owner === DAX_ENCODER_IDENTIFIER && target.key === ENCODER_BINDING_KEY && 'tapMs' in value) {
    if (value.tapMs > ENCODER_MAX_TAP_MS) return `taps for ${value.tapMs} ms, more than ${ENCODER_MAX_TAP_MS}`
    return encodeEncoderBinding({ ...resolver.binding(value.binding), tapMs: value.tapMs })
  }
  if (owner === DAX_GESTURE_IDENTIFIER && target.key === 'gesture' && 'pattern' in value) {
    if (!value.pattern.every((direction) => (GESTURE_DIRECTIONS as readonly string[]).includes(direction)) || !isValidPattern(value.pattern)) return 'is no pattern a gesture can have'
    return encodeGesture({ profile: value.profile, pattern: value.pattern, binding: resolver.binding(value.binding) })
  }
  return 'is not what the setting holds'
}

const settingKey = (key: string, slot: number) => `${key}[${slot}]`

interface SettingWrite {
  owner: string
  key: string
  slot: number
  bytes: Uint8Array
}

/** What the keyboard must do to the typed settings: forget some values, then write others. */
interface SettingsPlan {
  resets: Omit<SettingWrite, 'bytes'>[]
  writes: SettingWrite[]
}

function planSettings(file: SettingsFile, held: HeldSettings, resolver: Resolver, problems: string[]): SettingsPlan {
  const plan: SettingsPlan = { resets: [], writes: [] }
  const fileOwners = new Map((file.settings ?? []).map((group) => [group.owner, group.settings]))
  const heldOwners = new Map((held.settings ?? []).map((group) => [group.owner, group.listed]))
  for (const owner of fileOwners.keys()) if (!heldOwners.has(owner)) problems.push(`The file has settings of ${owner}, which this keyboard does not have.`)
  for (const [owner, listed] of heldOwners) {
    const settings = fileOwners.get(owner)
    if (!settings) {
      problems.push(`This keyboard has settings of ${owner}, which the file does not have.`)
      continue
    }
    const wanted = new Map(settings.map((setting) => [settingKey(setting.key, setting.slot), setting]))
    const modes: ModeName[] = []
    for (const target of listed) {
      if (target.readOnly) continue
      const key = settingKey(target.key, target.slot)
      const setting = wanted.get(key)
      wanted.delete(key)
      if (!setting) {
        problems.push(`This keyboard has the setting ${owner} ${key}, which the file does not have.`)
        continue
      }
      const bytes = settingBytes(owner, target, setting.value, resolver)
      if (typeof bytes === 'string') {
        problems.push(`The file's ${owner} ${key} ${bytes}.`)
        continue
      }
      const at = { owner, key: target.key, slot: target.slot }
      // A name another mode shows is refused, so a mode's name is forgotten before any is written.
      const unique = isModeName(owner, target.key)
      if (unique && bytes.length > MODE_NAME_BYTES) {
        problems.push(`The file's ${owner} ${key} is a name longer than ${MODE_NAME_BYTES} bytes.`)
        continue
      }
      const writes = plan.writes.length
      if (setting.written) {
        if (target.written && sameBytes(bytes, target.value)) continue
        if (unique && target.written) plan.resets.push(at)
        plan.writes.push({ ...at, bytes })
      } else {
        if (target.written) plan.resets.push(at)
        // A build whose default differs from the value the file was made with gets that value written.
        // A slot without a default shows nothing, as an unnamed mode or a free gesture slot does.
        if (!sameBytes(bytes, target.defaultValue ?? new Uint8Array())) plan.writes.push({ ...at, bytes })
      }
      if (unique) modes.push({ slot: target.slot, shown: bytes, given: target.defaultValue, written: plan.writes.length > writes })
    }
    problems.push(...modeNameProblems(owner, modes))
    for (const key of wanted.keys()) problems.push(`The file has the setting ${owner} ${key}, which this keyboard does not have or cannot change.`)
  }
  // Names first, as a mode is made before it is changed.
  plan.writes.sort((a, b) => Number(b.key === POINTER_NAME_KEY && b.owner === DAX_POINTER_IDENTIFIER) - Number(a.key === POINTER_NAME_KEY && a.owner === DAX_POINTER_IDENTIFIER))
  return plan
}

interface ModeName {
  slot: number
  /** The name the slot shows once the file is loaded. */
  shown: Uint8Array
  /** The name the devicetree gives the slot, if any. */
  given: Uint8Array | null
  written: boolean
}

/**
 * The names the keyboard would refuse: an empty one, and one another slot shows or has from the
 * devicetree, which the firmware refuses even while that slot shows another name.
 */
function modeNameProblems(owner: string, modes: ModeName[]): string[] {
  return modes
    .filter((mode) => mode.written)
    .flatMap(({ slot, shown }) => {
      const where = `The file's ${owner} ${settingKey(POINTER_NAME_KEY, slot)}`
      if (shown.length === 0) return [`${where} is empty, and a mode needs a name.`]
      const other = modes.find((each) => each.slot !== slot && (sameBytes(shown, each.shown) || sameBytes(shown, each.given)))
      return other ? [`${where} is the name of mode ${other.slot}.`] : []
    })
}

const macroStepOf = (step: FileMacroStep, resolver: Resolver): MacroStepInit | string => {
  if ('tap' in step) return { step: { case: 'tap', value: resolver.binding(step.tap) } }
  if ('down' in step) return { step: { case: 'down', value: resolver.binding(step.down) } }
  if ('up' in step) return { step: { case: 'up', value: resolver.binding(step.up) } }
  if ('delayMs' in step) return { step: { case: 'delay', value: { delayMs: step.delayMs } } }
  const packed = typeof step.keys === 'string' ? packKeyTaps(step.keys) : fromHex(step.keys.hex)
  // One byte a key: a usage from 0x04 to 0x38 in the low seven bits, bit 7 adding left shift.
  if (!packed || packed.some((byte) => (byte & 0x7f) < 0x04 || (byte & 0x7f) > 0x38)) return `types ${JSON.stringify(step.keys)}, which a key sequence cannot type`
  if (packed.length > MACRO_LIMITS.packedKeys) return `types more than ${MACRO_LIMITS.packedKeys} keys in one step`
  return { step: { case: 'keyTapSequence', value: { packedKeys: packed } } }
}

const hasDefault = (source: MacroSource | ComboSource) => source === MacroSource.DEFAULT || source === MacroSource.OVERRIDDEN

interface MacroPlan {
  macros: { slot: number; name: string; source: 'default' | 'overridden' | 'runtime'; steps: MacroStepInit[] }[]
  tapMs: number
}

function planMacros(file: SettingsFile, held: HeldSettings, resolver: Resolver, problems: string[]): MacroPlan | null {
  if (!held.macros) {
    if (file.macros && file.macros.macros.length > 0) problems.push('The file has macros, and this keyboard has none.')
    return null
  }
  if (!file.macros) {
    problems.push('This keyboard has macros, and the file has none.')
    return null
  }
  const { list } = held.macros
  const defaults = new Set(list.macros.filter((macro) => hasDefault(macro.source)).map((macro) => macro.slot))
  const names = new Set<string>()
  const slots = new Set<number>()
  const macros: MacroPlan['macros'] = []
  for (const macro of file.macros.macros) {
    const where = `The file's macro ${macro.name}`
    if (macro.slot >= list.slotCount) problems.push(`${where} is in slot ${macro.slot}, and this keyboard has ${list.slotCount}.`)
    if (slots.has(macro.slot)) problems.push(`${where} shares slot ${macro.slot} with another.`)
    if (macro.name === '' || names.has(macro.name)) problems.push(`${where} has no name of its own.`)
    if (byteLength(macro.name) > Math.min(list.maxNameLength, MACRO_LIMITS.nameBytes)) problems.push(`${where} has a name longer than this keyboard takes.`)
    if (macro.source === 'runtime' && defaults.has(macro.slot)) problems.push(`${where} was made on the keyboard, and this keyboard's firmware has a macro in its slot.`)
    if (macro.source !== 'runtime' && !defaults.has(macro.slot)) problems.push(`${where} comes with the firmware, and this keyboard's firmware has no macro in its slot.`)
    names.add(macro.name)
    slots.add(macro.slot)
    const steps: MacroStepInit[] = []
    macro.steps.forEach((step, index) => {
      const made = macroStepOf(step, resolver)
      if (typeof made === 'string') problems.push(`Step ${index + 1} of ${where.replace("The file's ", '')} ${made}.`)
      else steps.push(made)
    })
    macros.push({ slot: macro.slot, name: macro.name, source: macro.source, steps })
  }
  for (const slot of defaults) if (!slots.has(slot)) problems.push(`This keyboard's firmware has a macro in slot ${slot}, which the file does not have.`)
  if (file.macros.tapMs > MACRO_LIMITS.maxTapMs) problems.push(`The file's macro tap time is ${file.macros.tapMs} ms, more than ${MACRO_LIMITS.maxTapMs}.`)
  return { macros: macros.toSorted((a, b) => a.slot - b.slot), tapMs: file.macros.tapMs }
}

const SLOW_RELEASE = { inherit: SlowReleaseOverride.INHERIT, on: SlowReleaseOverride.ON, off: SlowReleaseOverride.OFF } as const

interface ComboPlan {
  slots: ({ name: string; source: FileCombo['source']; config: ComboConfig } | null)[]
  settings: NonNullable<SettingsFile['combos']>
}

function planCombos(file: SettingsFile, held: HeldSettings, keyCount: number, resolver: Resolver, problems: string[]): ComboPlan | null {
  if (!held.combos) {
    if (file.combos && file.combos.combos.length > 0) problems.push('The file has combos, and this keyboard has none.')
    return null
  }
  if (!file.combos) {
    problems.push('This keyboard has combos, and the file has none.')
    return null
  }
  const { maxCombo } = held.combos.settings
  const slots: ComboPlan['slots'] = Array.from({ length: maxCombo }, () => null)
  for (const combo of file.combos.combos) {
    const where = `The file's combo ${combo.name || combo.slot}`
    const held_ = held.combos.slots[combo.slot] ?? null
    if (combo.slot >= maxCombo) {
      problems.push(`${where} is in slot ${combo.slot}, and this keyboard has ${maxCombo}.`)
      continue
    }
    if (slots[combo.slot]) problems.push(`${where} shares slot ${combo.slot} with another.`)
    const { keyPositions } = combo
    if (keyPositions.length < COMBO_LIMITS.minKeyPositions || keyPositions.length > COMBO_LIMITS.maxKeyPositions || new Set(keyPositions).size !== keyPositions.length) {
      problems.push(`${where} has ${keyPositions.length} keys or one twice.`)
    }
    if (keyPositions.some((position) => position >= keyCount)) problems.push(`${where} has a key this keyboard does not have.`)
    if (combo.timeoutMs > COMBO_LIMITS.maxMs || combo.requirePriorIdleMs > COMBO_LIMITS.maxMs) problems.push(`${where} has a time over ${COMBO_LIMITS.maxMs} ms.`)
    if (byteLength(combo.name) > COMBO_LIMITS.nameBytes) problems.push(`${where} has a name longer than ${COMBO_LIMITS.nameBytes} bytes.`)
    if (combo.source === 'default' && !(held_ && hasDefault(held_.source))) problems.push(`${where} comes with the firmware, and this keyboard's firmware has no combo in its slot.`)
    slots[combo.slot] = {
      name: combo.name,
      source: combo.source,
      config: {
        keyPositions,
        binding: resolver.binding(combo.binding),
        layerMask: combo.layerMask,
        enabled: combo.enabled,
        timeoutMs: combo.timeoutMs,
        requirePriorIdleMs: combo.requirePriorIdleMs,
        slowReleaseOverride: SLOW_RELEASE[combo.slowRelease],
      },
    }
  }
  held.combos.slots.forEach((combo, slot) => {
    // A combo the firmware gives cannot be taken away, only turned off, which the file would record.
    if (combo && hasDefault(combo.source) && !slots[slot]) problems.push(`This keyboard's firmware has a combo in slot ${slot}, which the file does not have.`)
  })
  if (file.combos.timeoutMs < 1 || file.combos.timeoutMs > COMBO_LIMITS.maxMs || file.combos.requirePriorIdleMs > COMBO_LIMITS.maxMs) problems.push('The file has a combo time this keyboard does not take.')
  return { slots, settings: file.combos }
}

interface LayerPlan {
  layers: { id: number; name: string; bindings: BindingValue[] }[]
}

function planLayers(file: SettingsFile, held: HeldSettings, resolver: Resolver, problems: string[]): LayerPlan {
  const { keymap } = held
  const capacity = keymap.layers.length + keymap.availableLayers
  const keyCount = keymap.layers[0]?.bindings.length ?? 0
  const ids = file.layers.map((layer) => layer.id)
  if (ids[0] !== 0) problems.push('The file does not start with the default layer, id 0.')
  if (new Set(ids).size !== ids.length) problems.push('The file names a layer id twice.')
  if (file.layers.length > capacity) problems.push(`The file has ${file.layers.length} layers, and this keyboard holds ${capacity}.`)
  const layers = file.layers.map((layer, position) => {
    const where = `Layer ${layer.name || position} of the file`
    if (layer.id >= capacity) problems.push(`${where} has id ${layer.id}, and this keyboard's ids end at ${capacity - 1}.`)
    if (layer.bindings.length !== keyCount) problems.push(`${where} has ${layer.bindings.length} keys, and this keyboard has ${keyCount}.`)
    if (byteLength(layer.name) >= keymap.maxLayerNameLength) problems.push(`${where} has a name longer than this keyboard takes.`)
    return { id: layer.id, name: layer.name, bindings: layer.bindings.map((binding) => resolver.binding(binding)) }
  })
  return { layers }
}

const isModeName = (owner: string, key: string) => owner === DAX_POINTER_IDENTIFIER && key === POINTER_NAME_KEY

const cleanBytes = (value: FileSettingValue): FileSettingValue => (isBytes(value) ? cleanName(new TextDecoder().decode(bytesOf(value))) : value)

/**
 * The file with every name as the keyboard will hold it. Each request that writes a name cleans it
 * first, so a check of the name as the file spells it passes a name the write then refuses or turns
 * into another's. A mode's name is a setting's bytes, which no name request sees.
 */
function withCleanNames(file: SettingsFile): SettingsFile {
  return {
    ...file,
    layers: file.layers.map((layer) => ({ ...layer, name: cleanName(layer.name) })),
    settings:
      file.settings &&
      file.settings.map((group) => ({
        ...group,
        settings: group.settings.map((setting) => (isModeName(group.owner, setting.key) ? { ...setting, value: cleanBytes(setting.value) } : setting)),
      })),
    macros: file.macros && { ...file.macros, macros: file.macros.macros.map((macro) => ({ ...macro, name: cleanName(macro.name) })) },
    combos: file.combos && { ...file.combos, combos: file.combos.combos.map((combo) => ({ ...combo, name: cleanName(combo.name) })) },
  }
}

export interface ImportPlan {
  layers: LayerPlan
  settings: SettingsPlan
  macros: MacroPlan | null
  combos: ComboPlan | null
}

/**
 * Everything the file asks of this keyboard, or every reason it cannot take it. Nothing is written
 * until this says the whole file fits: a keyboard left with part of a file serves no purpose.
 */
export function planImport(typed: SettingsFile, target: ImportTarget): { plan: ImportPlan } | { problems: string[] } {
  const file = withCleanNames(typed)
  if (file.keyboard !== target.name) return { problems: [`The file is for a ${file.keyboard}, and this keyboard is a ${target.name}.`] }
  const resolver = new Resolver(target.behaviors)
  const problems: string[] = []
  const layers = planLayers(file, target.held, resolver, problems)
  const settings = planSettings(file, target.held, resolver, problems)
  const macros = planMacros(file, target.held, resolver, problems)
  const combos = planCombos(file, target.held, target.held.keymap.layers[0]?.bindings.length ?? 0, resolver, problems)
  const all = [...resolver.problems, ...problems]
  return all.length > 0 ? { problems: all } : { plan: { layers, settings, macros, combos } }
}

// ---------------------------------------------------------------------------------------------
// Writing it

/** A write the keyboard refused partway through an import; `what` says which. */
export class ImportWriteError extends Error {
  readonly what: string
  constructor(what: string, cause: unknown) {
    super(`${what}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'ImportWriteError'
    this.what = what
  }
}

export interface ImportResult {
  /** Labels of the layers that keep a name the file does not give them: the firmware cannot clear one. */
  keptNames: string[]
}

const sameCombo = (combo: Combo | null, name: string, config: ComboConfig) =>
  combo !== null &&
  !isEmptyCombo(combo) &&
  combo.name === name &&
  sameBinding({ behaviorId: combo.behavior?.behaviorId ?? 0, param1: combo.behavior?.param1 ?? 0, param2: combo.behavior?.param2 ?? 0 }, config.binding) &&
  combo.keyPositions.length === config.keyPositions.length &&
  combo.keyPositions.every((position, index) => position === config.keyPositions[index]) &&
  combo.layerMask === config.layerMask &&
  combo.enabled === config.enabled &&
  combo.timeoutMs === config.timeoutMs &&
  combo.requirePriorIdleMs === config.requirePriorIdleMs &&
  combo.slowReleaseOverride === config.slowReleaseOverride

/**
 * Makes the keyboard hold what `planImport` planned, in RAM. The layers come first, so every setting
 * that names a layer id names one that is there; the keys come last, once the macros and the modes
 * they play are in their slots. Throws an `ImportWriteError` at the first refusal.
 */
export async function applyImport(session: DeviceSession, plan: ImportPlan, held: HeldSettings): Promise<ImportResult> {
  const write = async (what: string, request: () => Promise<unknown>) => {
    try {
      await request()
    } catch (error) {
      throw new ImportWriteError(what, error)
    }
  }
  const { studio } = session

  // The layers: those the file lacks go, the ids it has are brought in, then they are put in order.
  const wanted = plan.layers.layers.map((layer) => layer.id)
  const order = held.keymap.layers.map((layer) => layer.id)
  const labelOf = (id: number) => layerLabelsOf(held.keymap.layers).find((layer) => layer.id === id)?.label ?? `layer ${id}`
  for (const id of order.filter((each) => !wanted.includes(each))) {
    await write(`Removing ${labelOf(id)}`, () => studio.removeLayer(order.indexOf(id)))
    order.splice(order.indexOf(id), 1)
  }
  // The firmware gives the lowest free id, so ids below a wanted one come in too, and go again.
  const fillers: number[] = []
  const capacity = held.keymap.layers.length + held.keymap.availableLayers
  for (let tries = 0; wanted.some((id) => !order.includes(id)); tries++) {
    if (tries >= capacity) throw new ImportWriteError('Adding a layer', new Error('the keyboard gave no layer with the id the file has'))
    let added = 0
    await write('Adding a layer', async () => void (added = (await studio.addLayer()).layer.id))
    order.push(added)
    if (!wanted.includes(added)) fillers.push(added)
  }
  for (const id of fillers) {
    await write('Removing a layer added on the way', () => studio.removeLayer(order.indexOf(id)))
    order.splice(order.indexOf(id), 1)
  }
  for (let position = 1; position < wanted.length; position++) {
    const from = order.indexOf(wanted[position])
    if (from === position) continue
    await write(`Moving layer ${plan.layers.layers[position].name || position}`, () => studio.moveLayer(from, position, order.length))
    order.splice(position, 0, ...order.splice(from, 1))
  }

  const keymap = await studio.getKeymap()
  const keptIds: number[] = []
  for (const layer of plan.layers.layers) {
    const held_ = keymap.layers.find((each) => each.id === layer.id)
    if (!held_ || held_.name === layer.name) continue
    if (layer.name === '') keptIds.push(layer.id)
    else await write(`Naming layer ${layer.name}`, () => studio.setLayerName(layer.id, layer.name, keymap.maxLayerNameLength))
  }
  const keptNames = layerLabelsOf(keymap.layers)
    .filter((layer) => keptIds.includes(layer.id))
    .map((layer) => layer.label)

  if (plan.macros && held.macros) await applyMacros(new DaxMacroApi(session.subsystem(DAX_MACRO_IDENTIFIER)!), plan.macros, held.macros, write)

  const settingsChannel = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  if (settingsChannel) {
    const api = new DaxSettingsApi(settingsChannel)
    for (const { owner, key, slot } of plan.settings.resets) {
      await write(`Resetting ${owner} ${settingKey(key, slot)}`, () => api.reset(owner, key, slot))
    }
    for (const { owner, key, slot, bytes } of plan.settings.writes) {
      await write(`Writing ${owner} ${settingKey(key, slot)}`, () => api.write(owner, key, slot, bytes))
    }
  }

  if (plan.combos && held.combos) await applyCombos(new RuntimeComboApi(session.subsystem(RUNTIME_COMBO_IDENTIFIER)!), plan.combos, held.combos, write)

  for (const layer of plan.layers.layers) {
    const held_ = keymap.layers.find((each) => each.id === layer.id)
    for (const [keyPosition, binding] of layer.bindings.entries()) {
      const before = held_?.bindings[keyPosition]
      if (before && sameBinding(before, binding)) continue
      await write(`Setting key ${keyPosition} on layer ${layer.name || layer.id}`, () => studio.setLayerBinding({ layerId: layer.id, keyPosition, binding }))
    }
  }
  return { keptNames }
}

type Write = (what: string, request: () => Promise<unknown>) => Promise<void>

/**
 * Macro names are unique on the keyboard at every request, so the macros in the way go first: those
 * made on the keyboard are deleted, and those over a default take a name no macro has.
 */
async function applyMacros(api: DaxMacroApi, plan: MacroPlan, held: NonNullable<HeldSettings['macros']>, write: Write): Promise<void> {
  const { list } = held
  const taken = new Set([...list.macros.map((macro) => macro.name), ...plan.macros.map((macro) => macro.name)])
  let spare = 0
  const spareName = () => {
    let name: string
    do name = `~${++spare}`
    while (taken.has(name))
    taken.add(name)
    return name
  }
  const step = write
  const wanted = new Map(plan.macros.map((macro) => [macro.slot, macro]))
  // Every slot whose name changes steps aside first, a default included: a name another slot still
  // shows is refused, whichever order the slots are renamed in.
  const renamed = new Set<number>()
  for (const macro of list.macros) {
    const want = wanted.get(macro.slot)
    if (macro.source === MacroSource.RUNTIME) await step(`Deleting macro ${macro.name}`, () => api.deleteMacro(macro.slot))
    else if (want?.name !== macro.name) {
      await step(`Renaming macro ${macro.name}`, () => api.renameMacro(macro.slot, spareName()))
      renamed.add(macro.slot)
    }
  }
  const reset = new Set<number>()
  for (const macro of list.macros) {
    const resets = macro.source === MacroSource.OVERRIDDEN || renamed.has(macro.slot)
    if (!resets || wanted.get(macro.slot)?.source !== 'default') continue
    await step(`Resetting macro ${macro.name}`, () => api.resetMacro(macro.slot))
    reset.add(macro.slot)
  }
  const details = new Map(held.details.map((detail) => [detail.slot, detail]))
  const sameSteps = (slot: number, steps: MacroStepInit[]) => {
    const now = details.get(slot)?.steps
    return now !== undefined && now.length === steps.length && now.every((each, index) => equals(MacroStepSchema, each, create(MacroStepSchema, steps[index])))
  }
  const written = plan.macros.flatMap((macro) => {
    if (macro.source === 'runtime') return []
    const now = list.macros.find((each) => each.slot === macro.slot)
    if (macro.source === 'default') {
      // One edited over its default was reset above, to the default it hid, which cannot be read.
      if (now?.source !== MacroSource.DEFAULT) return []
      // Only a build whose default is another macro gets the file's written over it.
      if (now.name === macro.name && sameSteps(macro.slot, macro.steps)) return []
    }
    return [{ macro, renames: renamed.has(macro.slot) || now?.name !== macro.name }]
  })
  // A reset gives a slot back the name its default has, which another slot may be about to take.
  for (const { macro, renames } of written) if (renames && reset.has(macro.slot)) await step(`Renaming macro ${macro.name}`, () => api.renameMacro(macro.slot, spareName()))
  for (const { macro, renames } of written) {
    if (renames) await step(`Renaming macro ${macro.name}`, () => api.renameMacro(macro.slot, macro.name))
    await step(`Writing the steps of macro ${macro.name}`, () => api.rewriteSteps(macro.slot, macro.steps, 0))
  }
  const shown = new Map(list.macros.filter((macro) => macro.source !== MacroSource.RUNTIME).map((macro) => [macro.slot, macro]))
  // A new macro takes the first slot with nothing in it and no default, so the slots below one the
  // file has are filled on the way, and emptied again.
  const runtime = plan.macros.filter((each) => each.source === 'runtime')
  const last = runtime.at(-1)?.slot ?? -1
  const fillers: number[] = []
  for (let slot = 0; slot <= last; slot++) {
    if (shown.has(slot)) continue
    const macro = wanted.get(slot)
    const name = macro?.name ?? spareName()
    let made = -1
    await step(`Making macro ${name}`, async () => void (made = await api.createMacro(name)))
    if (made !== slot) throw new ImportWriteError(`Making macro ${name}`, new Error(`the keyboard put it in slot ${made}, not ${slot}`))
    if (!macro) fillers.push(slot)
  }
  for (const slot of fillers) await step('Deleting a macro made on the way', () => api.deleteMacro(slot))
  for (const macro of runtime) await step(`Writing the steps of macro ${macro.name}`, () => api.rewriteSteps(macro.slot, macro.steps, 0))
  if (held.settings.tapMs !== plan.tapMs) await step('Setting the macro tap time', () => api.setTapMs(plan.tapMs))
}

async function applyCombos(api: RuntimeComboApi, plan: ComboPlan, held: NonNullable<HeldSettings['combos']>, write: Write): Promise<void> {
  const step = write
  for (const [slot, combo] of plan.slots.entries()) {
    const now = held.slots[slot] ?? null
    if (!combo) {
      // Nothing there in the file: what was written goes. A default cannot be in the way, as planned.
      if (now && now.source !== ComboSource.DEFAULT) await step(`Clearing combo slot ${slot}`, () => api.resetCombo(slot))
      continue
    }
    const what = `combo ${combo.name || slot}`
    if (combo.source === 'default') {
      if (now?.source === ComboSource.OVERRIDDEN) await step(`Resetting ${what}`, () => api.resetCombo(slot))
      // A build whose default is another combo gets the file's written over it.
      if (now?.source !== ComboSource.DEFAULT || sameCombo(now, combo.name, combo.config)) continue
    }
    if (sameCombo(now, combo.name, combo.config)) continue
    await step(`Writing ${what}`, () => api.setCombo(slot, combo.config))
    await step(`Naming ${what}`, () => api.setComboName(slot, combo.name))
  }
  const { settings } = held
  if (settings.timeoutMs !== plan.settings.timeoutMs) await step('Setting the combo timeout', () => api.setTimeoutMs(plan.settings.timeoutMs))
  if (settings.slowRelease !== plan.settings.slowRelease) await step('Setting the combo slow release', () => api.setSlowRelease(plan.settings.slowRelease))
  if (settings.requirePriorIdleMs !== plan.settings.requirePriorIdleMs) await step('Setting the combo idle time', () => api.setRequirePriorIdleMs(plan.settings.requirePriorIdleMs))
}
