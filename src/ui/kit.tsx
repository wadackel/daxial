import {
  createContext,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { FOCUSABLE, focusIn, REVEAL, takesText } from './drawer-focus'
import { FieldEpoch } from './field-epoch'
import { CloseIcon, InspectorPanelIcon, ListPanelIcon, ResetIcon } from './icons'
import type { LayerLabel } from './context'
import { cleanName } from '../rpc/clean-name'

/**
 * A shortcut shown next to the thing it triggers. On a control it is a visual hint and stays out
 * of the control's name. Where the keys are the content (the shortcut list, an instruction), pass
 * `spoken`: the glyphs are then read as words.
 */
export function Kbd({ children, spoken }: { children: ReactNode; spoken?: string }) {
  if (spoken === undefined) {
    return (
      <kbd className="kbd" aria-hidden="true">
        {children}
      </kbd>
    )
  }
  return (
    <kbd className="kbd">
      <span aria-hidden="true">{children}</span>
      <span className="sr-only">{spoken}</span>
    </kbd>
  )
}

export function Switch(props: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="toggle">
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.checked)}
        className="sr-only"
      />
      <span className="switch" aria-hidden="true">
        <i />
      </span>
      {props.label}
    </label>
  )
}

/**
 * Every Reset is this button. Once the reset is over, refused or not, a field left holding a refused
 * value shows the real one again, though the reset may have left that value as it was.
 */
export function ResetButton(props: { className?: string; disabled: boolean; onReset: () => Promise<unknown> }) {
  const { reset } = useContext(FieldEpoch)
  return (
    <button type="button" className={props.className ?? 'btn'} disabled={props.disabled} onClick={() => void props.onReset().finally(reset)}>
      <ResetIcon size={14} />
      Reset
    </button>
  )
}

/**
 * What a removal that is not saved yet leaves behind: one press puts the thing back, without a
 * Discard that drops everything else. A screen holds it with `useUntilSettled`: a Save or a Discard
 * has settled it.
 */
export interface Removed {
  message: string
  undo: () => void
}

/** Stays until it is used, dismissed, or overtaken by the next change. It never takes the focus. */
export function UndoToast(props: { removed: Removed | null; disabled: boolean; onDismiss: () => void }) {
  const shown = props.removed
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center">
      {shown && (
        <div className="toast pointer-events-auto">
          <i aria-hidden="true" />
          {shown.message}
          <button type="button" className="btn sm" disabled={props.disabled} onClick={shown.undo}>
            Undo
          </button>
          <button type="button" className="btn sm" aria-label="Dismiss" onClick={props.onDismiss}>
            ✕
          </button>
        </div>
      )}
    </div>
  )
}

interface NumberFieldProps {
  label: string
  /** Null for several values edited together that differ: the field shows them as mixed. */
  value: number | null
  min?: number
  max?: number
  unit?: string
  /** The firmware's own value, when it reports one; a field off its default says so. */
  defaultValue?: number | null
  hint?: ReactNode
  disabled?: boolean
  /**
   * `value` is borrowed from elsewhere, such as a shared setting, so a number typed here is committed
   * even when it equals `value`. Leaving the field with nothing typed still commits nothing.
   */
  borrowed?: boolean
  /** Digits after the point it takes, 0 for whole numbers. An arrow key steps by the last of them. */
  decimals?: number
  onCommit: (value: number) => void
}

/**
 * While being edited the field shows what was typed; otherwise it shows the real value. A number
 * out of range stays with its reason; one the keyboard normalizes is replaced by the real value.
 * Up or Down steps by one, with Shift by ten; Escape puts the real value back.
 */
