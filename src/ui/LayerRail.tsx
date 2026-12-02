import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { LayerLabel } from './context'
import { GripIcon, MoreIcon } from './icons'
import { Kbd, Rail, RailGroup, RailItem } from './kit'
import { useFocusRailRow } from './rail-focus'
import { dropIndex } from './reorder'
import { cleanName, fitBytes, tooLongFor } from './text'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  layers: LayerLabel[]
  layerId: number
  unsaved: (layerId: number) => boolean
  onSelect: (layerId: number) => void
  /** Opens the field that renames the layer, showing the layer first. */
  onRename: (layerId: number) => void
  /** Deletes the layer, or shows under the heading why it cannot be deleted yet. */
  onDelete: (layerId: number) => void
}

const COPY_SUFFIX = ' copy'

/** The source is cut rather than the suffix, so a long name keeps the word that tells the two apart. */
const copyName = (name: string, maxBytes: number) => `${fitBytes(name, maxBytes - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}`

/**
 * The layers, in keymap order, each with a menu and a grip to drag it by, and "+ New layer" at the
 * end. The first layer stays first: ZMK's default layer is the one with id 0, and a key press looks
 * no lower than it, so it has no grip and nothing can be placed above it.
 */
export function LayerRail({ keyboard, store, busy, layers, layerId, unsaved, onSelect, onRename, onDelete }: Props) {
  const { keymap } = keyboard
  const full = keymap.availableLayers <= 0
  const maxName = keymap.maxLayerNameLength - 1
  const [duplicating, setDuplicating] = useState<number | null>(null)
  const [menu, setMenu] = useState<{ id: number; top: number; above: number; left: number } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const focusRow = useFocusRailRow()
  /**
   * A layer being dragged by its grip. Once dropped, the rows keep where the drag left them until the
   * keymap is read back, so they do not jump back to the old order meanwhile.
   */
  const [drag, setDrag] = useState<{
    phase: 'moving' | 'dropped'
    from: number
    to: number
    startY: number
    dy: number
    height: number
    midpoints: number[]
    keymap?: typeof keymap
  } | null>(null)
  if (drag?.phase === 'dropped' && drag.keymap !== keymap) setDrag(null)
  const endDrag = () => setDrag((current) => (current?.phase === 'moving' ? null : current))
  useEffect(() => {
    if (drag?.phase !== 'moving') return
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && endDrag()
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [drag?.phase])
  const offset = (index: number) => {
    if (!drag) return undefined
    if (index === drag.from) return drag.dy
    const gap = drag.height + 2
    if (drag.from < index && index <= drag.to) return -gap
    if (drag.to <= index && index < drag.from) return gap
    return undefined
  }

  // Once the rows are drawn in their new order, the focus follows the moved row's menu button there:
  // a row the move took out of the list and put back has lost it.
  const move = (id: number, to: number) =>
    void store.moveLayer(id, to).then(() => requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-layer="${id}"] .more`)?.focus()))
  const made = (id: number | undefined) => {
    if (id === undefined) return false
    setDuplicating(null)
    onSelect(id)
    focusRow()
    return true
  }

  const menuIndex = menu === null ? -1 : layers.findIndex((each) => each.id === menu.id)
  const menuLayer = layers[menuIndex]
  const last = layers.length - 1

  return (
    <Rail label="Layers">
      <RailGroup title="Layers">
        <div ref={list} className={`stack !gap-0.5 ${drag?.phase === 'moving' ? 'dragging' : ''}`}>
          {layers.map((each, position) => (
            <div key={each.id}>
              <div
                data-layer={each.id}
                className={`lrow ${each.id === layerId ? 'on' : ''} ${drag?.from === position ? 'lifted' : ''}`}
                style={offset(position) === undefined ? undefined : { transform: `translateY(${offset(position)}px)`, zIndex: position === drag?.from ? 2 : undefined }}
              >
                {position > 0 && (
                  <span
                    className="grip lgrip"
                    aria-hidden="true"
                    title="Drag to move"
                    onPointerDown={(event) => {
                      if (busy || event.button !== 0 || !list.current) return
                      event.currentTarget.setPointerCapture(event.pointerId)
                      const rows = [...list.current.querySelectorAll('.lrow')].map((row) => row.getBoundingClientRect())
                      setDrag({ phase: 'moving', from: position, to: position, startY: event.clientY, dy: 0, height: rows[position]!.height, midpoints: rows.map((row) => row.top + row.height / 2) })
                    }}
                    onPointerMove={(event) => {
                      if (drag?.phase !== 'moving') return
                      // Nothing goes above the first layer.
                      setDrag({ ...drag, dy: event.clientY - drag.startY, to: Math.max(1, dropIndex(drag.midpoints, drag.from, event.clientY)) })
                    }}
                    onPointerUp={() => {
                      if (drag?.phase !== 'moving') return
                      if (busy || drag.to === drag.from) return setDrag(null)
                      setDrag({ ...drag, phase: 'dropped', keymap })
                      void store.moveLayer(each.id, drag.to)
                    }}
                    onPointerCancel={endDrag}
                    onLostPointerCapture={endDrag}
                  >
                    <GripIcon size={14} />
                  </span>
                )}
                <RailItem
                  selected={each.id === layerId}
                  onSelect={() => {
                    setDuplicating(null)
                    onSelect(each.id)
                  }}
                  onDoubleClick={() => onRename(each.id)}
                  trailing={position < 10 ? <Kbd>{position}</Kbd> : undefined}
                  unsaved={unsaved(each.id)}
                >
                  <span className="lbl truncate" title={each.label}>
                    {each.label}
                  </span>
                </RailItem>
                <button
                  type="button"
                  className="btn ghost icon more"
                  aria-label={`Actions for ${each.label}`}
                  title={`Actions for ${each.label}`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.id === each.id}
                  onClick={(event) => {
                    if (menu?.id === each.id) return setMenu(null)
                    const rect = event.currentTarget.getBoundingClientRect()
                    setMenu({ id: each.id, top: rect.bottom + 4, above: rect.top - 4, left: Math.max(8, rect.right - 232) })
                  }}
                >
                  <MoreIcon size={16} />
                </button>
              </div>
              {duplicating === each.id && (
                <NameForm
                  id="duplicate-layer-name"
                  label={`Duplicate ${each.label}`}
                  initial={copyName(each.label, maxName)}
                  submit="Duplicate"
                  hint="A copy of its keys and encoder turns, placed right below it."
                  check={tooLongFor(maxName)}
                  busy={busy}
                  onCancel={() => setDuplicating(null)}
                  onSubmit={async (name) => made(await store.duplicateLayer(each.id, name))}
                />
              )}
            </div>
          ))}
        </div>
        {full ? <span className="help px-3 pt-2">The keyboard holds no more layers. Delete one to make room.</span> : <NewLayer maxName={maxName} busy={busy} onCreate={async (name) => made(await store.addLayer(name))} />}
        <p className="help px-3 pt-3">Where two layers are on, the lower one in this list wins.</p>
      </RailGroup>
      {menu && menuLayer && (
        <LayerMenu
          top={menu.top}
          above={menu.above}
          left={menu.left}
          label={`Actions for ${menuLayer.label}`}
          onClose={(refocus) => {
            setMenu(null)
            if (refocus) list.current?.querySelector<HTMLElement>(`[data-layer="${menu.id}"] .more`)?.focus()
          }}
          items={[
            {
              label: 'Rename',
              shortcut: 'F2',
              run: () => onRename(menuLayer.id),
            },
            {
              label: 'Duplicate',
              unavailable: full ? 'No room left' : undefined,
              run: () => {
                onSelect(menuLayer.id)
                setDuplicating(menuLayer.id)
              },
            },
            {
              label: 'Move up',
              unavailable: menuIndex === 0 ? 'Stays first' : menuIndex === 1 ? 'The first stays first' : undefined,
              run: () => move(menuLayer.id, menuIndex - 1),
            },
            {
              label: 'Move down',
              unavailable: menuIndex === 0 ? 'Stays first' : menuIndex === last ? 'Already last' : undefined,
              run: () => move(menuLayer.id, menuIndex + 1),
            },
            {
              label: 'Delete',
              danger: true,
              unavailable: menuIndex === 0 ? 'Always kept' : undefined,
              run: () => onDelete(menuLayer.id),
            },
          ]}
        />
      )}
    </Rail>
  )
}

interface MenuItem {
  label: string
  shortcut?: string
  /** Why the item cannot be used now: it stays in the menu, and says so. */
  unavailable?: string
  danger?: boolean
  run: () => void
}

/** A row's actions, laid over the page under its button. Up and Down walk it, Escape closes it. */
function LayerMenu(props: { top: number; above: number; left: number; label: string; items: MenuItem[]; onClose: (refocus: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const { onClose } = props
  // The menu's owner draws again while it is open; the listeners below stay those of its opening.
  const close = useEffectEvent((refocus: boolean) => onClose(refocus))
  useEffect(() => {
    // Opens upward where the window has no room below the button.
    const rect = box.current?.getBoundingClientRect()
    if (box.current && rect && rect.bottom > window.innerHeight - 8) box.current.style.top = `${Math.max(8, props.above - rect.height)}px`
    box.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    const away = (event: PointerEvent) => {
      if (event.target instanceof Element && (box.current?.contains(event.target) || event.target.closest('.more[aria-expanded=true]'))) return
      close(false)
    }
    const gone = () => close(false)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('resize', gone)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('resize', gone)
    }
    // Opened once per menu: the place it opened at is that of its button then.
  }, [props.above])
  return (
    <div
      ref={box}
      role="menu"
      aria-label={props.label}
      className="lmenu"
      style={{ top: props.top, left: props.left }}
      onKeyDown={(event) => {
        const items = [...(box.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
        const at = items.indexOf(document.activeElement as HTMLElement)
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose(true)
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
        } else if (event.key === 'Tab') {
          onClose(false)
        }
      }}
    >
      {props.items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          // Still reached by the arrows, so the reason it gives is read out with it.
          aria-disabled={item.unavailable !== undefined}
          className={`opt ${item.danger ? 'danger' : ''}`}
          onClick={() => {
            if (item.unavailable !== undefined) return
            onClose(false)
            item.run()
          }}
        >
          <span className="whitespace-nowrap">{item.label}</span>
          {item.unavailable !== undefined ? <small className="right">{item.unavailable}</small> : item.shortcut && <Kbd>{item.shortcut}</Kbd>}
        </button>
      ))}
    </div>
  )
}

/** A layer needs its name first, so the row opens a field, as "+ New mode" does. */
function NewLayer(props: { maxName: number; busy: boolean; onCreate: (name: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  // Closing the field with Escape gives the focus back to the row that opened it.
  const closed = useRef(false)
  useEffect(() => {
    if (open || !closed.current) return
    closed.current = false
    opener.current?.focus()
  }, [open])
  if (!open) {
    return (
      <button ref={opener} type="button" aria-expanded={false} className="row add" onClick={() => setOpen(true)}>
        + New layer
      </button>
    )
  }
  return (
    <NameForm
      id="new-layer-name"
      label="New layer"
      initial=""
      submit="Create"
      hint="Every key falls through until you set it."
      check={tooLongFor(props.maxName)}
      busy={props.busy}
      onCancel={() => {
        closed.current = true
        setOpen(false)
      }}
      onSubmit={async (name) => {
        const created = await props.onCreate(name)
        if (created) setOpen(false)
        return created
      }}
    />
  )
}

function NameForm(props: {
  id: string
  label: string
  initial: string
  submit: string
  hint: string
  check: (text: string) => string | null
  busy: boolean
  onCancel: () => void
  onSubmit: (name: string) => Promise<boolean>
}) {
  const [name, setName] = useState(props.initial)
  const problem = name === '' ? null : props.check(name)
  const empty = cleanName(name) === ''
  return (
    <form
      className="field px-3 pt-2 pb-1"
      onSubmit={(event) => {
        event.preventDefault()
        if (empty || problem) return
        void props.onSubmit(cleanName(name))
      }}
    >
      <label htmlFor={props.id} className="label">
        {props.label}
      </label>
      <div className="hstack">
        <input
          id={props.id}
          value={name}
          placeholder="Name"
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          disabled={props.busy}
          aria-invalid={problem !== null}
          aria-describedby={`${props.id}-hint`}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') props.onCancel()
          }}
          className="control min-w-0"
        />
        <button type="submit" disabled={props.busy || empty || problem !== null} className="btn primary !h-[38px] !px-3">
          {props.submit}
        </button>
      </div>
      <span id={`${props.id}-hint`} className={problem ? 'err' : 'help'}>
        {problem ?? props.hint}
      </span>
    </form>
  )
}
