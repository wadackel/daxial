import { fc } from '@fast-check/vitest'
import dax6 from '../fixtures/dax6.snapshot.json' with { type: 'json' }
import daxs from '../fixtures/daxs.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot, type KeyboardSeed } from '../src/device/snapshot'

/**
 * Keyboards of shapes no recorded keyboard has, for checking that the app holds up on any keyboard
 * the protocol can describe. They stand in for no real keyboard, so they are not snapshots: the demo
 * and the keyboard contract play only `fixtures/`. A generated keyboard starts from a recorded one,
 * whose behaviors carry the parameter metadata a real firmware sends, and changes its shape: how
 * many keys, layers and free layer slots it has, its name limit, its encoders, which subsystems and
 * settings it carries, and its macro and combo slots. A behavior may be missing that a key still plays.
 */

type Json = Record<string, unknown>
const RECORDED = [dax6, daxs] as unknown as DeviceSnapshot[]

/** Characters that show nothing, join, combine or look like a space, among plain letters. */
const NAME_CHARACTERS = [' ', '​', '‍', '　', '́', '\u{1F468}', 'a', 'B', 'c', '1', '_']
const nameOf = fc.oneof(fc.constant(''), fc.string({ unit: fc.constantFrom(...NAME_CHARACTERS), maxLength: 12 }), fc.string({ maxLength: 24 }))

const byteLength = (text: string) => new TextEncoder().encode(text).length

/** `name` cut, a character at a time from its end, to fewer than `limit` bytes: a name the firmware's buffer of that size holds. */
const fitting = (name: string, limit: number) => {
  const characters = Array.from(new Intl.Segmenter().segment(name), ({ segment }) => segment)
  while (byteLength(characters.join('')) >= limit) characters.pop()
  return characters.join('')
}

const subarray = <T>(items: readonly T[], minLength = 0) => fc.subarray([...items], { minLength: Math.min(minLength, items.length) })

function keyboardFrom(recorded: DeviceSnapshot): fc.Arbitrary<DeviceSnapshot> {
  const keymap = recorded.keymap as { layers: Json[]; availableLayers: number; maxLayerNameLength: number }
  const layout = (recorded.layouts as { layouts: { keys: Json[] }[] }).layouts[0]
  const behaviors = recorded.behaviors as { id: number }[]
  const settings = recorded.settings ?? []
  return fc
    .record({
      name: fc.constantFrom('gen', 'x', 'A keyboard with a long name'),
      keyCount: fc.integer({ min: 1, max: 70 }),
      layers: subarray(keymap.layers, 1),
      layerNames: fc.array(nameOf, { minLength: 16, maxLength: 16 }),
      free: fc.nat(6),
      maxLayerNameLength: fc.integer({ min: 1, max: 32 }),
      behaviors: subarray(behaviors, 1),
      sensors: fc.option(subarray(recorded.encoders ?? []), { nil: null }),
      // Mostly every setting an owner declares: an owner short of one is refused as a firmware of another version.
      owners: fc.option(fc.tuple(...settings.map((owner) => fc.oneof({ arbitrary: fc.constant(owner.settings), weight: 4 }, { arbitrary: subarray(owner.settings), weight: 1 }, { arbitrary: fc.constant(null), weight: 1 }))), { nil: null }),
      macros: fc.option(fc.record({ slotCount: fc.nat(10), maxNameLength: fc.integer({ min: 1, max: 31 }), kept: fc.boolean() }), { nil: null }),
      combos: fc.option(fc.record({ maxCombo: fc.nat(8), kept: fc.boolean() }), { nil: null }),
    })
    .map((shape): DeviceSnapshot => {
      const keys = Array.from({ length: shape.keyCount }, (_, index) => {
        const like = layout.keys[index % layout.keys.length]
        return { ...like, y: Number(like.y) + Math.floor(index / layout.keys.length) * 500 }
      })
      // Ids follow keymap order from 0, so every listed id is one of the keyboard's ids.
      const layers = shape.layers.map((layer, id) => {
        const bindings = layer.bindings as Json[]
        return { ...layer, id, name: fitting(shape.layerNames[id % 16], shape.maxLayerNameLength), bindings: keys.map((_, position) => bindings[position % bindings.length]) }
      })
      const total = layers.length + shape.free
      const encoders =
        recorded.encoders && shape.sensors
          ? shape.sensors.map((encoder, index) => ({
              sensor: { index, name: encoder.sensor.name },
              layers: Array.from({ length: total }, (_, id) => ({ ...encoder.layers[id % encoder.layers.length], layer: id })),
            }))
          : null
      const owners = shape.owners && settings.flatMap((owner, index) => (shape.owners![index] ? [{ ...owner, settings: shape.owners![index]! }] : []))
      const kept = recorded.macros && shape.macros?.kept ? (recorded.macros.macros as { slot: number; name: string }[]).filter((macro) => macro.slot < shape.macros!.slotCount) : []
      // A macro the keyboard holds has a name within its limit.
      const macros =
        recorded.macros && shape.macros
          ? {
              list: { ...recorded.macros.list, slotCount: shape.macros.slotCount, maxNameLength: Math.max(shape.macros.maxNameLength, ...kept.map((macro) => byteLength(macro.name))) },
              settings: recorded.macros.settings,
              macros: kept,
            }
          : null
      const combos =
        recorded.combos && shape.combos
          ? {
              settings: { ...(recorded.combos.settings as Json), maxCombo: shape.combos.maxCombo },
              combos: shape.combos.kept
                ? (recorded.combos.combos as { index: number; keyPositions: number[] }[]).filter((combo) => combo.index < shape.combos!.maxCombo && combo.keyPositions.every((position) => position < shape.keyCount))
                : [],
            }
          : null
      return {
        identity: { name: shape.name, serialNumber: '00' },
        layouts: { activeLayoutIndex: 0, layouts: [{ ...layout, keys }] },
        keymap: { layers, availableLayers: shape.free, maxLayerNameLength: shape.maxLayerNameLength },
        behaviors: shape.behaviors,
        encoders,
        settings: owners,
        macros,
        combos,
      } as DeviceSnapshot
    })
}

/** The shape of a keyboard in a line, which a failing property prints in place of the whole keyboard. */
function describe(seed: KeyboardSeed): string {
  const { keymap } = seed
  const parts = [
    `${keymap.layers[0]?.bindings.length ?? 0} keys`,
    `layers ${keymap.layers.map((layer) => JSON.stringify(layer.name)).join(' ')} and ${keymap.availableLayers} free, names up to ${keymap.maxLayerNameLength} bytes`,
    `behaviors ${seed.behaviors.map((behavior) => behavior.displayName || behavior.id).join(', ')}`,
    `encoders ${seed.encoders ? seed.encoders.length : 'none'}`,
    `settings ${seed.settings ? seed.settings.map((owner) => `${owner.owner} (${owner.settings.length})`).join(', ') : 'none'}`,
    `macros ${seed.macros ? `${seed.macros.macros.length} of ${seed.macros.list.slotCount} slots` : 'none'}`,
    `combos ${seed.combos ? `${seed.combos.combos.length} of ${seed.combos.settings.maxCombo} slots` : 'none'}`,
  ]
  return `keyboard: ${parts.join('; ')}`
}

/** A keyboard of any shape, as the fake keyboard plays it. */
export const generatedKeyboard: fc.Arbitrary<KeyboardSeed> = fc
  .oneof(...RECORDED.map(keyboardFrom))
  .map(fromSnapshot)
  .map((seed) => Object.defineProperty(seed, fc.toStringMethod, { value: () => describe(seed), enumerable: false }))
