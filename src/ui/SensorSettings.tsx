import { type CSSProperties, useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { sensorSettings as connect } from '../app/features'
import type { KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import type { NumberSetting } from '../subsystems/custom-settings'
import { DAX_TRACKBALL_CPI_KEY, DAX_TRACKBALL_IDENTIFIER } from '../subsystems/dax-trackball'
import { FieldEpoch } from './field-epoch'
import { Inspector, NumberField, ResetButton } from './kit'
import { useDeviceData } from './use-device-data'

interface Props {
  store: KeyboardStore
  busy: boolean
  revision: number
}

const loadCpi = (session: DeviceSession) => {
  const { api, owner } = connect(session)
  return api.getNumber(owner, DAX_TRACKBALL_CPI_KEY)
}

/**
 * The resolution as a slider. It moves freely while dragged and writes once, on release (or once per
 * arrow key press), and otherwise follows what the keyboard holds, as `NumberField` does.
 */
function SensorSlider({ cpi, min, max, busy, onCommit }: { cpi: NumberSetting; min: number; max: number; busy: boolean; onCommit(value: number): void }) {
  const input = useRef<HTMLInputElement>(null)
  const [position, setPosition] = useState(cpi.value)
  const [dragging, setDragging] = useState(false)
  const epoch = useContext(FieldEpoch)
  // Every read gives a new object, so a write the keyboard refused or changed shows as what it holds,
  // even when that equals the value shown before.
  const [shown, setShown] = useState({ cpi, epoch })
  if (shown.cpi !== cpi || shown.epoch !== epoch) {
    setShown({ cpi, epoch })
    if (!dragging) setPosition(cpi.value)
  }
  const commit = useEffectEvent(() => {
    const value = Number(input.current?.value)
    if (value !== cpi.value) onCommit(value)
  })
  // React's onChange on a range input fires on every movement; the native change fires on release.
  useEffect(() => {
    const element = input.current
    if (!element) return
    const listener = () => commit()
    element.addEventListener('change', listener)
    return () => element.removeEventListener('change', listener)
  }, [])
  const fill = ((position - min) / (max - min || 1)) * 100
  return (
    <div className="stack gap-1.5">
      <input
        ref={input}
        type="range"
        className="range"
        min={min}
        max={max}
        step={1}
        value={position}
        disabled={busy}
        aria-label="Resolution"
        aria-valuetext={`${position} CPI`}
        style={{ '--fill': `${fill}%` } as CSSProperties}
        onChange={(event) => setPosition(Number(event.target.value))}
        onPointerDown={() => setDragging(true)}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onLostPointerCapture={() => setDragging(false)}
      />
      <div className="range-ends" aria-hidden="true">
        <span>{min}</span>
        <span>{max}</span>
      </div>
    </div>
  )
}

/** The trackball sensor's own resolution, as opposed to the scaling applied to its reports. */
export function SensorSettings({ store, busy, revision }: Props) {
  const { data: cpi, write } = useDeviceData(store, revision, loadCpi)
  if (!cpi) return null

  const change = (value: number) =>
    write(async (session) => {
      const { api, owner } = connect(session)
      await api.writeNumber(owner, DAX_TRACKBALL_CPI_KEY, value)
      store.markPending(DAX_TRACKBALL_IDENTIFIER)
    })
  const reset = () =>
    write(async (session) => {
      const { api, owner } = connect(session)
      await api.reset(owner, DAX_TRACKBALL_CPI_KEY)
      store.clearPending(DAX_TRACKBALL_IDENTIFIER)
      store.bumpRevision()
    })

  const range = cpi.min !== null && cpi.max !== null ? `Between ${cpi.min} and ${cpi.max}` : undefined
  return (
    <Inspector
      label="Sensor"
      title="Sensor"
      subtitle="The trackball sensor itself, before pointer or scroll speed is applied"
      footer={
        <div className="hstack">
          <span className="ml-auto">
            <ResetButton disabled={busy} onConfirm={() => void reset()} />
          </span>
        </div>
      }
    >
      <NumberField
        label="Resolution"
        unit="CPI"
        value={cpi.value}
        min={cpi.min ?? undefined}
        max={cpi.max ?? undefined}
        defaultValue={cpi.defaultValue}
        hint={range}
        disabled={busy}
        onCommit={(value) => void change(value)}
      />
      {cpi.min !== null && cpi.max !== null && <SensorSlider cpi={cpi} min={cpi.min} max={cpi.max} busy={busy} onCommit={(value) => void change(value)} />}
      <p className="help">How finely the sensor reports movement. A higher value moves the pointer further for the same roll.</p>
    </Inspector>
  )
}
