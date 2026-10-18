import { useEffect, useRef, useState } from 'react'
import { macroApi as api, comboSlots, gestureConfig } from '../app/features'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { bindingPhrase, type DescribeContext, isMacroSlot } from '../keymap/describe'
import { type BindingValue, normalizeBinding, paramEditors } from '../keymap/params'
import { HID_PAGE_KEYBOARD, keycodeLabel } from '../keys/keycodes'
import { sensorLabel } from '../keymap/names'
import { DAX_GESTURE_IDENTIFIER, type GestureDirection } from '../subsystems/dax-gesture'
import { comboConfigOf, isEmptyCombo, RUNTIME_COMBO_IDENTIFIER } from '../subsystems/runtime-combo'
import {
  isMacroOutOfRoom,
  MACRO_LIMITS,
  type MacroDetail,
  type MacroStep,
  type MacroStepInit,
  packKeyTaps,
  RUNTIME_MACRO_IDENTIFIER,
  RuntimeMacroApi,
  unpackKeyTaps,
} from '../subsystems/runtime-macro'
import { BindingEditor } from './BindingEditor'
import { describeContext, type Jump, type LayerLabel, layerLabels } from './context'
import { ClockIcon, GripIcon, HelpIcon, KeysIcon, MacroIcon, PressIcon, ReleaseIcon, StepsIcon, TapIcon, TypeIcon } from './icons'
import { ConfirmButton, EmptyNote, Inspector, NumberField, Rail, RailGroup, RailItem, type Removed, ScreenHead, Section, Segmented, TextField, UndoToast } from './kit'
import { dropIndex, movedIndex } from './reorder'
import { walkItems } from './walk'
import { tooLongFor } from './text'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  revision: number
  /** What of the macros was edited in this visit and is not saved yet: `steps:<slot>` per macro, and the tap time. */
  pending: ReadonlySet<string> | undefined
  /** The slot of the macro to show. */
  jump?: Jump
}

type Pending = `steps:${number}` | 'tap time'
const stepsOf = (slot: number): Pending => `steps:${slot}`

async function loadMacros(session: DeviceSession) {
  const macros = api(session)
  const list = await macros.listMacros()
  const settings = await macros.getGlobalSettings()
  const details = new Map<number, MacroDetail>()
  for (const { slot } of list.macros) details.set(slot, await macros.getMacro(slot))
  return { list, settings, details }
}

const BINDING_KINDS = [
  { value: 'tap', label: 'Tap' },
  { value: 'down', label: 'Press' },
  { value: 'up', label: 'Release' },
] as const
type BindingKind = (typeof BINDING_KINDS)[number]['value']

const bindingStep = (kind: BindingKind, binding: BindingValue): MacroStepInit => ({ step: { case: kind, value: binding } })
const delayStep = (delayMs: number): MacroStepInit => ({ step: { case: 'delay', value: { delayMs } } })
const textStep = (packedKeys: Uint8Array): MacroStepInit => ({ step: { case: 'keyTapSequence', value: { packedKeys } } })

/** Key taps that type no text, by name: one byte is a keyboard usage, with bit 7 for Shift. */
const tappedKeys = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => `${byte & 0x80 ? '⇧' : ''}${keycodeLabel((HID_PAGE_KEYBOARD << 16) | (byte & 0x7f))}`).join(' ')
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** What a step does, and to what. */
function stepWords({ step }: MacroStep, context: DescribeContext): { verb: string; target: string } {
  switch (step.case) {
    case 'tap':
    case 'down':
    case 'up': {
      return { verb: BINDING_KINDS.find((each) => each.value === step.case)?.label ?? '', target: bindingPhrase(step.value, context) }
    }
    case 'delay':
      return { verb: 'Wait', target: `${step.value.delayMs} ms` }
    case 'keyTapSequence': {
      const text = unpackKeyTaps(step.value.packedKeys)
      return text === null ? { verb: 'Tap keys', target: tappedKeys(step.value.packedKeys) } : { verb: 'Type', target: text === '' ? 'nothing yet' : `“${text}”` }
    }
    default:
      return { verb: 'Unknown step', target: '' }
  }
}

