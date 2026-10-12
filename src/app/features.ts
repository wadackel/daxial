import type { DeviceSession } from '../device/session'
import { CUSTOM_SETTINGS_IDENTIFIER, CustomSettingsApi } from '../subsystems/custom-settings'
import { DAX_GESTURE_IDENTIFIER, DaxGestureApi } from '../subsystems/dax-gesture'
import { DAX_TRACKBALL_IDENTIFIER } from '../subsystems/dax-trackball'
import { RIP_IDENTIFIER, RipApi } from '../subsystems/rip'
import { RUNTIME_COMBO_IDENTIFIER, RuntimeComboApi } from '../subsystems/runtime-combo'
import { RUNTIME_MACRO_IDENTIFIER, RuntimeMacroApi } from '../subsystems/runtime-macro'

export const trackballApi = (session: DeviceSession) => {
  const channel = session.subsystem(RIP_IDENTIFIER)
  if (!channel) throw new Error('This keyboard has no runtime trackball settings.')
  return new RipApi(channel)
}

export const sensorSettings = (session: DeviceSession) => {
  const channel = session.subsystem(CUSTOM_SETTINGS_IDENTIFIER)
  const owner = session.subsystemIndex(DAX_TRACKBALL_IDENTIFIER)
  if (!channel || owner === null) throw new Error('This keyboard has no runtime sensor settings.')
  return { api: new CustomSettingsApi(channel), owner }
}

export const gestureApi = (session: DeviceSession) => {
  const settings = session.subsystem(CUSTOM_SETTINGS_IDENTIFIER)
  const gestures = session.subsystem(DAX_GESTURE_IDENTIFIER)
  const owner = session.subsystemIndex(DAX_GESTURE_IDENTIFIER)
  if (!settings || !gestures || owner === null) throw new Error('This keyboard has no runtime gesture settings.')
  return new DaxGestureApi(new CustomSettingsApi(settings), owner, gestures)
}

export const comboApi = (session: DeviceSession) => {
  const channel = session.subsystem(RUNTIME_COMBO_IDENTIFIER)
  if (!channel) throw new Error('This keyboard has no runtime combos.')
  return new RuntimeComboApi(channel)
}

export const macroApi = (session: DeviceSession) => {
  const channel = session.subsystem(RUNTIME_MACRO_IDENTIFIER)
  if (!channel) throw new Error('This keyboard has no runtime macros.')
  return new RuntimeMacroApi(channel)
}

interface FeatureChanges {
  save(session: DeviceSession): Promise<unknown>
  discard(session: DeviceSession): Promise<unknown>
}

/**
 * How each feature stores or drops what was applied but not saved. Save and Discard go to every
 * feature the keyboard has, not only those edited in this session: the firmware does not tell
 * whether trackball or combo edits are waiting, and they outlive a reload of the page.
 */
export const FEATURE_CHANGES: Record<string, FeatureChanges> = {
  [RIP_IDENTIFIER]: {
    save: (session) => trackballApi(session).saveAll(),
    discard: (session) => trackballApi(session).discardAll(),
  },
  [DAX_TRACKBALL_IDENTIFIER]: {
    save: (session) => sensorSettings(session).api.save(sensorSettings(session).owner),
    discard: (session) => sensorSettings(session).api.discard(sensorSettings(session).owner),
  },
  [DAX_GESTURE_IDENTIFIER]: {
    save: (session) => gestureApi(session).save(),
    discard: (session) => gestureApi(session).discard(),
  },
  [RUNTIME_COMBO_IDENTIFIER]: {
    save: (session) => comboApi(session).save(),
    discard: (session) => comboApi(session).discard(),
  },
  [RUNTIME_MACRO_IDENTIFIER]: {
    save: (session) => macroApi(session).save(),
    discard: (session) => macroApi(session).discard(),
  },
}
