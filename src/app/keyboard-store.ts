import { clone, create } from '@bufbuild/protobuf'
import { encoderSettingsApi, type KeyboardModel, loadEncoders, loadKeyboard } from '../device/model'
import { DeviceSession } from '../device/session'
import { BehaviorBindingSchema, type Keymap, KeymapSchema, type Layer } from '../gen/keymap_pb.js'
import { layerLabelsOf } from '../keymap/names'
import { type BindingEdit, type BindingValue, sameBinding } from '../keymap/params'
import { ClosedError } from '../rpc/client'
import { takesLayerName } from '../rpc/studio'
import { ConnectCancelled, type Transport } from '../rpc/transport'
import { type EncoderBinding, type EncoderTurn, resetEncoderBinding, writeEncoderBinding } from '../subsystems/dax-encoder'
import { conditionOf } from '../subsystems/dax-pointer'
import type { DaxSettingsApi } from '../subsystems/dax-settings'
import type { MacroList } from '../subsystems/dax-macro'
import { answerOf, FEATURE_CHANGES, FEATURE_RELEASE, forgetReads, listenToSharedReads, macroList, pointerModeList, type SharedAnswers, type SharedRead, sharedReadsOf } from './features'
import { readHeldSettings, type SettingsFile } from './settings-file'
import { applyImport, planImport } from './settings-import'
import { settle } from './settle'

export interface ConnectedKeyboard extends KeyboardModel {
  /** No hardware is behind it: the keyboard lives in this page and a reload loses it. */
  simulated: boolean
  /** Identifiers of the custom subsystems this firmware carries; a feature screen exists per identifier. */
  subsystems: string[]
  /** Edits held in RAM that a power cycle would lose. */
  unsaved: boolean
  /**
   * The keymap as last known saved, to tell which keys differ from it. Null until that is known: a
   * keyboard found with unsaved edits does not say which they are.
   */
  savedKeymap: Keymap | null
  /**
   * The macros by slot, so a key that plays one can show its name. Empty without runtime macros; null
   * when the keyboard would not list them, and a key that plays one shows its number.
   */
  macros: MacroName[] | null
  /**
   * The pointer modes by slot, so a key that calls one can show its name. Empty without pointer modes;
   * null when the keyboard would not list them, and a key that calls one shows its number.
   */
  modes: ModeName[] | null
}

export interface NamedSlot {
  slot: number
  name: string
}
export type MacroName = NamedSlot
export interface ModeName extends NamedSlot {
  /** On everywhere by itself, so a key that calls it changes nothing: a new call starts on another. */
  alwaysOn: boolean
}

/** What a binding that names a slot shows: the macros and the pointer modes, by slot. */
export type SlotNames = Pick<ConnectedKeyboard, 'macros' | 'modes'>

const macroNames = (list: MacroList | undefined): MacroName[] => list?.macros.map(({ slot, name }) => ({ slot, name })) ?? []
/** Null for a list that answered a problem: what the modes are called is then not known. */
const modeNames = (list: Awaited<ReturnType<typeof pointerModeList>> | undefined): ModeName[] | null =>
  !list ? [] : 'modes' in list ? list.modes.map((mode) => ({ slot: mode.slot, name: mode.name, alwaysOn: conditionOf(mode) === 'always' })) : null

const sameNames = (a: readonly NamedSlot[] | null, b: readonly NamedSlot[] | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.length === b.length &&
    a.every((each, index) => {
      const other: Record<string, unknown> = { ...b[index] }
      return Object.entries(each).every(([key, value]) => other[key] === value)
    }))

/**
 * Every shared read the keyboard can answer, one at a time. A read that fails leaves the answer
 * before it, as a screen's failed read leaves its data: a keyboard that will not list a feature still
 * connects. Resolves with the failures, by read.
 */
const readShared = async (session: DeviceSession): Promise<Map<SharedRead<unknown>, unknown>> => {
  const failures = new Map<SharedRead<unknown>, unknown>()
  for (const read of sharedReadsOf(session)) {
    const answer = await settle(read(session))
    if (!answer.ok) failures.set(read, answer.error)
  }
  return failures
}

