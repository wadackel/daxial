import { useMemo, useState } from 'react'
import {
  findKeycode,
  KEY_CATEGORIES,
  KEYCODES,
  type KeyCategory,
  MODIFIERS,
  splitModifiers,
  withModifiers,
} from '../keys/keycodes'

interface Props {
  value: number
  disabled?: boolean
  onChange(value: number): void
}

const matches = (query: string) => {
  const needle = query.trim().toLowerCase()
  return (names: string[], label: string) =>
    label.toLowerCase().includes(needle) || names.some((name) => name.toLowerCase().includes(needle))
}

/**
 * A key such as "!" already carries Shift. Its own modifiers stay with it;
 * the toggles add to them.
 */
export function KeycodePicker({ value, disabled, onChange }: Props) {
  const exact = findKeycode(value)
  const base = exact ?? findKeycode(splitModifiers(value).usage)
  const baseValue = base?.value ?? splitModifiers(value).usage
  const extraMods = splitModifiers(value).mods & ~splitModifiers(baseValue).mods

  const [category, setCategory] = useState<KeyCategory>(base?.category ?? 'Letters')
  const [query, setQuery] = useState('')
  const visible = useMemo(() => {
    if (query.trim() === '') return KEYCODES.filter((keycode) => keycode.category === category)
    const match = matches(query)
    return KEYCODES.filter((keycode) => match(keycode.names, keycode.label))
  }, [category, query])

  const emit = (nextBase: number, mods: number) =>
    onChange(withModifiers(nextBase, splitModifiers(nextBase).mods | mods))

  return (
    <div className="stack">
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search keys"
        aria-label="Search keys"
        data-key-search
        className="control"
      />

      {query.trim() === '' && (
        <div className="chips" role="tablist" aria-label="Key categories">
          {KEY_CATEGORIES.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={name === category}
              onClick={() => setCategory(name)}
              className={`chip ${name === category ? 'on' : ''}`}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      <div className="grid max-h-64 grid-cols-6 content-start gap-1.5 overflow-y-auto p-0.5" role="group" aria-label="Key choices">
        {visible.map((keycode) => (
          <button
            key={keycode.value}
            type="button"
            title={keycode.names.join(', ')}
            aria-pressed={keycode.value === baseValue}
            disabled={disabled}
            onClick={() => emit(keycode.value, extraMods)}
            className={`pick truncate px-1 ${keycode.value === baseValue ? 'on' : ''}`}
          >
            {keycode.label}
          </button>
        ))}
        {visible.length === 0 && <p className="help col-span-6">No key matches “{query}”.</p>}
      </div>

      <div className="stack gap-2">
        <span className="caps">With modifiers</span>
        <div className="chips" role="group" aria-label="Modifiers">
          {MODIFIERS.map((modifier) => {
            const implied = (splitModifiers(baseValue).mods & modifier.bit) !== 0
            const active = implied || (extraMods & modifier.bit) !== 0
            return (
              <button
                key={modifier.bit}
                type="button"
                title={modifier.name}
                aria-label={modifier.name}
                aria-pressed={active}
                disabled={disabled || implied}
                onClick={() => emit(baseValue, extraMods ^ modifier.bit)}
                className={`chip ${active ? 'on' : ''}`}
              >
                {modifier.short}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
