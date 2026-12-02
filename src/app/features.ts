import { encoderSettingsApi } from '../device/model'
import type { DeviceSession } from '../device/session'
import { DAX_ENCODER_IDENTIFIER } from '../subsystems/dax-encoder'
import { DAX_GESTURE_IDENTIFIER, DaxGestureApi } from '../subsystems/dax-gesture'
import { DAX_SETTINGS_IDENTIFIER, DaxSettingsApi } from '../subsystems/dax-settings'
import { DAX_POINTER_IDENTIFIER, listPointerModes, MissingSettingError, type PointerModes } from '../subsystems/dax-pointer'
import { DAX_TRACKBALL_IDENTIFIER, hasSensorSettings, readResolution, type SensorResolution } from '../subsystems/dax-trackball'
import { RUNTIME_COMBO_IDENTIFIER, RuntimeComboApi } from '../subsystems/runtime-combo'
import { DAX_MACRO_IDENTIFIER, DaxMacroApi } from '../subsystems/dax-macro'

export const trackballApi = (session: DeviceSession) => {
  const channel = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  if (!channel || session.subsystemIndex(DAX_POINTER_IDENTIFIER) === null) throw new Error('This keyboard has no runtime trackball settings.')
  return new DaxSettingsApi(channel)
}

export const sensorSettings = (session: DeviceSession) => {
  const channel = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  if (!channel || session.subsystemIndex(DAX_TRACKBALL_IDENTIFIER) === null) throw new Error('This keyboard has no runtime sensor settings.')
  return new DaxSettingsApi(channel)
}

export const encoderApi = (session: DeviceSession) => {
  const api = encoderSettingsApi(session)
  if (!api) throw new Error('This keyboard has no runtime encoder bindings.')
  return api
}

export const gestureApi = (session: DeviceSession) => {
  const settings = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  const gestures = session.subsystem(DAX_GESTURE_IDENTIFIER)
  if (!settings || !gestures) throw new Error('This keyboard has no runtime gesture settings.')
  return new DaxGestureApi(new DaxSettingsApi(settings), gestures)
}

export const comboApi = (session: DeviceSession) => {
  const channel = session.subsystem(RUNTIME_COMBO_IDENTIFIER)
  if (!channel) throw new Error('This keyboard has no runtime combos.')
  return new RuntimeComboApi(channel)
}

export const macroApi = (session: DeviceSession) => {
  const channel = session.subsystem(DAX_MACRO_IDENTIFIER)
  if (!channel) throw new Error('This keyboard has no runtime macros.')
  return new DaxMacroApi(channel)
}

type Load<T> = (session: DeviceSession) => Promise<T>

/** A read that several screens need, and the subsystem the keyboard must carry for it. */
export interface SharedRead<T> extends Load<T> {
  readonly subsystem: string
}

/** The answers of the shared reads over one connection, the newest of each. */
export type SharedAnswers = ReadonlyMap<SharedRead<unknown>, unknown>

export const answerOf = <T>(answers: SharedAnswers, read: SharedRead<T>): T | undefined => answers.get(read) as T | undefined

/** What was read over a connection since the last write to that keyboard, by the read that fetched it. */
const reads = new WeakMap<DeviceSession, Map<SharedRead<unknown>, Promise<unknown>>>()

/** Every shared read there is, so the store can read them all after a save or a discard. */
const registry: SharedRead<unknown>[] = []

/** Who hears each answer a shared read gets over a connection: the store, which keeps the one copy. */
const listeners = new WeakMap<DeviceSession, (read: SharedRead<unknown>, answer: unknown) => void>()

/**
 * A read that several screens need. Asked for again before anything was written to the keyboard, it
 * answers with what was read then. Every write goes through `KeyboardStore`, which forgets the lot.
 * Each answer goes to the store, so whoever reads it, every screen shows the same, newest one.
 */
