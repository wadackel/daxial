import { useEffect, useRef } from 'react'
import { Kbd } from './kit'

const GROUPS: { title: string; lines: [string, string[]][] }[] = [
  {
    title: 'Everywhere',
    lines: [
      ['Commands', ['⌘K']],
      ['Save', ['⌘S']],
      ['Discard changes', ['⌘⇧Z']],
      ['Next screen, previous screen', ['⌘]', '⌘[']],
      ['This list', ['?']],
      ['Close, cancel', ['Esc']],
    ],
  },
  {
    title: 'Keymap',
    lines: [
      ['Move across keys', ['←', '↑', '↓', '→']],
      ['Add the next key to the selection', ['⇧←', '⇧↑', '⇧↓', '⇧→']],
      ['Stop waiting for a key after a click, so the shortcuts below work', ['Esc']],
      ['Wait for a key again', ['Enter']],
      ['Clear the selection', ['Esc']],
      ['Search for a key by name', ['/']],
      ['Make the keys fall through', ['⌫']],
      ['Make the keys do nothing', ['X']],
      ['Select the whole layer', ['⌘A']],
      ['Copy, paste the selected keys', ['⌘C', '⌘V']],
      ['Go to a layer', ['0', '–', '9']],
      ['Rename the layer', ['F2']],
    ],
  },
  {
    title: 'Lists and tables',
    lines: [
      ['Previous, next item in a list', ['↑', '↓']],
      ['Move across the turns of an encoder', ['←', '↑', '↓', '→']],
      ['Leave a search or a text field as it was', ['Esc']],
    ],
  },
  {
    title: 'Numbers',
    lines: [
      ['One step up or down', ['↑', '↓']],
      ['Ten steps', ['⇧↑', '⇧↓']],
      ['Apply', ['Enter']],
    ],
  },
]

const WORDS: Record<string, string> = {
  '⌘': 'Command', '⇧': 'Shift', '⌥': 'Option', '⌫': 'Backspace', '←': 'Left arrow', '→': 'Right arrow', '↑': 'Up arrow', '↓': 'Down arrow',
  '?': 'Question mark', '/': 'Slash', ']': 'Right bracket', '[': 'Left bracket', Esc: 'Escape',
}
// A word such as Enter or F2 is read as it stands; a run of glyphs is read one by one.
// oxlint-disable-next-line typescript/no-misused-spread -- every glyph in WORDS is a single code point
const spoken = (keys: string) => WORDS[keys] ?? (/^[A-Za-z0-9]+$/.test(keys) ? keys : [...keys].map((glyph) => WORDS[glyph] ?? glyph).join(' '))

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => close.current?.focus(), [])
  return (
    <div
      className="scrim !fixed z-50 !pt-[70px]"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="dialog max-h-[calc(100vh-110px)] overflow-y-auto" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <div className="hstack">
          <h2>Keyboard shortcuts</h2>
          <button ref={close} type="button" className="btn sm ghost ml-auto" onClick={onClose}>
            Close <Kbd>Esc</Kbd>
          </button>
        </div>
        <div className="keys-list">
          {GROUPS.map((group) => (
            <div key={group.title} className="stack gap-1">
              <h3 className="caps">{group.title}</h3>
              {group.lines.map(([label, keys]) => (
                <div key={label} className="line">
                  {label}
                  <span className="right">
                    {keys.map((key) =>
                      key === '–' ? (
                        <span key={key}>
                          <span aria-hidden="true">–</span>
                          <span className="sr-only">to</span>
                        </span>
                      ) : (
                        <Kbd key={key} spoken={spoken(key)}>
                          {key}
                        </Kbd>
                      ),
                    )}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <p className="help">
          Letters and digits act as shortcuts only while no text box has focus, and never while the app is waiting for a key to assign.
          On Windows and Linux, use Ctrl where ⌘ is shown.
        </p>
      </div>
    </div>
  )
}
