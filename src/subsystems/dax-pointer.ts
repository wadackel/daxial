import { type SubsystemChannel, SubsystemError } from './channel'
import { type DaxSetting, DaxSettingKind, type DaxSettingsApi, decodeBool, decodeInt32, encodeBool, encodeInt32 } from './dax-settings'
import { type Curve, type CurveKind, decodeCurve, encodeCurve } from './speed-curve'

/**
 * Owner of the pointer modes' settings in the dax firmware module. Each mode is a slot of the settings
 * below, in devicetree order; the mouse layer and the base speed are settings of the whole owner. Its
 * own request turns the speed reports on and off.
 */
export const DAX_POINTER_IDENTIFIER = 'dax_pointer'

/** What a mode does to the movement it is given, and when it is on, as the app edits it. */
export interface ModeSettings {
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

/** A mode's own curves, and the base ones, by kind. */
export const CURVE_KEYS = { pointer: 'pointer_curve', scroll: 'scroll_curve' } as const satisfies Record<CurveKind, string>
export const BASE_CURVE_KEYS = { pointer: 'base_pointer_curve', scroll: 'base_scroll_curve' } as const satisfies Record<CurveKind, string>
export const CURVE_KINDS: readonly CurveKind[] = ['pointer', 'scroll']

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
  /** Null where the mode has no curve of its own: the speed is then left to another mode or the base curve. */
  curves: Record<CurveKind, Curve | null>
  /** The devicetree names it: it cannot be deleted, only reset. */
  builtIn: boolean
  /** What the keyboard accepts for each number. */
  ranges: Record<NumberSetting, { min: number; max: number }>
  /** A value was written to one of its settings, so a reset has something to forget. */
  written: boolean
}

export interface MouseLayer extends MouseLayerSettings {
  ranges: Record<MouseLayerNumber, { min: number; max: number }>
  written: boolean
}

/** The speed while no mode that is on has a curve of its own. */
export interface BaseSpeed {
  curves: Record<CurveKind, Curve>
  /** A value was written to the curve, so a reset has something to forget. */
  written: Record<CurveKind, boolean>
}

export interface PointerModes {
  /** The modes that have a name, in slot order. */
  modes: Mode[]
  /** Slots no mode holds, in slot order: the next mode made takes the first. */
  free: number[]
  /** The names the devicetree gives, by slot: no other mode may take one. */
  reserved: { slot: number; name: string }[]
  mouseLayer: MouseLayer
  base: BaseSpeed
}

const SETTINGS = Object.keys(POINTER_KEYS) as ModeSetting[]
const MOUSE_LAYER_SETTINGS = Object.keys(MOUSE_LAYER_KEYS) as MouseLayerSetting[]

const isMouseLayerKey = (key: string) => (Object.values(MOUSE_LAYER_KEYS) as string[]).includes(key)
const isBaseKey = (key: string) => (Object.values(BASE_CURVE_KEYS) as string[]).includes(key)
/** The mouse layer and the base speed sit in slot 0 too, but belong to no mode. */
const isModeKey = (key: string) => !isMouseLayerKey(key) && !isBaseKey(key)

const decodeName = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : '')

/** The keyboard's firmware lacks a setting this version of the app expects: it is older or newer than the app. */
export class MissingSettingError extends Error {}

const missing = (key: string, where: string) => new MissingSettingError(`The keyboard lists no ${key} for ${where}. Its firmware does not match this version of daxial: update it.`)

