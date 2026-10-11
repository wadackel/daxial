import { useEffect, useRef } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { hasSensorSettings } from '../subsystems/dax-trackball'
import { type Processor, type ProcessorSetting, type ProcessorSettings, RIP_IDENTIFIER, RipApi } from '../subsystems/rip'
import { layerLabels } from './context'
import { LayerPicker, NumberField, ResetButton, ScreenHead, Section, SelectField, Switch } from './kit'
import { SensorSettings } from './SensorSettings'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  revision: number
}

const api = (session: DeviceSession) => {
  const channel = session.subsystem(RIP_IDENTIFIER)
  if (!channel) throw new Error('This keyboard has no runtime trackball settings.')
  return new RipApi(channel)
}

const loadProcessors = (session: DeviceSession) => api(session).listProcessors()

/** Three significant digits, so a small ratio still reads as a number: 1/3000 is ×0.000333. */
const ratio = (processor: Processor) => `×${Number((processor.scaleMultiplier / processor.scaleDivisor).toPrecision(3))}`

const humanize = (name: string) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function TrackballTab({ keyboard, store, busy, revision }: Props) {
  const { data: processors, refresh } = useDeviceData(store, revision, loadProcessors)
  const layers = layerLabels(keyboard)
  // The cards edited since the last Save or Discard; the keyboard does not report this per card.
  const edited = useRef(new Set<number>())
  useEffect(() => edited.current.clear(), [revision])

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
    store.use(async (session) => {
      try {
        await api(session).set(id, setting, value)
        edited.current.add(id)
        store.markPending(RIP_IDENTIFIER, {
          save: (current) => api(current).saveAll(),
          discard: (current) => api(current).discardAll(),
        })
      } finally {
        await refresh(session)
      }
    })
  const reset = (id: number) =>
    store.use(async (session) => {
      try {
        await api(session).reset(id)
        // A reset is stored at once. If no other card holds an edit, nothing is left to save.
        edited.current.delete(id)
        if (edited.current.size === 0) store.clearPending(RIP_IDENTIFIER)
      } finally {
        await refresh(session)
      }
    })

  return (
    <div className="body">
      <main className="panel main">
        <ScreenHead title="Trackball">Roll the ball while you change a value: it applies at once, and Save keeps it after a restart.</ScreenHead>
        <div className="flex flex-wrap items-start gap-[14px]">
          {hasSensorSettings(keyboard.subsystems) && <SensorSettings store={store} busy={busy} revision={revision} />}
          {processors.map((processor) => (
            <section key={processor.id} aria-label={humanize(processor.name)} className="card max-w-[520px] min-w-0 flex-[1_1_320px]">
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
                <Switch label="Swap left-right with up-down" checked={processor.xySwapEnabled} disabled={busy} onChange={(value) => void change(processor.id, 'xySwapEnabled', value)} />
                <Switch label="Reverse left-right" checked={processor.xInvert} disabled={busy} onChange={(value) => void change(processor.id, 'xInvert', value)} />
                <Switch label="Reverse up-down" checked={processor.yInvert} disabled={busy} onChange={(value) => void change(processor.id, 'yInvert', value)} />
                <div className="max-w-[160px]">
                  <NumberField label="Rotate by" unit="degrees" value={processor.rotationDegrees} min={-360} max={360} disabled={busy} onCommit={(value) => void change(processor.id, 'rotationDegrees', value)} />
                </div>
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
    </div>
  )
}
