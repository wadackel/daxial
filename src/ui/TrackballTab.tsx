import { useEffect, useRef, useState } from 'react'
import { pointerModeList, sensorResolution, trackballApi as api } from '../app/features'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { isModeSlot } from '../keymap/params'
import {
  ACCELERATION_OFF,
  accelerates,
  type AccelerationSetting,
  type AccelerationSettings,
  conditionOf,
  DAX_POINTER_IDENTIFIER,
  type Mode,
  type ModeCondition,
  type ModeSetting,
  type ModeSettings,
  type MouseLayerSetting,
  MODE_NAME_BYTES,
  type MouseLayerSettings,
  nameMode,
  nameProblem,
  type PointerModes,
  resetMode,
  resetMouseLayer,
  writeAcceleration,
  writeMode,
  writeMouseLayer,
} from '../subsystems/dax-pointer'
import { type DaxSettingsApi, DaxSettingsError, DaxSettingsErrorCode } from '../subsystems/dax-settings'
import { hasSensorSettings } from '../subsystems/dax-trackball'
import { type Jump, type LayerLabel, layerLabels } from './context'
import { accelerationWords, type SpeedUnit, speedUnit, times } from './acceleration'
import { AccelerationPreview } from './AccelerationPreview'
import { ArrowIcon, TrackballIcon } from './icons'
import { Body, EmptyNote, Inspector, LayerPicker, NumberField, PanelToggle, Rail, RailGroup, RailItem, ResetButton, ScreenHead, Section, Segmented, SelectField, Switch, TextField } from './kit'
import { rowAfterDelete, useFocusRailRow } from './rail-focus'
import { SensorSettings } from './SensorSettings'
import { loadOtherBindings, slotUses } from './slot-users'
import { cleanName, tooLongFor } from './text'
import { SENSOR_MOVE, sentAs } from './trackball-preview'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  revision: number
  /** A mode to show, by slot, asked for from outside the screen. */
  jump?: Jump
}

const APPLIES = 'Applies at once. Save keeps it after a restart.'

const loadCallers = (session: DeviceSession) => loadOtherBindings(session, { macros: true })

const ratio = (mode: ModeSettings) => times(mode.scaleMultiplier / mode.scaleDivisor)

/** The factor fast movement gets when acceleration is turned on from off. */
const FAST_PERCENT_ON = 200

const layerNames = (mask: number, layers: LayerLabel[]) => layers.filter((layer) => Math.floor(mask / 2 ** layer.id) % 2 === 1).map((layer) => layer.label)

/** When the mode is on by itself, in a few words. */
function conditionWords(mode: Mode, layers: LayerLabel[]): string {
  switch (conditionOf(mode)) {
    case 'always':
      return 'always on'
    case 'layers':
      return `on ${layerNames(mode.activeLayers, layers).join(', ') || 'chosen layers'}`
    case 'called':
      return 'when called'
  }
}

/** A gesture is read after the mode in slot 0 only. A rename keeps the slot, so the mode is named as it is now, not as it comes. */
function gestureOrder(modes: Mode[]): string {
  const first = modes.find((mode) => mode.slot === 0)
  return first ? `A gesture is read before any mode but ${first.name}, so it keeps its size.` : 'A gesture is read before any mode, so it keeps its size.'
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
 * What one movement of the sensor is sent as, in the mode's own numbers. It says nothing about where
 * the pointer goes or which way a page scrolls: that depends on how the sensor is mounted and on what
 * the output codes drive, and the app knows neither.
 */
function DirectionPreview({ mode }: { mode: ModeSettings }) {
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
          <path d={arrowPath(sentAs(mode))} {...arrow} />
        </svg>
        Sent as
      </span>
    </div>
  )
}

/**
 * Why a typed name cannot be given to the mode in `slot` (null for a new one), checked as `cleanName`
 * writes it. The other names are cleaned too, so one written before names were cleaned still counts.
 */
function modeNameProblem(typed: string, slot: number | null, { modes, reserved }: PointerModes) {
  const cleaned = <T extends { name: string }>(each: T) => ({ ...each, name: cleanName(each.name) })
  return tooLongFor(MODE_NAME_BYTES)(typed) ?? nameProblem(cleanName(typed), slot, { modes: modes.map(cleaned), reserved: reserved.map(cleaned) })
}

