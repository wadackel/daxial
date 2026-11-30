import { useEffect, useState } from 'react'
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
 */
export function useDeviceData<T>(
  store: KeyboardStore,
  revision: number,
  load: (session: DeviceSession) => Promise<T>,
): { data: T | undefined; write: <R>(operation: (session: DeviceSession) => Promise<R>) => Promise<R | undefined> } {
  const [data, setData] = useState<T>()
  // `load` is expected to be a stable module-level function.
  const write = <R,>(operation: (session: DeviceSession) => Promise<R>) =>
    store.use(async (session) => {
      try {
        return await operation(session)
      } finally {
        setData(await load(session))
      }
    })

  useEffect(() => {
    let stale = false
    void store.read(load).then((next) => {
      if (!stale && next !== undefined) setData(next)
    })
    return () => {
      stale = true
    }
  }, [store, load, revision])

  return { data, write }
}
