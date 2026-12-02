import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { Layer } from '../gen/keymap_pb.js'
import { isModifierCode, keyParameterFromEvent } from '../keys/from-event'
import { bindingPhrase, describeBinding, layersOf } from '../keymap/describe'
import { type BindingValue, paramEditors } from '../keymap/params'
import { BindingEditor, BindingsEditor } from './BindingEditor'
import { describeContext, type Jump, layerLabels } from './context'
import { reveal } from './drawer-focus'
import { neighborKey, placeBlock } from './key-geometry'
import { KeyboardView } from './KeyboardView'
import { KeymapIcon } from './icons'
import { Body, EmptyNote, Inspector, Kbd, Section, Segmented, SelectField, TextField, ScreenHead } from './kit'
import { LayerRail } from './LayerRail'
import { layerUses, loadLayerUsers, type UsePlace } from './layer-uses'
import { rowAfterDelete, useFocusRailRow } from './rail-focus'
import { cleanName, tooLongFor } from './text'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  /** The layer on show. It lives above this screen so a command can jump to a layer. */
  layerId: number
  onLayerChange: (layerId: number) => void
  /** A dialog is open over the screen: its shortcuts stand down wherever the focus is. */
  suspended: boolean
  /** Copied bindings by key position. Kept above the screen so they outlive a visit to another one. */
  clipboard: Map<number, BindingValue> | null
  onCopy: (bindings: Map<number, BindingValue>) => void
  onExport: () => void
  /** A key of the layer on show to select, asked for by a command. */
  jump?: Jump
  revision: number
  /**
   * The layer whose delete waits on what uses it. Kept above the screen, so it outlasts a visit to
   * the screen where one of those uses is changed.
   */
  deleting: number | null
  onDeletingChange: (layerId: number | null) => void
  /** Goes to where a use of a layer on another screen is changed. */
  onOpen: (place: Exclude<UsePlace, { screen: 'Keymap' }>) => void
}

/** How a key leads to a layer: while held, held with its tap kept, or switched on and off. */
type Leads = 'hold' | 'hold-tap' | 'toggle'

/** Choosing a key on `source` to lead to `target`, a layer no key leads to yet. */
interface Pick {
  target: number
  source: number
  key: number | null
  leads: Leads
}

const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const

/** Enter starts the wait for a key only from the keyboard itself or from nowhere, so it still presses a focused button elsewhere. */
const onKeyboard = (target: EventTarget | null) => target === document.body || (target instanceof Element && target.closest('[data-key]') !== null)

const isTyping = (target: EventTarget) =>
  target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement

export function KeymapTab(props: Props) {
  const layer = props.keyboard.keymap.layers.find((candidate) => candidate.id === props.layerId) ?? props.keyboard.keymap.layers[0]
  if (!layer) return <p className="p-6 text-sm text-fg-muted">This keyboard reports no layers.</p>
  return <KeymapScreen {...props} layer={layer} />
}