export interface StoreState {
  phase: 'disconnected' | 'connecting' | 'connected'
  keyboard: ConnectedKeyboard | null
  /** A feature screen holds RAM-only edits; counts as unsaved alongside `keyboard.unsaved`. */
  pendingFeatures: boolean
  /** The parts of each feature edited in this visit and not yet saved or discarded, by subsystem identifier. */
  pending: ReadonlyMap<string, ReadonlySet<string>>
  /**
   * A save or discard went through since connecting. Until then nothing says the keyboard holds no
   * unsaved edits: it may have been left with some, and reports them only for the keymap.
   */
  reconciled: boolean
  /** Bumped after a save or discard, so feature screens know to read their data again. */
  revision: number
  /**
   * The newest answer of each shared read (`sharedRead` in `features.ts`), whichever screen asked.
   * The one copy of what several screens show; read at connect and after every save and discard.
   */
  shared: SharedAnswers
  /** A request to the keyboard is in flight. */
  busy: boolean
  error: string | null
  /** The error on show is a `ReadBackError`: what was asked went through, and only reading it back failed. */
  readBack: boolean
}

const DISCONNECTED: StoreState = {
  phase: 'disconnected',
  keyboard: null,
  pendingFeatures: false,
  pending: new Map(),
  reconciled: false,
  revision: 0,
  shared: new Map(),
  busy: false,
  error: null,
  readBack: false,
}

/** A keyboard that has stopped answering must not hold a disconnect for the client's whole timeout. */
const RELEASE_MS = 1500

/** Best effort: a keyboard that is already gone, or refuses, is disconnected all the same. */
const release = async (session: DeviceSession, subsystems: readonly string[]) => {
  const stopping = (async () => {
    for (const identifier of subsystems) {
      if (!Object.hasOwn(FEATURE_RELEASE, identifier)) continue
      try {
        await FEATURE_RELEASE[identifier](session)
      } catch {
        // The port is closed next either way.
      }
    }
  })()
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([stopping, new Promise<void>((resolve) => (timer = setTimeout(resolve, RELEASE_MS)))])
  clearTimeout(timer)
}

/** The sentences for the layers a discard leaves renamed: those with no name to go back to, and those whose name the keyboard will not take. */
const stuckSentences = ({ cleared, untaken }: { cleared: string[]; untaken: string[] }) => [
  ...(cleared.length > 0 ? [`The firmware cannot clear a layer name once set, so ${cleared.join(', ')} stays until you save it or restart the keyboard.`] : []),
  ...(untaken.length > 0 ? [`The keyboard will not take back a layer name it cannot hold as a new one, so ${untaken.join(', ')} stays until you save it or restart the keyboard.`] : []),
]

const namesOf = (keymap: Keymap) => new Map(keymap.layers.map((layer) => [layer.id, layer.name]))

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A read after a write failed: what the store keeps is left as it was, so it may not be what the keyboard holds now. */
const notReadBack = (error: unknown) => `the keyboard would not read it back, so some screens may be out of date. ${message(error)}`

/** What was asked went through; only reading it back failed. Nothing was refused, so a Save may follow. */
export class ReadBackError extends Error {
  constructor(text: string) {
    super(text)
    this.name = 'ReadBackError'
  }
}

/**
 * Runs `work`, then reads back, whether `work` went through or not. A refusal is thrown with a failed
 * read back added to it; otherwise resolves with the read back's failure, or null.
 */
async function readingBack(work: () => Promise<void>, readBack: () => Promise<unknown>): Promise<unknown> {
  const done = await settle(work())
  const unread = await readBack()
  if (done.ok) return unread
  if (unread === null) throw done.error
  throw refusedAndNotReadBack(done.error, unread)
}

/** A refusal, with the read back that followed it failing too. */
const refusedAndNotReadBack = (refusal: unknown, unread: unknown) =>
  new Error(`${message(refusal)} The keyboard would not read it back either, so some screens may be out of date. ${message(unread)}`)

/**
 * The single owner of the connection and of what the screens show. Every
 * change goes to the keyboard first; the state only ever reflects what the
 * keyboard confirmed.
 */
export class KeyboardStore {
  private state: StoreState = { ...DISCONNECTED }
  private readonly pendingParts = new Map<string, Set<string>>()
  private session: DeviceSession | null = null
  /** Bumped by every connect and disconnect, so a connect that was overtaken can tell and back out. */
  private generation = 0
  private queue: Promise<void> = Promise.resolve()
  /** The error on show came from a read, so the next read may replace it. */
  private errorFromRead = false
  /** A write failed since the keymap was last read, so the next write reads it first. */
  private keymapUnread = false
  /** What a connect put in the banner for each list of names the keyboard would not give, until the names arrive. */
  private readonly unlisted = new Map<SharedRead<unknown>, string>()
  // The firmware does not count a renamed layer as unsaved and does not undo it on discard, so the
  // names as last known saved are kept here to answer both.
  private savedLayerNames = new Map<number, string>()
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getState = (): StoreState => this.state

