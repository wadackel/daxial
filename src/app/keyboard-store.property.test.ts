import { equals } from '@bufbuild/protobuf'
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { refusingKeyboard } from '../../test/answering-keyboard'
import { generatedKeyboard } from '../../test/generated-keyboard'
import type { KeyboardSeed } from '../device/snapshot'
import { type Keymap, KeymapSchema } from '../gen/keymap_pb.js'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { KeyboardStore } from './keyboard-store'

/** What a person can do to the keymap; numbers pick a layer, key or behavior by position, wrapped to what the keyboard has. */
type Command =
  | { kind: 'key'; layer: number; position: number; behavior: number; param1: number; param2: number }
  | { kind: 'rename'; layer: number; name: string }
  | { kind: 'add'; name: string }
  | { kind: 'duplicate'; layer: number; name: string }
  | { kind: 'move'; layer: number; to: number }
  | { kind: 'remove'; layer: number }
  | { kind: 'turn'; sensor: number; layer: number; cw: boolean; tapMs: number }
  | { kind: 'save' }
  | { kind: 'discard' }

const name = fc.oneof(fc.constantFrom('Nav', 'Nav ', '', '​'), fc.string({ maxLength: 24 }))
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant('key' as const), layer: fc.nat(), position: fc.nat(), behavior: fc.nat(), param1: fc.oneof(fc.nat(8), fc.nat(0xffffffff)), param2: fc.nat(8) }), weight: 4 },
  fc.record({ kind: fc.constant('rename' as const), layer: fc.nat(), name }),
  fc.record({ kind: fc.constant('add' as const), name }),
  fc.record({ kind: fc.constant('duplicate' as const), layer: fc.nat(), name }),
  fc.record({ kind: fc.constant('move' as const), layer: fc.nat(), to: fc.nat() }),
  fc.record({ kind: fc.constant('remove' as const), layer: fc.nat() }),
  fc.record({ kind: fc.constant('turn' as const), sensor: fc.nat(), layer: fc.nat(), cw: fc.boolean(), tapMs: fc.nat(1200) }),
  fc.record({ kind: fc.constant('save' as const) }),
  { arbitrary: fc.record({ kind: fc.constant('discard' as const) }), weight: 2 },
)

const pick = <T>(items: readonly T[], index: number): T | undefined => items[index % Math.max(1, items.length)]

/** Runs `step` as a person would: it may fail, and the store says so in its banner rather than throwing. */
async function perform(store: KeyboardStore, step: Command): Promise<void> {
  const keyboard = store.getState().keyboard
  if (!keyboard) return
  const layers = keyboard.keymap.layers
  const layer = pick(layers, 'layer' in step ? step.layer : 0)
  switch (step.kind) {
    case 'key': {
      const behavior = pick(keyboard.behaviors, step.behavior)
      if (!layer || !behavior) return
      return store.setKeyBinding(layer.id, step.position % Math.max(1, layer.bindings.length), { behaviorId: behavior.id, param1: step.param1, param2: step.param2 })
    }
    case 'rename':
      return layer && store.setLayerName(layer.id, step.name)
    case 'add':
      await store.addLayer(step.name)
      return
    case 'duplicate':
      if (layer) await store.duplicateLayer(layer.id, step.name)
      return
    case 'move':
      return layer && store.moveLayer(layer.id, step.to % Math.max(1, layers.length))
    case 'remove':
      return layer && store.removeLayer(layer.id)
    case 'turn': {
      const encoder = pick(keyboard.encoders ?? [], step.sensor)
      const turnLayer = encoder && pick(encoder.layers, step.layer)
      if (!encoder || !turnLayer) return
      return store.editEncoderBinding({ sensorIndex: encoder.sensor.index, layer: turnLayer.layer, direction: step.cw ? 'cw' : 'ccw' }, (binding) => ({ ...binding, tapMs: step.tapMs }))
    }
    case 'save':
      return store.saveChanges()
    case 'discard':
      return store.discardChanges()
  }
}

/** The keys of each layer in keymap order, which a discard must bring back; names follow the firmware's own rules. */
const keysOf = (keymap: Keymap) => keymap.layers.map((layer) => ({ id: layer.id, bindings: layer.bindings.map(({ behaviorId, param1, param2 }) => [behaviorId, param1, param2]) }))

const steps = fc.array(command, { maxLength: 12 })

describe('the store on a keyboard of any shape', () => {
  it.prop([generatedKeyboard, steps], { numRuns: 100 })('shows what the keyboard holds after every step, never hides an unsaved change, and a discard brings back the saved keys', async (seed: KeyboardSeed, commands: Command[]) => {
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(seed))
    expect(store.getState().phase).toBe('connected')
    let saved = keysOf(store.getState().keyboard!.keymap)
    for (const step of commands) {
      await perform(store, step)
      const { keyboard, error } = store.getState()
      const held = (await store.read((session) => session.studio.getKeymap()))!
      expect(equals(KeymapSchema, keyboard!.keymap, held)).toBe(true)
      if ((await store.read((session) => session.studio.checkUnsavedChanges())) === true) expect(store.getState().keyboard!.unsaved).toBe(true)
      if (step.kind === 'save' && error === null) saved = keysOf(held)
      if (step.kind === 'discard' && error === null) expect(keysOf(held)).toEqual(saved)
    }
  })

  it.prop([generatedKeyboard, steps, fc.array(fc.nat(9), { minLength: 32, maxLength: 32 })], { numRuns: 100 })(
    'never throws when the keyboard refuses requests, never shows an unsaved change as saved, and shows what it holds whenever it shows no error',
    async (seed: KeyboardSeed, commands: Command[], draws: number[]) => {
      let count = 0
      const { transport, control } = refusingKeyboard(createFakeKeyboard(seed), () => draws[count++ % draws.length] === 0)
      const store = new KeyboardStore()
      await store.connect(async () => transport)
      for (const step of commands) {
        await perform(store, step)
        const { keyboard, error, phase } = store.getState()
        if (phase !== 'connected') continue
        control.honest = true
        const held = (await store.read((session) => session.studio.getKeymap()))!
        const unsaved = await store.read((session) => session.studio.checkUnsavedChanges())
        control.honest = false
        // An error may say that what is on show is out of date; it never makes an unsaved change look saved.
        if (unsaved === true) expect(keyboard!.unsaved).toBe(true)
        if (error === null) expect(equals(KeymapSchema, keyboard!.keymap, held)).toBe(true)
      }
    },
  )
})
