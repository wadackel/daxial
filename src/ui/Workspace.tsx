import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import { answerOf, comboSlots, gestureConfig, type SharedAnswers } from '../app/features'
import { bindingKeywords, describeBinding } from '../keymap/describe'
import { nodeLabel } from '../keymap/names'
import type { BindingValue } from '../keymap/params'
import type { EncoderTurn } from '../subsystems/dax-encoder'
import { DAX_GESTURE_IDENTIFIER } from '../subsystems/dax-gesture'
import { DAX_POINTER_IDENTIFIER } from '../subsystems/dax-pointer'
import { isEmptyCombo, RUNTIME_COMBO_IDENTIFIER } from '../subsystems/runtime-combo'
import { DAX_MACRO_IDENTIFIER } from '../subsystems/dax-macro'
import { CombosTab } from './CombosTab'
import { type Command, CommandPalette } from './CommandPalette'
import { describeContext, type Jump, keyLegends, layerLabels } from './context'
import { EncodersTab } from './EncodersTab'
import { FieldEpoch } from './field-epoch'
import { useFocusKeeper } from './focus-keeper'
import { GesturesTab } from './GesturesTab'
import { CheckIcon, ComboIcon, EncoderIcon, GestureIcon, HelpIcon, KeymapIcon, MacroIcon, SearchIcon, TrackballIcon, UndoIcon, UnplugIcon } from './icons'
import { KeymapTab } from './KeymapTab'
import type { UsePlace } from './layer-uses'
import { reveal, takesText } from './drawer-focus'
import { Kbd } from './kit'
import { MacrosTab } from './MacrosTab'
import type { FastBeforeOff } from './ModeSpeed'
import { DebugTextDialog } from './DebugTextDialog'
import { ExportDialog } from './ExportDialog'
import { SettingsExportDialog } from './SettingsExportDialog'
import { SettingsImportDialog } from './SettingsImportDialog'
import { ShortcutsDialog } from './ShortcutsDialog'
import { cleanName } from './text'
import { MOUSE_LAYER_JUMP, TrackballTab } from './TrackballTab'
import { useUntilSettled } from './until-settled'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  error: string | null
  pendingFeatures: boolean
  reconciled: boolean
  revision: number
  shared: SharedAnswers
}

/** A screen per feature; one that needs a custom subsystem is offered only when the firmware has it. */
const SCREENS = [
  { name: 'Keymap', subsystem: null, Icon: KeymapIcon },
  { name: 'Encoders', subsystem: null, Icon: EncoderIcon },
  { name: 'Trackball', subsystem: DAX_POINTER_IDENTIFIER, Icon: TrackballIcon },
  { name: 'Gestures', subsystem: DAX_GESTURE_IDENTIFIER, Icon: GestureIcon },
  { name: 'Combos', subsystem: RUNTIME_COMBO_IDENTIFIER, Icon: ComboIcon },
  { name: 'Macros', subsystem: DAX_MACRO_IDENTIFIER, Icon: MacroIcon },
] as const
type Tab = (typeof SCREENS)[number]['name']
type Overlay = 'commands' | 'shortcuts' | 'export' | 'debug' | 'settings-export' | 'settings-import' | 'leaving' | null

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement

