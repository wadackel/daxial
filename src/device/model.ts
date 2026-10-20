import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import type { Keymap, PhysicalLayouts } from '../gen/keymap_pb.js'
import { DAX_ENCODER_IDENTIFIER, type EncoderModel, loadEncoders as listEncoders } from '../subsystems/dax-encoder'
import { DAX_SETTINGS_IDENTIFIER, DaxSettingsApi } from '../subsystems/dax-settings'
import type { DeviceIdentity, DeviceSession } from './session'

export type { EncoderModel } from '../subsystems/dax-encoder'

/** Everything the screens need, read once after connecting. Numbers stay as the firmware reports them. */
export interface KeyboardModel {
  identity: DeviceIdentity
  layouts: PhysicalLayouts
  keymap: Keymap
  behaviors: GetBehaviorDetailsResponse[]
  /** Null when the firmware has no runtime encoder bindings. */
  encoders: EncoderModel[] | null
}

/** Null when the firmware has no dax encoder bindings. */
export const encoderSettingsApi = (session: DeviceSession): DaxSettingsApi | null => {
  const channel = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  return channel && session.subsystemIndex(DAX_ENCODER_IDENTIFIER) !== null ? new DaxSettingsApi(channel) : null
}

export async function loadEncoders(session: DeviceSession): Promise<EncoderModel[] | null> {
  const api = encoderSettingsApi(session)
  return api ? listEncoders(api) : null
}

export async function loadKeyboard(session: DeviceSession): Promise<KeyboardModel> {
  const { studio } = session
  const layouts = await studio.getPhysicalLayouts()
  const keymap = await studio.getKeymap()
  const behaviors: GetBehaviorDetailsResponse[] = []
  for (const id of await studio.listBehaviors()) behaviors.push(await studio.getBehaviorDetails(id))
  return { identity: session.identity, layouts, keymap, behaviors, encoders: await loadEncoders(session) }
}