/** A number or a switch as listed, or a refusal to go on: the app has no stand-in for a setting the keyboard should have. */
function valueOf(listed: DaxSetting | undefined, key: string, where: string): { value: number | boolean; min: number; max: number } {
  const value = listed?.kind === DaxSettingKind.BOOL ? decodeBool(listed.value) : decodeInt32(listed?.value ?? null)
  if (!listed || value === null) throw missing(key, where)
  return { value, min: listed.min, max: listed.max }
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
  const curveOf = (kind: CurveKind) => {
    const listedCurve = byKey.get(CURVE_KEYS[kind])
    if (!listedCurve) throw missing(CURVE_KEYS[kind], `pointer mode ${slot}`)
    // An empty slot is a mode without a curve of its own.
    return decodeCurve(listedCurve.value, kind)
  }
  const name = byKey.get(POINTER_NAME_KEY)
  return {
    ...(values as unknown as ModeSettings),
    slot,
    name: decodeName(name?.value),
    curves: { pointer: curveOf('pointer'), scroll: curveOf('scroll') },
    builtIn: (name?.defaultValue ?? null) !== null,
    ranges: ranges as Mode['ranges'],
    written: listed.some((setting) => setting.written && !setting.readOnly),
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

function baseSpeedOf(listed: DaxSetting[]): BaseSpeed {
  const byKey = new Map(listed.map((setting) => [setting.key, setting]))
  const curveOf = (kind: CurveKind) => {
    const curve = decodeCurve(byKey.get(BASE_CURVE_KEYS[kind])?.value ?? null, kind)
    // A firmware built without a dax,input-processor-speed lists no curves either.
    if (!curve) throw new MissingSettingError(`The keyboard lists no ${BASE_CURVE_KEYS[kind]}. Its firmware has no speed curves (dax,input-processor-speed), or does not match this version of daxial: update it.`)
    return curve
  }
  const written = (kind: CurveKind) => byKey.get(BASE_CURVE_KEYS[kind])?.written ?? false
  return { curves: { pointer: curveOf('pointer'), scroll: curveOf('scroll') }, written: { pointer: written('pointer'), scroll: written('scroll') } }
}

/** Every mode the keyboard has, the free slots, the mouse layer and the base speed. */
export async function listPointerModes(api: DaxSettingsApi): Promise<PointerModes> {
  const listed = await api.list(DAX_POINTER_IDENTIFIER)
  // First, so a firmware without speed curves is told as that rather than as a mode it cannot read.
  const base = baseSpeedOf(listed.filter((setting) => isBaseKey(setting.key)))
  const named = listed.filter((setting) => setting.key === POINTER_NAME_KEY).toSorted((a, b) => a.slot - b.slot)
  const modes: Mode[] = []
  const free: number[] = []
  for (const { slot, value } of named) {
    if (decodeName(value) === '') free.push(slot)
    else modes.push(modeOf(slot, listed.filter((setting) => setting.slot === slot && isModeKey(setting.key))))
  }
  return {
    modes,
    free,
    reserved: named.flatMap(({ slot, defaultValue }) => (defaultValue === null ? [] : [{ slot, name: decodeName(defaultValue) }])),
    mouseLayer: mouseLayerOf(listed.filter((setting) => isMouseLayerKey(setting.key))),
    base,
  }
}

export const writeMode = <K extends ModeSetting>(api: DaxSettingsApi, slot: number, setting: K, value: ModeSettings[K]) =>
  api.write(DAX_POINTER_IDENTIFIER, POINTER_KEYS[setting], slot, typeof value === 'boolean' ? encodeBool(value) : encodeInt32(value as number))

/** Gives the mode a curve of its own, or with null leaves its speed to the other modes and the base curve. */
export const writeModeCurve = (api: DaxSettingsApi, slot: number, kind: CurveKind, curve: Curve | null) =>
  curve ? api.write(DAX_POINTER_IDENTIFIER, CURVE_KEYS[kind], slot, encodeCurve(curve)) : api.reset(DAX_POINTER_IDENTIFIER, CURVE_KEYS[kind], slot)

/** Null puts back the curve the firmware comes with. */
export const writeBaseCurve = (api: DaxSettingsApi, kind: CurveKind, curve: Curve | null) =>
  curve ? api.write(DAX_POINTER_IDENTIFIER, BASE_CURVE_KEYS[kind], 0, encodeCurve(curve)) : api.reset(DAX_POINTER_IDENTIFIER, BASE_CURVE_KEYS[kind], 0)

/** Creates a mode in a free slot, or renames one. The keyboard refuses a name another mode shows or the devicetree gives. */
export const nameMode = (api: DaxSettingsApi, slot: number, name: string) => api.write(DAX_POINTER_IDENTIFIER, POINTER_NAME_KEY, slot, new TextEncoder().encode(name))

/**
 * Forgets what was written to the mode: one the devicetree defines shows its own values again, and
 * one made at runtime is gone, its slot free for the next. Discard brings it back.
 */
export async function resetMode(api: DaxSettingsApi, slot: number): Promise<void> {
  const written = (await api.list(DAX_POINTER_IDENTIFIER)).filter((setting) => setting.slot === slot && setting.written && !setting.readOnly && setting.key !== POINTER_NAME_KEY && isModeKey(setting.key))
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

export async function resetBaseSpeed(api: DaxSettingsApi): Promise<void> {
  const written = (await api.list(DAX_POINTER_IDENTIFIER)).filter((setting) => isBaseKey(setting.key) && setting.written)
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

/** What the keyboard measured while the ball moved, and what the curve in use gave there. */
export interface SpeedReport {
  kind: CurveKind
  /** The mode whose curve is in use; null for the base curve. */
  slot: number | null
  /** The ball's speed, in tenths of a cm/s: 0 once the ball has been still for a moment. */
  speed: number
  /** In CPI, or for scrolling in tenths of a step per inch. */
  value: number
}

const SPEED_REPORTS = 0x01
const BASE_SLOT = 0xff

/** `01 <kind> <slot> <speed:2> <value:2>`, as the firmware's pointer_rpc.c sends it; null for anything else. */
export function decodeSpeedReport(payload: Uint8Array): SpeedReport | null {
  if (payload.length < 7 || payload[0] !== SPEED_REPORTS || payload[1] > 1) return null
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  return { kind: payload[1] === 0 ? 'pointer' : 'scroll', slot: payload[2] === BASE_SLOT ? null : payload[2], speed: view.getUint16(3, true), value: view.getUint16(5, true) }
}

export function encodeSpeedReport({ kind, slot, speed, value }: SpeedReport): Uint8Array {
  const payload = new Uint8Array(7)
  const view = new DataView(payload.buffer)
  payload.set([SPEED_REPORTS, kind === 'pointer' ? 0 : 1, slot ?? BASE_SLOT])
  view.setUint16(3, speed, true)
  view.setUint16(5, value, true)
  return payload
}

/** The pointer subsystem's own request, the speed reports, on the dax_pointer subsystem's channel. */
export class DaxPointerApi {
  private readonly channel: SubsystemChannel
  constructor(channel: SubsystemChannel) {
    this.channel = channel
  }

  /** While on, the keyboard reports the ball's speed as it moves. They stay on across reconnects until turned off. */
  async setSpeedReports(on: boolean): Promise<void> {
    const response = await this.channel.call(Uint8Array.of(SPEED_REPORTS, on ? 1 : 0))
    if (response[0] !== 0) throw new SubsystemError(DAX_POINTER_IDENTIFIER, 'Pointer modes: ', "the keyboard does not report the ball's speed")
  }

  onSpeedReport(listener: (report: SpeedReport) => void): () => void {
    return this.channel.onNotification((payload) => {
      const report = decodeSpeedReport(payload)
      if (report) listener(report)
    })
  }
}
