import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { Layer } from '../gen/keymap_pb.js'
import { isModifierCode, keyParameterFromEvent } from '../keys/from-event'
import { describeBinding, layersOf } from '../keymap/describe'
import { type BindingValue, paramEditors } from '../keymap/params'
import { BindingEditor, BindingsEditor } from './BindingEditor'
import { describeContext, type Jump, layerLabels } from './context'
import { neighborKey, placeBlock } from './key-geometry'
import { KeyboardView } from './KeyboardView'
import { KeymapIcon } from './icons'
import { Body, EmptyNote, Inspector, Kbd, Rail, RailGroup, RailItem, Section, SelectField, TextField, ScreenHead } from './kit'
import { cleanName, tooLongFor } from './text'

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

function KeymapScreen({ keyboard, store, busy, layer, onLayerChange, suspended, clipboard, onCopy, onExport, jump }: Props & { layer: Layer }) {
  const layers = layerLabels(keyboard)
  const [selected, setSelected] = useState<number[]>([])
  /** Waiting for the key to assign: since a click on a key, or since Enter. */
  const [listening, setListening] = useState<false | 'click' | 'enter'>(false)
  const [renaming, setRenaming] = useState(false)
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

  // The layer can also change from outside, through a command.
  const [shownLayer, setShownLayer] = useState(layer.id)
  if (shownLayer !== layer.id) {
    setShownLayer(layer.id)
    setListening(false)
    setRenaming(false)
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

  // Shortcuts belong to the screen, not to whichever control has focus: after a click on empty
  // space nothing has focus, and the arrows must still move across the keys.
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (suspended) return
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
      <Rail label="Layers" slim>
        <RailGroup title="Layers">
          {layers.map((each, position) => (
            <RailItem
              key={each.id}
              selected={each.id === layer.id}
              onSelect={() => selectLayer(each.id)}
              onDoubleClick={startRenaming}
              trailing={position < 10 ? <Kbd>{position}</Kbd> : undefined}
              unsaved={changedKeys(each.id).size > 0}
            >
              <span className="lbl" title={each.label}>{each.label}</span>
            </RailItem>
          ))}
        </RailGroup>
      </Rail>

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
          {/* Always a line high, so the keyboard stays where it is from one layer to the next. */}
          {!renaming && (
            <p className="help mt-0.5 min-h-[1lh] leading-[1.5]">
              {reachedFrom.length > 0 ? (
                <>
                  Reached from:{' '}
                  {reachedFrom.map((from, index) => (
                    <span key={`${from.layerId}:${from.position}`}>
                      {index > 0 && ', '}
                      <button type="button" className="jump" onClick={() => goToLayer(from.layerId, from.position)}>
                        <span className="mono">{from.legend}</span> on {from.label}
                      </button>
                    </span>
                  ))}
                </>
              ) : (
                !isBase && 'No key leads here.'
              )}
            </p>
          )}
        </div>
        <KeyboardView
          keys={keys}
          layer={layer}
          context={context}
          selected={selected}
          changed={changedKeys(layer.id)}
          listening={listening ? selected : undefined}
          multiple
          onSelect={select}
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
          {listening ? (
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

      {selected.length === 0 && (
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

      {single !== null && binding && description && (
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
                macros={keyboard.macros}
                disabled={busy}
                onChange={(next) => void store.setKeyBinding(layer.id, single, next)}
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

      {selected.length > 1 && (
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
                  macros={keyboard.macros}
                  disabled={busy}
                  onChange={(bindings) => {
                    const changed = selected.flatMap((position, index): [number, BindingValue][] => {
                      const before = layer.bindings[position]
                      const after = bindings[index]
                      const same = before?.behaviorId === after.behaviorId && before.param1 === after.param1 && before.param2 === after.param2
                      return same ? [] : [[position, after]]
                    })
                    if (changed.length > 0) void write(changed)
                  }}
                />
              </Section>
            </>
          )}
        </Inspector>
      )}
    </Body>
  )
}
