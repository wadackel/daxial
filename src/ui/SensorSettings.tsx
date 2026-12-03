import { type CSSProperties, useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { sensorSettings as connect } from '../app/features'
import type { KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { DAX_TRACKBALL_IDENTIFIER, readResolution, resetResolution, type SensorResolution, writeResolution } from '../subsystems/dax-trackball'
import { FieldEpoch } from './field-epoch'
import { NumberField, ResetButton, ScreenHead } from './kit'
import { useDeviceData } from './use-device-data'

interface Props {
  store: KeyboardStore
  busy: boolean
  revision: number
}

const loadCpi = (session: DeviceSession) => readResolution(connect(session))

/**
 * The resolution as a slider. It moves freely while dragged and writes once, on release (or once per
 * arrow key press), and otherwise follows what the keyboard holds, as `NumberField` does.
 */
function SensorSlider({ cpi, min, max, busy, onCommit }: { cpi: SensorResolution; min: number; max: number; busy: boolean; onCommit: (value: number) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [position, setPosition] = useState(cpi.value)
  const [dragging, setDragging] = useState(false)
  const { epoch } = useContext(FieldEpoch)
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
  const change = (value: number) =>
    write(async (session) => {
      await writeResolution(connect(session), value)
      store.markPending(DAX_TRACKBALL_IDENTIFIER)
    })
  const reset = () =>
    write(async (session) => {
      await resetResolution(connect(session))
      store.markPending(DAX_TRACKBALL_IDENTIFIER)
    })
  // The heading shows while the sensor is read too: its button is a narrow window's way back to the
  // list, and the one the list gives the focus to as it closes on choosing this view.
  const head = (
    <ScreenHead title="Sensor">The trackball sensor itself, before any mode's speed applies. Applies at once. Save keeps it after a restart.</ScreenHead>
  )
  if (!cpi) {
    return (
      <main className="panel main" aria-label="Sensor" aria-busy="true">
        {head}
        <p className="help">Reading sensor settings…</p>
      </main>
    )
  }
  return (
    <main className="panel main" aria-label="Sensor">
      {head}
      <div className="stack max-w-[520px]">
        <NumberField
          label="Resolution"
          unit="CPI"
          value={cpi.value}
          min={cpi.min}
          max={cpi.max}
          defaultValue={cpi.defaultValue}
          hint={`Between ${cpi.min} and ${cpi.max}`}
          disabled={busy}
          onCommit={(value) => void change(value)}
        />
        <SensorSlider cpi={cpi} min={cpi.min} max={cpi.max} busy={busy} onCommit={(value) => void change(value)} />
        <p className="help">How finely the sensor reports movement. A higher value moves the pointer further for the same roll.</p>
      </div>
      {cpi.written && (
        <div className="hstack mt-auto flex-wrap pt-2">
          <ResetButton disabled={busy} onReset={reset} />
          <span className="help">Reset brings back the resolution the firmware comes with.</span>
        </div>
      )}
    </main>
  )
}
