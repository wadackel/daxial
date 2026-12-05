import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from 'react'

export interface ChartLine {
  id: string
  /** The value at a ball speed in cm/s. */
  at: (cm: number) => number
  /** The mode itself, or the speed it is compared with, dashed. */
  kind: 'main' | 'compare'
  label: string
}

export interface ChartPoint {
  id: string
  cm: number
  value: number
  /** Up and down only, or along the ball speed as well. */
  along: 'value' | 'both'
  label: string
  /** What a screen reader says the point is at. */
  valueText: string
  cmRange: [number, number]
  valueRange: [number, number]
  cmStep: number
  valueStep: number
}

interface Props {
  label: string
  lines: ChartLine[]
  points: ChartPoint[]
  unit: string
  /** A value as the axis and the point's chip show it. */
  format: (value: number) => string
  /** The fastest ball speed drawn, in cm/s. */
  cmMax: number
  /** The least value the axis reaches, so it holds still while a point is dragged within it. */
  valueMax: number
  /** The ball speed from which the mode is at its fast speed, drawn as a dashed rule. */
  mark?: number
  disabled?: boolean
  /** While a point is dragged or moved with the arrow keys. */
  onMove: (id: string, cm: number, value: number) => void
  /** Once the drag or the key press is over. */
  onDrop: (id: string) => void
}

const PAD = { right: 18, top: 30, bottom: 40 }

/** A round step for about `value`: 1, 2, 2.5 or 5 times a power of ten. */
const roundStep = (value: number) => {
  const power = 10 ** Math.floor(Math.log10(value || 1))
  for (const step of [1, 2, 2.5, 5]) if (step * power >= value) return step * power
  return 10 * power
}

const clamp = (value: number, [min, max]: [number, number]) => Math.min(max, Math.max(min, value))

const ARROWS: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowRight: [1, 0], ArrowLeft: [-1, 0] }

/**
 * A speed over the ball's speed, with points to drag or to move with the arrow keys (Shift for ten
 * steps). Each point's value shows as a chip on the axes.
 */
