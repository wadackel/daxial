import { useEffect, useMemo, useState } from 'react'
import { Kbd } from './kit'

export interface Command {
  id: string
  group: string
  label: string
  detail?: string
  shortcut?: string
  run(): void
}

interface Props {
  commands: Command[]
  onClose(): void
}

/** Everything reachable by name: type a few letters, Enter to go. */
export function CommandPalette({ commands, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return commands.filter((command) => {
      const text = `${command.group} ${command.label} ${command.detail ?? ''}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
  }, [commands, query])
  const active = Math.min(cursor, Math.max(0, matches.length - 1))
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
          placeholder="Go to a screen or a layer, or do something"
          aria-label="Search commands"
          aria-activedescendant={matches[active] ? `command-${matches[active].id}` : undefined}
          onChange={(event) => {
            setQuery(event.target.value)
            setCursor(0)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') run(matches[active])
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setCursor((active + step + matches.length) % Math.max(1, matches.length))
            }
          }}
          className="outline-none"
        />
        <div className="sep" />
        <div className="list max-h-[50vh] overflow-y-auto" role="listbox" aria-label="Matching commands">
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
                  onMouseMove={() => setCursor(index)}
                  onClick={() => run(command)}
                  className={`opt ${index === active ? 'on' : ''}`}
                >
                  {command.label}
                  {command.detail && <small>{command.detail}</small>}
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