/** A step's kind as a picture, keyed by the verb `stepWords` gives it. */
const KIND_ICONS: Partial<Record<string, typeof TapIcon>> = {
  Tap: TapIcon,
  Press: PressIcon,
  Release: ReleaseIcon,
  Wait: ClockIcon,
  Type: TypeIcon,
  'Tap keys': KeysIcon,
}

function StepEditor(props: {
  step: MacroStep
  keyboard: ConnectedKeyboard
  layers: LayerLabel[]
  busy: boolean
  onChange(step: MacroStepInit): void
}) {
  const { step } = props.step
  switch (step.case) {
    case 'tap':
    case 'down':
    case 'up': {
      const kind = step.case
      const { behaviorId, param1, param2 } = step.value
      const binding = { behaviorId, param1, param2 }
      return (
        <>
          <Segmented
            label="Kind of step"
            value={kind}
            options={[...BINDING_KINDS]}
            disabled={props.busy}
            onChange={(next) => props.onChange(bindingStep(next, binding))}
          />
          <BindingEditor value={binding} behaviors={props.keyboard.behaviors} layers={props.layers} macros={props.keyboard.macros} disabled={props.busy} onChange={(next) => props.onChange(bindingStep(kind, next))} />
        </>
      )
    }
    case 'delay':
      return (
        <NumberField
          label="Wait for"
          unit="ms"
          value={step.value.delayMs}
          min={0}
          max={0xffffffff}
          hint="The pause before the next step starts."
          disabled={props.busy}
          onCommit={(delayMs) => props.onChange(delayStep(delayMs))}
        />
      )
    case 'keyTapSequence': {
      const text = unpackKeyTaps(step.value.packedKeys)
      if (text === null) {
        return (
          <p className="help">
            This step taps keys that type no character, so it cannot be edited as text: <span className="mono">{tappedKeys(step.value.packedKeys)}</span>. Remove it and add steps to change it.
          </p>
        )
      }
      return (
        <TextField
          label="Text to type"
          autoFocus={text === ''}
          value={text}
          disabled={props.busy}
          hint={`Typed as US-layout key taps, at most ${MACRO_LIMITS.packedKeys} per step.`}
          check={(typed) => (packKeyTaps(typed) ? null : `Only US-keyboard letters, digits, punctuation and spaces, at most ${MACRO_LIMITS.packedKeys}.`)}
          onCommit={(typed) => props.onChange(textStep(packKeyTaps(typed) ?? new Uint8Array()))}
        />
      )
    }
    default:
      return null
  }
}

const TAKEN = 'A macro has that name already.'

/** Like the combos list, a row that starts a new one. A macro needs its name first, so the row opens a field. */
function NewMacro(props: { maxBytes: number; taken: string[]; full: boolean; busy: boolean; startOpen: boolean; onCreate(name: string): Promise<boolean> }) {
  const [open, setOpen] = useState(props.startOpen)
  const [name, setName] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  // Closing the field with Escape gives the focus back to the row that opened it.
  const closed = useRef(false)
  useEffect(() => {
    if (open || !closed.current) return
    closed.current = false
    opener.current?.focus()
  }, [open])
  const problem = name.trim() === '' ? null : props.taken.includes(name.trim()) ? TAKEN : tooLongFor(props.maxBytes)(name)
  if (props.full) return <span className="help px-3 pt-2">The keyboard holds no more macros. Delete one to make room.</span>
  if (!open) {
    return (
      <button ref={opener} type="button" aria-expanded={false} className="row add" onClick={() => setOpen(true)}>
        + New macro
      </button>
    )
  }
  return (
    <form
      className="field px-3 pt-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim() === '' || problem) return
        void props.onCreate(name.trim()).then((created) => {
          if (!created) return
          setName('')
          setOpen(false)
        })
      }}
    >
      <label htmlFor="new-macro-name" className="label">
        New macro
      </label>
      <div className="hstack">
        <input
          id="new-macro-name"
          value={name}
          placeholder="Name"
          autoFocus={!props.startOpen}
          disabled={props.busy}
          aria-invalid={problem !== null}
          aria-describedby="new-macro-hint"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            setName('')
            if (props.startOpen) return
            closed.current = true
            setOpen(false)
          }}
          className="control min-w-0"
        />
        <button type="submit" disabled={props.busy || name.trim() === '' || problem !== null} className="btn primary !h-[38px] !px-3">
          Create
        </button>
      </div>
      <span id="new-macro-hint" className={problem ? 'err' : 'help'}>
        {problem ?? 'Stored for good as soon as it is created.'}
      </span>
    </form>
  )
}