/** A mode needs its name first, so the row opens a field, as New macro does. */
function NewMode(props: { modes: PointerModes; full: boolean; busy: boolean; onCreate: (name: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  // Closing the field with Escape gives the focus back to the row that opened it.
  const closed = useRef(false)
  useEffect(() => {
    if (open || !closed.current) return
    closed.current = false
    opener.current?.focus()
  }, [open])
  const problem = name === '' ? null : modeNameProblem(name, null, props.modes)
  if (props.full) return <span className="help px-3 pt-2">The keyboard holds no more modes. Delete one to make room.</span>
  if (!open) {
    return (
      <button ref={opener} type="button" aria-expanded={false} className="row add" onClick={() => setOpen(true)}>
        + New mode
      </button>
    )
  }
  return (
    <form
      className="field px-3 pt-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (name === '' || problem) return
        void props.onCreate(cleanName(name)).then((created) => {
          if (!created) return
          setName('')
          setOpen(false)
        })
      }}
    >
      <label htmlFor="new-mode-name" className="label">
        New mode
      </label>
      <div className="hstack">
        <input
          id="new-mode-name"
          value={name}
          placeholder="Name"
          autoFocus
          disabled={props.busy}
          aria-invalid={problem !== null}
          aria-describedby="new-mode-hint"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            setName('')
            closed.current = true
            setOpen(false)
          }}
          className="control min-w-0"
        />
        <button type="submit" disabled={props.busy || name === '' || problem !== null} className="btn primary !h-[38px] !px-3">
          Create
        </button>
      </div>
      <span id="new-mode-hint" className={problem ? 'err' : 'help'}>
        {problem ?? 'It starts off unless something calls it, at ×1, so making it changes nothing yet.'}
      </span>
    </form>
  )
}

type View = { kind: 'mode'; slot: number } | { kind: 'mouse-layer' } | { kind: 'sensor' }

/** What a jump to this screen asks for to show the mouse layer rather than a mode: no slot is negative. */
export const MOUSE_LAYER_JUMP = -1

