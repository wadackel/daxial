import { cleanName } from '../rpc/clean-name'
import { type DaxSetting, DaxSettingKind, type DaxSettingsApi, decodeBool, decodeInt32, encodeBool, encodeInt32 } from './dax-settings'

/**
 * Owner of the pointer modes' settings in the dax firmware module. It serves no request itself; each
 * mode is a slot of the settings below, in devicetree order, and the mouse layer is one setting of
 * the whole owner.
 */
export const DAX_POINTER_IDENTIFIER = 'dax_pointer'

/** What a mode does to the movement it is given, and when it is on, as the app edits it. */
export interface ModeSettings {
  scaleMultiplier: number
  scaleDivisor: number
  rotationDegrees: number
  xInvert: boolean
  yInvert: boolean
  xySwapEnabled: boolean
  xyToScrollEnabled: boolean
  /** Bit n is the layer with id n; 0 means every layer. Passed over while `calledOnly`. */
  activeLayers: number
  /** Off unless a key calls it. */
  calledOnly: boolean
}

export type ModeSetting = keyof ModeSettings
type NumberSetting = { [K in ModeSetting]: ModeSettings[K] extends number ? K : never }[ModeSetting]

/** The keys at the top of proto/modules/dax/settings/settings.proto. */
export const POINTER_KEYS = {
  scaleMultiplier: 'scale_mul',
  scaleDivisor: 'scale_div',
  rotationDegrees: 'rotation',
  xInvert: 'x_invert',
  yInvert: 'y_invert',
  xySwapEnabled: 'xy_swap',
  xyToScrollEnabled: 'xy_to_scroll',
  activeLayers: 'layers',
  calledOnly: 'called_only',
} as const satisfies Record<ModeSetting, string>
export const POINTER_NAME_KEY = 'name'
/** The most bytes in a mode's name. */
export const MODE_NAME_BYTES = 24

/** How the factor rises from slow to fast, by the number the firmware gives it. */
export const ACCELERATION_CURVES = ['smooth', 'linear'] as const
export type AccelerationCurve = (typeof ACCELERATION_CURVES)[number]

/**
 * How a mode speeds up with the device, as the app edits it: its scale is multiplied by `slowPercent`
 * at rest, rises along `curve` to `fastPercent` at `fastSpeed`, and stays there above it. "smooth" is
 * S-shaped: slow movement stays near `slowPercent` and the factor levels off into `fastPercent`. The
 * speed is counts per second as the mode takes them, so it follows the sensor's resolution.
 */
export interface AccelerationSettings {
  slowPercent: number
  fastPercent: number
  fastSpeed: number
  curve: AccelerationCurve
}

export type AccelerationSetting = keyof AccelerationSettings
type AccelerationNumber = Exclude<AccelerationSetting, 'curve'>

export const ACCELERATION_KEYS = {
  slowPercent: 'accel_min',
  fastPercent: 'accel_max',
  fastSpeed: 'accel_speed',
  curve: 'accel_curve',
} as const satisfies Record<AccelerationSetting, string>

/** Both factors at this turn acceleration off: the mode scales as it would without it. */
export const ACCELERATION_OFF = 100

export const accelerates = ({ slowPercent, fastPercent }: AccelerationSettings) => slowPercent !== ACCELERATION_OFF || fastPercent !== ACCELERATION_OFF

export interface Acceleration extends AccelerationSettings {
  ranges: Record<AccelerationNumber, { min: number; max: number }>
}

/** The layer held while the ball moves, as the app edits it. */
export interface MouseLayerSettings {
  enabled: boolean
  /** A layer id. */
  layer: number
  activationDelayMs: number
  deactivationDelayMs: number
}

export type MouseLayerSetting = keyof MouseLayerSettings
type MouseLayerNumber = { [K in MouseLayerSetting]: MouseLayerSettings[K] extends number ? K : never }[MouseLayerSetting]

export const MOUSE_LAYER_KEYS = {
  enabled: 'mouse_layer_on',
  layer: 'mouse_layer',
  activationDelayMs: 'mouse_layer_after_ms',
  deactivationDelayMs: 'mouse_layer_back_ms',
} as const satisfies Record<MouseLayerSetting, string>

/** When a mode is on by itself, apart from the keys that call it. */
export type ModeCondition = 'always' | 'layers' | 'called'

export const conditionOf = (mode: ModeSettings): ModeCondition => (mode.calledOnly ? 'called' : mode.activeLayers === 0 ? 'always' : 'layers')

export interface Mode extends ModeSettings {
  slot: number
  name: string
  /** The devicetree names it: it cannot be deleted, only reset. */
  builtIn: boolean
  /** What the keyboard accepts for each number. */
  ranges: Record<NumberSetting, { min: number; max: number }>
  /** A value was written to one of its settings, so a reset has something to forget. */
  written: boolean
  /** Null on a keyboard whose firmware has no acceleration. */
  acceleration: Acceleration | null
}