  async connect(open: () => Promise<Transport>): Promise<void> {
    if (this.state.phase !== 'disconnected') return
    const generation = ++this.generation
    this.update({ phase: 'connecting', error: null })
    let session: DeviceSession | null = null
    try {
      const transport = await open()
      session = await DeviceSession.open(transport)
      const opened = session
      opened.studio.onUnsavedChanged((unsaved) => {
        if (this.session !== opened || !this.state.keyboard) return
        this.patchKeyboard({ unsaved: unsaved || this.namesDiffer(this.state.keyboard.keymap) })
      })
      // Every subsystem request says what it leaves for Save, so no screen has to remember to.
      opened.onUnsaved((part) => {
        if (this.session === opened) this.markPending(part)
      })
      opened.client.onClose(() => {
        if (this.session !== opened) return
        this.session = null
        this.reset('The keyboard disconnected.')
      })
      // Answers before the keyboard is on show are held here, so connecting tells its subscribers only of
      // the phases; answers after the connection ended go nowhere.
      const early = new Map<SharedRead<unknown>, unknown>()
      listenToSharedReads(opened, (read, answer) => {
        if (generation !== this.generation) return
        if (this.session === opened) this.keepShared(read, answer)
        else if (this.state.phase === 'connecting') early.set(read, answer)
      })
      const model = await loadKeyboard(opened)
      const unsaved = await opened.studio.checkUnsavedChanges()
      const failures = await readShared(opened)
      // A connection that ended while the keyboard was read is no keyboard that would not list something.
      if (opened.client.closed) throw new ClosedError()
      if (generation !== this.generation) {
        await opened.close()
        return
      }
      this.session = opened
      this.savedLayerNames = namesOf(model.keymap)
      this.unlisted.clear()
      if (failures.has(macroList) && !answerOf(early, macroList)) this.unlisted.set(macroList, `The keyboard would not list its macros, so a key that plays one shows its number. ${message(failures.get(macroList))}`)
      const listedModes = answerOf(early, pointerModeList)
      const modesWhy = listedModes && 'problem' in listedModes ? listedModes.problem : failures.has(pointerModeList) && !listedModes ? message(failures.get(pointerModeList)) : null
      if (modesWhy !== null) this.unlisted.set(pointerModeList, `The keyboard would not list its pointer modes, so a key that calls one shows its number. ${modesWhy}`)
      const macros = this.unlisted.has(macroList) ? null : macroNames(answerOf(early, macroList))
      const modes = this.unlisted.has(pointerModeList) ? null : modeNames(listedModes)
      this.update({ phase: 'connected', keyboard: { ...model, simulated: transport.simulated === true, unsaved, savedKeymap: unsaved ? null : model.keymap, macros, modes, subsystems: opened.subsystemIdentifiers }, shared: early, error: this.unlistedBanner() })
    } catch (error) {
      await session?.close()
      if (generation === this.generation) this.reset(error instanceof ConnectCancelled ? null : message(error))
    }
  }

  async disconnect(): Promise<void> {
    this.generation++
    const { session } = this
    const subsystems = this.state.keyboard?.subsystems ?? []
    this.session = null
    this.reset(null)
    if (!session) return
    await release(session, subsystems)
    await session.close()
  }

  dismissError(): void {
    this.update({ error: null, readBack: false })
  }

  /** Takes effect on the keyboard at once, in RAM; `saveChanges` makes it survive a power cycle. */
  setKeyBinding(layerId: number, keyPosition: number, binding: BindingValue): Promise<void> {
    return this.setKeyBindings([{ layerId, keyPosition, binding }])
  }

  /**
   * Several keys as one operation. Written one operation each, a key the keyboard refused would have
   * its error cleared by the start of the next write, and stay as it was without a word.
   */
  setKeyBindings(changes: { layerId: number; keyPosition: number; binding: BindingValue }[]): Promise<void> {
    return this.writeKeys(changes.map(({ layerId, keyPosition, binding }) => ({ layerId, keyPosition, edit: () => binding })))
  }

  /**
   * A change from an editor, made to each key as the keyboard holds it when the write runs: an
   * earlier write still waiting in the queue is kept, and a key the change leaves as it is is not written.
   */
  editKeyBindings(layerId: number, keyPositions: readonly number[], edit: BindingEdit): Promise<void> {
    return this.writeKeys(keyPositions.map((keyPosition) => ({ layerId, keyPosition, edit })))
  }