export function SpeedChart({ label, lines, points, unit, format, cmMax, valueMax, mark, disabled, onMove, onDrop }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 600, height: 320 })
  const [dragging, setDragging] = useState<string | null>(null)
  const moving = useRef<string | null>(null)
  // The main area changes width only with the window: a panel lays over it rather than squeeze it.
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const measure = () => setSize({ width: element.clientWidth || 600, height: element.clientHeight || 320 })
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  const { width, height } = size
  const left = width < 420 ? 46 : 58
  const plotWidth = Math.max(10, width - left - PAD.right)
  const plotHeight = Math.max(10, height - PAD.top - PAD.bottom)
  const samples = Math.max(40, Math.round(plotWidth / 4))
  let top = valueMax / 1.15
  for (const line of lines) for (let i = 0; i <= samples; i++) top = Math.max(top, line.at((cmMax * i) / samples))
  for (const point of points) top = Math.max(top, point.value)
  const yStep = roundStep((top * 1.15) / 4)
  const yMax = Math.ceil((top * 1.15) / yStep) * yStep || 1
  const x = (cm: number) => left + (cm / cmMax) * plotWidth
  const y = (value: number) => PAD.top + plotHeight - (value / yMax) * plotHeight
  const path = (at: (cm: number) => number) =>
    Array.from({ length: samples + 1 }, (_, i) => {
      const cm = (cmMax * i) / samples
      return `${i === 0 ? 'M' : 'L'}${x(cm).toFixed(1)} ${y(at(cm)).toFixed(1)}`
    }).join('')
  const yTicks = Array.from({ length: Math.round(yMax / yStep) + 1 }, (_, i) => yStep * i)
  const xStep = roundStep(cmMax / (width < 420 ? 2 : 5))
  const xTicks = Array.from({ length: Math.floor(cmMax / xStep) + 1 }, (_, i) => xStep * i)
  // A tick under a point's chip would show through it.
  const yFree = (tick: number) => !points.some((point) => Math.abs(y(point.value) - y(tick)) < 14)
  const xFree = (tick: number) => !points.some((point) => point.along === 'both' && Math.abs(x(point.cm) - x(tick)) < 26)
  const mainAt = lines.find((line) => line.kind === 'main')?.at

  const fromPointer = (event: PointerEvent, point: ChartPoint) => {
    const rect = box.current!.getBoundingClientRect()
    const cm = point.along === 'both' ? clamp(((event.clientX - rect.left - left) / plotWidth) * cmMax, point.cmRange) : point.cm
    onMove(point.id, cm, clamp(((PAD.top + plotHeight - (event.clientY - rect.top)) / plotHeight) * yMax, point.valueRange))
  }
  const onKey = (event: KeyboardEvent, point: ChartPoint) => {
    const [dx, dy] = ARROWS[event.key] ?? [0, 0]
    if ((dx === 0 && dy === 0) || (dx !== 0 && point.along === 'value')) return
    event.preventDefault()
    const times = event.shiftKey ? 10 : 1
    moving.current = point.id
    onMove(point.id, clamp(point.cm + dx * point.cmStep * times, point.cmRange), clamp(point.value + dy * point.valueStep * times, point.valueRange))
  }
  const drop = (id: string) => {
    moving.current = null
    onDrop(id)
  }

  return (
    <div ref={box} className="speed-chart" role="group" aria-label={label}>
      <svg width={width} height={height} aria-hidden="true">
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={left} x2={left + plotWidth} y1={y(tick)} y2={y(tick)} stroke="#eceef3" />
            {yFree(tick) && (
              <text x={left - 8} y={y(tick) + 4} textAnchor="end" className="chart-axis">
                {format(tick)}
              </text>
            )}
          </g>
        ))}
        {xTicks.filter(xFree).map((tick) => (
          <text key={tick} x={x(tick)} y={PAD.top + plotHeight + 18} textAnchor="middle" className="chart-axis">
            {Math.round(tick)}
          </text>
        ))}
        <text x={left + plotWidth} y={PAD.top + plotHeight + 34} textAnchor="end" className="chart-axis">
          ball speed, cm/s
        </text>
        <text x={0} y={PAD.top - 16} className="chart-axis">
          {unit}
        </text>
        {mark !== undefined && <line x1={x(mark)} x2={x(mark)} y1={PAD.top} y2={PAD.top + plotHeight} stroke="#c9cdd8" strokeDasharray="2 3" />}
        {lines
          .filter((line) => line.kind === 'compare')
          .map((line) => (
            <g key={line.id}>
              <path d={path(line.at)} fill="none" stroke="#a2a7b4" strokeWidth={2} strokeDasharray="6 5" />
              <text x={left + plotWidth - 4} y={y(line.at(cmMax)) + (mainAt && mainAt(cmMax) > line.at(cmMax) ? 18 : -8)} textAnchor="end" className="chart-label compare">
                {line.label}
              </text>
            </g>
          ))}
        {lines
          .filter((line) => line.kind === 'main')
          .map((line) => (
            <g key={line.id}>
              <path d={path(line.at)} fill="none" stroke="#1b1d27" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
              <text x={left + plotWidth - 4} y={y(line.at(cmMax)) - 10} textAnchor="end" className="chart-label">
                {line.label}
              </text>
            </g>
          ))}
        <line x1={left} x2={left} y1={PAD.top} y2={PAD.top + plotHeight} stroke="#c9cdd8" />
        <line x1={left} x2={left + plotWidth} y1={PAD.top + plotHeight} y2={PAD.top + plotHeight} stroke="#c9cdd8" />
      </svg>
      {points.map((point) => {
        const [px, py] = [x(point.cm), y(point.value)]
        const on = dragging === point.id
        return (
          <div key={point.id}>
            <button
              type="button"
              role="slider"
              className={`chart-point ${point.along === 'both' ? 'both' : ''} ${on ? 'on' : ''}`}
              style={{ left: px, top: py }}
              aria-label={point.label}
              aria-orientation="vertical"
              aria-valuemin={point.valueRange[0]}
              aria-valuemax={point.valueRange[1]}
              aria-valuenow={point.value}
              aria-valuetext={point.valueText}
              disabled={disabled}
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.currentTarget.setPointerCapture(event.pointerId)
                setDragging(point.id)
              }}
              onPointerMove={(event) => dragging === point.id && fromPointer(event, point)}
              onPointerUp={() => {
                if (dragging !== point.id) return
                setDragging(null)
                drop(point.id)
              }}
              onPointerCancel={() => {
                if (dragging !== point.id) return
                setDragging(null)
                drop(point.id)
              }}
              onKeyDown={(event) => onKey(event, point)}
              onKeyUp={(event) => moving.current === point.id && event.key in ARROWS && drop(point.id)}
              onBlur={() => moving.current === point.id && drop(point.id)}
            />
            <span className={`chart-chip ${on ? 'on' : ''}`} style={{ right: width - left + 6, top: py }} aria-hidden="true">
              {format(point.value)}
            </span>
            {point.along === 'both' && (
              <span className={`chart-chip x ${on ? 'on' : ''}`} style={{ left: px, top: PAD.top + plotHeight + 6 }} aria-hidden="true">
                {point.cm.toFixed(1)}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}
