import { useCallback, useEffect, useState } from 'react'
import type { KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'

/**
 * Data a feature screen reads from the keyboard. It is read again whenever the
 * store's revision changes, which is how a shared Save or Discard reaches it.
 *
 * `refresh` reads it again from inside a `store.use` operation. A screen calls it after its own
 * write, in the same operation, so the screen shows what the write left before the keyboard is free.
 */
export function useDeviceData<T>(
  store: KeyboardStore,
  revision: number,
  load: (session: DeviceSession) => Promise<T>,
): { data: T | undefined; refresh(session: DeviceSession): Promise<void> } {
  const [data, setData] = useState<T>()
  // `load` is expected to be a stable module-level function.
  const refresh = useCallback(async (session: DeviceSession) => setData(await load(session)), [load])

  useEffect(() => {
    let stale = false
    void store.read(load).then((next) => {
      if (!stale && next !== undefined) setData(next)
    })
    return () => {
      stale = true
    }
  }, [store, load, revision])

  return { data, refresh }
}