  private writeKeys(changes: { layerId: number; keyPosition: number; edit: BindingEdit }[]): Promise<void> {
    return this.run(async (session, keyboard) => {
      const keymap = clone(KeymapSchema, keyboard.keymap)
      try {
        for (const { layerId, keyPosition, edit } of changes) {
          const layer = keymap.layers.find((candidate) => candidate.id === layerId)
          const held = layer?.bindings[keyPosition]
          const before = { behaviorId: held?.behaviorId ?? 0, param1: held?.param1 ?? 0, param2: held?.param2 ?? 0 }
          const binding = edit(before)
          if (held && sameBinding(before, binding)) continue
          await session.studio.setLayerBinding({ layerId, keyPosition, binding })
          if (layer) layer.bindings[keyPosition] = create(BehaviorBindingSchema, binding)
        }
      } catch (error) {
        // Some keys may have been written before the one that failed: show what the keyboard has.
        const read = await settle(session.studio.getKeymap())
        const unread = read.ok ? await this.patchKeymap(session, read.value) : read.error
        if (unread !== null) throw refusedAndNotReadBack(error, unread)
        throw error
      }
      const unread = await this.patchKeymap(session, keymap)
      if (unread !== null) throw new ReadBackError(`Applied, but ${notReadBack(unread)}`)
    })
  }

  /** Takes effect at once, in RAM, like a key binding. */
  setLayerName(layerId: number, name: string): Promise<void> {
    return this.run(async (session, keyboard) => {
      try {
        await session.studio.setLayerName(layerId, name, keyboard.keymap.maxLayerNameLength)
      } catch (error) {
        // The keyboard may have taken the name and only its answer was lost: show what it has.
        const read = await settle(session.studio.getKeymap())
        const unread = read.ok ? await this.patchKeymap(session, read.value) : read.error
        if (unread !== null) throw refusedAndNotReadBack(error, unread)
        throw error
      }
      const read = await settle(session.studio.getKeymap())
      const unread = read.ok ? await this.patchKeymap(session, read.value) : read.error
      if (unread !== null) throw new ReadBackError(`Applied, but ${notReadBack(unread)}`)
    })
  }

  /**
   * Adds a layer at the end, named, with every key falling through and its encoder turns back to
   * the keymap's. Resolves to its id, or undefined when the keyboard refused. The firmware gives
   * the lowest free id and leaves what that id held, so a layer removed before would bring back its
   * keys, its encoder bindings and its name: all three are set here. Applies at once, until Discard.
   */
  addLayer(name: string): Promise<number | undefined> {
    return this.changeLayers((session, keyboard) => this.makeLayer(session, keyboard, name, null))
  }

  /**
   * A copy of a layer's keys and encoder bindings, named, placed right below it. Settings limited
   * to the source layer (combos, pointer modes, gestures, the mouse layer) are not extended to it.
   */
  duplicateLayer(sourceId: number, name: string): Promise<number | undefined> {
    return this.changeLayers(async (session, keyboard) => {
      const from = keyboard.keymap.layers.findIndex((layer) => layer.id === sourceId)
      if (from < 0) throw new Error('The keyboard has no such layer.')
      const id = await this.makeLayer(session, keyboard, name, keyboard.keymap.layers[from]!)
      const count = keyboard.keymap.layers.length + 1
      await session.studio.moveLayer(count - 1, from + 1, count)
      return id
    })
  }

  /** To another position in keymap order. The first layer stays first. */
  moveLayer(layerId: number, to: number): Promise<void> {
    return this.changeLayers(async (session, keyboard) => {
      const count = keyboard.keymap.layers.length
      const from = keyboard.keymap.layers.findIndex((layer) => layer.id === layerId)
      // ZMK's default layer is id 0, and a key press looks no lower than it: nothing goes above it.
      if (from <= 0 || to <= 0) throw new Error('The first layer stays first.')
      if (from !== to) await session.studio.moveLayer(from, to, count)
    }).then(() => undefined)
  }

  /**
   * Out of the keymap, until Discard. Whatever still switches to it would switch to the next layer
   * added, which takes its id: the screen offers this only once nothing does.
   */
  removeLayer(layerId: number): Promise<void> {
    return this.changeLayers(async (session, keyboard) => {
      const index = keyboard.keymap.layers.findIndex((layer) => layer.id === layerId)
      if (index <= 0) throw new Error('The first layer cannot be deleted.')
      await session.studio.removeLayer(index)
    }).then(() => undefined)
  }

