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

/**
 * The keyboard of `seed` on a firmware whose pointer modes accelerate, for a test while no snapshot
 * records one yet: each mode gets the acceleration keys, forms and defaults of zmk-dax-modules'
 * `dax,input-processor-pointer`, off until written.
 */
export const withAcceleration = (seed: KeyboardSeed): KeyboardSeed => ({
  ...seed,
  settings:
    seed.settings?.map((owner) => {
      if (owner.owner !== 'dax_pointer') return owner
      const slots = owner.settings.find(({ key }) => key === 'name')?.defaults.length ?? 0
      const declare = (key: string, min: number, max: number, value: number) => ({ key, kind: 'int32' as const, readOnly: false, min, max, defaults: Array.from({ length: slots }, () => value) })
      return {
        ...owner,
        settings: [...owner.settings, declare('accel_min', 1, 1000, 100), declare('accel_max', 1, 1000, 100), declare('accel_speed', 0, 1000000, 5000), declare('accel_curve', 0, 1, 0)],
      }
    }) ?? null,
})