export function TrackballTab({ keyboard, store, busy, revision, jump }: Props) {
  const { data, write } = useDeviceData(store, revision, pointerModeList)
  const { data: callers } = useDeviceData(store, revision, loadCallers)
  const { data: cpi } = useDeviceData(store, revision, sensorResolution)
  const [view, setView] = useState<View | null>(null)
  // A mode whose acceleration was turned on or edited stays on while its factors are typed back to
  // 100 %, which is the same as off, until it is turned off or reset, or a Save or a Discard brings a
  // new revision.
  const [keptOn, setKeptOn] = useState<{ slots: number[]; revision: number }>({ slots: [], revision })
  // "On layers" chosen for a mode without a layer writes nothing until one is ticked. A Save or a
  // Discard, which brings a new revision, ends it, so the control shows what the keyboard holds again.
  const [choosingLayers, setChoosingLayers] = useState<{ slot: number; revision: number } | null>(null)
  const [jumped, setJumped] = useState(0)
  if (jump && jump.nonce !== jumped) {
    setJumped(jump.nonce)
    setView(jump.id === MOUSE_LAYER_JUMP ? { kind: 'mouse-layer' } : { kind: 'mode', slot: jump.id })
    setChoosingLayers(null)
  }
  const focusRail = useFocusRailRow()
  const layers = layerLabels(keyboard)

  if (!data || !('modes' in data)) {
    return (
      <Body>
        <main className="panel main center">
          {data ? <p className="err max-w-[480px] text-center">{data.problem}</p> : <p className="help">Reading trackball settings…</p>}
        </main>
      </Body>
    )
  }

  const sensor = hasSensorSettings(keyboard.subsystems)
  const current: View =
    view?.kind === 'mode' && data.modes.some((mode) => mode.slot === view.slot)
      ? view
      : view?.kind === 'mouse-layer' || (view?.kind === 'sensor' && sensor)
        ? view
        : data.modes[0]
          ? { kind: 'mode', slot: data.modes[0].slot }
          : { kind: 'mouse-layer' }
  const mode = current.kind === 'mode' ? data.modes.find((each) => each.slot === current.slot) : undefined
  const select = (next: View | null) => {
    setView(next)
    setChoosingLayers(null)
  }
  const choosing = (slot: number) => choosingLayers?.slot === slot && choosingLayers.revision === revision

  /**
   * Every change, making, renaming and deleting a mode included, stays in RAM until the shared Save.
   * `change` is handed the modes as the keyboard holds them when it runs.
   */
  const run = (change: (settings: DaxSettingsApi, held: PointerModes | undefined) => Promise<void>) =>
    write(async (session, current) => {
      const settings = api(session)
      try {
        await change(settings, current && 'modes' in current ? current : undefined)
        return true
      } catch (error) {
        // The keyboard checks a name as the app does; a refusal means another mode took it meanwhile.
        if (error instanceof DaxSettingsError && error.code === DaxSettingsErrorCode.INVALID) throw new Error('The keyboard refused that value. Another mode may have the name already.')
        throw error
      } finally {
        // A change of several writes that failed partway left the first ones in RAM, for Save to keep.
        if (settings.changed) store.markPending(DAX_POINTER_IDENTIFIER)
      }
    })
  const heldMode = (held: PointerModes | undefined, target: Mode) => held?.modes.find((each) => each.slot === target.slot) ?? target
  const change = <K extends ModeSetting>(slot: number, setting: K, value: ModeSettings[K]) => void run((settings) => writeMode(settings, slot, setting, value))
  const keepOn = (slot: number, on: boolean) =>
    setKeptOn((kept) => {
      const others = kept.revision === revision ? kept.slots.filter((each) => each !== slot) : []
      return { slots: on ? [...others, slot] : others, revision }
    })
  const changeAcceleration = <K extends AccelerationSetting>(slot: number, setting: K, value: AccelerationSettings[K]) => {
    keepOn(slot, true)
    void run((settings) => writeAcceleration(settings, slot, setting, value))
  }
  const speed: SpeedUnit = speedUnit(cpi?.value ?? null)
  const accelerationOn = (target: Mode) => !!target.acceleration && (accelerates(target.acceleration) || (keptOn.revision === revision && keptOn.slots.includes(target.slot)))
  /** On from off speeds up fast movement; off puts both factors back at 100 %. */
  const turnAcceleration = (target: Mode, on: boolean) => {
    keepOn(target.slot, on)
    void run(async (settings, held) => {
      const now = heldMode(held, target).acceleration
      if (!now) return
      if (on) {
        if (!accelerates(now)) await writeAcceleration(settings, target.slot, 'fastPercent', FAST_PERCENT_ON)
        return
      }
      if (now.slowPercent !== ACCELERATION_OFF) await writeAcceleration(settings, target.slot, 'slowPercent', ACCELERATION_OFF)
      if (now.fastPercent !== ACCELERATION_OFF) await writeAcceleration(settings, target.slot, 'fastPercent', ACCELERATION_OFF)
    })
  }
  const changeMouseLayer = <K extends MouseLayerSetting>(setting: K, value: MouseLayerSettings[K]) => void run((settings) => writeMouseLayer(settings, setting, value))
  const setCondition = (target: Mode, condition: ModeCondition) => {
    const opensPicker = condition === 'layers' && target.activeLayers === 0
    setChoosingLayers(opensPicker ? { slot: target.slot, revision } : null)
    if (opensPicker || condition === conditionOf(target)) return
    if (condition === 'called') return change(target.slot, 'calledOnly', true)
    void run(async (settings, held) => {
      const now = heldMode(held, target)
      if (condition === 'always' && now.activeLayers !== 0) await writeMode(settings, target.slot, 'activeLayers', 0)
      if (now.calledOnly) await writeMode(settings, target.slot, 'calledOnly', false)
    })
  }
  /**
   * The first layer ticked while choosing them also writes the condition, so the mode turns on there.
   * Choosing ends once the write is over: ended at the tick, the picker would go while the write waits.
   */
  const setLayers = (target: Mode, mask: number) =>
    void run(async (settings, held) => {
      await writeMode(settings, target.slot, 'activeLayers', mask)
      if (mask !== 0 && heldMode(held, target).calledOnly) await writeMode(settings, target.slot, 'calledOnly', false)
    }).finally(() => setChoosingLayers(null))

  const uses = (slot: number) => slotUses({ keyboard, layers, others: callers, macros: callers?.macros, matches: isModeSlot, slot })
  /** What turns the mode on, as sentences. */
  const turnedOnBy = (target: Mode) => {
    const { keys, others } = uses(target.slot)
    const own =
      conditionOf(target) === 'always'
        ? 'It is always on.'
        : conditionOf(target) === 'layers'
          ? `It is on while ${layerNames(target.activeLayers, layers).join(' or ')} is active.`
          : 'It is off unless something calls it.'
    const calls = [keys === '' ? '' : `Keys that call it: ${keys}.`, others.length === 0 ? '' : `${keys === '' ? 'Called' : 'Also called'} by ${others.join(', ')}.`].filter(Boolean).join(' ')
    if (!callers) return `${own} ${calls} Reading what else calls it…`.replace(/\s+/g, ' ')
    if (calls === '' && conditionOf(target) === 'called') return 'Nothing turns it on yet: no key calls it.'
    return [own, calls].filter(Boolean).join(' ')
  }
  /** Why the mode cannot be deleted now, or '' when it can. */
  const stillCalled = (slot: number) => {
    const { keys, keyCount, others } = uses(slot)
    // Deleting frees the mode's number for the next one made, and whatever still called it would call that one.
    if (!callers) return 'Reading what calls this mode…'
    if (callers.unread.length) return `The keyboard would not list its ${callers.unread.join(' and ')}, so what calls this mode is not known. Open the screen again to retry.`
    if (keyCount === 0 && others.length === 0) return ''
    const byKeys = keyCount === 0 ? '' : keyCount === 1 ? `A key still calls it (${keys}). ` : `Keys still call it (${keys}). `
    return `${byKeys}${others.length === 0 ? '' : `Still called by ${others.join(', ')}. `}Give ${keyCount + others.length === 1 ? 'it' : 'them'} something else first.`
  }

  const total = data.modes.length + data.free.length
  const { mouseLayer } = data

  return (
    <Body>
      <Rail label="Trackball" wide>
        <RailGroup title={`Modes · ${data.modes.length} of ${total}`}>
          {data.modes.map((each) => (
            <RailItem key={each.slot} selected={current.kind === 'mode' && current.slot === each.slot} onSelect={() => select({ kind: 'mode', slot: each.slot })} detail={`${ratio(each)} · ${conditionWords(each, layers)}`}>
              {each.name}
            </RailItem>
          ))}
          <NewMode
            modes={data}
            full={data.free.length === 0}
            busy={busy}
            onCreate={async (name) => {
              const slot = data.free[0]
              const done = await run((settings) => nameMode(settings, slot, name))
              if (!done) return false
              select({ kind: 'mode', slot })
              focusRail()
              return true
            }}
          />
        </RailGroup>
        <RailGroup title="All modes">
          <RailItem selected={current.kind === 'mouse-layer'} onSelect={() => select({ kind: 'mouse-layer' })} detail={mouseLayer.enabled ? `${layers.find((layer) => layer.id === mouseLayer.layer)?.label ?? `Layer ${mouseLayer.layer}`} while the ball moves` : 'Off'}>
            Mouse layer
          </RailItem>
          {sensor && (
            <RailItem selected={current.kind === 'sensor'} onSelect={() => select({ kind: 'sensor' })} detail="Resolution">
              Sensor
            </RailItem>
          )}
        </RailGroup>
      </Rail>

      {current.kind === 'sensor' && <SensorSettings store={store} busy={busy} revision={revision} />}

      {current.kind === 'mouse-layer' && (
        <main className="panel main" aria-label="Mouse layer">
          <ScreenHead title="Mouse layer">A layer the keyboard switches to while the ball moves, whichever modes are on. {APPLIES}</ScreenHead>
          <div className="stack max-w-[520px]">
            <Switch label="Switch to a layer while the ball moves" checked={mouseLayer.enabled} disabled={busy} onChange={(value) => changeMouseLayer('enabled', value)} />
            {mouseLayer.enabled && (
              <>
                <SelectField
                  label="Layer"
                  value={mouseLayer.layer}
                  options={layers.map((layer) => ({ value: layer.id, label: layer.label }))}
                  hint={mouseLayer.layer === 0 ? 'The first layer is always active, so switching to it changes nothing. Choose the layer for the mouse.' : undefined}
                  disabled={busy}
                  onChange={(value) => changeMouseLayer('layer', value)}
                />
                <div className="two">
                  <NumberField label="Switch after" unit="ms" value={mouseLayer.activationDelayMs} {...mouseLayer.ranges.activationDelayMs} hint="Movement this soon after a key press does not switch." disabled={busy} onCommit={(value) => changeMouseLayer('activationDelayMs', value)} />
                  <NumberField label="Switch back after" unit="ms" value={mouseLayer.deactivationDelayMs} {...mouseLayer.ranges.deactivationDelayMs} hint="Once the ball stops." disabled={busy} onCommit={(value) => changeMouseLayer('deactivationDelayMs', value)} />
                </div>
              </>
            )}
            <p className="help">
              A key bound on that layer, a modifier, or a key that calls a mode keeps the layer; any other key leaves it. While a key holds or toggles a mode on, the layer stays after the ball stops, so a
              click after a pause still lands on it.
            </p>
          </div>
          {mouseLayer.written && (
            <div className="hstack mt-auto flex-wrap pt-2">
              <ResetButton disabled={busy} onReset={() => run((settings) => resetMouseLayer(settings))} />
              <span className="help">Reset turns the mouse layer off, with the delays the firmware comes with.</span>
            </div>
          )}
        </main>
      )}

      {current.kind === 'mode' && !mode && (
        <main className="panel main center">
          <PanelToggle side="rail" />
          <EmptyNote icon={<TrackballIcon size={20} />} title="No modes yet" className="max-w-[420px] text-center">
            <span className="help">A mode changes the ball's speed or direction while a key calls it. Name one under New mode on the left to start.</span>
          </EmptyNote>
        </main>
      )}

      {mode && (
        <>
          <main className="panel main" aria-label={`Mode ${mode.name}`}>
            <ScreenHead title={mode.name}>
              Roll the ball while you change a value. To call it from a key, a combo, an encoder turn or a gesture, give it Hold Pointer Mode or Toggle Pointer Mode and choose{' '}
              <strong className="text-fg">{mode.name}</strong>.
            </ScreenHead>
            <div className="stack max-w-[680px]">
              <TextField
                key={mode.slot}
                label="Name"
                value={mode.name}
                disabled={busy}
                hint={`${APPLIES} Whatever calls the mode keeps calling it.`}
                check={(typed) => modeNameProblem(typed, mode.slot, data)}
                onCommit={(typed) => {
                  const name = cleanName(typed)
                  if (name !== mode.name) void run((settings) => nameMode(settings, mode.slot, name))
                }}
              />
              <Section title="What turns it on">
                <p className="help">{turnedOnBy(mode)}</p>
              </Section>
              <Section title="What it does">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="mono text-[22px] font-semibold">{ratio(mode)}</span>
                  <DirectionPreview mode={mode} />
                  {mode.acceleration && accelerationOn(mode) && (
                    <>
                      <AccelerationPreview settings={mode.acceleration} speed={speed} />
                      <span className="sr-only">Acceleration: {accelerationWords(mode.acceleration, speed)}</span>
                    </>
                  )}
                </div>
                <p className="help">Every mode that is on applies, in this list's order: speeds multiply. {gestureOrder(data.modes)}</p>
              </Section>
            </div>
            <div className="hstack mt-auto flex-wrap pt-2">
              {mode.builtIn ? (
                mode.written && (
                  <>
                    <ResetButton
                      disabled={busy}
                      onReset={() => {
                        setChoosingLayers(null)
                        keepOn(mode.slot, false)
                        return run((settings) => resetMode(settings, mode.slot)).then((done) => done && focusRail())
                      }}
                    />
                    <span className="help">Reset brings back the values the firmware comes with. A mode that comes with the firmware cannot be deleted.</span>
                  </>
                )
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || stillCalled(mode.slot) !== ''}
                    onClick={() => {
                      const next = rowAfterDelete(data.modes, data.modes.indexOf(mode))
                      keepOn(mode.slot, false)
                      void run((settings) => resetMode(settings, mode.slot)).then((done) => {
                        if (!done) return
                        select(next ? { kind: 'mode', slot: next.slot } : null)
                        focusRail()
                      })
                    }}
                  >
                    Delete
                  </button>
                  <span className="help">{stillCalled(mode.slot) || APPLIES}</span>
                </>
              )}
            </div>
          </main>
          <Inspector label={mode.name} title={mode.name} subtitle="Speed, acceleration, direction and when it is on" selection={mode.slot} footer={<span>{APPLIES}</span>}>
            <Section title="Speed">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                <NumberField label="Multiply by" value={mode.scaleMultiplier} {...mode.ranges.scaleMultiplier} disabled={busy} onCommit={(value) => change(mode.slot, 'scaleMultiplier', value)} />
                <NumberField label="Divide by" value={mode.scaleDivisor} {...mode.ranges.scaleDivisor} disabled={busy} onCommit={(value) => change(mode.slot, 'scaleDivisor', value)} />
                <span className="mono leading-[38px] font-semibold">= {ratio(mode)}</span>
              </div>
              <span className="help">Applies to scrolling as well as to the pointer.</span>
            </Section>

            {mode.acceleration && (
              <Section title="Acceleration">
                <Switch label="Accelerate" checked={accelerationOn(mode)} disabled={busy} onChange={(on) => turnAcceleration(mode, on)} />
                {accelerationOn(mode) && (
                  <>
                    <div className="two">
                      <NumberField label="Slow" unit="%" value={mode.acceleration.slowPercent} {...mode.acceleration.ranges.slowPercent} disabled={busy} onCommit={(value) => changeAcceleration(mode.slot, 'slowPercent', value)} />
                      <NumberField label="Fast" unit="%" value={mode.acceleration.fastPercent} {...mode.acceleration.ranges.fastPercent} disabled={busy} onCommit={(value) => changeAcceleration(mode.slot, 'fastPercent', value)} />
                    </div>
                    <Segmented
                      label="Curve"
                      value={mode.acceleration.curve}
                      options={[
                        { value: 'smooth', label: 'Smooth' },
                        { value: 'linear', label: 'Linear' },
                      ]}
                      disabled={busy}
                      onChange={(curve) => changeAcceleration(mode.slot, 'curve', curve)}
                    />
                  </>
                )}
              </Section>
            )}

            <Section title="Direction">
              <Switch label="Swap left-right with up-down" checked={mode.xySwapEnabled} disabled={busy} onChange={(value) => change(mode.slot, 'xySwapEnabled', value)} />
              <Switch label="Reverse left-right" checked={mode.xInvert} disabled={busy} onChange={(value) => change(mode.slot, 'xInvert', value)} />
              <Switch label="Reverse up-down" checked={mode.yInvert} disabled={busy} onChange={(value) => change(mode.slot, 'yInvert', value)} />
              <div className="max-w-[160px]">
                <NumberField label="Rotate by" unit="degrees" value={mode.rotationDegrees} {...mode.ranges.rotationDegrees} disabled={busy} onCommit={(value) => change(mode.slot, 'rotationDegrees', value)} />
              </div>
              <Switch label="Turn movement into scrolling" checked={mode.xyToScrollEnabled} disabled={busy} onChange={(value) => change(mode.slot, 'xyToScrollEnabled', value)} />
              {mode.xyToScrollEnabled && mode.xySwapEnabled && <p className="help">Swap has no effect while movement turns into scrolling.</p>}
            </Section>

            <Section title="When it is on">
              <Segmented
                label="By itself"
                value={choosing(mode.slot) ? 'layers' : conditionOf(mode)}
                options={[
                  { value: 'always', label: 'Always' },
                  { value: 'layers', label: 'On layers' },
                  { value: 'called', label: 'When called' },
                ]}
                disabled={busy}
                onChange={(condition) => setCondition(mode, condition)}
              />
              {(conditionOf(mode) === 'layers' || choosing(mode.slot)) && (
                <LayerPicker label="Layers" hint="On while one of these is active." mask={mode.activeLayers} layers={layers} disabled={busy} onChange={(mask) => setLayers(mode, mask)} />
              )}
              <span className="help">Anything that calls the mode turns it on in addition, whatever is chosen here.</span>
            </Section>
          </Inspector>
        </>
      )}
    </Body>
  )
}
