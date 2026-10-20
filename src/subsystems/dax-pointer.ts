import { type DaxSetting, DaxSettingKind, type DaxSettingsApi, decodeBool, decodeInt32, encodeBool, encodeInt32 } from './dax-settings'

/**
 * Owner of the pointer processors' settings in the dax firmware module. It serves no request
 * itself; each processor is a slot of the settings below, in devicetree order.
 */
export const DAX_POINTER_IDENTIFIER = 'dax_pointer'

/** What a processor does to the movement it is given, as the app edits it. */
export interface ProcessorSettings {
  scaleMultiplier: number
  scaleDivisor: number
  rotationDegrees: number
  xInvert: boolean
  yInvert: boolean
  xySwapEnabled: boolean
  xyToScrollEnabled: boolean
  tempLayerEnabled: boolean
  /** A layer position in keymap order, not a layer id. */
  tempLayerLayer: number
  tempLayerActivationDelayMs: number
  tempLayerDeactivationDelayMs: number
  /** Bit n is the nth layer in keymap order; 0 means every layer. */
  activeLayers: number
}

export type ProcessorSetting = keyof ProcessorSettings
type NumberSetting = { [K in ProcessorSetting]: ProcessorSettings[K] extends number ? K : never }[ProcessorSetting]

/** The keys at the top of proto/modules/dax/settings/settings.proto. */
export const POINTER_KEYS = {
  scaleMultiplier: 'scale_mul',
  scaleDivisor: 'scale_div',
  rotationDegrees: 'rotation',
  xInvert: 'x_invert',
  yInvert: 'y_invert',
  xySwapEnabled: 'xy_swap',
  xyToScrollEnabled: 'xy_to_scroll',
  tempLayerEnabled: 'temp_layer_on',
  tempLayerLayer: 'temp_layer',
  tempLayerActivationDelayMs: 'temp_layer_after_ms',
  tempLayerDeactivationDelayMs: 'temp_layer_back_ms',
  activeLayers: 'layers',
} as const satisfies Record<ProcessorSetting, string>
export const POINTER_NAME_KEY = 'name'

export interface Processor extends ProcessorSettings {
  slot: number
  name: string
  /** What the keyboard accepts for each number. */
  ranges: Record<NumberSetting, { min: number; max: number }>
  /** A value was written to one of its settings, so a reset has something to forget. */
  written: boolean
}

const SETTINGS = Object.keys(POINTER_KEYS) as ProcessorSetting[]

const decodeName = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : '')

function processorOf(slot: number, listed: DaxSetting[]): Processor {
  const byKey = new Map(listed.map((setting) => [setting.key, setting]))
  const values: Partial<Record<ProcessorSetting, number | boolean>> = {}
  const ranges: Partial<Processor['ranges']> = {}
  for (const setting of SETTINGS) {
    const listedSetting = byKey.get(POINTER_KEYS[setting])
    const value = listedSetting?.kind === DaxSettingKind.BOOL ? decodeBool(listedSetting.value) : decodeInt32(listedSetting?.value ?? null)
    if (!listedSetting || value === null) throw new Error(`The keyboard lists no ${POINTER_KEYS[setting]} for pointer ${slot}.`)
    values[setting] = value
    if (typeof value === 'number') ranges[setting as NumberSetting] = { min: listedSetting.min, max: listedSetting.max }
  }
  return {
    ...(values as unknown as ProcessorSettings),
    slot,
    name: decodeName(byKey.get(POINTER_NAME_KEY)?.value),
    ranges: ranges as Processor['ranges'],
    written: listed.some((setting) => setting.written && !setting.readOnly),
  }
}

/** Every processor the keyboard has, in slot order. */
export async function listProcessors(api: DaxSettingsApi): Promise<Processor[]> {
  const listed = await api.list(DAX_POINTER_IDENTIFIER)
  const slots = [...new Set(listed.map((setting) => setting.slot))].toSorted((a, b) => a - b)
  return slots.map((slot) => processorOf(slot, listed.filter((setting) => setting.slot === slot)))
}

export const writeProcessor = <K extends ProcessorSetting>(api: DaxSettingsApi, slot: number, setting: K, value: ProcessorSettings[K]) =>
  api.write(DAX_POINTER_IDENTIFIER, POINTER_KEYS[setting], slot, typeof value === 'boolean' ? encodeBool(value) : encodeInt32(value as number))

/** Forgets what was written to the processor, so the devicetree's values show again until Discard. */
export async function resetProcessor(api: DaxSettingsApi, slot: number): Promise<void> {
  const written = (await api.list(DAX_POINTER_IDENTIFIER)).filter((setting) => setting.slot === slot && setting.written && !setting.readOnly)
  for (const setting of written) await api.reset(DAX_POINTER_IDENTIFIER, setting.key, slot)
}