function KeymapScreen(props: Props & { layer: Layer }) {
  const { keyboard, store, busy, layer, onLayerChange, suspended, clipboard, onCopy, onExport, jump, revision, deleting, onDeletingChange, onOpen } = props
  const layers = layerLabels(keyboard)
  // What else than keys and encoders may use a layer, for the check before a delete.
  const { data: users } = useDeviceData(store, revision, loadLayerUsers)
  const focusRow = useFocusRailRow()
  const [pick, setPick] = useState<Pick | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  /** Waiting for the key to assign: since a click on a key, or since Enter. */
  const [listening, setListening] = useState<false | 'click' | 'enter'>(false)
  const [renaming, setRenaming] = useState(false)
  /** A layer asked to be renamed before it was shown: its field opens once it is. */
  const [renameNext, setRenameNext] = useState<number | null>(null)
  /** The last key pressed while waiting had no code the app can assign. */
  const [unknownKey, setUnknownKey] = useState(false)
  /** What the last paste could not do, with the layer and keys it was said about. */
  const [pasteNote, setPasteNote] = useState<{ text: string; about: string; count: number } | null>(null)
  const notes = useRef(0)
  const screen = useRef<HTMLDivElement>(null)
  // A modifier is assigned only if it was pressed and released with nothing in between.
  const loneModifier = useRef<string | null>(null)
  // The key that was just assigned is still down; its release must not act on the control that has focus.
  const assigned = useRef<string | null>(null)

  const keys = keyboard.layouts.layouts[keyboard.layouts.activeLayoutIndex]?.keys ?? []

  const context = describeContext(keyboard)
  const layerLabel = layers.find((each) => each.id === layer.id)?.label ?? ''
  const behaviorNamed = (name: string) => keyboard.behaviors.find((behavior) => behavior.displayName === name)
  const keyPress = behaviorNamed('Key Press')
  const transparent = behaviorNamed('Transparent')
  const none = behaviorNamed('None')
  const momentary = behaviorNamed('Momentary Layer')
  const layerTap = behaviorNamed('Layer-Tap')
  const toggle = behaviorNamed('Toggle Layer')

  // The layer can also change from outside, through a command.
  const [shownLayer, setShownLayer] = useState(layer.id)
  if (shownLayer !== layer.id) {
    setShownLayer(layer.id)
    setListening(false)
    setRenaming(renameNext === layer.id)
    setRenameNext(null)
    setPick(null)
  }
  // Selected as after Esc, not as after a click: nobody is about to press the key to assign.
  const [jumped, setJumped] = useState(0)
  if (jump && jump.nonce !== jumped) {
    setJumped(jump.nonce)
    setSelected([jump.id])
    setListening(false)
    setUnknownKey(false)
    setPasteNote(null)
  }
  // A dialog over the screen ends the wait for a key: what is typed there is not for the key.
  if (suspended && listening) setListening(false)
  const selectLayer = onLayerChange
  const changedKeys = (layerId: number) => {
    const saved = keyboard.savedKeymap?.layers.find((each) => each.id === layerId)
    const changed = new Set<number>()
    if (!saved) return changed
    keyboard.keymap.layers.find((each) => each.id === layerId)?.bindings.forEach((binding, position) => {
      const before = saved.bindings[position]
      if (before?.behaviorId !== binding.behaviorId || before.param1 !== binding.param1 || before.param2 !== binding.param2) changed.add(position)
    })
    return changed
  }
  // A layer the saved keymap does not have was added since: all of it is unsaved. A change of order
  // marks none, since a move or a delete shifts layers nobody touched.
  const layerUnsaved = (layerId: number) =>
    keyboard.savedKeymap !== null && (!keyboard.savedKeymap.layers.some((each) => each.id === layerId) || changedKeys(layerId).size > 0)
  const select = (positions: number[]) => {
    setSelected(positions)
    setPasteNote(null)
    // One key picked by hand waits for its new key at once. Several are more often copied or moved.
    setUnknownKey(false)
    setListening(positions.length === 1 ? 'click' : false)
    // The Shift that added a key to the selection is not a key to assign.
    loneModifier.current = null
  }
  // The arrows, ⌘A and Esc change the selection without `select`, so a note is shown only while the
  // selection it was said about is still the one shown rather than cleared on every path.
  const selectionKey = (positions: number[]) => `${layer.id}:${[...positions].sort((a, b) => a - b).join(',')}`
  const shownNote = pasteNote?.about === selectionKey(selected) ? pasteNote : null
  // Each note is a new element, so a paste refused again is announced again.
  const notePaste = (text: string, positions: number[]) => setPasteNote({ text, about: selectionKey(positions), count: ++notes.current })
  const write = (changes: [number, BindingValue][]) =>
    store.setKeyBindings(changes.map(([keyPosition, binding]) => ({ layerId: layer.id, keyPosition, binding })))
  const setAll = (binding: BindingValue) => void write(selected.map((position) => [position, binding]))

  /** A single key keeps its behavior when that behavior takes a key (the tap half of a hold-tap); otherwise it becomes a plain key press. */
  const assignKey = (value: number) => {
    const params = { layerIds: layers.map((each) => each.id) }
    void write(
      selected.map((position) => {
        const current = layer.bindings[position]
        const behavior = current && context.behaviors.get(current.behaviorId)
        if (selected.length === 1 && current && behavior) {
          const editors = paramEditors(behavior, current, params)
          const takesKey = (slot: 'param1' | 'param2') => {
            const editor = editors[slot]
            return editor.kind === 'described' && editor.descriptors.some((descriptor) => descriptor.valueType.case === 'hidUsage')
          }
          if (takesKey('param2')) return [position, { ...current, param2: value }]
          if (takesKey('param1')) return [position, { ...current, param1: value }]
        }
        return [position, { behaviorId: keyPress?.id ?? current?.behaviorId ?? 0, param1: value, param2: 0 }]
      }),
    )
  }

  const copy = () => {
    setPasteNote(null)
    const taken = new Map<number, BindingValue>()
    for (const position of selected) {
      const binding = layer.bindings[position]
      if (binding) taken.set(position, { behaviorId: binding.behaviorId, param1: binding.param1, param2: binding.param2 })
    }
    if (taken.size > 0) onCopy(taken)
  }
  // One copied key goes to every selected key. A block goes onto as many selected keys, starts at
  // one selected key, or with nothing selected goes back to the places it came from, which is how it
  // is carried to another layer. Any other selection gets nothing: the places it came from would
  // write keys nobody selected.
  const paste = () => {
    if (!clipboard) return
    setPasteNote(null)
    const [only] = clipboard.values()
    if (clipboard.size === 1 && only && selected.length > 0) return void write(selected.map((position) => [position, only]))
    // As many keys selected as copied: the block lands on them, in key order.
    const from = [...clipboard.keys()].sort((a, b) => a - b)
    const to = [...selected].sort((a, b) => a - b)
    if (to.length === from.length) return void write(to.map((position, index) => [position, clipboard.get(from[index])!]))
    // One key selected: the block starts there, in the shape it was copied in.
    if (to.length === 1) {
      const placed = placeBlock(keys, from, to[0]!)
      const left = from.length - placed.size
      if (left > 0) {
        notePaste(`${left === 1 ? '1 copied key has' : `${left} copied keys have`} no key in that place from here, and ${left === 1 ? 'was' : 'were'} left out.`, [...placed.values()])
      }
      void write([...placed].map(([source, target]) => [target, clipboard.get(source)!]))
      return setSelected([...placed.values()])
    }
    if (to.length > 0) return notePaste(`${from.length} keys copied: select 1 key or ${from.length} keys.`, to)
    void write([...clipboard.entries()])
    setSelected(from)
  }
  const startListening = () => {
    setUnknownKey(false)
    setListening('enter')
  }
  // The field goes away; the focus goes to the layer it named rather than nowhere.
  const endRenaming = () => {
    setRenaming(false)
    // Only when the field's going left the focus nowhere: a click elsewhere keeps what it chose.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) screen.current?.querySelector<HTMLElement>('.rail .row.on')?.focus()
    })
  }
  const startRenaming = () => {
    setListening(false)
    setRenaming(true)
  }
  const renameLayer = (layerId: number) => {
    if (layerId === layer.id) return startRenaming()
    setRenameNext(layerId)
    onLayerChange(layerId)
  }
  /** Shows a layer with one key selected, or with none: the layer as a whole. */
  const goToLayer = (layerId: number, position: number | null) => {
    setSelected(position === null ? [] : [position])
    setPasteNote(null)
    setListening(false)
    onLayerChange(layerId)
    // What was chosen goes away with the layer it was on; the focus goes to the key, or to the layer's name, rather than nowhere.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      const target = position === null ? '.rail .row.on' : `[data-key="${position}"]`
      screen.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
    })
  }
  const copyFromLayer = (sourceId: number) => {
    const source = keyboard.keymap.layers.find((candidate) => candidate.id === sourceId)
    if (!source) return
    void write(
      selected.flatMap((position): [number, BindingValue][] => {
        const binding = source.bindings[position]
        return binding ? [[position, { behaviorId: binding.behaviorId, param1: binding.param1, param2: binding.param2 }]] : []
      }),
    )
  }

  const usesOf = (layerId: number) => layerUses({ keyboard, context, users, layerId })
  /** Deletes the layer when nothing uses it; otherwise shows it with what does, under its heading. */
  const deleteLayer = (layerId: number) => {
    const found = usesOf(layerId)
    if (found.uses.length > 0 || found.unknown.length > 0) {
      setPick(null)
      onDeletingChange(layerId)
      goToLayer(layerId, null)
      // Where to go first is the list of what uses it, under the heading a laid-over rail covers.
      requestAnimationFrame(() => {
        const first = screen.current?.querySelector<HTMLElement>('.blocked button')
        if (first) reveal(first)
      })
      return
    }
    const next = rowAfterDelete(layers, layers.findIndex((each) => each.id === layerId))
    onDeletingChange(null)
    void store.removeLayer(layerId).then(() => {
      if (store.getState().keyboard?.keymap.layers.some((each) => each.id === layerId) || !next) return
      onLayerChange(next.id)
      focusRow()
    })
  }

  const startPick = () => {
    const source = layers.find((each) => each.id !== layer.id)
    if (!source) return
    setSelected([])
    setListening(false)
    setPick({ target: layer.id, source: source.id, key: null, leads: momentary ? 'hold' : layerTap ? 'hold-tap' : 'toggle' })
  }
  const pickSource = pick && keyboard.keymap.layers.find((each) => each.id === pick.source)
  const pickedBinding = pick?.key == null ? undefined : pickSource?.bindings[pick.key]
  // Hold for the layer and keep the tap only where there is a tap to keep: a plain key press.
  const canHoldTap = !!layerTap && !!pickedBinding && pickedBinding.behaviorId === keyPress?.id
  const leadsOptions = [
    ...(momentary ? [{ value: 'hold' as const, label: 'While held' }] : []),
    ...(canHoldTap ? [{ value: 'hold-tap' as const, label: 'Held, keeps its tap' }] : []),
    ...(toggle ? [{ value: 'toggle' as const, label: 'Toggle' }] : []),
  ]
  const leads = pick && leadsOptions.some((option) => option.value === pick.leads) ? pick.leads : leadsOptions[0]?.value
  const leadingBinding = (target: number, binding: BindingValue | undefined): BindingValue | null => {
    if (leads === 'hold' && momentary) return { behaviorId: momentary.id, param1: target, param2: 0 }
    if (leads === 'hold-tap' && layerTap && binding) return { behaviorId: layerTap.id, param1: target, param2: binding.param1 }
    if (leads === 'toggle' && toggle) return { behaviorId: toggle.id, param1: target, param2: 0 }
    return null
  }
  const putPickedKey = async () => {
    if (!pick || pick.key === null) return
    const binding = leadingBinding(pick.target, pickedBinding)
    if (!binding) return
    const { source, key } = pick
    await store.setKeyBinding(source, key, binding)
    // A refusal is on show, and the choice stays for another try.
    if (store.getState().error !== null) return
    setPick(null)
    // The key just placed now leads here: the focus goes to it in "Reached from".
    requestAnimationFrame(() => screen.current?.querySelector<HTMLElement>(`[data-reached="${source}:${key}"]`)?.focus())
  }
  const movePick = (direction: (typeof ARROWS)[keyof typeof ARROWS]) => {
    if (!pick) return
    const next = pick.key === null ? 0 : neighborKey(keys, pick.key, direction)
    setPick({ ...pick, key: next })
    screen.current?.querySelector<HTMLElement>(`[data-key="${next}"]`)?.focus({ preventScroll: true })
  }

  // Shortcuts belong to the screen, not to whichever control has focus: after a click on empty
  // space nothing has focus, and the arrows must still move across the keys.
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (suspended) return
    // Choosing a key for a layer: the arrows move across the keys, Enter goes on to how it leads
    // there, and Esc stops. Nothing else on the screen acts meanwhile.
    if (pick) {
      if (event.target === null || isTyping(event.target)) return
      if (event.key === 'Escape') {
        if (screen.current?.dataset.drawer !== undefined) return
        event.preventDefault()
        setPick(null)
      } else if (event.key in ARROWS && !(event.target instanceof Element && event.target.closest('.rail, [role=tablist], [role=radiogroup]'))) {
        event.preventDefault()
        movePick(ARROWS[event.key as keyof typeof ARROWS])
      } else if (event.key === 'Enter' && pick.key !== null && onKeyboard(event.target)) {
        event.preventDefault()
        screen.current?.querySelector<HTMLElement>('[data-pick-put]')?.focus()
      }
      return
    }
    // A wait that a click started gives way to typing in a field and to the app's and the browser's own
    // shortcuts: nobody asked for it. To assign such a combination, start the wait with Enter.
    const yields = listening === 'click' && ((event.target !== null && isTyping(event.target)) || ((event.metaKey || event.ctrlKey) && !isModifierCode(event.code)))
    if (yields) {
      loneModifier.current = null
      setListening(false)
    } else if (listening) {
      event.preventDefault()
      event.stopPropagation()
      // The Enter that started the wait repeats while it is held.
      if (event.repeat) return
      if (event.key === 'Escape') {
        loneModifier.current = null
        return setListening(false)
      }
      // A write is still on its way: the key is dropped rather than left to act as a shortcut.
      if (busy) return
      if (isModifierCode(event.code)) {
        loneModifier.current = event.code
        return
      }
      loneModifier.current = null
      const value = keyParameterFromEvent(event)
      if (value === null) return setUnknownKey(true)
      assignKey(value)
      assigned.current = event.code
      setListening(false)
      return
    }
    if (event.target === null || isTyping(event.target)) return
    const command = event.metaKey || event.ctrlKey
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
    if (command) {
      if (key === 'a') {
        event.preventDefault()
        setSelected(keys.map((_, position) => position))
      } else if (key === 'c' && selected.length > 0 && window.getSelection()?.isCollapsed !== false) {
        event.preventDefault()
        copy()
      } else if (key === 'v' && clipboard && !busy) {
        event.preventDefault()
        paste()
      }
      return
    }
    if (event.altKey) return

    // Where arrows already mean something (the list of layers, a row of tabs), they keep that meaning.
    if (event.key in ARROWS && !(event.target instanceof Element && event.target.closest('.rail, [role=tablist]'))) {
      event.preventDefault()
      const from = selected[selected.length - 1] ?? 0
      const next = selected.length === 0 ? 0 : neighborKey(keys, from, ARROWS[event.key as keyof typeof ARROWS])
      setSelected(event.shiftKey ? [...selected.filter((each) => each !== next), next] : [next])
      // The focus goes with the selection, so Space and Tab act on the key that is shown as current.
      screen.current?.querySelector<HTMLElement>(`[data-key="${next}"]`)?.focus({ preventScroll: true })
    } else if (event.key === 'Enter' && selected.length > 0 && !busy && onKeyboard(event.target)) {
      // The focused key would also act on Enter.
      event.preventDefault()
      // An Enter still held from a button or a command that moved the focus to a key asked for no wait.
      if (!event.repeat) startListening()
    } else if ((event.key === 'Backspace' || event.key === 'Delete') && selected.length > 0 && transparent && !busy) {
      event.preventDefault()
      setAll({ behaviorId: transparent.id, param1: 0, param2: 0 })
    } else if (key === 'x' && selected.length > 0 && none && !busy) {
      setAll({ behaviorId: none.id, param1: 0, param2: 0 })
    } else if (event.key === 'Escape') {
      // An open drawer takes this Escape to close (`Body`); the selection goes with the next one.
      if (screen.current?.dataset.drawer === undefined) setSelected([])
    } else if (event.key === 'F2') {
      event.preventDefault()
      startRenaming()
    } else if (event.key === '/') {
      const search = screen.current?.querySelector<HTMLInputElement>('[data-key-search]')
      if (search) {
        event.preventDefault()
        search.focus()
      }
    } else if (/^[0-9]$/.test(event.key) && layers[Number(event.key)]) {
      selectLayer(layers[Number(event.key)].id)
    }
  })
  const onKeyUp = useEffectEvent((event: KeyboardEvent) => {
    if (assigned.current === event.code) {
      assigned.current = null
      // Firefox clicks a focused button when Space is released, even after its press was taken.
      event.preventDefault()
    }
    if (suspended || !listening || busy || loneModifier.current !== event.code) return
    loneModifier.current = null
    const value = keyParameterFromEvent(event)
    if (value === null) return
    assignKey(value)
    setListening(false)
  })
  // The release of a modifier held while leaving for another window never arrives.
  const onBlur = useEffectEvent(() => {
    loneModifier.current = null
    setListening(false)
  })
  // Reaching for anything else ends the wait. A click on a key starts it again. Not as the button goes
  // down: the wait's own text would go and move what is under the pointer before the click is complete.
  const onClick = useEffectEvent(() => {
    if (listening) setListening(false)
  })
  useEffect(() => {
    const down = (event: KeyboardEvent) => onKeyDown(event)
    const up = (event: KeyboardEvent) => onKeyUp(event)
    const leave = () => onClick()
    const away = () => onBlur()
    // Capture, so a key being assigned never reaches the control that has focus.
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('click', leave, true)
    window.addEventListener('blur', away)
    return () => {
      window.removeEventListener('click', leave, true)
      window.removeEventListener('blur', away)
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
    }
  }, [])

  const first = layer.bindings[selected[0] ?? -1]
  const mixed = selected.some((position) => {
    const each = layer.bindings[position]
    return each?.behaviorId !== first?.behaviorId || each?.param1 !== first?.param1 || each?.param2 !== first?.param2
  })
  const single = selected.length === 1 ? selected[0] : null
  const binding = single === null ? undefined : layer.bindings[single]
  const description = binding ? describeBinding(binding, context) : null
  const elsewhere =
    single === null
      ? []
      : keyboard.keymap.layers.flatMap((other, index) => {
          const there = other.bindings[single]
          return other.id === layer.id || !there ? [] : [{ id: other.id, label: layers[index].label, ...describeBinding(there, context) }]
        })
  const labelOf = (layerId: number) => layers.find((each) => each.id === layerId)?.label ?? ''
  // A key that toggles the layer it sits on leads nowhere else.
  const leadsTo = binding ? layersOf(binding, context).filter((id) => id !== layer.id) : []
  const reachedFrom = keyboard.keymap.layers.flatMap((other) =>
    other.id === layer.id
      ? []
      : other.bindings.flatMap((there, position) => {
          const named = layersOf(there, context)
          if (!named.includes(layer.id)) return []
          const { primary, secondary } = describeBinding(there, context)
          // The layer's own name says nothing here: every key in this list leads to it.
          const targets = named.map(labelOf)
          const legend = [primary, secondary].filter((part) => part && !targets.includes(part)).join(' ') || 'Key'
          return [{ layerId: other.id, label: labelOf(other.id), position, legend }]
        }),
  )
  const isBase = keyboard.keymap.layers[0]?.id === layer.id
  const deletingLayer = deleting === null ? undefined : layers.find((each) => each.id === deleting)
  const deletingUses = deletingLayer ? usesOf(deletingLayer.id) : { uses: [], unknown: [] }
  // A layer gone by a discard or from another screen leaves nothing to wait on.
  useEffect(() => {
    if (deleting !== null && !keyboard.keymap.layers.some((each) => each.id === deleting)) onDeletingChange(null)
  }, [deleting, keyboard.keymap, onDeletingChange])
  const openUse = (place: UsePlace) => (place.screen === 'Keymap' ? goToLayer(place.layerId, place.position) : onOpen(place))
  const quickButton = (label: string, hint: string, glyph: string, shortcut: string, onClick: () => void, disabled = false) => (
    <button type="button" className="act" disabled={busy || disabled} onClick={onClick}>
      <span className="glyph" aria-hidden="true">
        {glyph}
      </span>
      <span>
        {label}
        <small>{hint}</small>
      </span>
      {/* While the app waits for a key, that key would be assigned, not act as this shortcut. */}
      {!listening && <Kbd>{shortcut}</Kbd>}
    </button>
  )
  const listenBanner = (
    <div className="stack">
      <div className="listen" role="status">
        <i aria-hidden="true" />
        Press the key you want here
      </div>
      <div role="status">
        {unknownKey && <p className="note">That key has no code the app can assign. Press another, or cancel and search for it.</p>}
      </div>
      <p className="help">
        The next key you press is assigned. Hold modifiers with it for a combination. <Kbd spoken="Escape">Esc</Kbd> cancels.{' '}
        {listening === 'click'
          ? 'Shortcuts with ⌘ or Ctrl still work as shortcuts: to assign one, press Esc, then Enter.'
          : 'A key the browser or the keyboard keeps for itself never arrives; search for it instead.'}
      </p>
    </div>
  )

  return (
    <Body ref={screen}>
      <LayerRail
        keyboard={keyboard}
        store={store}
        busy={busy}
        layers={layers}
        layerId={layer.id}
        unsaved={layerUnsaved}
        onSelect={selectLayer}
        onRename={renameLayer}
        onDelete={deleteLayer}
      />

      {/* The keyboard's own area carries the padding, so a drag can start at the panel's very edge. */}
      <main className="panel main !gap-0 !p-0">
        <div className="px-7 pt-[26px]">
          <ScreenHead
            title={layerLabel}
            editor={
              renaming && (
                <TextField
                  key={layer.id}
                  label="Layer name"
                  value={layer.name}
                  placeholder="Unnamed"
                  disabled={busy}
                  autoFocus
                  hint={`${layer.name === '' ? `Shown as ${layerLabel} until named. ` : ''}Enter to apply. A name cannot be cleared once set.`}
                  check={tooLongFor(keyboard.keymap.maxLayerNameLength - 1)}
                  onCancel={endRenaming}
                  onCommit={(typed) => {
                    const name = cleanName(typed)
                    if (name !== '') void store.setLayerName(layer.id, name)
                    endRenaming()
                  }}
                />
              )
            }
            action={
              <span className="hstack">
                <button type="button" className="btn sm ghost" onClick={onExport}>
                  Export image
                </button>
                <button type="button" className="btn sm ghost" onClick={startRenaming}>
                  Rename this layer <Kbd>F2</Kbd>
                </button>
              </span>
            }
          >
            Click a key and press the one you want, or drag across several to change them together.
          </ScreenHead>
          {!renaming && deletingLayer && deletingLayer.id !== layer.id && (
            <p className="help mt-0.5">
              {deletingUses.uses.length > 0 ? `Deleting ${deletingLayer.label} waits on ${deletingUses.uses.length === 1 ? '1 use' : `${deletingUses.uses.length} uses`}.` : `Nothing uses ${deletingLayer.label} now.`}{' '}
              <button type="button" className="jump" onClick={() => goToLayer(deletingLayer.id, null)}>
                Back to {deletingLayer.label}
              </button>
            </p>
          )}
          {!renaming && deletingLayer?.id === layer.id && (
            <div className="blocked" role="group" aria-label={`Deleting ${layerLabel}`}>
              {deletingUses.uses.length > 0 ? (
                <>
                  <p>
                    <strong>{layerLabel} can't be deleted yet.</strong> These still lead to it or work only on it, and would move to the next layer added. Change them first.
                  </p>
                  <ul>
                    {deletingUses.uses.map((use) => (
                      <li key={use.text}>
                        <button type="button" className="jump" onClick={() => openUse(use.place)}>
                          {use.text}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : users === undefined ? (
                <p>Reading what else uses {layerLabel}…</p>
              ) : deletingUses.unknown.length > 0 ? (
                <p>The keyboard would not list its {deletingUses.unknown.join(' and ')}, so whether they use {layerLabel} is not known. Open the screen again to retry.</p>
              ) : (
                <p>Nothing uses {layerLabel} now.</p>
              )}
              <span className="hstack flex-wrap">
                {deletingUses.uses.length === 0 && deletingUses.unknown.length === 0 && (
                  <button type="button" className="btn sm danger" disabled={busy} onClick={() => deleteLayer(layer.id)}>
                    Delete {layerLabel}
                  </button>
                )}
                <button type="button" className="btn sm ghost" onClick={() => onDeletingChange(null)}>
                  Keep it
                </button>
              </span>
            </div>
          )}
          {/* Always a line high, so the keyboard stays where it is from one layer to the next. */}
          {!renaming && deletingLayer?.id !== layer.id && (
            pick ? (
              <div className="pick-banner" role="group" aria-label="Choosing a key">
                <span>Click a key on</span>
                <select
                  className="pick-select"
                  aria-label="Layer to put the key on"
                  value={pick.source}
                  onChange={(event) => setPick({ ...pick, source: Number(event.target.value), key: null })}
                >
                  {layers
                    .filter((each) => each.id !== pick.target)
                    .map((each) => (
                      <option key={each.id} value={each.id}>
                        {each.label}
                      </option>
                    ))}
                </select>
                <span>to lead to {layerLabel}</span>
                <button type="button" className="btn sm ghost" onClick={() => setPick(null)}>
                  Cancel <Kbd spoken="Escape">Esc</Kbd>
                </button>
              </div>
            ) : (
              <p className="help mt-0.5 min-h-[1lh] leading-[1.5]">
                {reachedFrom.length > 0 ? (
                  <>
                    Reached from:{' '}
                    {reachedFrom.map((from, index) => (
                      <span key={`${from.layerId}:${from.position}`}>
                        {index > 0 && ', '}
                        <button type="button" className="jump" data-reached={`${from.layerId}:${from.position}`} onClick={() => goToLayer(from.layerId, from.position)}>
                          <span className="mono">{from.legend}</span> on {from.label}
                        </button>
                      </span>
                    ))}
                  </>
                ) : (
                  !isBase && (
                    <>
                      No key leads here.{' '}
                      <button type="button" className="jump" data-pick-start disabled={busy} onClick={startPick}>
                        Choose a key that leads here
                      </button>
                    </>
                  )
                )}
              </p>
            )
          )}
        </div>
        <KeyboardView
          keys={keys}
          layer={pick && pickSource ? pickSource : layer}
          context={context}
          selected={pick ? (pick.key === null ? [] : [pick.key]) : selected}
          changed={changedKeys(pick ? pick.source : layer.id)}
          listening={listening ? selected : undefined}
          multiple={!pick}
          onSelect={pick ? (positions) => setPick({ ...pick, key: positions.at(-1) ?? null }) : select}
        >
          {/* A live region inserted with its text is not reliably announced, so the region stays and the note
              inside it changes. It takes no box of its own, or the gap of this column would show around it. */}
          <div role="status" className="contents">
            {shownNote && (
              <p key={shownNote.count} className="note">
                {shownNote.text}
              </p>
            )}
          </div>
          <div className="legend">
            <span>
              <i className="b" aria-hidden="true" />
              Tap above, hold below
            </span>
            <span>
              <i aria-hidden="true" />
              Holds a layer or runs an action
            </span>
            <span>
              <span className="mono text-fg-subtler" aria-hidden="true">
                ▽
              </span>
              Falls through to the layer below
            </span>
          </div>
          {pick ? (
            <div className="hints">
              <span>
                <Kbd>←</Kbd>
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
                <Kbd>→</Kbd>Choose a key
              </span>
              <span>
                <Kbd>Enter</Kbd>Go on to how it leads there
              </span>
              <span>
                <Kbd spoken="Escape">Esc</Kbd>Stop choosing
              </span>
            </div>
          ) : listening ? (
            <div className="hints">
              <span>Press the key to assign</span>
              <span>
                <Kbd spoken="Escape">Esc</Kbd>Stop waiting, and use the shortcuts
              </span>
            </div>
          ) : (
            <div className="hints">
              <span>
                <Kbd>←</Kbd>
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
                <Kbd>→</Kbd>Move
              </span>
              <span>
                <Kbd>Enter</Kbd>Assign by pressing a key
              </span>
              <span>
                <Kbd>/</Kbd>Search keys
              </span>
              <span>Drag to select several</span>
              <span>
                <Kbd>?</Kbd>All shortcuts
              </span>
            </div>
          )}
        </KeyboardView>
      </main>

      {pick && (pick.key === null || !pickedBinding) && (
        <Inspector
          label="Key that leads here"
          empty={
            <EmptyNote icon={<KeymapIcon size={20} />} title={`Choose a key on ${labelOf(pick.source)}`}>
              <span>Click it on the keyboard, or move to it with the arrow keys.</span>
            </EmptyNote>
          }
        />
      )}

      {pick && pick.key !== null && pickedBinding && (
        <Inspector
          label="Key that leads here"
          selection={`pick:${pick.source}:${pick.key}`}
          title={`Lead to ${layerLabel}`}
          subtitle={`${labelOf(pick.source)} · Key ${pick.key}`}
          footer="Applies at once. Save keeps it after a restart."
        >
          <Section title="Now">
            <p className="help">
              {describeBinding(pickedBinding, context).tone === 'transparent' ? (
                `It falls through to the layer below ${labelOf(pick.source)}.`
              ) : (
                <>
                  It plays <span className="mono text-fg">{bindingPhrase(pickedBinding, context)}</span>.{' '}
                  {leads === 'hold-tap' ? 'A tap still does, and holding it leads here.' : 'That is replaced.'}
                </>
              )}
            </p>
          </Section>
          {leads && (
            <>
              <Segmented label="How it leads here" value={leads} options={leadsOptions} disabled={busy} onChange={(value) => setPick({ ...pick, leads: value })} />
              <p className="help">
                {leads === 'hold'
                  ? `${layerLabel} is on while the key is held.`
                  : leads === 'hold-tap'
                    ? `${layerLabel} is on while the key is held; a tap types what it types now.`
                    : `Each press turns ${layerLabel} on or off.`}
              </p>
              <button type="button" className="btn primary" data-pick-put disabled={busy} onClick={() => void putPickedKey()}>
                Put it on this key
              </button>
            </>
          )}
        </Inspector>
      )}

      {!pick && selected.length === 0 && (
        <Inspector
          label="Key binding"
          empty={
            <EmptyNote icon={<KeymapIcon size={20} />} title="Select a key">
              <span>Click one and press the key you want, or drag across several to change them together.</span>
              <span>Applies at once. Save keeps it after a restart.</span>
            </EmptyNote>
          }
        />
      )}

      {!pick && single !== null && binding && description && (
        <Inspector
          label="Key binding"
          selection={selected.join(',')}
          title={[description.primary, description.secondary].filter(Boolean).join(' / ') || 'Nothing'}
          subtitle={`${layerLabel} · Key ${single}`}
          footer="Applies at once. Save keeps it after a restart."
        >
          {listening && listenBanner}
          {/* A block pasted at one key with only that key placed ends here, under an inspector that may cover the keys. */}
          {shownNote && <p className="note">{shownNote.text}</p>}
          {
            <>
              <Section title="Quick">
                {!listening && quickButton('Press a key', 'Takes the next key you press', 'A', 'Enter', startListening)}
                {transparent &&
                  quickButton('Fall through', 'Whatever the layer below has', '▽', '⌫', () =>
                    setAll({ behaviorId: transparent.id, param1: 0, param2: 0 }),
                  )}
                {none && quickButton('Nothing', 'Does nothing on this layer', '✕', 'X', () => setAll({ behaviorId: none.id, param1: 0, param2: 0 }))}
                {leadsTo.map((id) => (
                  <button key={id} type="button" className="act" onClick={() => goToLayer(id, null)}>
                    <span className="glyph" aria-hidden="true">
                      →
                    </span>
                    <span>
                      Go to {labelOf(id)}
                      <small>Shows the layer this key leads to</small>
                    </span>
                  </button>
                ))}
              </Section>
              <Section title="Or choose">
              <BindingEditor
                key={`${layer.id}:${single}`}
                value={binding}
                behaviors={keyboard.behaviors}
                layers={layers}
                names={keyboard}
                disabled={busy}
                onChange={(edit) => void store.editKeyBindings(layer.id, [single], edit)}
              />
              </Section>
              {elsewhere.length > 0 && (
                <Section title="On other layers">
                  <span className="help">Choose a layer to go there with this key still selected.</span>
                  <div className="group">
                    {elsewhere.map((other) => (
                      <button key={other.id} type="button" className="row" onClick={() => goToLayer(other.id, single)}>
                        <span className="min-w-0 truncate">{other.label}</span>
                        <span className="meta min-w-0 truncate">
                          {other.tone === 'transparent' ? (
                            'Falls through'
                          ) : other.primary || other.secondary ? (
                            <>
                              <span className="mono text-fg">{other.primary}</span>
                              {other.secondary && <small> {other.secondary}</small>}
                            </>
                          ) : (
                            'Nothing'
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                </Section>
              )}
            </>
          }
        </Inspector>
      )}

      {!pick && selected.length > 1 && (
        <Inspector
          label="Key binding"
          selection={selected.join(',')}
          title={`${selected.length} keys selected`}
          subtitle={layerLabel}
          footer="Shift-click adds or removes a key; Esc lets go of them all. Applies at once. Save keeps it after a restart."
        >
          {listening ? (
            listenBanner
          ) : (
            <>
              <Section title="Set all of them to">
                {quickButton('Press a key', 'Takes the next key you press', 'A', 'Enter', startListening)}
                {transparent &&
                  quickButton('Fall through', 'Whatever the layer below has', '▽', '⌫', () =>
                    setAll({ behaviorId: transparent.id, param1: 0, param2: 0 }),
                  )}
                {none && quickButton('Nothing', 'Does nothing on this layer', '✕', 'X', () => setAll({ behaviorId: none.id, param1: 0, param2: 0 }))}
              </Section>
              <Section title="Or move what they have">
                <div className="hstack flex-wrap">
                  <button type="button" className="btn sm" onClick={copy}>
                    Copy <Kbd>⌘C</Kbd>
                  </button>
                  <button type="button" className="btn sm" disabled={busy || !clipboard} onClick={paste}>
                    Paste <Kbd>⌘V</Kbd>
                  </button>
                </div>
                {/* A narrow window lays this inspector over the note under the keys, which stays the one status to announce. */}
                {shownNote && <p className="note">{shownNote.text}</p>}
                <span className="help">One copied key goes to every selected key. A copied block starts at a single selected key and keeps its shape, or goes onto as many selected keys in order. With no key selected, ⌘V puts it back on the keys it came from, on this layer.</span>
                <SelectField
                  label="Copy these keys from another layer"
                  value={-1}
                  options={[{ value: -1, label: 'Choose a layer' }, ...layers.filter((each) => each.id !== layer.id).map((each) => ({ value: each.id, label: each.label }))]}
                  disabled={busy}
                  onChange={(id) => id !== -1 && copyFromLayer(id)}
                />
              </Section>
              <Section title="Or change them together">
                {mixed && <span className="help">These keys differ: a field marked Mixed differs among them. A change to one field goes to all of them, and leaves their other fields as they are.</span>}
                <BindingsEditor
                  key={`${layer.id}:${selected.join(',')}`}
                  values={selected.map((position) => layer.bindings[position] ?? { behaviorId: 0, param1: 0, param2: 0 })}
                  behaviors={keyboard.behaviors}
                  layers={layers}
                  names={keyboard}
                  disabled={busy}
                  onChange={(edit) => void store.editKeyBindings(layer.id, selected, edit)}
                />
              </Section>
            </>
          )}
        </Inspector>
      )}
    </Body>
  )
}
