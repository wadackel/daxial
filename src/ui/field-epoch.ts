import { createContext } from 'react'

/**
 * Goes up whenever the keyboard's state is settled from outside the fields: a save, a discard, a
 * reset. A field that was left holding a refused value drops it then, even if its real value did
 * not change.
 */
export const FieldEpoch = createContext(0)