export function NumberField({ label, value, min, max, unit, defaultValue, hint, disabled, borrowed, decimals = 0, onCommit }: NumberFieldProps) {
  const id = useId()
  const [typed, setTyped] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  // A value that changes from outside, or a save, discard or reset, replaces whatever was left in the field.
  const { epoch } = useContext(FieldEpoch)
  const [shown, setShown] = useState({ value, epoch })
  if (shown.value !== value || shown.epoch !== epoch) {
    setShown({ value, epoch })
    if (!focused) setTyped(null)
  }
  const parse = (text: string) => {
    // Full-width digits and minus, as an input method types them, read as the plain ones.
    const digits = text.normalize('NFKC').trim()
    if (!(decimals === 0 ? /^-?\d+$/ : new RegExp(`^-?\\d+(\\.\\d{1,${decimals}})?$`)).test(digits)) return null
    const next = Number(digits)
    return (min === undefined || next >= min) && (max === undefined || next <= max) ? next : null
  }
  const commit = (text: string) => {
    const next = parse(text)
    if (next !== null && (next !== value || (borrowed && typed !== null))) onCommit(next)
  }
  const step = (by: number) => {
    const from = parse(typed ?? String(value ?? '')) ?? value ?? 0
    const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, from + by / 10 ** decimals))
    setTyped(String(Number(next.toFixed(decimals))))
  }
  const changed = defaultValue !== undefined && defaultValue !== null && value !== null && defaultValue !== value
  const invalid = typed !== null && parse(typed) === null
  const text = typed ?? (value === null ? '' : String(value))
  const current = typed === null ? value : parse(typed)
  return (
    <div className="field">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div className={`unit ${changed ? 'changed' : ''}`}>
        {/* Text, not type="number": that reports text it cannot read, such as "1e" or "-", as empty,
            and the field would drop it on leaving as an edit given up instead of keeping its reason. */}
        <input
          id={id}
          type="text"
          inputMode={decimals === 0 ? 'numeric' : 'decimal'}
          role="spinbutton"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={current ?? undefined}
          // Read out as typed: without it, text that is no number yet would be read as 0.
          aria-valuetext={text || undefined}
          value={text}
          placeholder={value === null ? 'Mixed' : undefined}
          disabled={disabled}
          aria-invalid={invalid}
          onFocus={() => setFocused(true)}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={(event) => {
            setFocused(false)
            // A number that cannot be sent stays, with its reason, until it is fixed or Escape drops it.
            // An emptied field is an edit given up, and gets its value back.
            if (parse(event.target.value) === null && event.target.value.trim() !== '') return
            setTyped(null)
            commit(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            // Enter applies in place: the focus stays where the user is working. With nothing typed
            // left over, the field shows the real value again, so a later discard or a value the
            // keyboard adjusted is what the user sees, and leaving the field writes nothing.
            if (event.key === 'Enter' && parse(event.currentTarget.value) !== null) {
              event.preventDefault()
              commit(event.currentTarget.value)
              setTyped(null)
            }
            if (event.key === 'Escape') setTyped(null)
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              step((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1))
            }
          }}
        />
        {unit && <span>{unit}</span>}
      </div>
      {invalid ? (
        <span className="err">{numberProblem({ min, max, decimals })}</span>
      ) : (
        (hint || changed) && (
          <span className="help">
            {changed ? `Default ${defaultValue}` : null}
            {changed && hint ? ' · ' : null}
            {hint}
          </span>
        )
      )}
    </div>
  )
}

/** What a number field takes, said when it refuses what was typed. */
function numberProblem({ min, max, decimals }: { min?: number; max?: number; decimals: number }) {
  const kind = decimals === 0 ? 'A whole number' : `A number with up to ${decimals === 1 ? 'one digit' : `${decimals} digits`} after the point`
  return min !== undefined && max !== undefined ? `${kind} between ${min} and ${max}` : kind
}

interface TextFieldProps {
  label: string
  value: string
  placeholder?: string
  disabled: boolean
  /** Shown under the field while the text is acceptable. */
  hint?: string
  /** Why the text cannot be sent, or null when it can. */
  check?: (text: string) => string | null
  autoFocus?: boolean
  /** The field was left without a change to apply, or Escape was pressed. */
  onCancel?: () => void
  onCommit: (text: string) => void
}

/**
 * While being edited the field shows what was typed; otherwise it shows the real value. Enter or
 * leaving the field applies the text, unless `check` objects to it. Escape puts the real value back.
 */