export function Workspace({ keyboard, store, busy, error, pendingFeatures, reconciled, revision, shared }: Props) {
  const [tab, setShownTab] = useState<Tab>('Keymap')
  const [overlay, setOverlay] = useState<Overlay>(null)
  const returnFocus = useRef<(() => HTMLElement | null) | null>(null)
  // A field that kept a Save from a dialog going through: it takes the focus once the dialog closes.
  const refusedField = useRef<HTMLElement | null>(null)
  const keyDown = useRef(false)
  const layers = layerLabels(keyboard)
  const [keymapLayer, setKeymapLayer] = useState(layers[0]?.id ?? 0)
  const [keyClipboard, setKeyClipboard] = useState<Map<number, BindingValue> | null>(null)
  const [encoderTurn, setEncoderTurn] = useState<EncoderTurn | null>(null)
  // The Trackball screen's, kept here so it outlives leaving the screen.
  const [fastBeforeOff, setFastBeforeOff] = useUntilSettled<ReadonlyMap<number, FastBeforeOff>>(revision)
  const [jump, setJump] = useState<(Jump & { tab: Tab }) | null>(null)
  const [deletingLayer, setDeletingLayer] = useState<number | null>(null)
  // Counted apart from `jump`, which a tab click clears: a screen left on show still remembers the last number it saw.
  const jumps = useRef(0)
  // A Reset is counted here rather than as a new store revision, which would also make every screen
  // read the keyboard again and drop what it holds off it, such as a combo not yet added.
  const [resets, setResets] = useState(0)
  const fieldEpoch = useMemo(() => ({ epoch: revision + resets, reset: () => setResets((count) => count + 1) }), [revision, resets])
  // The store's copies, which every read of them updates, whichever screen asked. Opening the commands
  // reads nothing: the read would keep the keyboard busy, and the list would change under the cursor.
  const namedCombos = answerOf(shared, comboSlots)?.slots ?? []
  const namedSets = answerOf(shared, gestureConfig)?.profiles ?? []
  // Going to a screen by any other way shows it as it was, not the item last jumped to.
  const setTab = (to: Tab) => {
    setShownTab(to)
    setJump(null)
  }
  const show = (to: Tab, id: number) => {
    setShownTab(to)
    setJump({ tab: to, id, nonce: ++jumps.current })
  }
  const jumpTo = (to: Tab) => (jump?.tab === to ? jump : undefined)
  const openUse = (place: Exclude<UsePlace, { screen: 'Keymap' }>) => {
    if (place.screen === 'Encoders') {
      setEncoderTurn(place.turn)
      return setTab('Encoders')
    }
    if (place.screen === 'Trackball') return show('Trackball', 'mode' in place ? place.mode : MOUSE_LAYER_JUMP)
    show(place.screen, place.screen === 'Gestures' ? place.set : place.slot)
  }
  const screens = SCREENS.filter((screen) => screen.subsystem === null || keyboard.subsystems.includes(screen.subsystem))
  const tabs = screens.map((screen) => screen.name)
  const unsaved = keyboard.unsaved || pendingFeatures
  const stateWords = unsaved ? 'Unsaved changes' : reconciled ? 'All changes saved' : ''
  // Save and Discard are offered whenever the keyboard is free, not only when something is known to
  // be unsaved: edits left by an earlier visit are on the keyboard without the app hearing of them,
  // and Discard is the way to drop them.
  const canSave = !busy

  // Unsaved edits stay on the keyboard until it restarts, where a reload of the page cannot reach them by name.
  useEffect(() => {
    if (!unsaved) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [unsaved])

  const contents = useRef<HTMLDivElement>(null)
  const giveBack = useFocusKeeper(contents, busy)

  // A dialog takes the focus; closing it gives the focus back to where it was, or to what took its
  // place if it went meanwhile, as a field the dialog's opening applied and a screen mounted anew.
  const openOverlay = (next: Exclude<Overlay, null>) => {
    if (overlay === null) {
      const from = document.activeElement instanceof HTMLElement ? document.activeElement : null
      returnFocus.current = () => from
    }
    setOverlay(next)
  }
  useEffect(() => {
    if (overlay !== null) return
    const restore = () => {
      const refused = refusedField.current
      refusedField.current = null
      if (refused?.isConnected) reveal(refused)
      else giveBack(returnFocus.current?.() ?? null)
    }
    // An Enter that closed the dialog is still down: refocusing now would let the rest of that
    // key press reach the button and open the dialog again. Wait for the key to come up.
    if (!keyDown.current) return restore()
    window.addEventListener('keyup', restore, { once: true })
    return () => window.removeEventListener('keyup', restore)
  }, [overlay, giveBack])

  // A field that refused what it shows keeps it with its reason (aria-invalid, which every field sets
  // for assistive tech anyway), and Save waits for it as for a refusal by the keyboard. The focus goes
  // there, at once or when the dialog Save was chosen in closes, so the reason is what the user sees next.
  const save = () => {
    const field = contents.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    if (!field) return store.saveChanges().then(() => true)
    if (contents.current?.hasAttribute('inert')) refusedField.current = field
    else reveal(field)
    return Promise.resolve(false)
  }
  // Discard first drops what is being typed, as Escape in the field would; otherwise leaving the
  // field afterwards would write it, and a layer name the firmware cannot clear would stay.
  const discard = () => {
    const field = document.activeElement
    if (field && takesText(field) && contents.current?.contains(field)) field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    return store.discardChanges()
  }
  const disconnect = () => (unsaved ? openOverlay('leaving') : void store.disconnect())
  // A failed save leaves its error on the store rather than rejecting; leaving then would hide it and lose the changes.
  const saveAndDisconnect = async () => {
    const saved = await save()
    setOverlay(null)
    const { error, readBack } = store.getState()
    if (saved && (error === null || readBack)) await store.disconnect()
  }
  const step = (by: number) => setTab(tabs[(tabs.indexOf(tab) + by + tabs.length) % tabs.length])

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const command = event.metaKey || event.ctrlKey
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
    if (command && key === 'k' && (overlay === null || overlay === 'commands')) {
      event.preventDefault()
      if (overlay === 'commands') setOverlay(null)
      else openOverlay('commands')
    } else if (overlay !== null) {
      // Closing must not depend on where the focus happens to be.
      if (event.key === 'Escape') setOverlay(null)
    } else if (command && key === 's') {
      event.preventDefault()
      // A field applies on leaving it. What is being typed goes in first, so Save keeps it too; whether
      // there is anything to save is only known once that write is through.
      const field = isTyping(document.activeElement) ? (document.activeElement as HTMLElement) : null
      const shown = store.getState().error
      const before = store.settled()
      field?.blur()
      field?.focus()
      const queued = store.settled()
      void queued.then(() => {
        // A write the keyboard refused must stay on show, not be followed by "saved". An error that
        // was already up is another matter. A write queued just now, or one still on its way (Enter
        // applies a field in place), cleared the error as it started, so a refusal shows as a change.
        const { error, readBack } = store.getState()
        const refused = error !== null && !readBack && (queued !== before || error !== shown)
        if (!refused) void save()
      })
    } else if (command && event.shiftKey && key === 'z') {
      event.preventDefault()
      if (canSave) void discard()
    } else if (command && (event.key === ']' || event.key === '[')) {
      event.preventDefault()
      if (isTyping(document.activeElement)) (document.activeElement as HTMLElement).blur()
      step(event.key === ']' ? 1 : -1)
    } else if (event.key === '?' && !command && !isTyping(event.target)) {
      openOverlay('shortcuts')
    }
  })
  useEffect(() => {
    const down = (event: KeyboardEvent) => onKeyDown(event)
    // Captured, so the key is known to be down before any handler closes a dialog with it, and
    // known to be up before a listener waiting for that.
    const pressed = () => (keyDown.current = true)
    const released = () => (keyDown.current = false)
    window.addEventListener('keydown', down)
    window.addEventListener('keydown', pressed, true)
    window.addEventListener('keyup', released, true)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keydown', pressed, true)
      window.removeEventListener('keyup', released, true)
    }
  }, [])

  // Every key that does something, by what it does. Only while the commands are open: it reads every binding.
  const keyCommands = (): Command[] => {
    const context = describeContext(keyboard)
    return keyboard.keymap.layers.flatMap((layer, index) =>
      layer.bindings.flatMap((binding, position) => {
        const { primary, secondary, tone } = describeBinding(binding, context)
        if (tone === 'transparent' || tone === 'none' || tone === 'unknown') return []
        return {
          id: `key-${layer.id}-${position}`,
          group: 'Keys',
          label: [primary, secondary].filter(Boolean).join(', '),
          detail: `Key on ${layers[index].label}`,
          keywords: bindingKeywords(binding, context),
          searchOnly: true,
          run: () => {
            setKeymapLayer(layer.id)
            show('Keymap', position)
            // The focus goes with the selection, not back to where it was.
            returnFocus.current = () => document.querySelector<HTMLElement>(`[data-key="${position}"]`)
          },
        }
      }),
    )
  }
  const comboKeys = keyLegends(keyboard, describeContext(keyboard)).keysText
  const commands: Command[] = [
    ...tabs.map((name) => ({ id: `screen-${name}`, group: 'Go to', label: name, detail: 'Screen', run: () => setTab(name) })),
    ...layers.map((layer, position) => ({
      id: `layer-${layer.id}`,
      group: 'Go to',
      label: layer.label,
      detail: 'Keymap layer',
      shortcut: position < 10 ? String(position) : undefined,
      run: () => {
        setKeymapLayer(layer.id)
        setTab('Keymap')
      },
    })),
    // An unnamed combo is called what its row in the rail calls it, with its keys to tell it apart.
    ...(tabs.includes('Combos') ? namedCombos : []).flatMap((combo, slot) =>
      combo && !isEmptyCombo(combo)
        ? [{ id: `combo-${slot}`, group: 'Go to', label: cleanName(combo.name) || 'Unnamed', detail: `Combo · ${comboKeys(combo.keyPositions)}`, run: () => show('Combos', slot) }]
        : [],
    ),
    ...((tabs.includes('Trackball') && keyboard.modes) || []).map((mode) => ({ id: `mode-${mode.slot}`, group: 'Go to', label: mode.name, detail: 'Pointer mode', run: () => show('Trackball', mode.slot) })),
    ...((tabs.includes('Macros') && keyboard.macros) || []).map((macro) => ({ id: `macro-${macro.slot}`, group: 'Go to', label: macro.name, detail: 'Macro', run: () => show('Macros', macro.slot) })),
    ...(tabs.includes('Gestures') ? namedSets : []).map((set) => ({ id: `set-${set.index}`, group: 'Go to', label: nodeLabel(set.name), detail: 'Gesture set', run: () => show('Gestures', set.index) })),
    ...(canSave
      ? [
          { id: 'save', group: 'Do', label: 'Save', detail: 'Keep the changes after a restart', shortcut: '⌘S', run: () => void save() },
          { id: 'discard', group: 'Do', label: 'Discard changes', detail: 'Back to what was last saved', shortcut: '⌘⇧Z', run: () => void discard() },
        ]
      : []),
    { id: 'export', group: 'Do', label: 'Export keymap image', detail: 'Every layer as one PNG', run: () => openOverlay('export') },
    { id: 'settings-export', group: 'Do', label: 'Export settings', detail: 'Everything daxial can change, as a file to load onto a keyboard', run: () => openOverlay('settings-export') },
    { id: 'settings-import', group: 'Do', label: 'Import settings', detail: 'Load a file Export settings made onto this keyboard', run: () => openOverlay('settings-import') },
    { id: 'debug', group: 'Do', label: 'Export debug text', detail: 'Every setting the keyboard holds, to paste into an issue', run: () => openOverlay('debug') },
    { id: 'shortcuts', group: 'Do', label: 'Keyboard shortcuts', shortcut: '?', run: () => openOverlay('shortcuts') },
    { id: 'disconnect', group: 'Do', label: 'Disconnect', run: disconnect },
    ...(overlay === 'commands' ? keyCommands() : []),
  ]

  return (
    <div className="app">
      {/* Everything behind an open dialog is out of reach, so Tab cannot leave the dialog for it. */}
      <FieldEpoch value={fieldEpoch}>
      <div ref={contents} className="contents" inert={overlay !== null}>
      <header className="panel top shrink-0">
        <div className="dev">
          <i aria-hidden="true" />
          <h1 className="text-[15px] font-bold" title={`Serial number ${keyboard.identity.serialNumber}`}>
            {keyboard.identity.name}
          </h1>
          {keyboard.simulated && (
            <span className="mark" role="note" aria-label="Demo" title="A simulated keyboard. Changes are lost on reload.">
              Demo
            </span>
          )}
        </div>
        <div
          role="tablist"
          aria-label="Sections"
          className="tabs"
          onKeyDown={(event) => {
            const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
            if (by === undefined) return
            event.preventDefault()
            const next = tabs[(tabs.indexOf(tab) + by + tabs.length) % tabs.length]
            setTab(next)
            event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[tabs.indexOf(next)]?.focus()
          }}
        >
          {screens.map(({ name, Icon }) => (
            <button key={name} type="button" role="tab" aria-selected={name === tab} onClick={() => setTab(name)} title={name} className={`tab ${name === tab ? 'on' : ''}`}>
              <Icon size={14} />
              <span className="tab-label">{name}</span>
            </button>
          ))}
        </div>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={() => openOverlay('commands')} aria-label="Commands" title="Commands (⌘K)">
            <SearchIcon size={14} />
            <span className="roomy-only">Commands</span>
            <Kbd>⌘K</Kbd>
          </button>
          <button type="button" className="btn ghost icon" onClick={() => openOverlay('shortcuts')} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
            <HelpIcon size={14} />
          </button>
          {/* Right after connecting the app cannot tell: it says nothing rather than claim all is saved. */}
          <span role="status" className={`state ${unsaved ? 'dirty' : ''}`} title={stateWords || undefined}>
            {unsaved ? <i aria-hidden="true" /> : reconciled && <CheckIcon size={14} />}
            <span className="state-words">{stateWords}</span>
          </span>
          {/* A press would take the focus from the field being typed in, and leaving it applies the text. */}
          <button
            type="button"
            disabled={!canSave}
            onMouseDown={(event) => takesText(document.activeElement) && event.preventDefault()}
            onClick={() => void discard()}
            title="Discard"
            className="btn ghost discard"
          >
            <UndoIcon size={14} />
            <span className="discard-label">Discard</span>
          </button>
          <button type="button" disabled={!canSave} onClick={() => void save()} className="btn primary" title="Save to the keyboard (⌘S)">
            <CheckIcon size={14} />
            Save
          </button>
          <button type="button" onClick={disconnect} className="btn ghost icon" aria-label="Disconnect" title="Disconnect">
            <UnplugIcon size={14} />
          </button>
        </div>
      </header>

      {error && (
        <div role="alert" className="banner shrink-0">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => store.dismissError()} className="btn sm ghost !text-danger">
            Dismiss
          </button>
        </div>
      )}

      {tab === 'Keymap' && (
        <KeymapTab keyboard={keyboard} store={store} busy={busy} layerId={keymapLayer} onLayerChange={setKeymapLayer} suspended={overlay !== null} clipboard={keyClipboard} onCopy={setKeyClipboard} onExport={() => openOverlay('export')} jump={jumpTo('Keymap')} revision={revision} deleting={deletingLayer} onDeletingChange={setDeletingLayer} onOpen={openUse} />
      )}
      {tab === 'Encoders' && <EncodersTab keyboard={keyboard} store={store} busy={busy} selection={encoderTurn} onSelect={setEncoderTurn} />}
      {tab === 'Trackball' && <TrackballTab keyboard={keyboard} store={store} busy={busy} revision={revision} jump={jumpTo('Trackball')} fastBeforeOff={fastBeforeOff} onFastBeforeOff={setFastBeforeOff} />}
      {tab === 'Gestures' && <GesturesTab keyboard={keyboard} store={store} busy={busy} revision={revision} jump={jumpTo('Gestures')} />}
      {tab === 'Combos' && <CombosTab keyboard={keyboard} store={store} busy={busy} revision={revision} jump={jumpTo('Combos')} />}
      {tab === 'Macros' && <MacrosTab keyboard={keyboard} store={store} busy={busy} revision={revision} jump={jumpTo('Macros')} />}

      </div>
      </FieldEpoch>

      {overlay === 'commands' && <CommandPalette commands={commands} onClose={() => setOverlay(null)} />}
      {overlay === 'shortcuts' && <ShortcutsDialog onClose={() => setOverlay(null)} />}
      {overlay === 'export' && <ExportDialog keyboard={keyboard} onClose={() => setOverlay(null)} />}
      {overlay === 'debug' && <DebugTextDialog keyboard={keyboard} store={store} revision={revision} onClose={() => setOverlay(null)} />}
      {overlay === 'settings-export' && <SettingsExportDialog keyboard={keyboard} store={store} revision={revision} onClose={() => setOverlay(null)} />}
      {overlay === 'settings-import' && <SettingsImportDialog keyboard={keyboard} store={store} busy={busy} onClose={() => setOverlay(null)} />}
      {overlay === 'leaving' && (
        <div className="scrim !fixed z-50" onMouseDown={(event) => event.target === event.currentTarget && setOverlay(null)}>
          <div className="dialog !w-[520px]" role="alertdialog" aria-modal="true" aria-label="Unsaved changes">
            <h2>Unsaved changes are on the keyboard</h2>
            <p className="help">They work now and are lost when the keyboard restarts.</p>
            <div className="hstack flex-wrap">
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void saveAndDisconnect()}
              >
                Save and disconnect
              </button>
              <button type="button" className="btn" onClick={() => void store.disconnect()}>
                Disconnect anyway
              </button>
              {/* The one choice that is always available and changes nothing takes the focus. */}
              <button type="button" autoFocus className="btn ghost" onClick={() => setOverlay(null)}>
                Stay
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
