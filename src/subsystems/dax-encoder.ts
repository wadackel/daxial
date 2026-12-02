import type { DaxSetting, DaxSettingsApi } from './dax-settings'

/**
 * Owner of the encoder bindings in the dax firmware module. It serves no request itself; the
 * bindings are dax settings under these keys.
 */
export const DAX_ENCODER_IDENTIFIER = 'dax_encoder'
export const ENCODER_SENSOR_NAME_KEY = 'sensor_name'
export const ENCODER_BINDING_KEY = 'binding'

const RECORD_SIZE = 12
export const ENCODER_MAX_TAP_MS = 1000

export interface EncoderBinding {
  behaviorId: number
  param1: number
  param2: number
  tapMs: number
}

export type RotationDirection = 'cw' | 'ccw'

/** What the keyboard says of one turn beyond its binding. */
export interface TurnState {
  /** A binding was written, so a reset has something to forget. */
  written: boolean
  /** The turn differs from what was last saved. */
  unsaved: boolean
}

export interface EncoderLayer {
  /** A layer id, not a position: the firmware plays a sensor by layer id. */
  layer: number
  /** Absent where the layer binds the sensor to something this app cannot edit. */
  cwBinding?: EncoderBinding
  ccwBinding?: EncoderBinding
}

export interface EncoderModel {
  sensor: { index: number; name: string }
  /** One entry per layer id the firmware has, in id order. */
  layers: EncoderLayer[]
  /** By layer id; absent from a keyboard read from a snapshot. */
  states?: { cw: TurnState; ccw: TurnState }[]
}

export interface EncoderTurn {
  sensorIndex: number
  /** Layer id, not display order. */
  layer: number
  direction: RotationDirection
}

/**
 * A behavior only an encoder step can run: bound to a key it does nothing. Encoder behaviors carry
 * no display name, and by convention are named `dax_enc_*` (zmk-dax-modules) or `rsr_*`
 * (cormoran's runtime sensor rotate, still in the dax6 fixture).
 */
export const isEncoderOnlyBehavior = (displayName: string) => /^(dax_enc|rsr)_/.test(displayName)

/**
 * The slot of a turn: the layer id is the outer count, so a keyboard that gains layers keeps every
 * slot it had. The number of sensors is the board's, the slots of `sensor_name`.
 */
export const encoderSlot = ({ sensorIndex, layer, direction }: EncoderTurn, sensorCount: number) =>
  (layer * sensorCount + sensorIndex) * 2 + (direction === 'cw' ? 0 : 1)

export function encodeEncoderBinding({ behaviorId, param1, param2, tapMs }: EncoderBinding): Uint8Array {
  const bytes = new Uint8Array(RECORD_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, behaviorId, true)
  view.setUint32(2, param1, true)
  view.setUint32(6, param2, true)
  view.setUint16(10, tapMs, true)
  return bytes
}

/** Undefined for anything that is not a record. */
export function decodeEncoderBinding(bytes: Uint8Array): EncoderBinding | undefined {
  if (bytes.length !== RECORD_SIZE) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, RECORD_SIZE)
  return { behaviorId: view.getUint16(0, true), param1: view.getUint32(2, true), param2: view.getUint32(6, true), tapMs: view.getUint16(10, true) }
}

const stateOf = (setting: DaxSetting | undefined): TurnState => ({ written: setting?.written ?? false, unsaved: setting?.unsaved ?? false })

/** Every encoder and the binding of each layer and direction, as the keyboard lists them. */
export async function loadEncoders(api: DaxSettingsApi): Promise<EncoderModel[]> {
  const listed = await api.list(DAX_ENCODER_IDENTIFIER)
  const names = listed.filter((setting) => setting.key === ENCODER_SENSOR_NAME_KEY).toSorted((a, b) => a.slot - b.slot)
  const bindings = new Map(listed.filter((setting) => setting.key === ENCODER_BINDING_KEY).map((setting) => [setting.slot, setting]))
  if (names.length === 0) return []
  const sensorCount = names.length
  const layerCount = bindings.size / (2 * sensorCount)
  if (!Number.isInteger(layerCount)) throw new Error('The keyboard lists encoder bindings for a part of a layer.')
  return names.map(({ slot: index, value }) => {
    const layers: EncoderLayer[] = []
    const states: { cw: TurnState; ccw: TurnState }[] = []
    for (let layer = 0; layer < layerCount; layer++) {
      const cw = bindings.get(encoderSlot({ sensorIndex: index, layer, direction: 'cw' }, sensorCount))
      const ccw = bindings.get(encoderSlot({ sensorIndex: index, layer, direction: 'ccw' }, sensorCount))
      layers.push({ layer, cwBinding: cw && decodeEncoderBinding(cw.value), ccwBinding: ccw && decodeEncoderBinding(ccw.value) })
      states.push({ cw: stateOf(cw), ccw: stateOf(ccw) })
    }
    return { sensor: { index, name: new TextDecoder().decode(value) }, layers, states }
  })
}

export const writeEncoderBinding = (api: DaxSettingsApi, turn: EncoderTurn, sensorCount: number, binding: EncoderBinding) =>
  api.write(DAX_ENCODER_IDENTIFIER, ENCODER_BINDING_KEY, encoderSlot(turn, sensorCount), encodeEncoderBinding(binding))

/** Forgets what was written to the turn, so the keymap's binding plays again until Discard. */
export const resetEncoderBinding = (api: DaxSettingsApi, turn: EncoderTurn, sensorCount: number) =>
  api.reset(DAX_ENCODER_IDENTIFIER, ENCODER_BINDING_KEY, encoderSlot(turn, sensorCount))
