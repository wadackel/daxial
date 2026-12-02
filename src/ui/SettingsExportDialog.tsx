import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import { readHeldSettings, settingsFileOf, settingsFileText } from '../app/settings-file'
import { download as save, fileNameFor } from './download'
import { Kbd } from './kit'
import { useDeviceData } from './use-device-data'

/** Everything daxial can change on the keyboard, as a file to load onto another of the same model. */
export function SettingsExportDialog({ keyboard, store, revision, onClose }: { keyboard: ConnectedKeyboard; store: KeyboardStore; revision: number; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState('')
  const pendingFeatures = useSyncExternalStore(store.subscribe, () => store.getState().pendingFeatures)
  const { data: held } = useDeviceData(store, revision, readHeldSettings)
  // The Enter that chose the command is still down: on a button, the rest of that key press would press it.
  useEffect(() => dialog.current?.focus(), [])

  const made = held && settingsFileOf(held, { name: keyboard.identity.name, behaviors: keyboard.behaviors })
  const text = made && 'file' in made ? settingsFileText(made.file) : null
  // The combos say nothing of what is saved: what this visit edited stands in for them.
  const unsaved = held && (held.unsaved || keyboard.unsaved || pendingFeatures)

  const downloadFile = () => {
    if (!text || !held) return
    save(new Blob([text], { type: 'application/json' }), fileNameFor(keyboard.identity.name, `settings-${held.at.toISOString().replace(/[:.]/g, '-')}.json`))
    setNote('Downloaded.')
  }

  return (
    <div className="scrim !fixed z-50 !pt-[70px]" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialog} tabIndex={-1} className="dialog max-h-[calc(100vh-110px)] outline-none" role="dialog" aria-modal="true" aria-label="Export settings">
        <div className="hstack">
          <h2>Export settings</h2>
          <button type="button" className="btn sm ghost ml-auto" onClick={onClose}>
            Close <Kbd>Esc</Kbd>
          </button>
        </div>
        <p className="help">
          Everything daxial can change on this keyboard: the layers and their keys, the encoders, the trackball, the gestures, the combos and the macros. Import settings loads the file onto a {keyboard.identity.name}, this one or
          another. The serial number is left out.
        </p>
        {unsaved && <p className="note">The keyboard has unsaved changes. The file holds what it runs now, those included.</p>}
        {made && 'problems' in made ? (
          <div role="alert" className="min-h-0 overflow-y-auto">
            <p className="help">The file cannot be made:</p>
            <ul className="help list-disc pl-5">
              {made.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        ) : (
          <pre
            tabIndex={0}
            aria-label="Settings file"
            className="min-h-0 overflow-y-auto rounded-[6px] p-3 font-mono text-[12px] leading-[1.5] break-all whitespace-pre-wrap shadow-[inset_0_0_0_1px_#e3e5ee]"
          >
            {text ?? 'Reading the keyboard…'}
          </pre>
        )}
        <div className="hstack">
          <span role="status" className="help">
            {note}
          </span>
          <button type="button" className="btn primary ml-auto" disabled={!text} onClick={downloadFile}>
            Download .json
          </button>
        </div>
      </div>
    </div>
  )
}