export const sharedRead = <T>(subsystem: string, load: Load<T>): SharedRead<T> => {
  const read = Object.assign(
    (session: DeviceSession): Promise<T> => {
      const kept = reads.get(session) ?? new Map<SharedRead<unknown>, Promise<unknown>>()
      reads.set(session, kept)
      const known = kept.get(read) as Promise<T> | undefined
      if (known) return known
      // Inside an async function, so a client that throws before it sends anything is a failed read like any other.
      const reading = (async () => load(session))()
      kept.set(read, reading)
      reading.then(
        (answer) => listeners.get(session)?.(read, answer),
        // A failure is the caller's to report, each time: the next one to ask reads again.
        () => {
          if (kept.get(read) === reading) kept.delete(read)
        },
      )
      return reading
    },
    { subsystem },
  )
  registry.push(read)
  return read
}

export const isSharedRead = <T>(load: Load<T>): load is SharedRead<T> => registry.includes(load as SharedRead<unknown>)

/** The shared reads this keyboard can answer. */
export const sharedReadsOf = (session: DeviceSession): SharedRead<unknown>[] => registry.filter((read) => session.subsystem(read.subsystem) !== null)

export const listenToSharedReads = (session: DeviceSession, listener: (read: SharedRead<unknown>, answer: unknown) => void): void =>
  void listeners.set(session, listener)

/** Nothing read before a write can be trusted after it. */
export const forgetReads = (session: DeviceSession): void => void reads.delete(session)

export const comboSlots = sharedRead(RUNTIME_COMBO_IDENTIFIER, (session) => comboApi(session).listSlots())
export const gestureConfig = sharedRead(DAX_GESTURE_IDENTIFIER, (session) => gestureApi(session).load())
export const macroList = sharedRead(DAX_MACRO_IDENTIFIER, (session) => macroApi(session).listMacros())
/** The sensor's resolution, which the pointer modes' speeds are shown by; null on a keyboard that does not list it. */
export const sensorResolution = sharedRead(DAX_TRACKBALL_IDENTIFIER, async (session): Promise<SensorResolution | null> =>
  hasSensorSettings(session.subsystemIdentifiers) ? readResolution(sensorSettings(session)) : null,
)
/**
 * The pointer modes and the mouse layer, or why this version of the app cannot show them: a firmware
 * without a setting the app expects is no failed read, and its screen says so.
 */
export const pointerModeList = sharedRead(DAX_POINTER_IDENTIFIER, async (session): Promise<PointerModes | { problem: string }> => {
  try {
    return await listPointerModes(trackballApi(session))
  } catch (error) {
    if (error instanceof MissingSettingError) return { problem: error.message }
    throw error
  }
})

interface FeatureChanges {
  save(session: DeviceSession): Promise<unknown>
  discard(session: DeviceSession): Promise<unknown>
}

/**
 * How each feature stores or drops what was applied but not saved. Kept apart from the screens
 * because Discard goes to every feature the keyboard has, edited in this visit or not.
 */
export const FEATURE_CHANGES: Record<string, FeatureChanges> = {
  [DAX_POINTER_IDENTIFIER]: {
    save: (session) => trackballApi(session).save(DAX_POINTER_IDENTIFIER),
    discard: (session) => trackballApi(session).discard(DAX_POINTER_IDENTIFIER),
  },
  [DAX_TRACKBALL_IDENTIFIER]: {
    save: (session) => sensorSettings(session).save(DAX_TRACKBALL_IDENTIFIER),
    discard: (session) => sensorSettings(session).discard(DAX_TRACKBALL_IDENTIFIER),
  },
  [DAX_ENCODER_IDENTIFIER]: {
    save: (session) => encoderApi(session).save(DAX_ENCODER_IDENTIFIER),
    discard: (session) => encoderApi(session).discard(DAX_ENCODER_IDENTIFIER),
  },
  [DAX_GESTURE_IDENTIFIER]: {
    save: (session) => gestureApi(session).save(),
    discard: (session) => gestureApi(session).discard(),
  },
  [RUNTIME_COMBO_IDENTIFIER]: {
    save: (session) => comboApi(session).save(),
    discard: (session) => comboApi(session).discard(),
  },
  [DAX_MACRO_IDENTIFIER]: {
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
