import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConnectedKeyboard } from '../app/keyboard-store'
import { layoutSheet, type Sheet } from '../keymap/sheet'
import { describeContext } from './context'
import { Kbd } from './kit'
import { paintSheet } from './paint-sheet'

const png = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The browser could not make the image.'))), 'image/png'))

const fileName = (name: string) => `${name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'keyboard'}-keymap.png`

/** The whole keymap as one picture to keep beside the keyboard. It shows what the keyboard does now, saved or not. */
export function ExportDialog({ keyboard, onClose }: { keyboard: ConnectedKeyboard; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [note, setNote] = useState('')
  // The fonts are waited for first; until the picture is there, the canvas holds nothing worth taking.
  const [paintedSheet, setPaintedSheet] = useState<Sheet | null>(null)
  // The Enter that chose the command is still down: on a button, the rest of that key press would press it.
  useEffect(() => dialog.current?.focus(), [])

  const sheet = useMemo(
    () =>
      layoutSheet({
        title: keyboard.identity.name,
        keys: keyboard.layouts.layouts[keyboard.layouts.activeLayoutIndex]?.keys ?? [],
        layers: keyboard.keymap.layers,
        encoders: keyboard.encoders,
        context: describeContext(keyboard),
      }),
    [keyboard],
  )
  useEffect(() => {
    let stale = false
    if (canvas.current) void paintSheet(canvas.current, sheet).then(() => !stale && setPaintedSheet(sheet))
    return () => {
      stale = true
    }
  }, [sheet])

  const painted = paintedSheet === sheet

  const download = async () => {
    if (!canvas.current) return
    try {
      const url = URL.createObjectURL(await png(canvas.current))
      const link = document.createElement('a')
      link.href = url
      link.download = fileName(keyboard.identity.name)
      link.click()
      // The download reads the address after the click returns.
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setNote('Downloaded.')
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    }
  }
  const copy = async () => {
    if (!canvas.current) return
    try {
      // Safari wants the item made within the click, with the image still on its way.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png(canvas.current) })])
      setNote('Copied.')
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="scrim !fixed z-50 !pt-[70px]" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialog} tabIndex={-1} className="dialog max-h-[calc(100vh-110px)] outline-none" role="dialog" aria-modal="true" aria-label="Keymap image">
        <div className="hstack">
          <h2>Keymap image</h2>
          <button type="button" className="btn sm ghost ml-auto" onClick={onClose}>
            Close <Kbd>Esc</Kbd>
          </button>
        </div>
        <p className="help">Every layer as the keyboard has it now, unsaved changes included. A layer that changes no key and no encoder turn is left out.</p>
        <div className="min-h-0 overflow-y-auto rounded-[6px] shadow-[inset_0_0_0_1px_#e3e5ee]">
          <canvas ref={canvas} role="img" aria-label={`All layers of ${keyboard.identity.name}`} className="block h-auto w-full" />
        </div>
        <div className="hstack">
          <span role="status" className="help">
            {note}
          </span>
          <span className="hstack ml-auto">
            {typeof ClipboardItem !== 'undefined' && (
              <button type="button" className="btn" disabled={!painted} onClick={() => void copy()}>
                Copy image
              </button>
            )}
            <button type="button" className="btn primary" disabled={!painted} onClick={() => void download()}>
              Download PNG
            </button>
          </span>
        </div>
      </div>
    </div>
  )
}