export interface MouseLayer extends MouseLayerSettings {
  ranges: Record<MouseLayerNumber, { min: number; max: number }>
  written: boolean
}

export interface PointerModes {
  /** The modes that have a name, in slot order. */
  modes: Mode[]
  /** Slots no mode holds, in slot order: the next mode made takes the first. */
  free: number[]
  /** The names the devicetree gives, by slot: no other mode may take one. */
  reserved: { slot: number; name: string }[]
  mouseLayer: MouseLayer
}

const SETTINGS = Object.keys(POINTER_KEYS) as ModeSetting[]
const ACCELERATION_SETTINGS = Object.keys(ACCELERATION_KEYS) as AccelerationSetting[]
const MOUSE_LAYER_SETTINGS = Object.keys(MOUSE_LAYER_KEYS) as MouseLayerSetting[]

const isMouseLayerKey = (key: string) => (Object.values(MOUSE_LAYER_KEYS) as string[]).includes(key)

/** A mode name as `nameMode` would write it, so the app compares only names in one form. */
const decodeName = (bytes: Uint8Array | undefined) => (bytes ? cleanName(new TextDecoder().decode(bytes)) : '')

/** The keyboard's firmware lacks a setting this version of the app expects: it is older or newer than the app. */
export class MissingSettingError extends Error {}

/** A number or a switch as listed, or a refusal to go on: the app has no stand-in for a setting the keyboard should have. */
function valueOf(listed: DaxSetting | undefined, key: string, where: string): { value: number | boolean; min: number; max: number } {
  const value = listed?.kind === DaxSettingKind.BOOL ? decodeBool(listed.value) : decodeInt32(listed?.value ?? null)
  if (!listed || value === null) throw new MissingSettingError(`The keyboard lists no ${key} for ${where}. Its firmware does not match this version of daxial: update it.`)
  return { value, min: listed.min, max: listed.max }
}

/** A firmware older than acceleration lists none of its keys; one that lists some lists them all. */
function accelerationOf(slot: number, byKey: Map<string, DaxSetting>): Acceleration | null {
  if (ACCELERATION_SETTINGS.every((setting) => !byKey.has(ACCELERATION_KEYS[setting]))) return null
  const where = `pointer mode ${slot}`
  const read = (setting: AccelerationSetting) => valueOf(byKey.get(ACCELERATION_KEYS[setting]), ACCELERATION_KEYS[setting], where) as { value: number; min: number; max: number }
  const [slow, fast, speed] = (['slowPercent', 'fastPercent', 'fastSpeed'] as const).map(read)
  const curve = ACCELERATION_CURVES[read('curve').value]
  if (!curve) throw new MissingSettingError(`The keyboard holds an acceleration curve this version of daxial does not know for ${where}: update daxial.`)
  const range = ({ min, max }: { min: number; max: number }) => ({ min, max })
  return {
    slowPercent: slow.value,
    fastPercent: fast.value,
    fastSpeed: speed.value,
    curve,
    ranges: { slowPercent: range(slow), fastPercent: range(fast), fastSpeed: range(speed) },
  }
}

function modeOf(slot: number, listed: DaxSetting[]): Mode {
  const byKey = new Map(listed.map((setting) => [setting.key, setting]))
  const values: Partial<Record<ModeSetting, number | boolean>> = {}
  const ranges: Partial<Mode['ranges']> = {}
  for (const setting of SETTINGS) {
    const { value, min, max } = valueOf(byKey.get(POINTER_KEYS[setting]), POINTER_KEYS[setting], `pointer mode ${slot}`)
    values[setting] = value
    if (typeof value === 'number') ranges[setting as NumberSetting] = { min, max }
  }
  const name = byKey.get(POINTER_NAME_KEY)
  return {
    ...(values as unknown as ModeSettings),
    slot,
    name: decodeName(name?.value),
    builtIn: (name?.defaultValue ?? null) !== null,
    ranges: ranges as Mode['ranges'],
    written: listed.some((setting) => setting.written && !setting.readOnly),
    acceleration: accelerationOf(slot, byKey),
  }
}

function mouseLayerOf(listed: DaxSetting[]): MouseLayer {
  const byKey = new Map(listed.map((setting) => [setting.key, setting]))
  const values: Partial<Record<MouseLayerSetting, number | boolean>> = {}
  const ranges: Partial<MouseLayer['ranges']> = {}
  for (const setting of MOUSE_LAYER_SETTINGS) {
    const { value, min, max } = valueOf(byKey.get(MOUSE_LAYER_KEYS[setting]), MOUSE_LAYER_KEYS[setting], 'the mouse layer')
    values[setting] = value
    if (typeof value === 'number') ranges[setting as MouseLayerNumber] = { min, max }
  }
  return {
    ...(values as unknown as MouseLayerSettings),
    ranges: ranges as MouseLayer['ranges'],
    written: listed.some((setting) => setting.written),
  }
}

