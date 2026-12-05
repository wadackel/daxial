import { describe, expect, it, vi } from 'vitest'
import { clone, create, fromBinary, toBinary } from '@bufbuild/protobuf'
import daxs from '../../fixtures/daxs.snapshot.json' with { type: 'json' }
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { refusingKeyboard } from '../../test/answering-keyboard'
import { withoutMacros } from '../../test/seeds'
import { KeymapSchema } from '../gen/keymap_pb.js'
import type * as studio from '../gen/studio_pb.js'
import type { BindingValue } from '../keymap/params'
import { StudioApi } from '../rpc/studio'
import { ConnectCancelled } from '../rpc/transport'
import { DAX_ENCODER_IDENTIFIER } from '../subsystems/dax-encoder'
import * as macro from '../gen/dax/macro/macro_pb.js'
import * as settings from '../gen/dax/settings/settings_pb.js'
import { DAX_SETTINGS_IDENTIFIER } from '../subsystems/dax-settings'
import { DAX_MACRO_IDENTIFIER, type MacroStepInit, packKeyTaps } from '../subsystems/dax-macro'
import { DAX_POINTER_IDENTIFIER } from '../subsystems/dax-pointer'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { openDemoKeyboard } from '../transport/demo'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { RUNTIME_COMBO_IDENTIFIER, isEmptyCombo } from '../subsystems/runtime-combo'
import { answerOf, comboApi, comboSlots, macroApi, macroList, pointerModeList, sharedRead } from './features'
import { KeyboardStore } from './keyboard-store'

const seed = () => withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))

async function connected() {
  const transport = createFakeKeyboard(seed())
  const store = new KeyboardStore()
  await store.connect(async () => transport)
  const keyboard = () => store.getState().keyboard!
  const transparent = keyboard().behaviors.find((behavior) => behavior.displayName === 'Transparent')!
  return { store, transport, keyboard, replacement: { behaviorId: transparent.id, param1: 0, param2: 0 } }
}

/** A keyboard of `seed` that refuses the keymap requests of kind `kind` while `refusing.on` is set. */
async function refusingKeymap(kind: 'getKeymap' | 'checkUnsavedChanges') {
  const refusing = { on: false }
  const refuses = (request: studio.Request) => refusing.on && request.subsystem.case === 'keymap' && request.subsystem.value.requestType.case === kind
  const { transport } = refusingKeyboard(createFakeKeyboard(seed()), refuses)
  const store = new KeyboardStore()
  await store.connect(async () => transport)
  const keyboard = () => store.getState().keyboard!
  const transparent = keyboard().behaviors.find((behavior) => behavior.displayName === 'Transparent')!
  return { store, keyboard, refusing, replacement: { behaviorId: transparent.id, param1: 0, param2: 0 } }
}

const bindingAt = (keyboard: ReturnType<KeyboardStore['getState']>['keyboard'], layerId: number, position: number) => {
  const { behaviorId, param1, param2 } = keyboard!.keymap.layers.find((layer) => layer.id === layerId)!.bindings[position]
  return { behaviorId, param1, param2 }
}