  /** Adds a layer and gives it its name, its keys and its encoder turns: those of `source`, or none. */
  private async makeLayer(session: DeviceSession, keyboard: ConnectedKeyboard, name: string, source: Layer | null): Promise<number> {
    const transparent = keyboard.behaviors.find((behavior) => behavior.displayName === 'Transparent')
    if (!source && !transparent) throw new Error('The keyboard has no Transparent behavior to fill a new layer with.')
    const { layer } = await session.studio.addLayer()
    await session.studio.setLayerName(layer.id, name, keyboard.keymap.maxLayerNameLength)
    for (const [keyPosition, held] of layer.bindings.entries()) {
      const wanted = source?.bindings[keyPosition] ?? { behaviorId: transparent!.id, param1: 0, param2: 0 }
      if (sameBinding(held, wanted)) continue
      await session.studio.setLayerBinding({ layerId: layer.id, keyPosition, binding: { behaviorId: wanted.behaviorId, param1: wanted.param1, param2: wanted.param2 } })
    }
    const api = encoderSettingsApi(session)
    const encoders = keyboard.encoders ?? []
    if (!api || encoders.length === 0) return layer.id
    for (const encoder of encoders) {
      const target = encoder.layers.find((each) => each.layer === layer.id)
      const from = source && encoder.layers.find((each) => each.layer === source.id)
      for (const direction of ['cw', 'ccw'] as const) {
        const turn = { sensorIndex: encoder.sensor.index, layer: layer.id, direction }
        const held = direction === 'cw' ? target?.cwBinding : target?.ccwBinding
        // A layer that binds the sensor to something this app cannot edit takes no write.
        if (!held) continue
        const wanted = from && (direction === 'cw' ? from.cwBinding : from.ccwBinding)
        if (wanted) {
          if (sameBinding(held, wanted) && held.tapMs === wanted.tapMs) continue
          await writeEncoderBinding(api, turn, encoders.length, wanted)
        } else if (encoder.states?.[layer.id]?.[direction].written) {
          await resetEncoderBinding(api, turn, encoders.length)
        }
      }
    }
    return layer.id
  }

  /**
   * A change to the layers, then the keymap and the encoders read back, whether it went through or
   * not: an add that was refused halfway has still added the layer. Resolves to what `change` did.
   */
  private changeLayers<T>(change: (session: DeviceSession, keyboard: ConnectedKeyboard) => Promise<T>): Promise<T | undefined> {
    let result: T | undefined
    return this.run(async (session, keyboard) => {
      const unread = await readingBack(
        async () => void (result = await change(session, keyboard)),
        async () => {
          const read = await settle(session.studio.getKeymap())
          if (!read.ok) return read.error
          return (await this.patchKeymap(session, read.value)) ?? this.rereadEncoders(session)
        },
      )
      if (unread !== null) throw new ReadBackError(`Applied, but ${notReadBack(unread)}`)
    }).then(() => result)
  }

  /**
   * Runs a feature screen's request in the same queue as everything else, so it shares `busy`,
   * the error banner, and the one-request-at-a-time ordering. Resolves to undefined on failure.
   */
  use<T>(operation: (session: DeviceSession) => Promise<T>): Promise<T | undefined> {
    let result: T | undefined
    return this.run(async (session) => void (result = await operation(session))).then(() => result)
  }

  /**
   * `use` for a request that only reads: it waits its turn and counts as busy, but leaves the error
   * on show. A screen reading its data again after a discard must not take down what the discard said.
   * A read that fails shows its own error, which the next read takes down as it starts.
   */
  read<T>(operation: (session: DeviceSession) => Promise<T>): Promise<T | undefined> {
    let result: T | undefined
    return this.run(async (session) => void (result = await operation(session)), { readOnly: true }).then(() => result)
  }

  /** Resolves once every request queued so far is through. It does not touch the error on show. */
  settled(): Promise<void> {
    return this.queue
  }

  /**
   * The session calls it for every subsystem request the keyboard took that waits for Save (`unsaved`
   * in each client's `oneofCaller`); cleared by the next save or discard. No screen marks its own.
   */
  private markPending(key: string): void {
    this.pendingParts.set(key, (this.pendingParts.get(key) ?? new Set()).add(''))
    this.update(this.pendingState())
  }

  /**
   * Call when RAM-only edits were stored by another route. The record lives here, not in a screen,
   * because a screen forgets when its tab is left.
   */
  clearPending(key: string): void {
    this.pendingParts.delete(key)
    this.update(this.pendingState())
  }