/** Every mode the keyboard has, the free slots and the mouse layer. */
export async function listPointerModes(api: DaxSettingsApi): Promise<PointerModes> {
  const listed = await api.list(DAX_POINTER_IDENTIFIER)
  const named = listed.filter((setting) => setting.key === POINTER_NAME_KEY).toSorted((a, b) => a.slot - b.slot)
  const modes: Mode[] = []
  const free: number[] = []
  for (const { slot, value } of named) {
    // Free is the firmware's word: a name of no bytes. One of characters nothing draws still holds a mode.
    if (value.length === 0) free.push(slot)
    // The mouse layer's settings sit in slot 0 too, but belong to no mode.
    else modes.push(modeOf(slot, listed.filter((setting) => setting.slot === slot && !isMouseLayerKey(setting.key))))
  }
  return {
    modes,
    free,
    reserved: named.flatMap(({ slot, defaultValue }) => (defaultValue === null ? [] : [{ slot, name: decodeName(defaultValue) }])),
    mouseLayer: mouseLayerOf(listed.filter((setting) => isMouseLayerKey(setting.key))),
  }
}

export const writeMode = <K extends ModeSetting>(api: DaxSettingsApi, slot: number, setting: K, value: ModeSettings[K]) =>
  api.write(DAX_POINTER_IDENTIFIER, POINTER_KEYS[setting], slot, typeof value === 'boolean' ? encodeBool(value) : encodeInt32(value as number))

export const writeAcceleration = <K extends AccelerationSetting>(api: DaxSettingsApi, slot: number, setting: K, value: AccelerationSettings[K]) =>
  api.write(DAX_POINTER_IDENTIFIER, ACCELERATION_KEYS[setting], slot, encodeInt32(typeof value === 'number' ? value : ACCELERATION_CURVES.indexOf(value)))

/** Creates a mode in a free slot, or renames one. The keyboard refuses a name another mode shows or the devicetree gives. */
export const nameMode = (api: DaxSettingsApi, slot: number, name: string) =>
  api.write(DAX_POINTER_IDENTIFIER, POINTER_NAME_KEY, slot, new TextEncoder().encode(cleanName(name)))

/**
 * Forgets what was written to the mode: one the devicetree defines shows its own values again, and
 * one made at runtime is gone, its slot free for the next. Discard brings it back.
 */
export async function resetMode(api: DaxSettingsApi, slot: number): Promise<void> {
  const written = (await api.list(DAX_POINTER_IDENTIFIER)).filter((setting) => setting.slot === slot && setting.written && !setting.readOnly && setting.key !== POINTER_NAME_KEY && !isMouseLayerKey(setting.key))
  for (const setting of written) await api.reset(DAX_POINTER_IDENTIFIER, setting.key, slot)
  // The name last, so a mode never shows as free while it still holds values.
  await api.reset(DAX_POINTER_IDENTIFIER, POINTER_NAME_KEY, slot)
}

export const writeMouseLayer = <K extends MouseLayerSetting>(api: DaxSettingsApi, setting: K, value: MouseLayerSettings[K]) =>
  api.write(DAX_POINTER_IDENTIFIER, MOUSE_LAYER_KEYS[setting], 0, typeof value === 'boolean' ? encodeBool(value) : encodeInt32(value as number))

export async function resetMouseLayer(api: DaxSettingsApi): Promise<void> {
  const written = (await api.list(DAX_POINTER_IDENTIFIER)).filter((setting) => isMouseLayerKey(setting.key) && setting.written)
  for (const setting of written) await api.reset(DAX_POINTER_IDENTIFIER, setting.key, setting.slot)
}

/**
 * Why a name, as it will be written, cannot be given to the mode in `slot` (null for a new one): it
 * is empty, or another mode has it. Its length (MODE_NAME_BYTES) is the name field's to check, as
 * every name field checks its own.
 */
export function nameProblem(name: string, slot: number | null, { modes, reserved }: Pick<PointerModes, 'modes' | 'reserved'>): string | null {
  if (name === '') return 'Give the mode a name.'
  // The keyboard keeps each name the devicetree gives for its own mode, so a reset never repeats one.
  const others = [...modes.filter((mode) => mode.slot !== slot), ...reserved.filter((given) => given.slot !== slot)]
  if (others.some((other) => other.name === name)) return 'Another mode has that name, or the firmware gives it to another mode.'
  return null
}
