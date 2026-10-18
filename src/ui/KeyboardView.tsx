import { type MouseEvent as ReactMouseEvent, type ReactNode, useRef, useState } from 'react'
import type { KeyPhysicalAttrs, Layer } from '../gen/keymap_pb.js'
import { type BindingDescription, describeBinding, type DescribeContext } from '../keymap/describe'
import { legendGlyph } from '../keys/keycodes'
import { LayersIcon } from './icons'

interface Props {
  keys: KeyPhysicalAttrs[]
  layer: Layer
  context: DescribeContext
  selected: readonly number[]
  /** Keys whose binding differs from what is saved. */
  changed?: ReadonlySet<number>
  /** Keys that belong to the thing being edited (a combo's keys), as opposed to the selection. */
  marked?: readonly number[]
  /** The keys waiting for a key press to be assigned to them. */
  listening?: readonly number[]
  /** Lets a drag select a block of keys and Shift add to the selection. */
  multiple?: boolean
  disabled?: boolean
  /** Shown under the keys, inside the same panel. */
  children?: ReactNode
  onSelect(positions: number[]): void
}

/** Physical layouts are in hundredths of a key; a key is at most this many pixels wide. */
const MAX_KEY_PX = 62

const toneClass = {
  key: '',
  layer: 'hold',
  action: 'hold',
  transparent: 'text-fg-subtler',
  none: 'text-fg-subtler',
  unknown: '!bg-danger-soft !text-danger',
} as const

/**
 * Legend size as a share of one key's width, with the size it has on a full-width keyboard as the
 * ceiling. The keyboard is a size container, so a narrow panel shrinks the legends with the keys
 * instead of cutting them off.
 */
const legendSize = (text: string, keyShare: number) => {
  const [share, max] = text.length <= 1 ? [0.32, 15] : text.length <= 3 ? [0.28, 13] : text.length <= 5 ? [0.22, 11] : [0.18, 10]
  return `clamp(${text.length > 3 ? 8 : 9}px, ${(share * keyShare).toFixed(2)}cqw, ${max}px)`
}

