import { useEffect, useMemo, useRef, useState } from 'react'
import {
  baseKeycode,
  KEY_CATEGORIES,
  KEYCODES,
  type KeyCategory,
  MODIFIERS,
  splitModifiers,
  withModifiers,
} from '../keys/keycodes'

/** A change to one number, made from what each value edited together holds. */
export type NumberEdit = (current: number) => number

interface Props {
  /** The keys edited together, at least one. */
  values: number[]
  disabled?: boolean
  onChange: (edit: NumberEdit) => void
}

const matches = (query: string) => {
  const needle = query.trim().toLowerCase()
  return (names: string[], label: string) =>
    label.toLowerCase().includes(needle) || names.some((name) => name.toLowerCase().includes(needle))
}

function parts(value: number) {
  const base = baseKeycode(value)
  const baseValue = base?.value ?? splitModifiers(value).usage
  const baseMods = splitModifiers(baseValue).mods
  return { base, baseValue, baseMods, extraMods: splitModifiers(value).mods & ~baseMods }
}

const has = (mods: number, bit: number) => (mods & bit) !== 0

/**
 * A key such as "!" already carries Shift. Its own modifiers stay with it;
 * the toggles add to them. Keys edited together each keep their own modifiers
 * when a key is picked, and their own key when a modifier is toggled.
 */
export function KeycodePicker({ values, disabled, onChange }: Props) {
  const keys = values.map(parts)
  const { base } = keys[0]
  // Null while the keys differ: none of them is shown as chosen.
  const baseValue = keys.every((each) => each.baseValue === keys[0].baseValue) ? keys[0].baseValue : null

  const [category, setCategory] = useState<KeyCategory>(base?.category ?? 'Letters')
  // The key can change from outside: a key press, a discard. The category on show follows it.
  const [shownBase, setShownBase] = useState(baseValue)
  if (shownBase !== baseValue) {
    setShownBase(baseValue)
    if (baseValue !== null && base) setCategory(base.category)
  }
  const [query, setQuery] = useState('')
  const choices = useRef<HTMLDivElement>(null)
  const visible = useMemo(() => {
    if (query.trim() === '') return KEYCODES.filter((keycode) => keycode.category === category)
    const match = matches(query)
    return KEYCODES.filter((keycode) => match(keycode.names, keycode.label))
  }, [category, query])

  // In a long category the chosen key may sit below the fold of its own list. Only that list is
  // scrolled: bringing the key into view the usual way would move the whole inspector.
  useEffect(() => {
    const list = choices.current
    const chosen = list?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!list || !chosen) return
    const top = chosen.offsetTop - list.offsetTop
    if (top < list.scrollTop || top + chosen.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = Math.max(0, top - list.clientHeight / 2)
  }, [category, baseValue])

  const emit = (key: number, extraMods: number) => withModifiers(key, splitModifiers(key).mods | extraMods)
  const pick = (key: number) => onChange((current) => emit(key, parts(current).extraMods))

  return (
    <div className="stack">
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search keys"
        aria-label="Search keys"
        data-key-search
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          // Leaving the search hands the focus to the keys below it, not to nowhere.
          const leave = () => {
            setQuery('')
            requestAnimationFrame(() => (choices.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? choices.current?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true }))
          }
          if (event.key === 'Escape') leave()
          else if (event.key === 'Enter' && !disabled && query.trim() !== '' && visible[0]) {
            event.preventDefault()
            pick(visible[0].value)
            leave()
          }
        }}
        className="control"
      />

      {query.trim() === '' && (
        <div
          className="chips"
          role="tablist"
          aria-label="Key categories"
          onKeyDown={(event) => {
            const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
            if (step === undefined) return
            event.preventDefault()
            const next = KEY_CATEGORIES[(KEY_CATEGORIES.indexOf(category) + step + KEY_CATEGORIES.length) % KEY_CATEGORIES.length]
            setCategory(next)
            const tabs = event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')
            tabs[KEY_CATEGORIES.indexOf(next)]?.focus()
          }}
        >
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

      <div className="flex max-h-64 flex-wrap content-start gap-1.5 overflow-y-auto p-0.5" role="group" aria-label="Key choices" ref={choices}>
        {visible.map((keycode) => (
          <button
            key={keycode.value}
            type="button"
            title={keycode.names.join(', ')}
            aria-pressed={keycode.value === baseValue}
            disabled={disabled}
            onClick={() => pick(keycode.value)}
            className={`pick min-w-[46px] px-2 ${keycode.value === baseValue ? 'on' : ''}`}
          >
            {keycode.label}
            {keycode.family && <small className="font-medium opacity-70"> {keycode.family}</small>}
          </button>
        ))}
        {visible.length === 0 && <p className="help">No key matches “{query}”.</p>}
      </div>
      <span role="status" className={query.trim() === '' || visible.length === 0 ? 'sr-only' : 'help'}>
        {query.trim() !== '' && visible[0] ? `Enter takes ${visible[0].label}, the first of ${visible.length}.` : ''}
      </span>

      <div className="stack gap-2">
        <span className="label">With modifiers</span>
        <div className="chips" role="group" aria-label="Modifiers">
          {MODIFIERS.map((modifier) => {
            const implied = keys.every((each) => has(each.baseMods, modifier.bit))
            const active = keys.every((each) => has(each.baseMods | each.extraMods, modifier.bit))
            // Some of the keys carry it: a press gives it to the rest.
            const partly = !active && keys.some((each) => has(each.baseMods | each.extraMods, modifier.bit))
            return (
              <button
                key={modifier.bit}
                type="button"
                title={partly ? `${modifier.name} (some of them)` : modifier.name}
                aria-label={modifier.name}
                aria-pressed={partly ? 'mixed' : active}
                disabled={disabled || implied}
                onClick={() =>
                  onChange((current) => {
                    const { baseValue: key, extraMods } = parts(current)
                    return emit(key, active ? extraMods & ~modifier.bit : extraMods | modifier.bit)
                  })
                }
                className={`chip ${active ? 'on' : partly ? 'part' : ''}`}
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
