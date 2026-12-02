import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { CURVE_LIMITS, CURVE_MAX_POINTS, type Curve, type CurveKind, type CurvePoint, curveAt, formatScaled, X_SCALE, yScale, yUnit } from '../subsystems/speed-curve'
import { clamp, pointBounds, STEPS } from './curve-edit'

/** A round number of display units at or above `value`, from 1, 2, 2.5 and 5 times a power of ten. */
function niceStep(value: number) {
  const power = 10 ** Math.floor(Math.log10(value))
  return ([1, 2, 2.5, 5, 10].find((each) => each * power >= value) ?? 10) * power
}

/** The ranges drawn: room past the last point and above the highest, so a point can be dragged out. */
function axes(curves: Curve[], kind: CurveKind) {
  const highestX = Math.max(...curves.flatMap((curve) => curve.map((point) => point.x)), 0)
  const highestY = Math.max(...curves.flatMap((curve) => curve.map((point) => point.y)), 0)
  const xStep = niceStep(Math.max(400, highestX * 1.25) / X_SCALE / 4) * X_SCALE
  const yUnitScale = yScale(kind)
  const yStep = niceStep(Math.max(kind === 'pointer' ? 500 : 50, highestY * 1.4) / yUnitScale / 4) * yUnitScale
  const xMax = Math.min(CURVE_LIMITS.x.max, Math.ceil(Math.max(400, highestX * 1.25) / xStep) * xStep)
  const yMax = Math.min(CURVE_LIMITS[kind].max, Math.ceil(Math.max(kind === 'pointer' ? 500 : 50, highestY * 1.4) / yStep) * yStep)
  return { xMax, yMax, xStep, yStep }
}

const MARGIN = { left: 46, right: 22, top: 24, bottom: 34 }

export interface Behind {
  label: string
  curve: Curve
}

interface Props {
  kind: CurveKind
  /** What the graph is of, as a screen reader says it: "Pointer speed of Precision". */
  label: string
  /** The curve edited here; null leaves only the curves behind. */
  curve: Curve | null
  /** Drawn dashed behind it, the first darker: the curve the speed falls back to, then the other modes'. */
  behind: Behind[]
  selected: number | null
  disabled: boolean
  /** The ball's speed and what the curve gave, newest last, while it rolls on this curve. */
  live: CurvePoint[]
  onSelect: (index: number) => void
  /** A point dragged to a place: written once, as it is let go. */
  onPlace: (index: number, point: CurvePoint) => void
  /** A point moved by whole steps from where the keyboard holds it. */
  onNudge: (index: number, by: { x: number; y: number }) => void
  onAdd: (index: number, point: CurvePoint) => void
}

/**
 * A speed curve on a graph: the ball's speed across, the speed it gives up. Points are dragged, or
 * focused and moved with the arrows (Shift for ten steps); clicking the curve adds one there.
 */