  /** A copy, sets included: the marks are changed in place, and a screen must see a new value to draw again. */
  private pendingState(): Pick<StoreState, 'pending' | 'pendingFeatures'> {
    return {
      pending: new Map([...this.pendingParts].map(([key, parts]) => [key, new Set(parts)])),
      pendingFeatures: this.pendingParts.size > 0,
    }
  }

  saveChanges(): Promise<void> {
    return this.run(async (session, keyboard) => {
      await session.studio.saveChanges()
      this.savedLayerNames = namesOf(keyboard.keymap)
      const keymapUnread = await this.patchKeymap(session, keyboard.keymap)
      this.patchKeyboard({ savedKeymap: keyboard.keymap })
      // Only what this visit edited: a save also fixes a feature's current values in flash, where
      // they would outlive a later change to the firmware's defaults.
      const unread = await readingBack(
        () => this.settleFeatures([...this.pendingParts.keys()], (changes) => changes.save(session)),
        () => this.rereadKept(session),
      ) ?? keymapUnread
      if (unread !== null) throw new ReadBackError(`Saved, but ${notReadBack(unread)}`)
    })
  }

  discardChanges(): Promise<void> {
    return this.run(async (session, keyboard) => {
      const { stuck, unread } = await this.discardAll(session, keyboard)
      const notBack = unread === null ? '' : `Discarded, but ${notReadBack(unread)}`
      if (stuck.length > 0) throw new Error([...stuck, notBack].filter(Boolean).join(' '))
      if (unread !== null) throw new ReadBackError(notBack)
    })
  }

  /**
   * Whether the file fits this keyboard, from what it holds now, and whether loading it would replace
   * unsaved changes. Only reads.
   */
  checkImport(file: SettingsFile): Promise<{ problems: string[]; unsaved: boolean } | undefined> {
    let result: { problems: string[]; unsaved: boolean } | undefined
    return this.run(
      async (session, keyboard) => {
        const held = await readHeldSettings(session)
        const planned = planImport(file, { name: keyboard.identity.name, behaviors: keyboard.behaviors, held })
        // The combos say nothing of what is saved: what this visit edited stands in for them.
        result = { problems: 'problems' in planned ? planned.problems : [], unsaved: held.unsaved || keyboard.unsaved || this.pendingParts.size > 0 }
      },
      { readOnly: true },
    ).then(() => result)
  }

  /**
   * Makes the keyboard hold what the file holds, in RAM until Save. Nothing is written unless all of
   * it fits, and a write the keyboard refuses partway discards everything back to the last save:
   * part of a file serves neither as a copy nor as a backup. Resolves to the problems that kept it
   * from being written, or to the layers that keep a name the file does not give them.
   */
  importSettings(file: SettingsFile): Promise<{ problems: string[] } | { keptNames: string[] } | undefined> {
    let result: { problems: string[] } | { keptNames: string[] } | undefined
    return this.run(async (session, keyboard) => {
      const held = await readHeldSettings(session)
      const planned = planImport(file, { name: keyboard.identity.name, behaviors: keyboard.behaviors, held })
      if ('problems' in planned) {
        result = planned
        return
      }
      const applied = await settle(applyImport(session, planned.plan, held))
      if (!applied.ok) {
        const stopped = `The import stopped: ${message(applied.error).replace(/\.$/, '')}.`
        const discarded = await settle(this.discardAll(session, keyboard))
        if (!discarded.ok) throw new Error(`${stopped} Discarding what it had written failed too, so the keyboard holds part of the file: discard again. ${message(discarded.error)}`)
        const { stuck, unread } = discarded.value
        throw new Error(
          [
            `${stopped} Everything was discarded back to the last save.`,
            ...stuck,
            unread !== null && `The keyboard would not read it back, so some screens may be out of date. ${message(unread)}`,
          ]
            .filter(Boolean)
            .join(' '),
        )
      }
      const read = await settle(session.studio.getKeymap())
      let unread = read.ok ? await this.rereadKept(session) : read.error
      if (read.ok) unread = (await this.patchKeymap(session, read.value)) ?? unread
      // Every screen reads its own data again, as after a discard.
      this.update({ revision: this.state.revision + 1 })
      result = { keptNames: applied.value.keptNames }
      if (unread !== null) throw new ReadBackError(`Imported, but ${notReadBack(unread)}`)
    }).then(() => result)
  }

