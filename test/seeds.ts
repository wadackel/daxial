import type { KeyboardSeed } from '../src/device/snapshot'

/**
 * The keyboard of `seed` with no macro in any slot, for a test that starts from a keyboard without
 * macros. A key that plays a macro then plays one that does not exist.
 */
export const withoutMacros = (seed: KeyboardSeed): KeyboardSeed => ({ ...seed, macros: seed.macros && { ...seed.macros, macros: [] } })
