import { useCallback, useState } from 'react'

/**
 * State a screen holds only until the keyboard is settled, such as a draft or a half-made choice: a
 * Save or a Discard brings a new store revision, and from then on the value reads as null, so the
 * screen shows what the keyboard holds again. A value set by a callback from a render before that
 * revision is dropped as well, since it was made against what the keyboard held then.
 */
export function useUntilSettled<T>(revision: number): [T | null, (value: T | null) => void] {
  const [held, setHeld] = useState<{ value: T; revision: number } | null>(null)
  const set = useCallback((value: T | null) => setHeld(value === null ? null : { value, revision }), [revision])
  return [held && held.revision === revision ? held.value : null, set]
}