  /**
   * Drops every unsaved edit the keyboard holds: the keymap, the layer names the app can put back,
   * and every feature. Resolves to what to say of the layers that keep a name the discard could not
   * undo, and to the failure of reading back, or null.
   */
  private async discardAll(session: DeviceSession, keyboard: ConnectedKeyboard): Promise<{ stuck: string[]; unread: unknown }> {
    await session.studio.discardChanges()
    const cleared: number[] = []
    const untaken: number[] = []
    for (const layer of (await session.studio.getKeymap()).layers) {
      const saved = this.savedLayerNames.get(layer.id) ?? ''
      if (layer.name === saved) continue
      if (saved === '') cleared.push(layer.id)
      // A devicetree name may be longer than a name the keyboard takes at run time.
      else if (!takesLayerName(saved, keyboard.keymap.maxLayerNameLength)) untaken.push(layer.id)
      else await session.studio.setLayerName(layer.id, saved, keyboard.keymap.maxLayerNameLength)
    }
    const restored = await session.studio.getKeymap()
    // By the labels the screens show, so two stuck layers named alike are told apart there too.
    const labels = (ids: number[]) => layerLabelsOf(restored.layers).filter((layer) => ids.includes(layer.id)).map((layer) => layer.label)
    const stuck = stuckSentences({ cleared: labels(cleared), untaken: labels(untaken) })
    const keymapUnread = await this.patchKeymap(session, restored)
    this.patchKeyboard({ savedKeymap: restored })
    // Every feature the keyboard has: edits left by an earlier visit are still on it, and the
    // firmware does not tell whether trackball or combo edits are waiting.
    const unread = await readingBack(
      () => this.settleFeatures(keyboard.subsystems, (changes) => changes.discard(session)),
      () => this.rereadKept(session),
    )
    return { stuck, unread: unread ?? keymapUnread }
  }

  /**
   * Applies at once and waits for Save, like every dax setting. The change is made to the turn as the
   * keyboard holds it when the write runs, and a change that leaves it as it is writes nothing.
   */
  editEncoderBinding(turn: EncoderTurn, edit: (binding: EncoderBinding) => EncoderBinding): Promise<void> {
    return this.changeEncoders(async (api, sensorCount, keyboard) => {
      const layer = keyboard.encoders?.find((encoder) => encoder.sensor.index === turn.sensorIndex)?.layers.find((each) => each.layer === turn.layer)
      const before = turn.direction === 'cw' ? layer?.cwBinding : layer?.ccwBinding
      if (!before) throw new Error('The keyboard has no such encoder turn.')
      const binding = edit(before)
      if (sameBinding(before, binding) && before.tapMs === binding.tapMs) return false
      await writeEncoderBinding(api, turn, sensorCount, binding)
      return true
    })
  }

  /** Back to the keymap's binding for the turn, until Discard. */
  resetEncoderBinding(turn: EncoderTurn): Promise<void> {
    return this.changeEncoders((api, sensorCount) => resetEncoderBinding(api, turn, sensorCount).then(() => true))
  }

  /** `change` resolves to whether it wrote anything. */
  private changeEncoders(change: (api: DaxSettingsApi, sensorCount: number, keyboard: ConnectedKeyboard) => Promise<boolean>): Promise<void> {
    return this.run(async (session, keyboard) => {
      const api = encoderSettingsApi(session)
      const sensorCount = keyboard.encoders?.length
      if (!api || !sensorCount) throw new Error('This keyboard has no runtime encoder bindings.')
      // Refused or not: the screen shows what the keyboard holds.
      let wrote = false
      const unread = await readingBack(
        async () => {
          wrote = await change(api, sensorCount, keyboard)
        },
        () => this.rereadEncoders(session),
      )
      if (unread !== null) throw new ReadBackError(`${wrote ? 'Applied, but' : 'Nothing changed, but'} ${notReadBack(unread)}`)
    })
  }

  /**
   * The revision a save or discard bumps makes each screen read its own data again, not what the
   * store keeps for every screen: the encoders and the answers of the shared reads.
   */
  private async rereadKept(session: DeviceSession): Promise<unknown> {
    const encoders = await this.rereadEncoders(session)
    const [shared] = (await readShared(session)).values()
    return encoders ?? shared ?? null
  }

  /**
   * The encoders are part of the keyboard the store keeps, so a feature's settle does not reach them.
   * Resolves with the failure, or null; a failed read leaves the encoders as they were.
   */
  private async rereadEncoders(session: DeviceSession): Promise<unknown> {
    if (!this.state.keyboard?.encoders) return null
    const encoders = await settle(loadEncoders(session))
    if (encoders.ok && this.session === session) this.patchKeyboard({ encoders: encoders.value })
    return encoders.ok ? null : encoders.error
  }

