import { fromJson, type JsonValue, toJson } from '@bufbuild/protobuf'
import { GetBehaviorDetailsResponseSchema } from '../gen/behaviors_pb.js'
import { ComboSchema, GlobalSettingsSchema } from '../gen/dax/combo/combo_pb.js'
import { MacroDetailSchema, MacroGlobalSettingsSchema } from '../gen/dax/macro/macro_pb.js'
import { KeymapSchema, PhysicalLayoutsSchema } from '../gen/keymap_pb.js'
import { DAX_GESTURE_IDENTIFIER } from '../subsystems/dax-gesture'
import { DAX_MACRO_IDENTIFIER, DaxMacroApi, type MacroDetail, type MacroGlobalSettings, type MacroList, MacroSource } from '../subsystems/dax-macro'
import { DAX_POINTER_IDENTIFIER } from '../subsystems/dax-pointer'
import { DAX_SETTINGS_IDENTIFIER, type DaxSetting, DaxSettingKind, DaxSettingsApi, decodeBool, decodeInt32 } from '../subsystems/dax-settings'
import { DAX_TRACKBALL_IDENTIFIER } from '../subsystems/dax-trackball'
import { type Combo, type ComboGlobalSettings, ComboSource, RUNTIME_COMBO_IDENTIFIER, RuntimeComboApi } from '../subsystems/runtime-combo'
import type { EncoderModel, KeyboardModel } from './model'
import type { DeviceIdentity, DeviceSession } from './session'

/**
 * The dax settings owners a snapshot records. The encoder bindings are left to `encoders`, which
 * the app's model already reads.
 */
export const SNAPSHOT_SETTINGS_OWNERS = [DAX_TRACKBALL_IDENTIFIER, DAX_POINTER_IDENTIFIER, DAX_GESTURE_IDENTIFIER] as const

type SettingKindName = 'int32' | 'bool' | 'bytes'

/** One setting of a dax settings owner as the firmware declares it: its form, and each slot's default. */
export interface SettingDeclaration {
  key: string
  kind: SettingKindName
  readOnly: boolean
  /** INT32 only. */
  min?: number
  max?: number
  /** By slot: a number (INT32), a boolean (BOOL) or the bytes in hex (BYTES); null where the slot has no default. */
  defaults: (number | boolean | string | null)[]
}

export interface SettingsOwnerDeclaration {
  owner: string
  settings: SettingDeclaration[]
}

/**
 * What the keyboard's own subsystems hold beyond the keymap, as the firmware lists it: the seed of the
 * fake keyboard, so that nothing about a keyboard is typed in by hand. A null subsystem is not carried.
 */
export interface DeviceFeatures {
  /** The declared settings only: what was written over a default is the owner's, not the firmware's. */
  settings: SettingsOwnerDeclaration[] | null
  /**
   * Every macro the keyboard shows, with its source, as it shows it: a snapshot records the keyboard as
   * it is, edits saved to it included, as it records the keymap. The devicetree body of an overridden
   * macro is not listed, so the body shown stands in for it.
   */
  macros: { list: Omit<MacroList, 'macros'>; settings: MacroGlobalSettings; macros: MacroDetail[] } | null
  /** Every combo the keyboard lists, with its source, and the global settings, as it shows them. */
  combos: { settings: ComboGlobalSettings; combos: Combo[] } | null
}

/** A connected keyboard as the fake keyboard plays it. */
export interface KeyboardSeed extends KeyboardModel, DeviceFeatures {}

/** A keyboard's readable state as plain JSON: the input of the fake keyboard and of tests. */
export interface DeviceSnapshot {
  identity: DeviceIdentity
  layouts: JsonValue
  keymap: JsonValue
  behaviors: JsonValue[]
  /** Each turn's binding as the firmware lists it; whether one is written or unsaved is not kept. */
  encoders: Pick<EncoderModel, 'sensor' | 'layers'>[] | null
  settings: SettingsOwnerDeclaration[] | null
  macros: { list: Omit<MacroList, 'macros'>; settings: JsonValue; macros: unknown[] } | null
  combos: { settings: JsonValue; combos: JsonValue[] } | null
}

const full = { alwaysEmitImplicit: true }

const KINDS: Record<SettingKindName, DaxSettingKind> = { int32: DaxSettingKind.INT32, bool: DaxSettingKind.BOOL, bytes: DaxSettingKind.BYTES }
const KIND_NAMES = Object.fromEntries(Object.entries(KINDS).map(([name, kind]) => [kind, name])) as Partial<Record<DaxSettingKind, SettingKindName>>

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

export const settingKind = (name: SettingKindName): DaxSettingKind => KINDS[name]

const declaredDefault = (kind: DaxSettingKind, bytes: Uint8Array | null): number | boolean | string | null => {
  if (bytes === null) return null
  if (kind === DaxSettingKind.INT32) return decodeInt32(bytes)
  if (kind === DaxSettingKind.BOOL) return decodeBool(bytes)
  return hex(bytes)
}