const ARROWS: Record<GestureDirection, string> = { up: '↑', down: '↓', left: '←', right: '→' }

/** What else can play a macro besides a key. A feature the keyboard has but will not list is named in `unread`: what plays a macro there is unknown. */
const loadOtherUsers = async (session: DeviceSession) => {
  const combos = session.subsystem(RUNTIME_COMBO_IDENTIFIER) ? await comboSlots(session).catch(() => undefined) : null
  const gestures = session.subsystem(DAX_GESTURE_IDENTIFIER) ? await gestureConfig(session).catch(() => undefined) : null
  return { combos, gestures, unread: [combos === undefined ? 'combos' : '', gestures === undefined ? 'gestures' : ''].filter(Boolean) }
}

export function MacrosTab({ keyboard, store, busy, revision, pending, jump }: Props) {
  const { data, write } = useDeviceData(store, revision, loadMacros)
  const { data: others } = useDeviceData(store, revision, loadOtherUsers)
  const [selected, setSelected] = useState<number | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [timing, setTiming] = useState(false)
  const [removed, setRemoved] = useState<Removed | null>(null)
  const [jumped, setJumped] = useState(0)
  if (jump && jump.nonce !== jumped) {
    setJumped(jump.nonce)
    setSelected(jump.id)
    setEditing(null)
    setTiming(false)
  }
  // Where the focus goes once the steps are read back after a move.
  const focusAfterMove = useRef<string | null>(null)
  const stepList = useRef<HTMLOListElement>(null)
  /**
   * A step being dragged by its handle. Once dropped, the rows keep where the drag left them until the
   * steps are read back, so they do not jump back to the old order while the keyboard rewrites them.
   */
  const [drag, setDrag] = useState<{
    phase: 'moving' | 'dropped'
    from: number
    to: number
    startY: number
    dy: number
    height: number
    midpoints: number[]
    data?: typeof data
  } | null>(null)
  if (drag?.phase === 'dropped' && drag.data !== data) setDrag(null)
  const endDrag = () => setDrag((current) => (current?.phase === 'moving' ? null : current))
  useEffect(() => {
    if (drag?.phase !== 'moving') return
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && endDrag()
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [drag?.phase])
  const listed = data?.list.macros
  useEffect(() => {
    if (listed) store.noteMacros(listed.map(({ slot, name }) => ({ slot, name })))
  }, [store, listed])
  useEffect(() => {
    // The buttons are off while the keyboard is busy; the move button comes back only after that.
    if (focusAfterMove.current === null || busy) return
    const [, index] = focusAfterMove.current.split(':')
    const find = (selector: string) => stepList.current?.querySelector<HTMLElement>(selector)
    ;(find(`[data-move="${focusAfterMove.current}"]:not(:disabled)`) ?? find(`[data-step="${index}"]`))?.focus()
    focusAfterMove.current = null
  }, [data, busy])
  const layers = layerLabels(keyboard)
  const context = describeContext(keyboard)

  if (!data) {
    return (
      <div className="body">
        <main className="panel main center">
          <p className="help">Reading macros…</p>
        </main>
      </div>
    )
  }
  const { list, settings, details } = data
  const slot = selected !== null && details.has(selected) ? selected : (list.macros[0]?.slot ?? null)
  const summary = list.macros.find((each) => each.slot === slot)
  const detail = slot === null ? undefined : details.get(slot)
  const nameBytes = Math.min(list.maxNameLength, MACRO_LIMITS.nameBytes)

  const select = (next: number | null) => {
    setSelected(next)
    setEditing(null)
    setTiming(false)
  }

  // The keyboard gives one answer for three limits, so the sentence names all three.
  const outOfRoom = `That would make the macro too long. A macro runs at most ${MACRO_LIMITS.actions} actions, counting every key of a text step, and takes at most ${list.maxMacroBytes} bytes; all macros together take at most ${settings.poolBytesTotal} bytes. Shorten this macro, split it into two, or delete another one.`
  const run = <T,>(change: (macros: RuntimeMacroApi) => Promise<T>, part: Pending | null) => {
    // The removed step goes back into the list as it was; any change since makes that list stale.
    setRemoved(null)
    return write(async (session) => {
      try {
        const value = await change(api(session))
        if (part) {
          store.markPending(RUNTIME_MACRO_IDENTIFIER, part)
        }
        return value
      } catch (error) {
        throw isMacroOutOfRoom(error) ? new Error(outOfRoom) : error
      }
    })
  }
  /** Steps and the tap time stay in RAM until the shared Save. */
  const edit = (change: (macros: RuntimeMacroApi) => Promise<void>, part: Pending) => void run(change, part)
  /** Creating, renaming and deleting are stored by the keyboard at once. */
  const storeAtOnce = async (change: (macros: RuntimeMacroApi) => Promise<number | null>) => {
    const next = await run(async (macros) => {
      const slot = await change(macros)
      // Storing a macro takes its steps with it, and a slot can be gone or hold another macro now.
      // Only the macros edited here are asked about: one from the firmware defaults reports
      // unsaved from boot, edited or not.
      const left = await macros.listMacros().catch(() => null)
      if (left) {
        for (const each of store.getState().pending.get(RUNTIME_MACRO_IDENTIFIER) ?? []) {
          if (!each.startsWith('steps:')) continue
          if (!left.macros.some((macro) => stepsOf(macro.slot) === each && macro.hasUnsavedChanges)) store.clearPending(RUNTIME_MACRO_IDENTIFIER, each)
        }
      }
      return slot
    }, null)
    if (next !== undefined) select(next)
    return next !== undefined
  }

  // Only the keymap is at hand here; combos, gestures and encoder turns are read by their own screens.
  const behaviorsById = new Map(keyboard.behaviors.map((behavior) => [behavior.id, behavior]))
  /** The parameters of a binding that name this macro. */
  const playing = (binding: BindingValue, macroSlot: number) => {
    const behavior = behaviorsById.get(binding.behaviorId)
    if (!behavior) return []
    const editors = paramEditors(behavior, binding, { layerIds: layers.map((layer) => layer.id) })
    return (['param1', 'param2'] as const).filter((param) => {
      const editor = editors[param]
      return editor.kind === 'described' && editor.descriptors.some(isMacroSlot) && binding[param] === macroSlot
    })
  }
  const keysPlaying = (macroSlot: number) =>
    keyboard.keymap.layers.flatMap((layer, position) =>
      layer.bindings.flatMap((binding, keyPosition) => {
        const params = playing(binding, macroSlot)
        return params.length === 0 ? [] : [{ layerId: layer.id, label: layers[position]?.label ?? `layer ${position}`, keyPosition, binding, playing: params }]
      }),
    )
  const places = (macroSlot: number) => {
    const counts = new Map<string, number>()
    for (const { label } of keysPlaying(macroSlot)) counts.set(label, (counts.get(label) ?? 0) + 1)
    return [...counts].map(([label, count]) => `${count} on ${label}`).join(', ')
  }
  /** Combos, gestures, other macros and encoder turns that play the macro, each as a few words. */
  const otherUsers = (macroSlot: number) => {
    const plays = (binding: BindingValue | undefined) => binding !== undefined && playing(binding, macroSlot).length > 0
    const layerName = (id: number) => layers.find((layer) => layer.id === id)?.label ?? `layer ${id}`
    return [
      ...(others?.combos?.slots ?? []).flatMap((combo, slot) =>
        combo && !isEmptyCombo(combo) && plays(comboConfigOf(combo).binding) ? [`the combo ${combo.name || `in slot ${slot}`}`] : [],
      ),
      ...(others?.gestures?.slots ?? []).flatMap((gesture) => {
        if (!gesture || !plays(gesture.binding)) return []
        const set = others?.gestures?.profiles.find((profile) => profile.index === gesture.profile)?.name
        return [`the gesture ${gesture.pattern.map((direction) => ARROWS[direction]).join(' ')}${set ? ` in ${set}` : ''}`]
      }),
      ...[...details].flatMap(([slot, { name, steps }]) =>
        slot !== macroSlot && steps.some(({ step }) => (step.case === 'down' || step.case === 'up' || step.case === 'tap') && plays(step.value)) ? [`the macro ${name}`] : [],
      ),
      ...(keyboard.encoders ?? []).flatMap((encoder) =>
        encoder.layers.flatMap((turn) =>
          ([['clockwise', turn.cwBinding], ['counterclockwise', turn.ccwBinding]] as const).flatMap(([direction, binding]) =>
            plays(binding) ? [`the ${sensorLabel(encoder.sensor.name).toLowerCase()} turned ${direction} on ${layerName(turn.layer)}`] : [],
          ),
        ),
      ),
    ]
  }
  const playedBy = (macroSlot: number) => {
    const where = places(macroSlot)
    const also = otherUsers(macroSlot)
    // The combos and gestures arrive seconds after the macros on a real keyboard.
    if (!others) return `${where === '' ? '' : `Keys that play it: ${where}. `}Reading what else plays it…`
    if (where === '' && also.length === 0) return 'Nothing plays it yet.'
    return [where === '' ? '' : `Keys that play it: ${where}.`, also.length === 0 ? '' : `${where === '' ? 'Played' : 'Also played'} by ${also.join(', ')}.`].filter(Boolean).join(' ')
  }
  /** Why the macro cannot be deleted now, or '' when it can. */
  const stillPlayed = (macroSlot: number) => {
    const where = places(macroSlot)
    const also = otherUsers(macroSlot)
    // Deleting frees the macro's number for the next one made; a combo not read yet, or that could not be read, might play it.
    if (!others) return 'Reading what plays this macro…'
    if (others.unread.length) return `The keyboard would not list its ${others.unread.join(' and ')}, so what plays this macro is not known. Open the screen again to retry.`
    if (where === '' && also.length === 0) return ''
    if (also.length === 0) return `Keys still play it (${where}). Give them something else first.`
    return `${where === '' ? '' : `Keys still play it (${where}). `}Still played by ${also.join(', ')}. Give them something else first.`
  }

  const starter = keyboard.behaviors.find((behavior) => behavior.displayName === 'Key Press') ?? keyboard.behaviors[0]
  const starterBinding: BindingValue = starter
    ? normalizeBinding(starter, { behaviorId: starter.id, param1: 0, param2: 0 }, { layerIds: layers.map((layer) => layer.id) })
    : { behaviorId: 0, param1: 0, param2: 0 }

  const steps = detail?.steps ?? []
  // The firmware can only overwrite, append and truncate steps, so removing or moving one rewrites everything after it.
  const rewrite = (next: MacroStep[], unchanged: number, editingNext: number | null = null) => {
    setEditing(editingNext)
    if (slot !== null) edit((macros) => macros.rewriteSteps(slot, next, unchanged), stepsOf(slot))
  }
  const move = (from: number, to: number, focus: 'button' | 'row') => {
    const next = [...steps]
    next.splice(to, 0, ...next.splice(from, 1))
    // No button carries a row: the focus effect falls back to the step itself.
    focusAfterMove.current = focus === 'row' ? `row:${to}` : `${to < from ? 'up' : 'down'}:${to}`
    rewrite(next, Math.min(from, to), editing === null ? null : movedIndex(editing, from, to))
  }
  const offset = (index: number) => {
    if (!drag) return undefined
    if (index === drag.from) return drag.dy
    const gap = drag.height + 6
    if (drag.from < index && index <= drag.to) return -gap
    if (drag.to <= index && index < drag.from) return gap
    return undefined
  }
  const removeStep = (index: number) => {
    if (slot === null) return
    const [before, from] = [steps, slot]
    setEditing(null)
    void run((macros) => macros.rewriteSteps(from, before.filter((_, each) => each !== index), index).then(() => true), stepsOf(from)).then((done) => {
      if (!done) return
      setRemoved({
        message: `Removed step ${index + 1}.`,
        revision,
        undo: () => {
          setSelected(from)
          setEditing(index)
          edit((macros) => macros.rewriteSteps(from, before, index), stepsOf(from))
        },
      })
    })
  }
  const append = (step: MacroStepInit) => {
    if (slot === null) return
    setEditing(steps.length)
    edit((macros) => macros.appendStep(slot, step), stepsOf(slot))
  }

  const macro = !timing && slot !== null && summary && detail ? { slot, summary, detail } : null
  const step = macro && editing !== null ? steps[editing] : undefined
  const used = settings.poolBytesTotal > 0 ? Math.min(100, (settings.poolBytesUsed / settings.poolBytesTotal) * 100) : 0

  return (
    <div className="body">
      <Rail label="Macros" wide>
        <RailGroup title={`Macros · ${list.macros.length} of ${settings.maxEntries}`}>
          {list.macros.map((each) => (
            <RailItem
              key={each.slot}
              selected={!timing && each.slot === slot}
              onSelect={() => select(each.slot)}
              detail={`${count(details.get(each.slot)?.steps.length ?? 0, 'step')}${pending?.has(stepsOf(each.slot)) ? ' · not saved yet' : ''}`}
            >
              <span className="truncate">{each.name}</span>
            </RailItem>
          ))}
          <NewMacro
            key={list.macros.length === 0 ? 'first' : 'more'}
            maxBytes={nameBytes}
            taken={list.macros.map((each) => each.name)}
            full={list.macros.length >= settings.maxEntries}
            busy={busy}
            startOpen={list.macros.length === 0}
            onCreate={(name) =>
              storeAtOnce((macros) => macros.createMacro(name)).then((created) => {
                if (created) requestAnimationFrame(() => (document.querySelector<HTMLElement>('.rail .row.on') ?? document.querySelector<HTMLElement>('.rail .row'))?.focus())
                return created
              })
            }
          />
        </RailGroup>
        <RailGroup title="All macros">
          <RailItem selected={timing} onSelect={() => setTiming(true)}>
            <ClockIcon size={14} />
            Timing
          </RailItem>
        </RailGroup>
        <div className="stack mt-auto !gap-1.5 px-3">
          <div className="hstack justify-between">
            <span className="help">Storage</span>
            <span className="help mono">
              {settings.poolBytesUsed} / {settings.poolBytesTotal} bytes
            </span>
          </div>
          <div className="meter" role="img" aria-label={`${settings.poolBytesUsed} of ${settings.poolBytesTotal} bytes used`}>
            <i style={{ width: `${used}%` }} />
          </div>
        </div>
      </Rail>

      {timing && (
        <main className="panel main" aria-label="Timing">
          <ScreenHead title="Timing">Shared by every macro on this keyboard. Applies at once. Save keeps it after a restart.</ScreenHead>
          <div className="max-w-[240px]">
            <NumberField
              label="Tap time"
              unit="ms"
              value={settings.tapMs}
              min={0}
              max={MACRO_LIMITS.maxTapMs}
              hint="How long a tap step holds its key."
              disabled={busy}
              onCommit={(tapMs) => edit((macros) => macros.setTapMs(tapMs), 'tap time')}
            />
          </div>
        </main>
      )}

      {!timing && !macro && (
        <main className="panel main center">
          <EmptyNote icon={<MacroIcon size={20} />} title="No macros yet" className="max-w-[420px] text-center">
            <span className="help">
              A macro is a list of steps, such as key taps, pauses and text, that one key plays back in order. Name one under New macro on the left to start.
            </span>
          </EmptyNote>
        </main>
      )}

      {macro && (
        <>
          <main className="panel main" aria-label={`Macro ${macro.summary.name}`}>
            <ScreenHead title={macro.summary.name}>
              Runs these steps in order. To use it, give a key, a combo or a gesture the Runtime Macro behavior and choose <strong className="text-fg">{macro.summary.name}</strong>.{' '}
              <span>{playedBy(macro.slot)}</span>
            </ScreenHead>

            <div className="max-w-[680px]">
              <TextField
                key={macro.summary.name}
                label="Name"
                value={macro.summary.name}
                disabled={busy || list.macros.length >= settings.maxEntries}
                hint={
                  list.macros.length >= settings.maxEntries
                    ? `Renaming needs one free macro, and all ${settings.maxEntries} are in use. Delete one first.`
                    : 'Stored for good as soon as it is written. Discard does not undo it. Renaming makes it a new macro. The keys that play it are moved to it, which Save keeps and Discard undoes; choose it again on the combos, gestures, encoder turns and other macros that run it.'
                }
                check={(typed) =>
                  typed.trim() === ''
                    ? 'A macro needs a name.'
                    : typed.trim() !== macro.summary.name && list.macros.some((each) => each.name === typed.trim())
                      ? TAKEN
                      : tooLongFor(nameBytes)(typed)
                }
                onCommit={(typed) => {
                  // The check lets spaces around the same name through; the keyboard would refuse it as taken.
                  if (typed.trim() === macro.summary.name) return
                  // The keys point at the macro's number, and the renamed macro has a new one. Left alone
                  // they would play nothing, then whichever macro is next given the old number.
                  const keys = keysPlaying(macro.slot)
                  void storeAtOnce(async (macros) => {
                    const renamed = await macros.renameMacro(macro.summary.name, typed.trim())
                    void store.setKeyBindings(
                      keys.map(({ layerId, keyPosition, binding, playing }) => ({
                        layerId,
                        keyPosition,
                        binding: { behaviorId: binding.behaviorId, param1: binding.param1, param2: binding.param2, ...Object.fromEntries(playing.map((param) => [param, renamed])) },
                      })),
                    )
                    return renamed
                  })
                }}
              />
            </div>

            <Section
              title="Steps"
              className="max-w-[680px]"
              action={
                <span className="help mono">
                  {macro.detail.encodedSize} / {list.maxMacroBytes} bytes
                </span>
              }
            >
              {steps.length === 0 && <p className="help">No steps yet. The macro does nothing until it has one.</p>}
              <ol ref={stepList} aria-label="Steps" className={`stack !gap-1.5 ${drag?.phase === 'moving' ? 'dragging' : ''}`} onKeyDown={walkItems}>
                {steps.map((each, index) => {
                  const { verb, target } = stepWords(each, context)
                  const KindIcon = KIND_ICONS[verb] ?? HelpIcon
                  return (
                    <li
                      key={index}
                      className="hstack !gap-1.5"
                      style={offset(index) === undefined ? undefined : { transform: `translateY(${offset(index)}px)`, position: 'relative', zIndex: index === drag?.from ? 1 : undefined }}
                    >
                      <span
                        className="grip"
                        aria-hidden="true"
                        onPointerDown={(event) => {
                          if (busy || event.button !== 0 || !stepList.current) return
                          event.currentTarget.setPointerCapture(event.pointerId)
                          const rows = [...stepList.current.children].map((row) => row.getBoundingClientRect())
                          setDrag({
                            phase: 'moving',
                            from: index,
                            to: index,
                            startY: event.clientY,
                            dy: 0,
                            height: rows[index].height,
                            midpoints: rows.map((row) => row.top + row.height / 2),
                          })
                        }}
                        onPointerMove={(event) => {
                          if (drag?.phase !== 'moving') return
                          setDrag({ ...drag, dy: event.clientY - drag.startY, to: dropIndex(drag.midpoints, drag.from, event.clientY) })
                        }}
                        onPointerUp={() => {
                          if (drag?.phase !== 'moving') return
                          // A field the grab took the focus from may still be writing: moving now would
                          // rewrite the steps as they were before that edit.
                          if (busy || drag.to === drag.from) return setDrag(null)
                          setDrag({ ...drag, phase: 'dropped', data })
                          move(drag.from, drag.to, 'row')
                        }}
                        onPointerCancel={endDrag}
                        onLostPointerCapture={endDrag}
                      >
                        <GripIcon />
                      </span>
                      <button
                        type="button"
                        aria-current={editing === index}
                        data-step={index}
                        aria-label={`Step ${index + 1}: ${verb} ${target}`.trim()}
                        onClick={() => setEditing(editing === index ? null : index)}
                        className={`item min-w-0 flex-1 ${editing === index ? 'on' : ''}`}
                      >
                        <span className="kind-tile">
                          <KindIcon size={14} />
                        </span>
                        <span className="what whitespace-nowrap">{verb}</span>
                        <span className="mono truncate">{target}</span>
                        {each.step.case === 'tap' && (
                          <span className="kind flex items-center gap-1 whitespace-nowrap">
                            <ClockIcon size={12} />
                            held {settings.tapMs} ms
                          </span>
                        )}
                      </button>
                      <button type="button" data-move={`up:${index}`} aria-label={`Move step ${index + 1} up`} disabled={busy || index === 0} onClick={() => move(index, index - 1, 'button')} className={`sq ${index === 0 ? 'off' : ''}`}>
                        ↑
                      </button>
                      <button
                        type="button"
                        data-move={`down:${index}`}
                        aria-label={`Move step ${index + 1} down`}
                        disabled={busy || index === steps.length - 1}
                        onClick={() => move(index, index + 1, 'button')}
                        className={`sq ${index === steps.length - 1 ? 'off' : ''}`}
                      >
                        ↓
                      </button>
                    </li>
                  )
                })}
              </ol>
              <div className="hstack flex-wrap">
                <span className="help">Add a step</span>
                <button type="button" disabled={busy} onClick={() => append(bindingStep('tap', starterBinding))} className="btn sm">
                  <TapIcon size={14} />
                  Tap a key
                </button>
                <button type="button" disabled={busy} onClick={() => append(delayStep(100))} className="btn sm">
                  <ClockIcon size={14} />
                  Wait
                </button>
                <button type="button" disabled={busy} onClick={() => append(textStep(new Uint8Array()))} className="btn sm">
                  <TypeIcon size={14} />
                  Type text
                </button>
              </div>
            </Section>
            <div className="hstack mt-auto flex-wrap pt-2">
              <ConfirmButton
                key={macro.slot}
                label="Delete"
                confirmLabel="Delete for good"
                disabled={busy || stillPlayed(macro.slot) !== ''}
                onConfirm={() =>
                  void storeAtOnce((macros) => macros.deleteMacro(macro.summary.name).then(() => null)).then(
                    (deleted) =>
                      deleted &&
                      requestAnimationFrame(() =>
                        (document.querySelector<HTMLElement>('.rail .row.on') ?? document.querySelector<HTMLElement>('.rail .row'))?.focus(),
                      ),
                  )
                }
              />
              <span className="help">
                {/* A deleted macro's number goes to the next macro made, and whatever played it would play that one. */}
                {stillPlayed(macro.slot) || 'Stored for good as soon as it is written. Discard does not undo it.'}
              </span>
            </div>
          </main>

          {step && editing !== null ? (
            <Inspector
              label="Step"
              title={`Step ${editing + 1} · ${stepWords(step, context).verb}`}
              subtitle={`${macro.summary.name}${pending?.has(stepsOf(macro.slot)) ? ' · not saved yet' : ''}`}
              footer={
                <div className="hstack">
                  <button type="button" disabled={busy} onClick={() => removeStep(editing)} className="btn danger">
                    Remove step
                  </button>
                </div>
              }
            >
              <StepEditor key={`${macro.slot}:${editing}`} step={step} keyboard={keyboard} layers={layers} busy={busy} onChange={(next) => edit((macros) => macros.setStep(macro.slot, editing, next), stepsOf(macro.slot))} />
            </Inspector>
          ) : (
            <Inspector
              label="Step"
              empty={
                <EmptyNote icon={<StepsIcon size={20} />} title="Select a step">
                  <span>Its kind and what it acts on are edited here.</span>
                  <span>Applies at once. Save keeps it after a restart.</span>
                </EmptyNote>
              }
            />
          )}
        </>
      )}
      <UndoToast removed={removed} revision={revision} disabled={busy} onDismiss={() => setRemoved(null)} />
    </div>
  )
}