/** The hold half of a hold-tap: a layer by its number when it has no name of its own, a modifier by its glyph and word. */
const holdText = ({ secondary = '', tone }: BindingDescription) => {
  if (tone === 'layer') return /^Layer (\d+)$/.exec(secondary)?.[1] ?? secondary
  const glyph = legendGlyph(secondary)
  return glyph ? `${glyph} ${secondary}` : secondary
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

/**
 * The keyboard, sized to the room it is given so a layout always shows in one piece.
 * With `multiple`, a drag that starts anywhere in the panel selects every key its box touches.
 */
export function KeyboardView({ keys, layer, context, selected, changed, marked, listening, multiple, disabled, children, onSelect }: Props) {
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; moved: boolean; base: readonly number[] } | null>(null)
  // A drag that ends on the key it started on is followed by a click the selection must not undo.
  const swallowClick = useRef(false)
  const [box, setBox] = useState<Box | null>(null)

  const width = Math.max(1, ...keys.map((key) => key.x + key.width))
  const height = Math.max(1, ...keys.map((key) => key.y + key.height))
  /** One key's width in the container's width units. */
  const keyShare = (100 / width) * 100

  const point = (event: ReactMouseEvent) => {
    const bounds = stage.current!.getBoundingClientRect()
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  }
  const touched = (area: Box) => {
    const bounds = stage.current!.getBoundingClientRect()
    const hit: number[] = []
    stage.current!.querySelectorAll<HTMLElement>('[data-key]').forEach((element) => {
      const rect = element.getBoundingClientRect()
      const left = rect.left - bounds.left
      const top = rect.top - bounds.top
      if (left < area.left + area.width && left + rect.width > area.left && top < area.top + area.height && top + rect.height > area.top) {
        hit.push(Number(element.dataset.key))
      }
    })
    return hit
  }

  const onMouseDown = (event: ReactMouseEvent) => {
    if (!multiple || disabled || event.button !== 0) return
    const start = point(event)
    drag.current = { ...start, moved: false, base: event.shiftKey ? selected : [] }
  }
  const onMouseMove = (event: ReactMouseEvent) => {
    const state = drag.current
    if (!state) return
    const now = point(event)
    if (!state.moved && Math.abs(now.x - state.x) + Math.abs(now.y - state.y) < 5) return
    state.moved = true
    const area = { left: Math.min(state.x, now.x), top: Math.min(state.y, now.y), width: Math.abs(now.x - state.x), height: Math.abs(now.y - state.y) }
    setBox(area)
    const found = touched(area)
    onSelect([...state.base, ...found.filter((position) => !state.base.includes(position))])
  }
  const endDrag = (event: ReactMouseEvent) => {
    const state = drag.current
    drag.current = null
    if (!state) return
    if (state.moved) {
      setBox(null)
      swallowClick.current = true
      // The click, if one follows, arrives before this.
      setTimeout(() => (swallowClick.current = false))
      return
    }
    // A plain click on empty space clears the selection.
    if (!(event.target as HTMLElement).closest('[data-key]') && selected.length > 0) onSelect([])
  }

  const click = (position: number, event: ReactMouseEvent) => {
    if (swallowClick.current) return
    if (multiple && event.shiftKey) {
      onSelect(selected.includes(position) ? selected.filter((each) => each !== position) : [...selected, position])
      return
    }
    // Clicking the only selected key lets go of it.
    onSelect(multiple && selected.length === 1 && selected[0] === position ? [] : [position])
  }

  return (
    <div
      ref={stage}
      className={`relative flex min-h-0 flex-1 flex-col items-center gap-7 ${multiple ? 'select-none px-4 pt-10 pb-6' : 'pt-4'}`}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={endDrag}
      onMouseLeave={endDrag}
    >
      <div
        className="relative w-full"
        style={{ aspectRatio: `${width} / ${height}`, maxWidth: (width / 100) * MAX_KEY_PX, containerType: 'inline-size' }}
        role="group"
        aria-label="Keys"
      >
        {keys.map((key, position) => {
          const binding = layer.bindings[position]
          const description = binding ? describeBinding(binding, context) : { primary: '?', tone: 'unknown' as const }
          const isMarked = marked?.includes(position) ?? false
          const isSelected = selected.includes(position)
          const legend = [description.primary, description.secondary].filter(Boolean).join(', ') || 'no action'
          const glyph = legendGlyph(description.primary)
          const subSize = `clamp(8px, ${(0.17 * keyShare).toFixed(2)}cqw, 10px)`
          const state =
            listening?.includes(position) ? 'listening' : isSelected ? (selected.length > 1 ? 'sel many' : 'sel') : isMarked ? 'member' : ''
          return (
            <div
              key={position}
              className="absolute"
              style={{
                left: `${(key.x / width) * 100}%`,
                top: `${(key.y / height) * 100}%`,
                width: `${(key.width / width) * 100}%`,
                height: `${(key.height / height) * 100}%`,
                // The gap shrinks with the keyboard: a fixed one eats a quarter of a small key.
                padding: 'clamp(1.5px, 0.38cqw, 3.5px)',
                transform: key.r ? `rotate(${key.r / 100}deg)` : undefined,
                transformOrigin: key.r ? `${((key.rx - key.x) / key.width) * 100}% ${((key.ry - key.y) / key.height) * 100}%` : undefined,
              }}
            >
              <button
                type="button"
                data-key={position}
                aria-pressed={isSelected || isMarked}
                aria-label={`Key ${position}: ${legend}`}
                // A description, not part of the name: the key is still called by what it does.
                title={changed?.has(position) ? 'Not saved yet' : undefined}
                disabled={disabled}
                onClick={(event) => click(position, event)}
                className={`key size-full overflow-hidden leading-tight ${toneClass[description.tone]} ${state}`}
                style={{ aspectRatio: 'auto' }}
              >
                {description.holdTap ? (
                  <>
                    <span className="tap">
                      <span className="max-w-full truncate tracking-tight" style={{ fontSize: legendSize(glyph ? 'x' : description.primary, keyShare) }}>
                        {glyph ?? description.primary}
                      </span>
                    </span>
                    <span className="band">
                      {description.tone === 'layer' && <LayersIcon size={12} />}
                      <span className="min-w-0 truncate" style={{ fontSize: subSize }}>
                        {holdText(description)}
                      </span>
                    </span>
                  </>
                ) : description.tone === 'key' && !description.secondary && glyph ? (
                  <>
                    {/* A two-character glyph such as R⇧ is sized as one character, like the rest. */}
                    <span className="max-w-full truncate tracking-tight" style={{ fontSize: legendSize('x', keyShare) }}>
                      {glyph}
                    </span>
                    <span className="sub max-w-full truncate tracking-tight" style={{ fontSize: subSize }}>
                      {description.primary}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="max-w-full truncate tracking-tight" style={{ fontSize: legendSize(description.primary, keyShare) }}>
                      {description.primary}
                    </span>
                    {description.secondary && (
                      <span className="sub max-w-full truncate tracking-tight" style={{ fontSize: subSize }}>
                        {description.secondary}
                      </span>
                    )}
                  </>
                )}
                {changed?.has(position) && <i className="dot" aria-hidden="true" />}
              </button>
            </div>
          )
        })}
      </div>
      {children}
      {box && <div className="marquee" style={box} />}
    </div>
  )
}