/** The bytes a declared default stands for. */
export function defaultBytes(declaration: SettingDeclaration, slot: number): Uint8Array | null {
  const value = declaration.defaults[slot]
  if (value === null || value === undefined) return null
  if (typeof value === 'number') {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setInt32(0, value, true)
    return bytes
  }
  if (typeof value === 'boolean') return Uint8Array.of(value ? 1 : 0)
  return Uint8Array.from(value.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

/** The settings an owner lists, as declarations: one per key in the order listed, its slots in order. */
export function declareSettings(listed: DaxSetting[]): SettingDeclaration[] {
  const declarations: SettingDeclaration[] = []
  for (const setting of listed) {
    let declaration = declarations.find((each) => each.key === setting.key)
    if (!declaration) {
      const kind = KIND_NAMES[setting.kind]
      if (!kind) throw new Error(`${setting.key} is of a kind this app does not know (${setting.kind})`)
      declaration = { key: setting.key, kind, readOnly: setting.readOnly, ...(kind === 'int32' ? { min: setting.min, max: setting.max } : {}), defaults: [] }
      declarations.push(declaration)
    }
    if (setting.slot !== declaration.defaults.length) throw new Error(`${setting.key} listed slot ${setting.slot} out of order`)
    declaration.defaults.push(declaredDefault(setting.kind, setting.defaultValue))
  }
  return declarations
}

/** Reads what a snapshot keeps of the keyboard's own subsystems. Every request only reads. */
export async function readFeatures(session: DeviceSession): Promise<DeviceFeatures> {
  const settingsChannel = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  const settings = await (async () => {
    if (!settingsChannel) return null
    const declared: SettingsOwnerDeclaration[] = []
    for (const owner of SNAPSHOT_SETTINGS_OWNERS) {
      if (session.subsystemIndex(owner) !== null) declared.push({ owner, settings: declareSettings(await new DaxSettingsApi(settingsChannel).list(owner)) })
    }
    return declared
  })()

  const macroChannel = session.subsystem(DAX_MACRO_IDENTIFIER)
  const macros = await (async () => {
    if (!macroChannel) return null
    const api = new DaxMacroApi(macroChannel)
    const { macros: shown, ...list } = await api.listMacros()
    const details: MacroDetail[] = []
    for (const { slot } of shown) details.push(await api.getMacro(slot))
    return { list, settings: await api.getGlobalSettings(), macros: details }
  })()

  const comboChannel = session.subsystem(RUNTIME_COMBO_IDENTIFIER)
  const combos = await (async () => {
    if (!comboChannel) return null
    const { settings: globals, slots } = await new RuntimeComboApi(comboChannel).listSlots()
    return { settings: globals, combos: slots.filter((each) => each !== null) }
  })()

  return { settings, macros, combos }
}

/** Each macro and combo that was edited or created on the keyboard rather than coming with its devicetree. */
export function writtenOnTheKeyboard({ macros, combos }: DeviceFeatures): string[] {
  const how = (runtime: boolean) => (runtime ? 'created on the keyboard' : 'edited over its default')
  return [
    ...(macros?.macros ?? [])
      .filter(({ source }) => source === MacroSource.OVERRIDDEN || source === MacroSource.RUNTIME)
      .map(({ slot, name, source }) => `macro ${slot} "${name}" (${how(source === MacroSource.RUNTIME)})`),
    ...(combos?.combos ?? [])
      .filter(({ source }) => source === ComboSource.OVERRIDDEN || source === ComboSource.RUNTIME)
      .map(({ index, name, source }) => `combo ${index} "${name}" (${how(source === ComboSource.RUNTIME)})`),
  ]
}

export function toSnapshot(seed: KeyboardSeed): DeviceSnapshot {
  return {
    identity: seed.identity,
    layouts: toJson(PhysicalLayoutsSchema, seed.layouts, full),
    keymap: toJson(KeymapSchema, seed.keymap, full),
    behaviors: seed.behaviors.map((behavior) => toJson(GetBehaviorDetailsResponseSchema, behavior, full)),
    encoders: seed.encoders?.map(({ sensor, layers }) => structuredClone({ sensor, layers })) ?? null,
    settings: seed.settings && structuredClone(seed.settings),
    macros: seed.macros && {
      list: { ...seed.macros.list },
      settings: toJson(MacroGlobalSettingsSchema, seed.macros.settings, full),
      macros: seed.macros.macros.map((each) => toJson(MacroDetailSchema, each, full)),
    },
    combos: seed.combos && {
      settings: toJson(GlobalSettingsSchema, seed.combos.settings, full),
      combos: seed.combos.combos.map((each) => toJson(ComboSchema, each, full)),
    },
  }
}

export function fromSnapshot(snapshot: DeviceSnapshot): KeyboardSeed {
  return {
    identity: snapshot.identity,
    layouts: fromJson(PhysicalLayoutsSchema, snapshot.layouts),
    keymap: fromJson(KeymapSchema, snapshot.keymap),
    behaviors: snapshot.behaviors.map((behavior) => fromJson(GetBehaviorDetailsResponseSchema, behavior)),
    encoders: snapshot.encoders?.map((encoder) => structuredClone(encoder)) ?? null,
    settings: snapshot.settings && structuredClone(snapshot.settings),
    macros: snapshot.macros && {
      list: { ...snapshot.macros.list },
      settings: fromJson(MacroGlobalSettingsSchema, snapshot.macros.settings),
      macros: snapshot.macros.macros.map((each) => fromJson(MacroDetailSchema, each as JsonValue)),
    },
    combos: snapshot.combos && {
      settings: fromJson(GlobalSettingsSchema, snapshot.combos.settings),
      combos: snapshot.combos.combos.map((each) => fromJson(ComboSchema, each)),
    },
  }
}