export function TextField({ label, value, placeholder, disabled, hint, check, autoFocus, onCancel, onCommit }: TextFieldProps) {
  const id = useId()
  const [typed, setTyped] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  const { epoch } = useContext(FieldEpoch)
  const [shown, setShown] = useState({ value, epoch })
  if (shown.value !== value || shown.epoch !== epoch) {
    setShown({ value, epoch })
    if (!focused) setTyped(null)
  }
  const text = typed ?? value
  const problem = typed === null ? null : (check?.(typed) ?? null)
  const commit = () => {
    // A text that cannot be sent stays, with its reason, until it is fixed or Escape drops it.
    if (problem !== null) return
    setTyped(null)
    if (typed !== null && typed !== value) onCommit(typed)
    else onCancel?.()
  }
  return (
    <div className="field">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <input
        id={id}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-invalid={problem !== null}
        aria-describedby={`${id}-hint`}
        onChange={(event) => setTyped(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          commit()
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          // Enter applies in place: the focus stays where the user is working.
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape') {
            setTyped(null)
            onCancel?.()
          }
        }}
        className="control"
      />
      <span id={`${id}-hint`} className={problem ? 'err' : 'help'}>
        {problem ?? hint ?? ''}
      </span>
    </div>
  )
}

/**
 * The field for a name: a `TextField` whose `check` and `onCommit` get the name as `cleanName`
 * writes it, never as typed. Names read from the keyboard come in that form too, so a check compares
 * them with ===. A name that cleans to `value` changes nothing and is taken as Escape would be.
 */
export function NameField({ check, onCommit, ...props }: TextFieldProps) {
  return (
    <TextField
      {...props}
      check={check && ((typed) => check(cleanName(typed)))}
      onCommit={(typed) => {
        const name = cleanName(typed)
        if (name === props.value) props.onCancel?.()
        else onCommit(name)
      }}
    />
  )
}

/**
 * A name typed for something to be made or copied, with its button. `check` and `onSubmit` get the
 * name as `cleanName` writes it, as in `NameField`, and a name `check` refuses keeps the button off
 * and says why, which Save sees too.
 * After a submit that went through, the field shows `initial` again.
 */
export function NameForm(props: {
  label: string
  initial?: string
  submit: string
  /** Shown under the field while the name is acceptable. */
  hint: string
  /** Why the name cannot be sent, or null when it can. */
  check: (name: string) => string | null
  busy: boolean
  autoFocus?: boolean
  /** Escape was pressed; the field shows `initial` again. */
  onCancel: () => void
  onSubmit: (name: string) => Promise<boolean>
}) {
  const id = useId()
  const initial = props.initial ?? ''
  const [name, setName] = useState(initial)
  const cleaned = cleanName(name)
  const problem = name === '' ? null : props.check(cleaned)
  const empty = cleaned === ''
  return (
    <form
      className="field px-3 pt-2 pb-1"
      onSubmit={(event) => {
        event.preventDefault()
        if (empty || problem) return
        void props.onSubmit(cleaned).then((done) => done && setName(initial))
      }}
    >
      <label htmlFor={id} className="label">
        {props.label}
      </label>
      <div className="hstack">
        <input
          id={id}
          value={name}
          placeholder="Name"
          autoFocus={props.autoFocus ?? true}
          onFocus={(event) => event.currentTarget.select()}
          disabled={props.busy}
          aria-invalid={problem !== null}
          aria-describedby={`${id}-hint`}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.key !== 'Escape') return
            setName(initial)
            props.onCancel()
          }}
          className="control min-w-0"
        />
        <button type="submit" disabled={props.busy || empty || problem !== null} className="btn primary !h-[38px] !px-3">
          {props.submit}
        </button>
      </div>
      <span id={`${id}-hint`} className={problem ? 'err' : 'help'}>
        {problem ?? props.hint}
      </span>
    </form>
  )
}

export function SelectField<T extends string | number>(props: {
  label: string
  value: T
  options: { value: T; label: string }[]
  hint?: string
  disabled?: boolean
  onChange: (value: T) => void
}) {
  const id = useId()
  const numeric = typeof props.value === 'number'
  return (
    <div className="field">
      <label htmlFor={id} className="label">
        {props.label}
      </label>
      <select
        id={id}
        value={props.value}
        disabled={props.disabled}
        aria-describedby={props.hint ? `${id}-hint` : undefined}
        onChange={(event) => props.onChange((numeric ? Number(event.target.value) : event.target.value) as T)}
        className="control"
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {props.hint && (
        <span id={`${id}-hint`} className="help">
          {props.hint}
        </span>
      )}
    </div>
  )
}

