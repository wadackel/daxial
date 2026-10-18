import { trackballApi as api } from '../app/features'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { hasSensorSettings } from '../subsystems/dax-trackball'
import { type Processor, type ProcessorSetting, type ProcessorSettings, RIP_IDENTIFIER } from '../subsystems/rip'
import { layerLabels } from './context'
import { ArrowIcon } from './icons'
import { LayerPicker, NumberField, ResetButton, ScreenHead, Section, SelectField, Switch } from './kit'
import { SensorSettings } from './SensorSettings'
import { SENSOR_MOVE, sentAs } from './trackball-preview'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  revision: number
}

const loadProcessors = (session: DeviceSession) => api(session).listProcessors()

/** Three significant digits below a thousand, so a small ratio still reads as a number: 1/3000 is ×0.000333. */
const ratio = (processor: Processor) => {
  const value = processor.scaleMultiplier / processor.scaleDivisor
  return `×${value >= 1000 ? Math.round(value) : Number(value.toPrecision(3))}`
}

const humanize = (name: string) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** An arrow from just behind the center to 18 units ahead of it, along a direction of any length. */
const arrowPath = ({ x, y }: { x: number; y: number }) => {
  const length = Math.hypot(x, y) || 1
  const [dx, dy] = [x / length, y / length]
  const [tipX, tipY] = [36 + dx * 18, 36 + dy * 18]
  const [tailX, tailY] = [36 - dx * 11, 36 - dy * 11]
  const head = (side: number) => `${(tipX - dx * 7 - side * dy * 5).toFixed(1)} ${(tipY - dy * 7 + side * dx * 5).toFixed(1)}`
  return `M${tailX.toFixed(1)} ${tailY.toFixed(1)}L${tipX.toFixed(1)} ${tipY.toFixed(1)}M${head(1)}L${tipX.toFixed(1)} ${tipY.toFixed(1)}L${head(-1)}`
}

/**
 * What one movement of the sensor is sent as, in the processor's own numbers. It says nothing about
 * where the pointer goes or which way a page scrolls: that depends on how the sensor is mounted and
 * on what the output codes drive, and the app knows neither.
 */
