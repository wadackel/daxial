import { useEffect, useRef, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { SettingsFile } from '../app/settings-file'
import { parseSettingsFile } from '../app/settings-import'
import { Kbd } from './kit'

type Stage =
  | { kind: 'choose' }
  | { kind: 'working'; words: string }
  | { kind: 'refused'; fileName: string; problems: string[] }
  | { kind: 'confirm'; fileName: string; file: SettingsFile }
  | { kind: 'done'; fileName: string; keptNames: string[] }

/** Loads a file Export settings made onto this keyboard, making it hold what the file holds. */
export function SettingsImportDialog({ keyboard, store, busy, onClose }: { keyboard: ConnectedKeyboard; store: KeyboardStore; busy: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [stage, setStage] = useState<Stage>({ kind: 'choose' })
  // Closed while the file was being read or checked: the load the person walked away from must not start.
  const closed = useRef(false)
  // The Enter that chose the command is still down: on a button, the rest of that key press would press it.
  useEffect(() => {
    closed.current = false
    dialog.current?.focus()
    return () => {
      closed.current = true
    }
  }, [])

  const load = async (fileName: string, file: SettingsFile) => {
    setStage({ kind: 'working', words: 'Loading the file onto the keyboard…' })
    const result = await store.importSettings(file)
    // A refusal partway is the store's to show, in the banner this dialog covers.
    if (!result) return onClose()
    setStage('problems' in result ? { kind: 'refused', fileName, problems: result.problems } : { kind: 'done', fileName, keptNames: result.keptNames })
  }

  const choose = async (picked: File | undefined) => {
    if (!picked) return
    setStage({ kind: 'working', words: 'Checking the file against the keyboard…' })
    const parsed = parseSettingsFile(await picked.text())
    if (closed.current) return
    if ('problems' in parsed) return setStage({ kind: 'refused', fileName: picked.name, problems: parsed.problems })
    const checked = await store.checkImport(parsed.file)
    if (closed.current) return
    if (!checked) return onClose()
    if (checked.problems.length > 0) return setStage({ kind: 'refused', fileName: picked.name, problems: checked.problems })
    if (checked.unsaved) return setStage({ kind: 'confirm', fileName: picked.name, file: parsed.file })
    await load(picked.name, parsed.file)
  }

  const chooseButton = (label: string) => (
    <button type="button" className="btn primary" disabled={busy} onClick={() => picker.current?.click()}>
      {label}
    </button>
  )

  return (
    <div className="scrim !fixed z-50 !pt-[70px]" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialog} tabIndex={-1} className="dialog max-h-[calc(100vh-110px)] outline-none" role="dialog" aria-modal="true" aria-label="Import settings">
        <div className="hstack">
          <h2>Import settings</h2>
          <button type="button" className="btn sm ghost ml-auto" onClick={onClose}>
            Close <Kbd>Esc</Kbd>
          </button>
        </div>
        <p className="help">
          Loads a file Export settings made on a {keyboard.identity.name}, and makes this keyboard hold what it holds: layers, combos, macros and pointer modes the file does not have are removed. Applies at once. Save keeps it after a
          restart.
        </p>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label="Settings file"
          onChange={(event) => {
            const picked = event.currentTarget.files?.[0]
            // Choosing the same file again must still be heard.
            event.currentTarget.value = ''
            void choose(picked)
          }}
        />
        {stage.kind === 'working' && (
          <p role="status" className="help">
            {stage.words}
          </p>
        )}
        {stage.kind === 'refused' && (
          <div role="alert" className="min-h-0 overflow-y-auto">
            <p className="help">Nothing was written. {stage.fileName} cannot be loaded onto this keyboard:</p>
            <ul className="help list-disc pl-5">
              {stage.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        )}
        {stage.kind === 'confirm' && (
          <p className="note">
            The keyboard has unsaved changes. Loading {stage.fileName} replaces them, and Discard afterwards goes back to the last save, not to how the keyboard is now.
          </p>
        )}
        {stage.kind === 'done' && (
          <div role="status" className="grid gap-2">
            <p className="help">Loaded {stage.fileName}.</p>
            {stage.keptNames.length > 0 && (
              <p className="note">The firmware cannot clear a layer name once set, so {stage.keptNames.join(', ')} {stage.keptNames.length > 1 ? 'keep their names' : 'keeps its name'}, which the file leaves unnamed.</p>
            )}
          </div>
        )}
        <div className="hstack flex-wrap justify-end">
          {stage.kind === 'choose' && chooseButton('Choose a file…')}
          {stage.kind === 'refused' && chooseButton('Choose another file…')}
          {stage.kind === 'confirm' && (
            <>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void load(stage.fileName, stage.file)}>
                Replace and load
              </button>
            </>
          )}
          {stage.kind === 'done' && (
            <button type="button" className="btn primary" onClick={onClose}>
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
