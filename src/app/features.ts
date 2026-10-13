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

type Load<T> = (session: DeviceSession) => Promise<T>

/** What was read over a connection since the last write to that keyboard, by the read that fetched it. */
const reads = new WeakMap<DeviceSession, Map<Load<unknown>, Promise<unknown>>>()

/**
 * A read that several screens need. Asked for again before anything was written to the keyboard, it
 * answers with what was read then. Every write goes through `KeyboardStore`, which forgets the lot.
 */
export const sharedRead =
  <T>(load: Load<T>): Load<T> =>
  (session) => {
    const kept = reads.get(session) ?? new Map<Load<unknown>, Promise<unknown>>()
    reads.set(session, kept)
    const known = kept.get(load) as Promise<T> | undefined
    if (known) return known
    // Inside an async function, so a client that throws before it sends anything is a failed read like any other.
    const reading = (async () => load(session))()
    kept.set(load, reading)
    // A failure is the caller's to report, each time: the next one to ask reads again.
    reading.catch(() => void (kept.get(load) === reading && kept.delete(load)))
    return reading
  }

/** Nothing read before a write can be trusted after it. */
export const forgetReads = (session: DeviceSession): void => void reads.delete(session)

export const comboSlots = sharedRead((session) => comboApi(session).listSlots())
export const gestureConfig = sharedRead((session) => gestureApi(session).load())

interface FeatureChanges {
  save(session: DeviceSession): Promise<unknown>
  discard(session: DeviceSession): Promise<unknown>
}

/**
 * How each feature stores or drops what was applied but not saved. Kept apart from the screens
 * because Discard goes to every feature the keyboard has, edited in this visit or not.
 */
export const FEATURE_CHANGES: Record<string, FeatureChanges> = {
  [RIP_IDENTIFIER]: {
    save: (session) => trackballApi(session).saveAll(),
    discard: (session) => trackballApi(session).discardAll(),
  },
  [DAX_TRACKBALL_IDENTIFIER]: {
    save: (session) => {
      const { api, owner } = sensorSettings(session)
      return api.save(owner)
    },
    discard: (session) => {
      const { api, owner } = sensorSettings(session)
      return api.discard(owner)
    },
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

/**
 * Sent before the app lets go of the port, to every keyboard that has the feature, whatever the
 * screens last did: only the keyboard knows whether it is still reporting, and both requests are
 * harmless when there is nothing to stop.
 */
export const FEATURE_RELEASE: Record<string, (session: DeviceSession) => Promise<unknown>> = {
  [DAX_GESTURE_IDENTIFIER]: async (session) => {
    const gestures = gestureApi(session)
    // Each on its own: a refused first request must not keep the second from being sent.
    await gestures.setEvents(false).catch(() => undefined)
    await gestures.cancelCapture().catch(() => undefined)
  },
}
