import type { KeyboardSeed } from '../src/device/snapshot'

/**
 * The keyboard of `seed` with no macro in any slot, for a test that starts from a keyboard without
 * macros. A key that plays a macro then plays one that does not exist.
 */
export const withoutMacros = (seed: KeyboardSeed): KeyboardSeed => ({ ...seed, macros: seed.macros && { ...seed.macros, macros: [] } })

/**
 * The keyboard of `seed` with `count` reserved layers added after the ones it lists, as the dax
 * keymaps declare them: every encoder turn plays &trans there. For a test of adding layers on a
 * keyboard whose snapshot was taken before it had any.
 */
export const withReservedLayers = (seed: KeyboardSeed, count: number): KeyboardSeed => {
  const transparent = seed.behaviors.find((behavior) => behavior.displayName === 'Transparent')!.id
  const total = seed.keymap.layers.length + seed.keymap.availableLayers + count
  const turn = { behaviorId: transparent, param1: 0, param2: 0, tapMs: 20 }
  const before = seed.keymap.layers.length + seed.keymap.availableLayers
  return {
    ...seed,
    keymap: { ...seed.keymap, availableLayers: seed.keymap.availableLayers + count },
    // A setting that names one layer, as the mouse layer, ranges up to the last.
    settings:
      seed.settings &&
      seed.settings.map((owner) => ({ ...owner, settings: owner.settings.map((setting) => (setting.max === before - 1 ? { ...setting, max: total - 1 } : setting)) })),
    encoders: seed.encoders && seed.encoders.map((encoder) => ({
      ...encoder,
      layers: Array.from({ length: total }, (_, layer) => encoder.layers.find((each) => each.layer === layer) ?? { layer, cwBinding: turn, ccwBinding: turn }),
    })),
  }
}