describe('KeyboardStore', () => {
  it('loads the keyboard on connect and notifies subscribers of each phase', async () => {
    const store = new KeyboardStore()
    const phases: string[] = []
    store.subscribe(() => phases.push(store.getState().phase))
    await store.connect(async () => createFakeKeyboard(seed()))
    expect(phases).toEqual(['connecting', 'connected'])
    expect(store.getState().keyboard).toMatchObject({ identity: { name: 'dax6' }, unsaved: false })
    expect(store.getState().keyboard!.encoders).toHaveLength(2)
  })

  it('says a keyboard that exists only in this page is simulated', async () => {
    const store = new KeyboardStore()
    await store.connect(openDemoKeyboard)
    expect(store.getState().keyboard).toMatchObject({ identity: { name: 'daxs' }, simulated: true })
  })

  it('does not call a keyboard simulated unless its transport says so', async () => {
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(seed()))
    expect(store.getState().keyboard!.simulated).toBe(false)
  })

  it('returns to disconnected with the reason when the transport cannot be opened', async () => {
    const store = new KeyboardStore()
    await store.connect(async () => {
      throw new Error('Could not open the serial port.')
    })
    expect(store.getState()).toMatchObject({ phase: 'disconnected', keyboard: null, error: 'Could not open the serial port.' })
  })

  it('returns to disconnected without an error when the user closed the port chooser without a choice', async () => {
    const store = new KeyboardStore()
    await store.connect(async () => {
      throw new ConnectCancelled()
    })
    expect(store.getState()).toMatchObject({ phase: 'disconnected', keyboard: null, error: null })
  })

  it('shows a key edit and flags it unsaved until it is saved', async () => {
    const { store, keyboard, replacement } = await connected()
    const layerId = keyboard().keymap.layers[0].id
    await store.setKeyBinding(layerId, 3, replacement)
    expect(bindingAt(keyboard(), layerId, 3)).toEqual(replacement)
    expect(keyboard().unsaved).toBe(true)

    await store.saveChanges()
    expect(keyboard().unsaved).toBe(false)
    expect(bindingAt(keyboard(), layerId, 3)).toEqual(replacement)
  })

  it('restores the keymap the keyboard holds on discard', async () => {
    const { store, keyboard, replacement } = await connected()
    const layerId = keyboard().keymap.layers[0].id
    const original = bindingAt(keyboard(), layerId, 3)
    await store.setKeyBinding(layerId, 3, replacement)
    await store.discardChanges()
    expect(bindingAt(keyboard(), layerId, 3)).toEqual(original)
    expect(keyboard().unsaved).toBe(false)
  })

  it('reports a refused edit and keeps showing what the keyboard has', async () => {
    const { store, keyboard } = await connected()
    const layerId = keyboard().keymap.layers[0].id
    const original = bindingAt(keyboard(), layerId, 3)
    await store.setKeyBinding(layerId, 3, { behaviorId: 9999, param1: 0, param2: 0 })
    expect(store.getState().error).toContain('INVALID_BEHAVIOR')
    expect(bindingAt(keyboard(), layerId, 3)).toEqual(original)
    expect(store.getState().busy).toBe(false)

    store.dismissError()
    expect(store.getState().error).toBeNull()
  })

  it('applies an encoder binding at once and keeps it waiting for Save, which Discard takes back', async () => {
    const { store, keyboard } = await connected()
    const [encoder] = keyboard().encoders!
    const { layer, cwBinding, ccwBinding } = encoder.layers[2]
    const turn = { sensorIndex: encoder.sensor.index, layer, direction: 'cw' } as const
    const binding = { behaviorId: cwBinding!.behaviorId, param1: cwBinding!.param1 + 1, param2: 0, tapMs: 30 }
    await store.editEncoderBinding(turn, () => binding)
    expect(keyboard().encoders![0].layers[2]).toEqual({ layer, cwBinding: binding, ccwBinding })
    expect(keyboard().encoders![0].states![2].cw).toEqual({ written: true, unsaved: true })
    expect(store.getState().pending.has(DAX_ENCODER_IDENTIFIER)).toBe(true)

    await store.discardChanges()
    expect(keyboard().encoders![0].layers[2]).toEqual({ layer, cwBinding, ccwBinding })
    expect(keyboard().encoders![0].states![2].cw).toEqual({ written: false, unsaved: false })
  })

  it('keeps a saved encoder binding as written and no longer unsaved', async () => {
    const { store, keyboard } = await connected()
    const [encoder] = keyboard().encoders!
    const { layer, cwBinding } = encoder.layers[2]
    const turn = { sensorIndex: encoder.sensor.index, layer, direction: 'cw' } as const
    await store.editEncoderBinding(turn, (before) => ({ ...before, tapMs: 40 }))
    await store.saveChanges()
    expect(keyboard().encoders![0].layers[2].cwBinding).toMatchObject({ tapMs: 40 })
    expect(keyboard().encoders![0].states![2].cw).toEqual({ written: true, unsaved: false })
    expect(store.getState().pending.has(DAX_ENCODER_IDENTIFIER)).toBe(false)

    await store.resetEncoderBinding(turn)
    expect(keyboard().encoders![0].layers[2].cwBinding).toEqual(cwBinding)
    expect(keyboard().encoders![0].states![2].cw).toEqual({ written: false, unsaved: true })
  })

  /** A macro write as the macros screen sends it, which the request marks as waiting for Save. */
  const writeMacro = <T,>(store: KeyboardStore, change: (macros: ReturnType<typeof macroApi>) => Promise<T>) => store.use((session) => change(macroApi(session)))

  it('reads the macro names again on discard, so a dropped macro or rename is not offered', async () => {
    const { store, keyboard } = await connected()
    const kept = (await writeMacro(store, (macros) => macros.createMacro('kept')))!
    await store.saveChanges()
    const created = (await writeMacro(store, (macros) => macros.createMacro('zed')))!
    await writeMacro(store, (macros) => macros.renameMacro(kept, 'renamed'))
    // As the macros screen reads the list after each write: every screen sees what it read.
    await store.read(macroList)
    expect(keyboard().macros).toEqual([
      { slot: kept, name: 'renamed' },
      { slot: created, name: 'zed' },
    ])
    await store.discardChanges()
    expect(keyboard().macros).toEqual([{ slot: kept, name: 'kept' }])
  })

  it('reads the macro names again on save', async () => {
    const { store, keyboard } = await connected()
    const created = await writeMacro(store, (macros) => macros.createMacro('zed'))
    await store.saveChanges()
    expect(keyboard().macros).toEqual([{ slot: created, name: 'zed' }])
  })

  it('shows every screen the newest answer of a shared read, whichever screen asked for it', async () => {
    const { store } = await connected()
    const combos = () => answerOf(store.getState().shared, comboSlots)!.slots
    const slot = combos().findIndex((combo) => combo !== null && !isEmptyCombo(combo))
    // As the combos screen writes: the store forgets what was read, and the screen reads its own data again.
    await store.use(async (session) => {
      await comboApi(session).setComboName(slot, 'zed')
      await comboSlots(session)
    })
    expect(combos()[slot]?.name).toBe('zed')
  })

  it('takes no answer from a connection that ended', async () => {
    const { store, transport } = await connected()
    let release = () => {}
    const late = sharedRead('test', () => new Promise<number>((resolve) => (release = () => resolve(1))))
    void store.read(late)
    await transport.close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getState().shared.size).toBe(0)
  })

  it('keeps the last macro names when they cannot be read again after Discard, and says they may be stale', async () => {
    const refusal = toBinary(macro.ResponseSchema, create(macro.ResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    let refusing = false
    const subsystems = defaultFakeSubsystems(seed()).map((subsystem) =>
      subsystem.identifier !== DAX_MACRO_IDENTIFIER
        ? subsystem
        : { ...subsystem, handle: (payload: Uint8Array, notify: (payload: Uint8Array) => void) => (refusing && fromBinary(macro.RequestSchema, payload).requestType.case === 'listMacros' ? refusal : subsystem.handle(payload, notify)) },
    )
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(seed(), subsystems))
    const created = (await store.use((session) => macroApi(session).createMacro('zed')))!
    await store.read(macroList)
    expect(store.getState().keyboard!.macros).toEqual([{ slot: created, name: 'zed' }])

    refusing = true
    await store.discardChanges()
    expect(store.getState().keyboard!.macros).toEqual([{ slot: created, name: 'zed' }])
    expect(store.getState()).toMatchObject({ error: 'Discarded, but the keyboard would not read it back, so some screens may be out of date. Macro request failed: Busy', readBack: true })
  })

  it('shows a key the keyboard took when only asking whether it waits for Save failed, and calls it unsaved', async () => {
    const { store, keyboard, refusing, replacement } = await refusingKeymap('checkUnsavedChanges')
    const layerId = keyboard().keymap.layers[0].id
    refusing.on = true
    await store.setKeyBinding(layerId, 3, replacement)
    expect(bindingAt(keyboard(), layerId, 3)).toEqual(replacement)
    expect(keyboard().unsaved).toBe(true)
    expect(store.getState()).toMatchObject({ readBack: true, error: expect.stringContaining('Applied, but the keyboard would not read it back') })
  })

  it('reads the keymap again before the next write when the last write was not read back', async () => {
    const { store, keyboard, refusing } = await refusingKeymap('getKeymap')
    const { id } = keyboard().keymap.layers[2]
    refusing.on = true
    await store.setLayerName(id, 'Sym')
    expect(store.getState().readBack).toBe(true)
    refusing.on = false
    // A write of what the key already holds sends nothing of its own.
    await store.setKeyBinding(id, 0, bindingAt(keyboard(), id, 0))
    expect(keyboard().keymap.layers[2].name).toBe('Sym')
    expect(store.getState().error).toBeNull()
  })

  it('says a save went through when only reading back failed, and keeps that apart from a refusal', async () => {
    const refusal = toBinary(macro.ResponseSchema, create(macro.ResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    let refusing = false
    const subsystems = defaultFakeSubsystems(seed()).map((subsystem) =>
      subsystem.identifier !== DAX_MACRO_IDENTIFIER
        ? subsystem
        : { ...subsystem, handle: (payload: Uint8Array, notify: (payload: Uint8Array) => void) => (refusing && fromBinary(macro.RequestSchema, payload).requestType.case === 'listMacros' ? refusal : subsystem.handle(payload, notify)) },
    )
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(seed(), subsystems))
    refusing = true
    await store.saveChanges()
    expect(store.getState()).toMatchObject({
      error: 'Saved, but the keyboard would not read it back, so some screens may be out of date. Macro request failed: Busy',
      readBack: true,
      reconciled: true,
    })
  })

  it('says an encoder binding was applied when only reading the encoders back failed', async () => {
    const refusal = toBinary(settings.ResponseSchema, create(settings.ResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    let refusing = false
    const subsystems = defaultFakeSubsystems(seed()).map((subsystem) => {
      if (subsystem.identifier !== DAX_SETTINGS_IDENTIFIER) return subsystem
      const refuses = (payload: Uint8Array) => {
        const { requestType } = fromBinary(settings.RequestSchema, payload)
        return refusing && requestType.case === 'list' && requestType.value.owner === DAX_ENCODER_IDENTIFIER
      }
      return { ...subsystem, handle: (payload: Uint8Array, notify: (payload: Uint8Array) => void) => (refuses(payload) ? refusal : subsystem.handle(payload, notify)) }
    })
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(seed(), subsystems))
    const [encoder] = store.getState().keyboard!.encoders!
    const { layer } = encoder.layers[2]
    refusing = true
    await store.editEncoderBinding({ sensorIndex: encoder.sensor.index, layer, direction: 'cw' }, (before) => ({ ...before, tapMs: 40 }))
    expect(store.getState()).toMatchObject({ error: expect.stringMatching(/^Applied, but the keyboard would not read it back/), readBack: true })
    await store.editEncoderBinding({ sensorIndex: encoder.sensor.index, layer, direction: 'cw' }, (before) => before)
    expect(store.getState()).toMatchObject({ error: expect.stringMatching(/^Nothing changed, but the keyboard would not read it back/), readBack: true })
    expect(store.getState().pending.has(DAX_ENCODER_IDENTIFIER)).toBe(true)
  })

  it('does not connect to a keyboard whose connection ended while it was read', async () => {
    const seeded = seed()
    let transport: ReturnType<typeof createFakeKeyboard> | null = null
    const subsystems = defaultFakeSubsystems(seeded).map((subsystem) =>
      subsystem.identifier !== DAX_MACRO_IDENTIFIER
        ? subsystem
        : {
            ...subsystem,
            handle: (payload: Uint8Array, notify: (payload: Uint8Array) => void) => {
              if (fromBinary(macro.RequestSchema, payload).requestType.case === 'listMacros') void transport?.close()
              return subsystem.handle(payload, notify)
            },
          },
    )
    const store = new KeyboardStore()
    await store.connect(async () => (transport = createFakeKeyboard(seeded, subsystems)))
    expect(store.getState()).toMatchObject({ phase: 'disconnected', keyboard: null, error: expect.stringContaining('closed') })
  })

  it('connects without the macro names the keyboard would not list, says so, and takes that down once they arrive', async () => {
    const refusal = toBinary(macro.ResponseSchema, create(macro.ResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    let refusing = true
    const subsystems = defaultFakeSubsystems(seed()).map((subsystem) =>
      subsystem.identifier !== DAX_MACRO_IDENTIFIER
        ? subsystem
        : { ...subsystem, handle: (payload: Uint8Array, notify: (payload: Uint8Array) => void) => (refusing && fromBinary(macro.RequestSchema, payload).requestType.case === 'listMacros' ? refusal : subsystem.handle(payload, notify)) },
    )
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(seed(), subsystems))
    expect(store.getState()).toMatchObject({ phase: 'connected', keyboard: { macros: null }, error: expect.stringContaining('would not list its macros') })

    // As the macros screen reads the list once the keyboard gives it.
    refusing = false
    await store.read(macroList)
    expect(store.getState().keyboard!.macros).toEqual([])
    expect(store.getState().error).toBeNull()
  })

  describe('a pointer mode list the keyboard would not give', () => {
    const settingsRefusal = toBinary(settings.ResponseSchema, create(settings.ResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    const macroRefusal = toBinary(macro.ResponseSchema, create(macro.ResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    const listsPointer = (payload: Uint8Array) => {
      const { requestType } = fromBinary(settings.RequestSchema, payload)
      return requestType.case === 'list' && requestType.value.owner === DAX_POINTER_IDENTIFIER
    }
    /** The fake keyboard, with the pointer mode list answered by `answer` and, while `refusingMacros()`, the macro list refused. */
    const keyboardWith = (answer: (payload: Uint8Array, handle: () => Uint8Array) => Uint8Array, refusingMacros = () => false) =>
      createFakeKeyboard(
        seed(),
        defaultFakeSubsystems(seed()).map((subsystem) =>
          subsystem.identifier === DAX_SETTINGS_IDENTIFIER
            ? { ...subsystem, handle: (payload: Uint8Array, notify: (payload: Uint8Array) => void) => (listsPointer(payload) ? answer(payload, () => subsystem.handle(payload, notify)) : subsystem.handle(payload, notify)) }
            : subsystem.identifier === DAX_MACRO_IDENTIFIER
              ? { ...subsystem, handle: (payload: Uint8Array, notify: (payload: Uint8Array) => void) => (refusingMacros() && fromBinary(macro.RequestSchema, payload).requestType.case === 'listMacros' ? macroRefusal : subsystem.handle(payload, notify)) }
              : subsystem,
        ),
      )

    it('connects with the mode names unknown, says why, and takes that down once they arrive', async () => {
      let refusing = true
      const store = new KeyboardStore()
      await store.connect(async () => keyboardWith((_, handle) => (refusing ? settingsRefusal : handle())))
      expect(store.getState()).toMatchObject({
        phase: 'connected',
        keyboard: { modes: null },
        error: 'The keyboard would not list its pointer modes, so a key that calls one shows its number. Settings request failed: Busy.',
      })

      // As the trackball screen reads the list once the keyboard gives it.
      refusing = false
      await store.read(pointerModeList)
      expect(store.getState().keyboard!.modes!.length).toBeGreaterThan(0)
      expect(store.getState().error).toBeNull()
    })

    it('counts a list that answered a problem as one it would not give', async () => {
      const withoutMouseLayer = (_: Uint8Array, handle: () => Uint8Array) => {
        const response = fromBinary(settings.ResponseSchema, handle())
        if (response.responseType.case === 'list') response.responseType.value.settings = response.responseType.value.settings.filter(({ key }) => key !== 'mouse_layer')
        return toBinary(settings.ResponseSchema, response)
      }
      const store = new KeyboardStore()
      await store.connect(async () => keyboardWith(withoutMouseLayer))
      expect(store.getState()).toMatchObject({
        phase: 'connected',
        keyboard: { modes: null },
        error: expect.stringMatching(/^The keyboard would not list its pointer modes, so a key that calls one shows its number\. The keyboard lists no mouse_layer /),
      })
    })

    it('says both when the macros would not be listed either, and keeps the one still true once the macros arrive', async () => {
      let refusingMacros = true
      const store = new KeyboardStore()
      await store.connect(async () => keyboardWith(() => settingsRefusal, () => refusingMacros))
      expect(store.getState()).toMatchObject({ keyboard: { macros: null, modes: null }, error: expect.stringMatching(/would not list its macros, so a key that plays one shows its number\. Macro request failed: Busy\. The keyboard would not list its pointer modes/) })

      refusingMacros = false
      await store.read(macroList)
      expect(store.getState()).toMatchObject({ keyboard: { macros: [], modes: null }, error: 'The keyboard would not list its pointer modes, so a key that calls one shows its number. Settings request failed: Busy.' })
    })
  })

  it('drops the keyboard and says so when the connection ends on its own', async () => {
    const { store, transport } = await connected()
    await transport.close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getState()).toMatchObject({ phase: 'disconnected', keyboard: null, error: 'The keyboard disconnected.' })
  })

  it('counts a renamed layer as unsaved until saved, though the firmware does not', async () => {
    const { store, keyboard } = await connected()
    const { id } = keyboard().keymap.layers[2]
    await store.setLayerName(id, 'Symbols')
    expect(keyboard().keymap.layers[2].name).toBe('Symbols')
    expect(keyboard().unsaved).toBe(true)

    await store.saveChanges()
    expect(keyboard().unsaved).toBe(false)
    expect(keyboard().keymap.layers[2].name).toBe('Symbols')
  })

  it('puts a saved layer name back on discard', async () => {
    const { store, keyboard } = await connected()
    const { id } = keyboard().keymap.layers[2]
    await store.setLayerName(id, 'Symbols')
    await store.saveChanges()
    await store.setLayerName(id, 'Sym')
    await store.discardChanges()
    expect(keyboard().keymap.layers[2].name).toBe('Symbols')
    expect(keyboard().unsaved).toBe(false)
    expect(store.getState().error).toBeNull()
  })

  it('says so when a first-time layer name cannot be discarded', async () => {
    const { store, keyboard } = await connected()
    const { id } = keyboard().keymap.layers[2]
    await store.setLayerName(id, 'Symbols')
    await store.discardChanges()
    expect(keyboard().keymap.layers[2].name).toBe('Symbols')
    expect(keyboard().unsaved).toBe(true)
    expect(store.getState().error).toContain('cannot clear a layer name')
  })

  it('discards the keys and says so when a layer cannot get back a devicetree name longer than the keyboard takes', async () => {
    // A devicetree name is not held to the limit of a name set at run time.
    const short = fromSnapshot(daxs as DeviceSnapshot)
    short.keymap = clone(KeymapSchema, short.keymap)
    short.keymap.maxLayerNameLength = 5
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(short))
    const keyboard = () => store.getState().keyboard!
    const gesture = keyboard().keymap.layers.find((layer) => layer.name === 'MacGesture')!
    const before = bindingAt(keyboard(), 0, 0)
    await store.setKeyBinding(0, 0, { ...before, param1: before.param1 + 1 })
    await store.setLayerName(gesture.id, 'Mac')
    await store.discardChanges()
    expect(bindingAt(keyboard(), 0, 0)).toEqual(before)
    expect(keyboard().keymap.layers.find((layer) => layer.id === gesture.id)!.name).toBe('Mac')
    expect(store.getState().error).toContain('will not take back a layer name it cannot hold as a new one, so Mac stays')
  })

  it('names first-time layer names that cannot be discarded as the screens show them', async () => {
    const { store, keyboard } = await connected()
    await store.setLayerName(keyboard().keymap.layers[1].id, 'Dup')
    await store.setLayerName(keyboard().keymap.layers[2].id, 'Dup')
    await store.discardChanges()
    expect(store.getState().error).toContain('so Dup (1), Dup (2) stays until you save it')
  })

  it('shows the name the keyboard has when the answer to a rename is lost', async () => {
    const inner = createFakeKeyboard(seed())
    // The fake follows the answer to a rename with a notification that there are unsaved changes.
    let lost = 0
    const readable = inner.readable.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          if (lost > 0) lost--
          else controller.enqueue(chunk)
        },
      }),
    )
    const store = new KeyboardStore()
    await store.connect(async () => ({ ...inner, readable }))
    const keyboard = () => store.getState().keyboard!
    const { id } = keyboard().keymap.layers[2]
    vi.useFakeTimers()
    try {
      lost = 2
      const renaming = store.setLayerName(id, 'Symbols')
      await vi.advanceTimersByTimeAsync(5000)
      await renaming
    } finally {
      vi.useRealTimers()
    }
    expect(store.getState().error).toContain('No response')
    expect(keyboard().keymap.layers[2].name).toBe('Symbols')
    expect(keyboard().unsaved).toBe(true)
  })

  it('refuses a layer name the firmware would not answer for', async () => {
    const { store, keyboard } = await connected()
    const { id } = keyboard().keymap.layers[2]
    await store.setLayerName(id, 'x'.repeat(keyboard().keymap.maxLayerNameLength))
    expect(store.getState().error).toContain('INVALID_NAME')
    expect(keyboard().keymap.layers[2].name).toBe('')
  })

  it('keeps both edits when two are issued without waiting for the first', async () => {
    const { store, keyboard, replacement } = await connected()
    const layerId = keyboard().keymap.layers[0].id
    await Promise.all([store.setKeyBinding(layerId, 3, replacement), store.setKeyBinding(layerId, 4, replacement)])
    expect(bindingAt(keyboard(), layerId, 3)).toEqual(replacement)
    expect(bindingAt(keyboard(), layerId, 4)).toEqual(replacement)
    expect(store.getState().busy).toBe(false)
  })

  it('makes an edit to each key as the write before it left that key, and writes none it leaves as they are', async () => {
    const { store, keyboard, replacement } = await connected()
    const layerId = keyboard().keymap.layers[0].id
    const writes = vi.spyOn(StudioApi.prototype, 'setLayerBinding')
    const bumped = (binding: BindingValue) => ({ behaviorId: binding.behaviorId, param1: binding.param1 + 1, param2: binding.param2 })
    const kept = bindingAt(keyboard(), layerId, 4)!
    // Queued behind the first write, the edit sees key 3 as that write left it, not as it was when both were issued.
    await Promise.all([store.setKeyBinding(layerId, 3, replacement), store.editKeyBindings(layerId, [3, 4], bumped)])
    expect(bindingAt(keyboard(), layerId, 3)).toEqual(bumped(replacement))
    expect(bindingAt(keyboard(), layerId, 4)).toEqual(bumped(kept))

    writes.mockClear()
    await store.editKeyBindings(layerId, [3, 4], (binding) => binding)
    expect(writes).not.toHaveBeenCalled()
    writes.mockRestore()
  })

  it('makes an encoder edit to the turn as the write before it left it', async () => {
    const { store, keyboard } = await connected()
    const [encoder] = keyboard().encoders!
    const { layer } = encoder.layers[2]
    const turn = { sensorIndex: encoder.sensor.index, layer, direction: 'cw' } as const
    await Promise.all([
      store.editEncoderBinding(turn, (before) => ({ ...before, tapMs: 45 })),
      store.editEncoderBinding(turn, (before) => ({ ...before, param1: before.param1 + 1 })),
    ])
    expect(keyboard().encoders![0].layers[2].cwBinding).toMatchObject({ tapMs: 45, param1: encoder.layers[2].cwBinding!.param1 + 1 })
  })

  it('stays disconnected when disconnect is requested while still connecting', async () => {
    const store = new KeyboardStore()
    const transport = createFakeKeyboard(seed())
    const connecting = store.connect(async () => transport)
    await store.disconnect()
    await connecting
    expect(store.getState()).toMatchObject({ phase: 'disconnected', keyboard: null, error: null })
    expect(transport.readable.locked).toBe(false)
  })

  const pendingOf = (store: KeyboardStore) => [...store.getState().pending].map(([key, parts]) => [key, [...parts]])

  it('shows a feature with edits once the keyboard took one, until it is taken down or the keyboard is let go', async () => {
    const { store } = await connected()
    await store.use((session) => macroApi(session).createMacro('kept'))
    expect(pendingOf(store)).toEqual([[DAX_MACRO_IDENTIFIER, ['']]])
    store.clearPending(DAX_MACRO_IDENTIFIER)
    expect(pendingOf(store)).toEqual([])
    expect(store.getState().pendingFeatures).toBe(false)
    await store.use((session) => macroApi(session).createMacro('again'))
    await store.disconnect()
    expect(pendingOf(store)).toEqual([])
  })

  it('keeps a macro rewrite the keyboard refused partway waiting for Save, as the steps before the refusal went in', async () => {
    const { store } = await connected()
    const slot = (await store.use((session) => macroApi(session).createMacro('long')))!
    await store.saveChanges()
    expect(pendingOf(store)).toEqual([])
    // Four steps of 66 bytes are more than the 256 a macro holds: the fourth is refused.
    const text: MacroStepInit = { step: { case: 'keyTapSequence', value: { packedKeys: packKeyTaps('a'.repeat(64))! } } }
    await store.use((session) => macroApi(session).rewriteSteps(slot, [text, text, text, text], 0))
    expect(store.getState().error).toMatch(/too long/i)
    expect((await store.use((session) => macroApi(session).getMacro(slot)))!.steps).toHaveLength(3)
    expect(pendingOf(store)).toEqual([[DAX_MACRO_IDENTIFIER, ['']]])
  })

  it('clears everything on a requested disconnect', async () => {
    const { store } = await connected()
    await store.disconnect()
    expect(store.getState()).toMatchObject({ phase: 'disconnected', keyboard: null, busy: false, error: null, pendingFeatures: false })
  })

  it('does not wait out a keyboard that stopped answering before it disconnects', async () => {
    const inner = createFakeKeyboard(seed())
    let silent = false
    const forward = inner.writable.getWriter()
    const writable = new WritableStream<Uint8Array>({
      write: async (chunk) => {
        if (!silent) await forward.write(chunk)
      },
    })
    const transport = { ...inner, writable }
    const store = new KeyboardStore()
    await store.connect(async () => transport)
    silent = true
    vi.useFakeTimers()
    try {
      let done = false
      const disconnecting = store.disconnect().then(() => (done = true))
      expect(store.getState().phase).toBe('disconnected')
      await vi.advanceTimersByTimeAsync(1600)
      expect(done).toBe(true)
      await disconnecting
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads what screens share once, until something is written', async () => {
    const { store, keyboard, replacement } = await connected()
    let reads = 0
    const shared = sharedRead('test', async () => ++reads)
    expect(await store.read(shared)).toBe(1)
    expect(await store.read(shared)).toBe(1)
    await store.setKeyBinding(keyboard().keymap.layers[0].id, 3, replacement)
    expect(await store.read(shared)).toBe(2)
    await store.use(async () => undefined)
    expect(await store.read(shared)).toBe(3)
  })

  it('leaves the error of an earlier write on show while something is only read', async () => {
    const { store } = await connected()
    await store.use(async () => {
      throw new Error('refused')
    })
    expect(await store.read(async (session) => session.identity.name)).toBe('dax6')
    expect(store.getState().error).toBe('refused')
    await store.read(async () => {
      throw new Error('unreadable')
    })
    expect(store.getState().error).toBe('unreadable')
    await store.read(async () => undefined)
    expect(store.getState().error).toBeNull()
    await store.read(async () => {
      throw new Error('unreadable')
    })
    await store.use(async () => undefined)
    expect(store.getState().error).toBeNull()
  })
})

// Last in the file: a shared read stays in the registry once defined, so every later connect,
// save and discard in this file would read it too.
describe('a shared read a screen adds', () => {
  it('reads every shared read again at connect, on save and on discard, whichever screen added it', async () => {
    let reads = 0
    // A read a new screen might add: nothing in the store names it.
    const probe = sharedRead(RUNTIME_COMBO_IDENTIFIER, async () => ++reads)
    const { store } = await connected()
    const answer = () => answerOf(store.getState().shared, probe)
    expect(answer()).toBe(1)
    await store.saveChanges()
    expect(answer()).toBe(2)
    await store.discardChanges()
    expect(answer()).toBe(3)
  })
})

describe('KeyboardStore layers', () => {
  async function withRoom() {
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(withoutMacros(fromSnapshot(daxs as DeviceSnapshot))))
    const keyboard = () => store.getState().keyboard!
    const transparent = keyboard().behaviors.find((behavior) => behavior.displayName === 'Transparent')!.id
    const ids = () => keyboard().keymap.layers.map((layer) => layer.id)
    const layer = (id: number) => keyboard().keymap.layers.find((each) => each.id === id)!
    const turn = (sensorIndex: number, id: number) => keyboard().encoders![sensorIndex]!.layers.find((each) => each.layer === id)!
    return { store, keyboard, transparent, ids, layer, turn }
  }

  it('adds a named layer at the end, every key falling through, and Discard takes it away', async () => {
    const { store, keyboard, transparent, ids, layer } = await withRoom()
    const before = ids()
    const id = await store.addLayer('Arrows')
    expect(id).toBe(10)
    expect(ids()).toEqual([...before, 10])
    expect(layer(10).name).toBe('Arrows')
    expect(layer(10).bindings.every((binding) => binding.behaviorId === transparent)).toBe(true)
    expect(keyboard()).toMatchObject({ unsaved: true })
    expect(keyboard().keymap.availableLayers).toBe(5)
    await store.discardChanges()
    expect(ids()).toEqual(before)
  })

  it('cleans a layer on the id a removed one had: its keys, its encoder turns and its name', async () => {
    const { store, keyboard, transparent, ids, layer, turn } = await withRoom()
    const last = ids().at(-1)!
    const { behaviorId, param1, param2 } = layer(ids()[0]!).bindings[0]!
    await store.setKeyBinding(last, 0, { behaviorId, param1, param2 })
    const keymapTurn = turn(0, last).cwBinding
    await store.editEncoderBinding({ sensorIndex: 0, layer: last, direction: 'cw' }, (binding) => ({ ...binding, param1: binding.param1 + 1 }))
    expect(turn(0, last).cwBinding).not.toEqual(keymapTurn)
    await store.removeLayer(last)
    expect(ids()).not.toContain(last)

    // The removed layer's id is the lowest free one, so the next layer takes it.
    expect(await store.addLayer('Fresh')).toBe(last)
    expect(layer(last).name).toBe('Fresh')
    expect(layer(last).bindings.every((binding) => binding.behaviorId === transparent)).toBe(true)
    expect(keyboard().encoders![0]!.states![last]!.cw.written).toBe(false)
    expect(turn(0, last).cwBinding).toEqual(keymapTurn)
    expect(store.getState().pending.has(DAX_ENCODER_IDENTIFIER)).toBe(true)
  })

  it('duplicates a layer right below it, with its keys and encoder bindings, and not its name', async () => {
    const { store, keyboard, ids, layer, turn } = await withRoom()
    const source = ids()[2]!
    const id = (await store.duplicateLayer(source, 'Copy'))!
    expect(ids().indexOf(id)).toBe(3)
    expect(layer(id).name).toBe('Copy')
    expect(layer(id).bindings.map(({ behaviorId, param1, param2 }) => [behaviorId, param1, param2])).toEqual(
      layer(source).bindings.map(({ behaviorId, param1, param2 }) => [behaviorId, param1, param2]),
    )
    for (const sensor of keyboard().encoders!.keys()) {
      expect(turn(sensor, id).cwBinding).toEqual(turn(sensor, source).cwBinding)
      expect(turn(sensor, id).ccwBinding).toEqual(turn(sensor, source).ccwBinding)
    }
  })

  it('moves a layer anywhere below the first, and keeps the first where it is', async () => {
    const { store, ids } = await withRoom()
    const before = ids()
    await store.moveLayer(before[3]!, 1)
    expect(ids()).toEqual([before[0], before[3], before[1], before[2], ...before.slice(4)])
    await store.moveLayer(before[0]!, 2)
    expect(store.getState().error).toBe('The first layer stays first.')
    await store.moveLayer(before[3]!, 0)
    expect(ids()[0]).toBe(before[0])
  })

  it('removes a layer, and never the first', async () => {
    const { store, ids } = await withRoom()
    const before = ids()
    await store.removeLayer(before[0]!)
    expect(store.getState().error).toBe('The first layer cannot be deleted.')
    expect(ids()).toEqual(before)
    await store.removeLayer(before[4]!)
    expect(ids()).toEqual(before.filter((id) => id !== before[4]))
  })

  it('says no room is left when every layer is in use', async () => {
    const store = new KeyboardStore()
    await store.connect(async () => createFakeKeyboard(seed()))
    expect(await store.addLayer('More')).toBeUndefined()
    expect(store.getState().error).toBe('add_layer failed: NO_SPACE')
  })
})
