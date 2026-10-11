import { useEffect, useEffectEvent, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import { DAX_GESTURE_IDENTIFIER } from '../subsystems/dax-gesture'
import { RIP_IDENTIFIER } from '../subsystems/rip'
import { RUNTIME_COMBO_IDENTIFIER } from '../subsystems/runtime-combo'
import { RUNTIME_MACRO_IDENTIFIER } from '../subsystems/runtime-macro'
import { CombosTab } from './CombosTab'
import { type Command, CommandPalette } from './CommandPalette'
import { layerLabels } from './context'
import { EncodersTab } from './EncodersTab'
import { GesturesTab } from './GesturesTab'
import { KeymapTab } from './KeymapTab'
import { Kbd } from './kit'
import { MacrosTab } from './MacrosTab'
import { ShortcutsDialog } from './ShortcutsDialog'
import { TrackballTab } from './TrackballTab'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  error: string | null
  pendingFeatures: boolean
  revision: number
}

/** A screen per feature; one that needs a custom subsystem is offered only when the firmware has it. */
const SCREENS = [
  { name: 'Keymap', subsystem: null },
  { name: 'Encoders', subsystem: null },
  { name: 'Trackball', subsystem: RIP_IDENTIFIER },
  { name: 'Gestures', subsystem: DAX_GESTURE_IDENTIFIER },
  { name: 'Combos', subsystem: RUNTIME_COMBO_IDENTIFIER },
  { name: 'Macros', subsystem: RUNTIME_MACRO_IDENTIFIER },
] as const
type Tab = (typeof SCREENS)[number]['name']
type Overlay = 'commands' | 'shortcuts' | 'leaving' | null

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement

export function Workspace({ keyboard, store, busy, error, pendingFeatures, revision }: Props) {
  const [tab, setTab] = useState<Tab>('Keymap')
  const [overlay, setOverlay] = useState<Overlay>(null)
  const layers = layerLabels(keyboard)
  const [keymapLayer, setKeymapLayer] = useState(layers[0]?.id ?? 0)
  const tabs = SCREENS.filter((screen) => screen.subsystem === null || keyboard.subsystems.includes(screen.subsystem)).map(
    (screen) => screen.name,
  )
  const unsaved = keyboard.unsaved || pendingFeatures
  const canSave = unsaved && !busy

  const disconnect = () => (unsaved ? setOverlay('leaving') : void store.disconnect())
  const step = (by: number) => setTab(tabs[(tabs.indexOf(tab) + by + tabs.length) % tabs.length])

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const command = event.metaKey || event.ctrlKey
    if (command && event.key === 'k') {
      event.preventDefault()
      setOverlay(overlay === 'commands' ? null : 'commands')
    } else if (overlay !== null) {
      return
    } else if (command && event.key === 's') {
      event.preventDefault()
      if (canSave) void store.saveChanges()
    } else if (command && event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (canSave) void store.discardChanges()
    } else if (command && (event.key === ']' || event.key === '[')) {
      event.preventDefault()
      step(event.key === ']' ? 1 : -1)
    } else if (event.key === '?' && !command && !isTyping(event.target)) {
      setOverlay('shortcuts')
    }
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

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
    ...(canSave
      ? [
          { id: 'save', group: 'Do', label: 'Save', detail: 'Keep the changes after a restart', shortcut: '⌘S', run: () => void store.saveChanges() },
          { id: 'discard', group: 'Do', label: 'Discard changes', detail: 'Back to what was last saved', shortcut: '⌘⇧Z', run: () => void store.discardChanges() },
        ]
      : []),
    { id: 'shortcuts', group: 'Do', label: 'Keyboard shortcuts', shortcut: '?', run: () => setOverlay('shortcuts') },
    { id: 'disconnect', group: 'Do', label: 'Disconnect', run: disconnect },
  ]

  return (
    <div className="app">
      <header className="panel top shrink-0">
        <div className="dev">
          <i aria-hidden="true" />
          <h1 className="text-[15px] font-bold" title={`Serial number ${keyboard.identity.serialNumber}`}>
            {keyboard.identity.name}
          </h1>
        </div>
        <div role="tablist" aria-label="Sections" className="tabs">
          {tabs.map((name) => (
            <button key={name} type="button" role="tab" aria-selected={name === tab} onClick={() => setTab(name)} className={`tab ${name === tab ? 'on' : ''}`}>
              {name}
            </button>
          ))}
        </div>
        <div className="actions">
          <button type="button" className="btn sm ghost" onClick={() => setOverlay('commands')} aria-label="Commands">
            Commands <Kbd>⌘K</Kbd>
          </button>
          <span role="status" className={`state ${unsaved ? 'dirty' : ''}`}>
            <i aria-hidden="true" />
            {unsaved ? 'Unsaved changes' : 'All changes saved'}
          </span>
          <button type="button" disabled={!canSave} onClick={() => void store.discardChanges()} className="btn ghost">
            Discard
          </button>
          <button type="button" disabled={!canSave} onClick={() => void store.saveChanges()} className="btn primary" title="Save to the keyboard (⌘S)">
            Save
          </button>
          <button type="button" onClick={disconnect} className="btn ghost">
            Disconnect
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

      {tab === 'Keymap' && <KeymapTab keyboard={keyboard} store={store} busy={busy} layerId={keymapLayer} onLayerChange={setKeymapLayer} />}
      {tab === 'Encoders' && <EncodersTab keyboard={keyboard} store={store} busy={busy} />}
      {tab === 'Trackball' && <TrackballTab keyboard={keyboard} store={store} busy={busy} revision={revision} />}
      {tab === 'Gestures' && <GesturesTab keyboard={keyboard} store={store} busy={busy} revision={revision} />}
      {tab === 'Combos' && <CombosTab keyboard={keyboard} store={store} busy={busy} revision={revision} />}
      {tab === 'Macros' && <MacrosTab keyboard={keyboard} store={store} busy={busy} revision={revision} />}

      {overlay === 'commands' && <CommandPalette commands={commands} onClose={() => setOverlay(null)} />}
      {overlay === 'shortcuts' && <ShortcutsDialog onClose={() => setOverlay(null)} />}
      {overlay === 'leaving' && (
        <div className="scrim !fixed z-50" onMouseDown={(event) => event.target === event.currentTarget && setOverlay(null)}>
          <div className="dialog !w-[520px]" role="alertdialog" aria-modal="true" aria-label="Unsaved changes" onKeyDown={(event) => event.key === 'Escape' && setOverlay(null)}>
            <h2>Unsaved changes are on the keyboard</h2>
            <p className="help">They work now and are lost when the keyboard restarts.</p>
            <div className="hstack flex-wrap">
              <button
                type="button"
                autoFocus
                className="btn primary"
                disabled={busy}
                onClick={() => void store.saveChanges().then(() => store.disconnect())}
              >
                Save and disconnect
              </button>
              <button type="button" className="btn" onClick={() => void store.disconnect()}>
                Disconnect anyway
              </button>
              <button type="button" className="btn ghost" onClick={() => setOverlay(null)}>
                Stay
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
