import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { readForDebug } from '../app/debug-read'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import { debugText } from './debug-text'
import { Kbd } from './kit'
import { useDeviceData } from './use-device-data'

const fileName = (name: string, at: Date) =>
  `${name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'keyboard'}-debug-${at.toISOString().replace(/[:.]/g, '-')}.txt`

/** What the keyboard holds and the app remembers, as text to paste into an issue. */
export function DebugTextDialog({ keyboard, store, revision, onClose }: { keyboard: ConnectedKeyboard; store: KeyboardStore; revision: number; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState('')
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const { data: read } = useDeviceData(store, revision, readForDebug)
  // The Enter that chose the command is still down: on a button, the rest of that key press would press it.
  useEffect(() => dialog.current?.focus(), [])

  const text = read && debugText({ read, keyboard, app: state })

  const copy = async () => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setNote('Copied.')
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    }
  }
  const download = () => {
    if (!text || !read) return
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = fileName(keyboard.identity.name, read.at)
    link.click()
    // The download reads the address after the click returns.
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setNote('Downloaded.')
  }

  return (
    <div className="scrim !fixed z-50 !pt-[70px]" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialog} tabIndex={-1} className="dialog max-h-[calc(100vh-110px)] outline-none" role="dialog" aria-modal="true" aria-label="Debug text">
        <div className="hstack">
          <h2>Debug text</h2>
          <button type="button" className="btn sm ghost ml-auto" onClick={onClose}>
            Close <Kbd>Esc</Kbd>
          </button>
        </div>
        <p className="help">Everything the keyboard holds, read from it now, and what the app remembers, as the firmware spells it. The serial number is left out.</p>
        <pre
          tabIndex={0}
          aria-label="Debug text"
          className="min-h-0 overflow-y-auto rounded-[6px] p-3 font-mono text-[12px] leading-[1.5] break-all whitespace-pre-wrap shadow-[inset_0_0_0_1px_#e3e5ee]"
        >
          {text ?? 'Reading the keyboard…'}
        </pre>
        <div className="hstack">
          <span role="status" className="help">
            {note}
          </span>
          <span className="hstack ml-auto">
            <button type="button" className="btn" disabled={!text} onClick={() => void copy()}>
              Copy text
            </button>
            <button type="button" className="btn primary" disabled={!text} onClick={download}>
              Download .txt
            </button>
          </span>
        </div>
      </div>
    </div>
  )
}