  /** Whichever screen's read it answers: what the others show can then never lag behind it. */
  private keepShared(read: SharedRead<unknown>, answer: unknown): void {
    const shared = new Map(this.state.shared).set(read, answer)
    const { keyboard } = this.state
    const kind = read === macroList ? 'macros' : read === pointerModeList ? 'modes' : null
    const names = kind === 'macros' ? macroNames(answerOf(shared, macroList)) : kind === 'modes' ? modeNames(answerOf(shared, pointerModeList)) : null
    this.update(keyboard && kind && !sameNames(keyboard[kind], names) ? { shared, keyboard: { ...keyboard, [kind]: names } } : { shared })
    const banner = this.unlistedBanner()
    // The keys show names again, so the sentence that said they show numbers is no longer true.
    if (names && this.unlisted.delete(read) && this.state.error === banner) this.update({ error: this.unlistedBanner(), readBack: false })
  }

  private unlistedBanner(): string | null {
    // A refusal's sentence often ends without a stop ("Macro request failed: Busy"), which would run into the next.
    return this.unlisted.size > 0 ? [...this.unlisted.values()].map((each) => (/[.!?]$/.test(each) ? each : `${each}.`)).join(' ') : null
  }

  /** Operations run one at a time, each against the state the previous one left. */
  private run(operation: (session: DeviceSession, keyboard: ConnectedKeyboard) => Promise<void>, { readOnly = false } = {}): Promise<void> {
    const next = this.queue.then(async () => {
      const { session } = this
      const { keyboard } = this.state
      if (!session || !keyboard) return
      // What the screens read before a write says nothing about the keyboard after it.
      if (!readOnly) forgetReads(session)
      const clears = !readOnly || this.errorFromRead
      this.update(clears ? { busy: true, error: null, readBack: false } : { busy: true })
      if (clears) this.errorFromRead = false
      try {
        if (!readOnly && this.keymapUnread) await this.rereadKeymap(session)
        await operation(session, this.state.keyboard ?? keyboard)
      } catch (error) {
        if (this.session !== session) return
        // A failed write may have gone through in part, or only its read back failed.
        if (!readOnly) this.keymapUnread = true
        this.errorFromRead = readOnly
        this.update({ error: message(error), readBack: error instanceof ReadBackError })
      } finally {
        if (this.session === session) this.update({ busy: false })
      }
    })
    this.queue = next
    return next
  }

  private async settleFeatures(identifiers: readonly string[], settle: (changes: (typeof FEATURE_CHANGES)[string]) => Promise<unknown>): Promise<void> {
    for (const identifier of identifiers) {
      if (!Object.hasOwn(FEATURE_CHANGES, identifier)) continue
      await settle(FEATURE_CHANGES[identifier])
      this.pendingParts.delete(identifier)
    }
    this.update({ ...this.pendingState(), reconciled: true, revision: this.state.revision + 1 })
  }

  private reset(error: string | null): void {
    this.pendingParts.clear()
    this.errorFromRead = false
    this.keymapUnread = false
    this.unlisted.clear()
    this.update({ ...DISCONNECTED, error })
  }

  /**
   * Shows `keymap`, which the keyboard holds, and asks whether it waits for Save. Resolves to the
   * failure of asking, or null: the keymap is on show either way, and an answer that did not come
   * shows it as unsaved, since a write that went through must not look saved.
   */
  private async patchKeymap(session: DeviceSession, keymap: Keymap): Promise<unknown> {
    const asked = await settle(session.studio.checkUnsavedChanges())
    this.patchKeyboard({ keymap, unsaved: !asked.ok || asked.value || this.namesDiffer(keymap) })
    return asked.ok ? null : asked.error
  }

  /** Before a write that follows a failed one: the keymap on show may be from before what the keyboard took. */
  private async rereadKeymap(session: DeviceSession): Promise<void> {
    const read = await settle(session.studio.getKeymap())
    const unread = read.ok ? await this.patchKeymap(session, read.value) : read.error
    if (unread !== null) throw new Error(`The keyboard would not read its keymap back, so nothing was changed. ${message(unread)}`)
    this.keymapUnread = false
  }

  private namesDiffer(keymap: Keymap): boolean {
    return keymap.layers.some((layer) => layer.name !== (this.savedLayerNames.get(layer.id) ?? ''))
  }

  private patchKeyboard(patch: Partial<ConnectedKeyboard>): void {
    if (this.state.keyboard) this.update({ keyboard: { ...this.state.keyboard, ...patch } })
  }

  private update(patch: Partial<StoreState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
}
