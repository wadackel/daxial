import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { answerOf, forgetReads, isSharedRead } from '../app/features'
import type { KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'

/**
 * Data a feature screen reads from the keyboard. It is read again whenever the
 * store's revision changes, which is how a shared Save or Discard reaches it.
 *
 * `write` is how a screen changes that data on the keyboard: it runs the write as one store operation
 * and reads the data again inside it, whether the write went through or not. So the screen shows
 * what the write left before the keyboard is free, and a refused write cannot leave a stale value up.
 * It resolves to what the write returned, or to undefined if it failed; the store shows the failure.
 * The operation is handed the data as the keyboard last answered when the write runs, after every
 * write queued before it: a change made to that, rather than to what the screen last showed, keeps them.
 *
 * Data several screens show (a `sharedRead`) is not held here: the screen shows the store's copy,
 * which every read of it updates, so the screen and the others never disagree.
 */
export function useDeviceData<T>(
  store: KeyboardStore,
  revision: number,
  load: (session: DeviceSession) => Promise<T>,
): { data: T | undefined; write: <R>(operation: (session: DeviceSession, current: T | undefined) => Promise<R>) => Promise<R | undefined> } {
  const [own, setOwnState] = useState<T>()
  // What the last read answered, which a render may not have shown yet.
  const latest = useRef<T>(undefined)
  const setOwn = (next: T) => {
    latest.current = next
    setOwnState(next)
  }
  const answers = useSyncExternalStore(store.subscribe, () => store.getState().shared)
  const shared = isSharedRead(load)
  // `load` is expected to be a stable module-level function.
  const write = <R,>(operation: (session: DeviceSession, current: T | undefined) => Promise<R>) =>
    store.use(async (session) => {
      try {
        return await operation(session, shared ? answerOf(store.getState().shared, load) : latest.current)
      } finally {
        // The operation may have read before it wrote; what it read then is not what the keyboard holds now.
        forgetReads(session)
        const next = await load(session)
        if (!shared) setOwn(next)
      }
    })

  useEffect(() => {
    let stale = false
    // Kept inside the read, so a write queued behind it is handed what it answered.
    const reading = shared
      ? load
      : async (session: DeviceSession) => {
          const next = await load(session)
          latest.current = next
          return next
        }
    void store.read(reading).then((next) => {
      if (!stale && !shared && next !== undefined) setOwnState(next)
    })
    return () => {
      stale = true
    }
  }, [store, load, shared, revision])

  return { data: shared ? answerOf(answers, load) : own, write }
}
