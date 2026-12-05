import { useEffect, useMemo, useState } from 'react'
import { Kbd } from './kit'

export interface Command {
  id: string
  group: string
  label: string
  detail?: string
  /** More words to find it by, which are not shown. */
  keywords?: string
  /** Listed only once something is typed: there are too many of its kind to browse. */
  searchOnly?: boolean
  shortcut?: string
  run: () => void
}

interface Props {
  commands: Command[]
  onClose: () => void
}

/** Everything reachable by name: type a few letters, Enter to go. */
export function CommandPalette({ commands, onClose }: Props) {
  const [query, setQuery] = useState('')
  // By id, not by place: the list can grow under the cursor while it is open, and Enter must run what was shown as chosen.
  const [cursor, setCursor] = useState<string | null>(null)
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return commands.filter((command) => {
      if (command.searchOnly && words.length === 0) return false
      const text = `${command.group} ${command.label} ${command.detail ?? ''} ${command.keywords ?? ''}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
  }, [commands, query])
  const found = matches.findIndex((command) => command.id === cursor)
  const active = Math.max(0, found)
  // The first match is the choice until another is made, and stays it when commands arrive above it.
  if (found === -1 && matches[0]) setCursor(matches[0].id)
  const activeId = matches[active]?.id
  useEffect(() => {
    if (activeId !== undefined) document.getElementById(`command-${activeId}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId])
  const run = (command: Command | undefined) => {
    if (!command) return
    onClose()
    command.run()
  }

  return (
    <div className="scrim !fixed z-50" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Commands">
        <input
          type="search"
          autoFocus
          value={query}
          placeholder="Screen, layer, key or command"
          aria-label="Search commands"
          aria-activedescendant={matches[active] ? `command-${matches[active].id}` : undefined}
          onChange={(event) => {
            setQuery(event.target.value)
            setCursor(null)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            // The search box is the one place to be: Up and Down choose, and the rows are not Tab stops.
            // Left to the browser, Tab would reach the scrolling list itself, where no key does anything.
            if (event.key === 'Tab') event.preventDefault()
            else if (event.key === 'Enter') {
              // A command can open a dialog that focuses a button before this key press is over;
              // left to the browser, the rest of the press would click that button.
              event.preventDefault()
              run(matches[active])
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setCursor(matches[(active + step + matches.length) % Math.max(1, matches.length)]?.id ?? null)
            }
          }}
          className="outline-none"
        />
        <div className="sep" />
        {/* A press on a row or a heading leaves the focus in the search box. */}
        <div className="list max-h-[50vh] overflow-y-auto" role="listbox" aria-label="Matching commands" onMouseDown={(event) => event.preventDefault()}>
          {matches.length === 0 && <p className="help px-3 py-2">Nothing matches “{query}”.</p>}
          {matches.map((command, index) => {
            const heading = matches[index - 1]?.group !== command.group ? command.group : null
            return (
              <div key={command.id} className="contents">
                {heading && <div className="caps">{heading}</div>}
                <button
                  type="button"
                  id={`command-${command.id}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === active}
                  onMouseMove={() => setCursor(command.id)}
                  onClick={() => run(command)}
                  className={`opt ${index === active ? 'on' : ''}`}
                >
                  <span className="truncate">{command.label}</span>
                  {command.detail && <small className="truncate">{command.detail}</small>}
                  {command.shortcut && (
                    <span className="right">
                      <Kbd>{command.shortcut}</Kbd>
                    </span>
                  )}
                </button>
              </div>
            )
          })}
        </div>
        <div className="sep" />
        <div className="hints !justify-start px-5 py-3">
          <span>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>Choose
          </span>
          <span>
            <Kbd>Enter</Kbd>Go
          </span>
          <span>
            <Kbd>Esc</Kbd>Close
          </span>
        </div>
      </div>
    </div>
  )
}