export function Segmented<T extends string>(props: {
  label: string
  value: T
  options: { value: T; label: string }[]
  disabled?: boolean
  onChange: (value: T) => void
}) {
  const chosen = props.options.findIndex((option) => option.value === props.value)
  return (
    <div className="field">
      <span className="label">{props.label}</span>
      {/* A radio group: one Tab stop, the choice, and the arrows move the choice with the focus. */}
      <div
        className="seg"
        role="radiogroup"
        aria-label={props.label}
        onKeyDown={(event) => {
          const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
          const radios = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')]
          const from = radios.indexOf(event.target as HTMLButtonElement)
          if (by === undefined || from === -1) return
          event.preventDefault()
          const to = (from + by + radios.length) % radios.length
          radios[to].focus()
          props.onChange(props.options[to].value)
        }}
      >
        {props.options.map((option, index) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={index === chosen}
            tabIndex={index === Math.max(0, chosen) ? 0 : -1}
            disabled={props.disabled}
            onClick={() => props.onChange(option.value)}
            className={index === chosen ? 'on' : ''}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * Layers chosen as a bitmask, shown in keymap order. Bit n is the layer with id n, as the pointer
 * modes, the combos and the gesture sets store them, so a choice follows its layer when layers move.
 */
export function LayerPicker(props: {
  label: string
  hint?: string
  mask: number
  layers: LayerLabel[]
  disabled?: boolean
  onChange: (mask: number) => void
}) {
  return (
    <fieldset className="field">
      <legend className="label pb-[7px]">{props.label}</legend>
      <div className="chips">
        {props.layers.map((layer) => {
          const bit = 2 ** layer.id
          const on = Math.floor(props.mask / bit) % 2 === 1
          return (
            <button
              key={layer.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              disabled={props.disabled}
              onClick={() => props.onChange(props.mask + (on ? -bit : bit))}
              className={`chip ${on ? 'on' : ''}`}
            >
              {layer.label}
            </button>
          )
        })}
      </div>
      {props.hint && <span className="help">{props.hint}</span>}
    </fieldset>
  )
}

/** A titled block of fields inside a screen or the inspector. */
export function Section(props: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`stack ${props.className ?? ''}`} aria-label={props.title}>
      <div className="hstack">
        <h3 className="caps">{props.title}</h3>
        {props.action && <div className="ml-auto">{props.action}</div>}
      </div>
      {props.children}
    </section>
  )
}

interface Panels {
  rail: boolean
  inspector: boolean
  setRail: (open: boolean) => void
  setInspector: (open: boolean) => void
  /** The panels the screen shows now: `Main` offers a panel's button only while the panel is there. */
  present: Record<Side, boolean>
  /** `Rail` and `Inspector` say they are there, for as long as they are. */
  register: (side: Side) => () => void
}

const PanelsContext = createContext<Panels | null>(null)

type Side = 'rail' | 'inspector'

/** The panel shown laid over the main area, if any. Only the stylesheet knows the widths, so this asks it. */
function drawerIn(body: HTMLElement): { side: Side; panel: HTMLElement } | null {
  for (const [side, selector] of [['rail', ':scope > .rail'], ['inspector', ':scope > .insp']] as const) {
    const panel = body.querySelector<HTMLElement>(selector)
    if (!panel) continue
    const style = getComputedStyle(panel)
    if (style.display !== 'none' && style.position === 'absolute') return { side, panel }
  }
  return null
}

/** Makes `root`'s children inert, except `keep` and the elements that hold it, whose own children are handled the same way. */
function inertAround(root: Element, keep: Element | null): Element[] {
  if (keep === root) return []
  if (!keep || !root.contains(keep)) {
    root.setAttribute('inert', '')
    return [root]
  }
  return [...root.children].flatMap((child) => inertAround(child, keep))
}

/**
 * A panel laid over the main area is a drawer: the main area under it is inert, and Escape or a click
 * there only closes it. Opening moves the focus into it; closing gives the focus back to what had it.
 * The rail's button sits above the open rail as its way to close, so it stays live. An element asked to
 * be shown (`reveal`) gets its drawer opened, or the one over it closed (`show` with null), first.
 */
function useDrawer({ close, show }: { close: (side: Side) => void; show: (side: Side | null) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const state = useRef({ side: null as Side | null, panel: null as HTMLElement | null, opener: null as HTMLElement | null, inert: [] as Element[], pressed: false, pressedOn: null as Side | null })
  const settle = useEffectEvent((keepFocus: boolean) => {
    const body = root.current
    const current = state.current
    // A drag across the keys opens the inspector with its first key; made inert under the pointer, the
    // keys would end the drag there. The drawer waits for the button to come up.
    if (!body || current.pressed) return
    const focused = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    const drawer = drawerIn(body)
    for (const each of current.inert) each.removeAttribute('inert')
    const toggle = drawer?.side === 'rail' ? body.querySelector('.rail-toggle') : null
    current.inert = drawer ? [...body.querySelectorAll(':scope > .main')].flatMap((main) => inertAround(main, toggle)) : []
    if (drawer) body.setAttribute('data-drawer', drawer.side)
    else body.removeAttribute('data-drawer')
    const was = current.side
    const closed = current.panel
    current.side = drawer?.side ?? null
    current.panel = drawer?.panel ?? null
    if (current.side === was) return
    // The focus follows only where the user works in the screen: a tab just chosen in the top bar, or a
    // window being resized, opens nothing on purpose, and the focus stays where it is.
    const follow = !keepFocus && (focused === null || body.contains(focused))
    if (drawer) {
      // The rail gives way to the inspector when a row is picked: what opened the rail stays the way back.
      if (was === null) current.opener = follow && focused && !drawer.panel.contains(focused) ? focused : null
      if (follow) focusIn(drawer.panel)?.focus()
      return
    }
    const opener = current.opener
    current.opener = null
    const back = opener?.isConnected && !opener.closest('[inert]') ? opener : body.querySelector<HTMLElement>(was === 'rail' ? '.rail-toggle' : '.insp-toggle')
    // Only a focus the closing left behind comes back; one already somewhere live stays there.
    if (follow && (focused === null || closed?.contains(focused))) back?.focus()
  })
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    const side = state.current.side
    if (side === null || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || takesText(event.target)) return
    // A dialog over the app leaves the screen inert, wherever the focus is: Escape is the dialog's.
    if (root.current?.closest('[inert]') || (event.target instanceof Element && event.target.closest('[aria-modal="true"]'))) return
    event.preventDefault()
    close(side)
  })
  // The element takes the focus where it is. Where it cannot, its panel opens or the drawer over it
  // closes, and it takes the focus once that is drawn. Only then: in a wide window a panel's state
  // would change nothing on show, only how the screen looks once the window narrows.
  const revealing = useRef(0)
  const onReveal = useEffectEvent((event: Event) => {
    const body = root.current
    const element = event.target
    if (!body || !(element instanceof HTMLElement)) return
    event.preventDefault()
    event.stopPropagation()
    cancelAnimationFrame(revealing.current)
    const take = () => {
      element.focus()
      return document.activeElement === element
    }
    if (take() || element.matches(':disabled')) return
    const panel = [...body.children].find((child) => child.contains(element))
    if (panel?.classList.contains('rail')) show('rail')
    else if (panel?.classList.contains('insp')) show('inspector')
    else if (body.dataset.drawer) show(null)
    else return
    let frames = 0
    const retry = () => {
      if (!take() && ++frames < 10) revealing.current = requestAnimationFrame(retry)
    }
    revealing.current = requestAnimationFrame(retry)
  })
  useEffect(() => {
    const body = root.current
    if (!body) return
    // A panel shows or hides with what its screen renders, which can be a part that renders without
    // the screen's root (a section that loads its own data), so the root watches its own tree.
    const changes = new MutationObserver(() => settle(false))
    changes.observe(body, { childList: true, subtree: true, attributeFilter: ['data-rail', 'data-inspector'] })
    settle(true)
    const resized = () => settle(true)
    const escape = (event: KeyboardEvent) => onEscape(event)
    const press = () => {
      state.current.pressed = true
      state.current.pressedOn = state.current.side
    }
    let after = 0
    const release = () => {
      if (!state.current.pressed) return
      state.current.pressed = false
      // The click that ends the press may still come after this; `outside` lets it through (`pressedOn`).
      after = window.setTimeout(() => settle(false))
    }
    // A native menu (a select's list, the context menu) can take the button's release, so a move with
    // no button down or a key ends the press too.
    const moved = (event: PointerEvent) => event.buttons === 0 && release()
    // On the window, ahead of `outside`, which stops a press it swallows from going further.
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('pointermove', moved, true)
    window.addEventListener('keydown', release, true)
    window.addEventListener('blur', release)
    window.addEventListener('resize', resized)
    // On the document, so the screen's window listeners hear Escape after it: the keymap's selection
    // waits its turn.
    document.addEventListener('keydown', escape)
    const reveal = (event: Event) => onReveal(event)
    body.addEventListener(REVEAL, reveal)
    return () => {
      cancelAnimationFrame(revealing.current)
      body.removeEventListener(REVEAL, reveal)
      changes.disconnect()
      window.clearTimeout(after)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('pointermove', moved, true)
      window.removeEventListener('keydown', release, true)
      window.removeEventListener('blur', release)
      window.removeEventListener('resize', resized)
      document.removeEventListener('keydown', escape)
    }
  }, [root])
  const outside = (event: SyntheticEvent<HTMLDivElement>) => {
    const side = state.current.side
    if (side === null || !(event.target instanceof Element)) return
    // A click whose press began before the drawer opened, as a drag across the keys does, is not one outside it.
    if (event.type === 'click' && state.current.pressedOn !== side) return
    // The inert main area takes no clicks: they land on the screen's root or on a main area holding the rail's button.
    const under = event.target === event.currentTarget || (event.target.closest('.main') !== null && event.target.closest('.rail-toggle') === null)
    if (!under) return
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'click') close(side)
  }
  return { root, outside }
}

/**
 * A screen's root. It remembers whether the rail and the inspector are open; the stylesheet lays them
 * over the page only in a narrow window, so the state shows nowhere else, and there an open rail hides
 * the inspector. A panel laid over the page is a drawer (`useDrawer`).
 */
export function Body({ children, ref }: { children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  const [rail, setRail] = useState(false)
  const [inspector, setInspector] = useState(true)
  const [counts, setCounts] = useState({ rail: 0, inspector: 0 })
  // One function for the screen's life: a new one would make every panel register again, and render again.
  const register = useCallback((side: Side) => {
    setCounts((now) => ({ ...now, [side]: now[side] + 1 }))
    return () => setCounts((now) => ({ ...now, [side]: now[side] - 1 }))
  }, [])
  const panels = useMemo(
    () => ({ rail, inspector, setRail, setInspector, present: { rail: counts.rail > 0, inspector: counts.inspector > 0 }, register }),
    [rail, inspector, counts, register],
  )
  const { root, outside } = useDrawer({
    close: (side) => (side === 'rail' ? setRail(false) : setInspector(false)),
    // An open rail hides the inspector, so showing the inspector closes the rail.
    show: (side) => {
      setRail(side === 'rail')
      if (side !== 'rail') setInspector(side === 'inspector')
    },
  })
  useImperativeHandle(ref, () => root.current!, [root])
  return (
    <PanelsContext value={panels}>
      <div
        ref={root}
        className="body"
        data-rail={rail ? 'open' : undefined}
        data-inspector={inspector ? 'open' : undefined}
        onPointerDownCapture={outside}
        onClickCapture={outside}
      >
        {children}
      </div>
    </PanelsContext>
  )
}

/**
 * Opens and closes the rail or the inspector where the narrow window lays them over the page. The
 * stylesheet hides the inspector while a laid-over rail is open, so the two never cover each other;
 * the inspector comes back when the rail closes.
 */
function PanelToggle({ side }: { side: 'rail' | 'inspector' }) {
  const panels = useContext(PanelsContext)
  const button = useRef<HTMLButtonElement>(null)
  const setRail = panels?.setRail
  // The rail's toggle shows exactly while the rail is laid over the page. Once a wider window hides
  // it, a rail left open would still read as open, and the inspector toggle, which yields to an open
  // rail, would say the wrong thing; the widths stay in index.css alone.
  useEffect(() => {
    if (side !== 'rail' || !setRail) return
    const settle = () => {
      if (button.current && getComputedStyle(button.current).display === 'none') setRail(false)
    }
    window.addEventListener('resize', settle)
    return () => window.removeEventListener('resize', settle)
  }, [side, setRail])
  if (!panels) return null
  const open = side === 'rail' ? panels.rail : panels.inspector && !panels.rail
  const label = `${open ? 'Hide' : 'Show'} the ${side === 'rail' ? 'list' : 'inspector'}`
  return (
    <button
      ref={button}
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={() => {
        if (side === 'rail') return panels.setRail(!open)
        panels.setInspector(!open)
        if (!open) panels.setRail(false)
      }}
      className={`btn ghost icon ${side === 'rail' ? 'rail-toggle' : 'insp-toggle'} ${open ? 'on' : ''}`}
    >
      {side === 'rail' ? <ListPanelIcon size={16} /> : <InspectorPanelIcon size={16} />}
    </button>
  )
}

/** The list on the left: what the screen lets you choose among. */
export function Rail(props: { label: string; wide?: boolean; children: ReactNode }) {
  const panels = useContext(PanelsContext)
  const register = panels?.register
  // Before the first paint, so the rail's button is there by the time a closing drawer gives it the focus.
  useLayoutEffect(() => register?.('rail'), [register])
  // A row the arrows walk to is clicked too, and that click must leave a laid-over list open.
  const walking = useRef(false)
  return (
    <nav
      aria-label={props.label}
      className={`panel rail ${props.wide ? 'wide' : ''}`}
      onClick={(event) => {
        if (walking.current || !(event.target instanceof Element)) return
        const row = event.target.closest('button.row')
        if (row && !row.hasAttribute('aria-expanded')) panels?.setRail(false)
      }}
      onKeyDown={(event) => {
        // Up and Down walk the list, and the selection follows the focus.
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        if (!(event.target instanceof HTMLButtonElement) || !event.target.classList.contains('row')) return
        // A row that opens something rather than selects, as "+ New mode", is passed over: Tab reaches it.
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button.row:not(:disabled)')]
        const step = event.key === 'ArrowDown' ? 1 : -1
        let at = rows.indexOf(event.target) + step
        while (rows[at]?.hasAttribute('aria-expanded')) at += step
        const next = rows[at]
        if (!next) return
        event.preventDefault()
        event.stopPropagation()
        next.focus()
        walking.current = true
        next.click()
        walking.current = false
      }}
    >
      {props.children}
    </nav>
  )
}

export function RailGroup(props: { title: string; children: ReactNode }) {
  return (
    <div className="group">
      <h2 className="caps">{props.title}</h2>
      {props.children}
    </div>
  )
}

export function RailItem(props: {
  selected: boolean
  onSelect: () => void
  children: ReactNode
  /** A second line under the name. */
  detail?: string
  /** Drawn in place of `detail`, which is then only read out: a picture of the same words. */
  detailView?: ReactNode
  /** Shown at the right edge: a count or a shortcut. */
  trailing?: ReactNode
  disabled?: boolean
  /** Something in it is not saved yet. */
  unsaved?: boolean
  onDoubleClick?: () => void
}) {
  return (
    <button
      type="button"
      aria-current={props.selected}
      disabled={props.disabled}
      onClick={props.onSelect}
      onDoubleClick={props.onDoubleClick}
      // A description, not part of the name: the row is still called by what it holds.
      title={props.unsaved ? 'Has changes that are not saved yet' : undefined}
      className={`row ${props.selected ? 'on' : ''}`}
    >
      {props.detail ? (
        <span className="two-line">
          <span className="truncate">{props.children}</span>
          {props.detailView ? (
            <>
              <span className="sr-only">{props.detail}</span>
              <span className="detail-view" aria-hidden="true">
                {props.detailView}
              </span>
            </>
          ) : (
            <small>{props.detail}</small>
          )}
        </span>
      ) : (
        props.children
      )}
      {props.unsaved && <i className="dot" aria-hidden="true" />}
      {/* Keeps the trailing text a separate word in the button's name. */}
      {props.trailing ? ' ' : null}
      {props.trailing}
    </button>
  )
}

/** What a panel shows while there is nothing in it: an icon in a tile, a title, and a line or two on what to do. */
export function EmptyNote(props: { icon: ReactNode; title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={`stack items-center ${props.className ?? ''}`}>
      <span className="empty-tile">{props.icon}</span>
      <strong className="text-fg">{props.title}</strong>
      {props.children}
    </div>
  )
}

/** The editor on the right: it edits whatever is selected in the main area. */
export function Inspector(props: {
  label: string
  title?: string
  subtitle?: string
  children?: ReactNode
  footer?: ReactNode
  /** Shown instead of the body when nothing is selected. */
  empty?: ReactNode
  /**
   * What is selected, as a string or a number: a new value opens a closed inspector. An array or an
   * object built in the render would be new every time, and closing would not hold.
   */
  selection?: string | number
}) {
  const panels = useContext(PanelsContext)
  const setInspector = panels?.setInspector
  useEffect(() => setInspector?.(true), [props.selection, setInspector])
  // An inspector that only asks for a selection is never laid over the page, so it gets no button.
  const shows = props.title !== undefined
  const register = panels?.register
  useLayoutEffect(() => (shows ? register?.('inspector') : undefined), [shows, register])
  return (
    <section aria-label={props.label} className="panel insp">
      {props.title === undefined ? (
        <div className="empty">{props.empty}</div>
      ) : (
        <>
          <div className="ihead">
            <h2 className="truncate text-[18px] font-bold" title={props.title}>
              {props.title}
            </h2>
            {props.subtitle && <span>{props.subtitle}</span>}
            {panels && (
              <button
                type="button"
                aria-label="Close the inspector"
                title="Close the inspector"
                // The drawer gives the focus back once the inspector is hidden (`useDrawer`).
                onClick={() => panels.setInspector(false)}
                className="btn ghost icon iclose"
              >
                <CloseIcon size={16} />
              </button>
            )}
          </div>
          <div className="ibody">{props.children}</div>
          {props.footer && <div className="ifoot">{props.footer}</div>}
        </>
      )}
    </section>
  )
}

/**
 * A screen's main area. Its head row starts with the rail's button and ends with the inspector's, each
 * there only while its panel is, so a narrow window that lays a panel over the page always has the way
 * back to it. Between them the title, its help and an action; without a title, as in an empty or a
 * loading state, the row holds only the buttons, and `center` centres the rest in the area.
 */
export function Main(props: {
  title?: string
  help?: ReactNode
  action?: ReactNode
  /** Drawn in place of the title, its help and the action, such as a field that renames what the title names. */
  editor?: ReactNode
  /** The area's accessible name. */
  label?: string
  center?: boolean
  className?: string
  /** For a main area without padding of its own, the head row's. */
  headClassName?: string
  children?: ReactNode
}) {
  const panels = useContext(PanelsContext)
  const setRail = panels?.setRail
  const setInspector = panels?.setInspector
  const editing = useRef<HTMLDivElement>(null)
  const hasEditor = Boolean(props.editor)
  // A drawer leaves the heading inert, so the field could not take the focus it asks for: the editor
  // closes the drawer and takes it once the heading is live again.
  useEffect(() => {
    const head = editing.current
    if (!hasEditor || !head?.closest('[data-drawer]')) return
    setRail?.(false)
    setInspector?.(false)
    let frame = 0
    let frames = 0
    const take = () => {
      const field = head.querySelector<HTMLElement>(FOCUSABLE)
      if (field && !field.closest('[inert]')) field.focus()
      else if (++frames < 10) frame = requestAnimationFrame(take)
    }
    frame = requestAnimationFrame(take)
    return () => cancelAnimationFrame(frame)
  }, [hasEditor, setRail, setInspector])
  return (
    <main aria-label={props.label} className={`panel main ${props.center ? 'center' : ''} ${props.className ?? ''}`}>
      <div className={`screen-head ${props.headClassName ?? ''}`}>
        {panels?.present.rail && <PanelToggle side="rail" />}
        {props.editor ? (
          <div ref={editing} className="head max-w-[320px] basis-0">
            {props.editor}
          </div>
        ) : (
          props.title !== undefined && (
            <>
              <div className="head">
                <h1>{props.title}</h1>
                {props.help && <p className="help">{props.help}</p>}
              </div>
              {props.action && <div className="ml-auto">{props.action}</div>}
            </>
          )
        )}
        {panels?.present.inspector && <PanelToggle side="inspector" />}
      </div>
      {props.children}
    </main>
  )
}