export function CurveGraph({ kind, label, curve, behind, selected, disabled, live, onSelect, onPlace, onNudge, onAdd }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  // Measured before the first paint, so the graph never shows wider than its place; a window
  // without layout (a test) reports 0 and keeps the default.
  useLayoutEffect(() => {
    const element = box.current
    const measured = element?.getBoundingClientRect().width ?? 0
    if (measured > 0) setWidth(Math.max(200, Math.round(measured)))
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(200, Math.round(entry.contentRect.width))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  /** The point being dragged, over the curve it was picked up from: a new curve from the keyboard ends it. */
  const [drag, setDrag] = useState<{ index: number; point: CurvePoint; from: Curve; released: boolean } | null>(null)
  if (drag && drag.from !== curve) setDrag(null)
  const [hover, setHover] = useState<number | null>(null)

  const height = Math.round(Math.min(340, Math.max(220, width * 0.55)))
  const { xMax, yMax, xStep, yStep } = axes(curve ? [curve] : behind.slice(0, 1).map((each) => each.curve), kind)
  const plotWidth = width - MARGIN.left - MARGIN.right
  const plotHeight = height - MARGIN.top - MARGIN.bottom
  const toX = (x: number) => MARGIN.left + (plotWidth * Math.min(x, xMax)) / xMax
  const toY = (y: number) => MARGIN.top + plotHeight * (1 - Math.min(y, yMax) / yMax)
  const shown = curve && drag ? curve.map((point, index) => (index === drag.index ? drag.point : point)) : curve
  const path = (points: Curve) => {
    let d = ''
    for (let step = 0; step <= 120; step++) {
      const x = (xMax * step) / 120
      d += `${step === 0 ? 'M' : 'L'}${toX(x).toFixed(1)} ${toY(curveAt(points, x)).toFixed(1)}`
    }
    return d
  }
  const ys = (scaleOf: number) => formatScaled(scaleOf, yScale(kind))
  const ticks = (max: number, step: number) => Array.from({ length: Math.floor(max / step) + 1 }, (_, index) => index * step)

  /** The place under the pointer, snapped to whole steps and kept where point `index` may go. */
  const placeAt = (event: PointerEvent, index: number, points: Curve): CurvePoint => {
    const rect = event.currentTarget.getBoundingClientRect()
    const bounds = pointBounds(points, index, kind)
    const x = (((event.clientX - rect.left - MARGIN.left) / plotWidth) * xMax) / STEPS.x
    const y = ((1 - (event.clientY - rect.top - MARGIN.top) / plotHeight) * yMax) / STEPS[kind]
    return { x: clamp(Math.round(x) * STEPS.x, { min: bounds.x.min, max: Math.min(bounds.x.max, xMax) }), y: clamp(Math.round(y) * STEPS[kind], { min: bounds.y.min, max: Math.min(bounds.y.max, yMax) }) }
  }

  const keyDown = (event: KeyboardEvent, index: number) => {
    const by = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: 1 }, ArrowDown: { x: 0, y: -1 } }[event.key]
    if (!by || disabled) return
    event.preventDefault()
    const times = event.shiftKey ? 10 : 1
    onSelect(index)
    onNudge(index, { x: by.x * times, y: by.y * times })
  }

  const ballSpeed = (x: number) => `${formatScaled(x, X_SCALE)} cm/s`

  return (
    <div ref={box} className="curve-graph">
      <svg
        width={width}
        height={height}
        role="group"
        aria-label={label}
        onPointerMove={(event) => {
          if (!drag || drag.released || !curve) return
          setDrag({ ...drag, point: placeAt(event, drag.index, curve) })
        }}
        onPointerUp={() => {
          if (!drag || drag.released) return
          const moved = curve && (curve[drag.index].x !== drag.point.x || curve[drag.index].y !== drag.point.y)
          if (moved) {
            // Shown where it was let go until the keyboard answers with the curve it holds.
            setDrag({ ...drag, released: true })
            onPlace(drag.index, drag.point)
          } else setDrag(null)
        }}
        onPointerCancel={() => setDrag(null)}
      >
        {ticks(yMax, yStep).map((y) => (
          <g key={`y${y}`}>
            <line x1={MARGIN.left} x2={width - MARGIN.right} y1={toY(y)} y2={toY(y)} className="curve-grid" />
            <text x={MARGIN.left - 6} y={toY(y) + 4} textAnchor="end" className="curve-tick">
              {y / yScale(kind)}
            </text>
          </g>
        ))}
        {ticks(xMax, xStep).map((x) => (
          <text key={`x${x}`} x={toX(x)} y={height - MARGIN.bottom + 16} textAnchor="middle" className="curve-tick">
            {x / X_SCALE}
          </text>
        ))}
        <text x={width - MARGIN.right} y={height - 4} textAnchor="end" className="curve-axis">
          Ball speed, cm/s
        </text>
        <text x={4} y={14} className="curve-axis">
          {yUnit(kind)}
        </text>
        {behind.map((each, index) => (
          <path key={index} d={path(each.curve)} className={index === 0 ? 'curve-behind first' : 'curve-behind'}>
            <title>{each.label}</title>
          </path>
        ))}
        {shown && (
          <>
            <path d={path(shown)} className="curve-line" />
            {/* A wide, invisible stroke along the curve, so a click near it adds a point. */}
            {!disabled && shown.length < CURVE_MAX_POINTS && (
              <path
                d={path(shown)}
                className="curve-hit"
                onClick={(event) => {
                  const rect = event.currentTarget.ownerSVGElement!.getBoundingClientRect()
                  const x = Math.round(((((event.clientX - rect.left - MARGIN.left) / plotWidth) * xMax) / STEPS.x)) * STEPS.x
                  if (x < CURVE_LIMITS.x.min || x > CURVE_LIMITS.x.max || shown.some((point) => point.x === x)) return
                  const index = shown.findIndex((point) => point.x > x)
                  onAdd(index === -1 ? shown.length : index, { x, y: clamp(Math.round(curveAt(shown, x)), CURVE_LIMITS[kind]) })
                }}
              />
            )}
          </>
        )}
        {live.map((point, index) => (
          <circle
            key={index}
            cx={toX(point.x)}
            cy={toY(point.y)}
            r={index === live.length - 1 ? 6 : 4}
            className="curve-live"
            opacity={index === live.length - 1 ? 1 : 0.15 + (0.3 * (index + 1)) / live.length}
            aria-hidden="true"
          />
        ))}
        {shown?.map((point, index) => {
          const on = index === selected
          const held = drag?.index === index && !drag.released
          return (
            <g
              key={index}
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label={`Point ${index + 1}`}
              aria-valuenow={point.y / yScale(kind)}
              aria-valuemin={CURVE_LIMITS[kind].min / yScale(kind)}
              aria-valuemax={CURVE_LIMITS[kind].max / yScale(kind)}
              aria-valuetext={`${ys(point.y)} ${yUnit(kind)} at ${ballSpeed(point.x)}`}
              aria-disabled={disabled || undefined}
              className="curve-point"
              onFocus={() => onSelect(index)}
              onKeyDown={(event) => keyDown(event, index)}
              onPointerEnter={() => setHover(index)}
              onPointerLeave={() => setHover(null)}
              onPointerDown={(event) => {
                if (disabled || !curve) return
                event.preventDefault()
                event.currentTarget.ownerSVGElement?.setPointerCapture?.(event.pointerId)
                event.currentTarget.focus()
                onSelect(index)
                setDrag({ index, point: curve[index], from: curve, released: false })
              }}
            >
              <circle cx={toX(point.x)} cy={toY(point.y)} r={18} fill="transparent" />
              {(on || hover === index) && <circle cx={toX(point.x)} cy={toY(point.y)} r={held ? 20 : on ? 16 : 13} className={on ? 'curve-halo' : 'curve-halo hover'} />}
              <circle cx={toX(point.x)} cy={toY(point.y)} r={on ? 9 : 7} className={on ? 'curve-dot on' : 'curve-dot'} />
              <circle cx={toX(point.x)} cy={toY(point.y)} r={on ? 20 : 12} className="curve-ring" />
            </g>
          )
        })}
      </svg>
    </div>
  )
}
