import { createContext } from 'react'

/**
 * `epoch` goes up whenever the keyboard's state is settled from outside the fields: a save, a
 * discard, a reset. A field that was left holding a refused value drops it then, even if its real
 * value did not change. `reset` is how a Reset says it ran; `ResetButton` calls it.
 */
export const FieldEpoch = createContext({ epoch: 0, reset: () => {} })