function DirectionPreview({ processor }: { processor: ProcessorSettings }) {
  const arrow = { fill: 'none', stroke: '#1b1d27', strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  return (
    <div className="preview" aria-hidden="true">
      <span className="preview-box">
        <svg viewBox="0 0 72 72" width="72" height="72">
          <circle cx="36" cy="36" r="27" fill="#f1f2f6" stroke="#c9cdd8" strokeWidth={1.5} />
          <path d={arrowPath(SENSOR_MOVE)} {...arrow} />
        </svg>
        Sensor moves
      </span>
      <ArrowIcon className="text-fg-subtler" />
      <span className="preview-box">
        <svg viewBox="0 0 72 72" width="72" height="72">
          <rect x="8" y="12" width="56" height="48" rx="6" fill="#f1f2f6" stroke="#c9cdd8" strokeWidth={1.5} />
          <path d="M14 36H58M36 16V56" stroke="#c9cdd8" strokeWidth={1} />
          <text x="58" y="32" textAnchor="end" className="preview-axis">+X</text>
          <text x="40" y="56" className="preview-axis">+Y</text>
          <path d={arrowPath(sentAs(processor))} {...arrow} />
        </svg>
        Sent as
      </span>
    </div>
  )
}

export function TrackballTab({ keyboard, store, busy, revision }: Props) {
  const { data: processors, write } = useDeviceData(store, revision, loadProcessors)
  const layers = layerLabels(keyboard)

  if (!processors || processors.length === 0) {
    return (
      <div className="body">
        <main className="panel main center">
          <p className="help">{processors ? 'This keyboard has no trackball settings to change.' : 'Reading trackball settings…'}</p>
        </main>
      </div>
    )
  }

  const change = <K extends ProcessorSetting>(id: number, setting: K, value: ProcessorSettings[K]) =>
    write(async (session) => {
      await api(session).set(id, setting, value)
      store.markPending(RIP_IDENTIFIER, String(id))
    })
  const reset = (id: number) =>
    write(async (session) => {
      await api(session).reset(id)
      // A reset is stored at once; the other card may still hold an edit.
      store.clearPending(RIP_IDENTIFIER, String(id))
      store.bumpRevision()
    })

  return (
    <div className="body">
      <main className="panel main">
        <ScreenHead title="Trackball">Roll the ball while you change a value. Applies at once. Save keeps it after a restart.</ScreenHead>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-x-[14px] gap-y-0">
          {processors.map((processor) => (
            <section key={processor.id} aria-label={humanize(processor.name)} className="card !grid row-span-6 min-w-0 grid-rows-subgrid">
              <div className="hstack">
                <h2>{humanize(processor.name)}</h2>
                <span className="ml-auto">
                  <ResetButton disabled={busy} onConfirm={() => void reset(processor.id)} />
                </span>
              </div>

              <Section title="Speed">
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                  <NumberField label="Multiply by" value={processor.scaleMultiplier} min={1} max={65535} disabled={busy} onCommit={(value) => void change(processor.id, 'scaleMultiplier', value)} />
                  <NumberField label="Divide by" value={processor.scaleDivisor} min={1} max={65535} disabled={busy} onCommit={(value) => void change(processor.id, 'scaleDivisor', value)} />
                  <span className="mono leading-[38px] font-semibold">= {ratio(processor)}</span>
                </div>
              </Section>

              <Section title="Direction">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="stack min-w-[220px] flex-1">
                    <Switch label="Swap left-right with up-down" checked={processor.xySwapEnabled} disabled={busy} onChange={(value) => void change(processor.id, 'xySwapEnabled', value)} />
                    <Switch label="Reverse left-right" checked={processor.xInvert} disabled={busy} onChange={(value) => void change(processor.id, 'xInvert', value)} />
                    <Switch label="Reverse up-down" checked={processor.yInvert} disabled={busy} onChange={(value) => void change(processor.id, 'yInvert', value)} />
                    <div className="max-w-[160px]">
                      <NumberField label="Rotate by" unit="degrees" value={processor.rotationDegrees} min={-360} max={360} disabled={busy} onCommit={(value) => void change(processor.id, 'rotationDegrees', value)} />
                    </div>
                  </div>
                  <DirectionPreview processor={processor} />
                </div>
                {processor.xyToScrollEnabled && processor.xySwapEnabled && <p className="help">Swap has no effect while movement turns into scrolling.</p>}
              </Section>

              <Section title="Scrolling">
                <Switch label="Turn movement into scrolling" checked={processor.xyToScrollEnabled} disabled={busy} onChange={(value) => void change(processor.id, 'xyToScrollEnabled', value)} />
              </Section>

              <LayerPicker
                label="Active on layers"
                hint={processor.activeLayers === 0 ? 'None chosen: it runs on every layer.' : 'Runs only while one of these is active.'}
                mask={processor.activeLayers}
                layers={layers}
                disabled={busy}
                onChange={(mask) => void change(processor.id, 'activeLayers', mask)}
              />

              <Section title="While the ball moves">
                <Switch label="Switch to a layer" checked={processor.tempLayerEnabled} disabled={busy} onChange={(value) => void change(processor.id, 'tempLayerEnabled', value)} />
                {processor.tempLayerEnabled ? (
                  <>
                    <SelectField
                      label="Layer"
                      value={processor.tempLayerLayer}
                      options={layers.map((layer) => ({ value: layer.id, label: layer.label }))}
                      disabled={busy}
                      onChange={(value) => void change(processor.id, 'tempLayerLayer', value)}
                    />
                    <div className="two">
                      <NumberField label="Switch after" unit="ms" value={processor.tempLayerActivationDelayMs} min={0} max={60000} disabled={busy} onCommit={(value) => void change(processor.id, 'tempLayerActivationDelayMs', value)} />
                      <NumberField label="Switch back after" unit="ms" value={processor.tempLayerDeactivationDelayMs} min={0} max={60000} disabled={busy} onCommit={(value) => void change(processor.id, 'tempLayerDeactivationDelayMs', value)} />
                    </div>
                  </>
                ) : (
                  <span className="help">Turn it on to hold a layer for as long as the ball keeps moving.</span>
                )}
              </Section>
            </section>
          ))}
        </div>
      </main>
      {hasSensorSettings(keyboard.subsystems) && <SensorSettings store={store} busy={busy} revision={revision} />}
    </div>
  )
}
