import { useEffect, useRef, useState } from 'react'
import { forgetReads, pointerModeList, sensorResolution, sensorSettings, trackballApi as api } from '../app/features'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { isModeSlot } from '../keymap/params'
import {
  type AccelerationCurve,
  conditionOf,
  type Mode,
  type ModeCondition,
  type ModeSetting,
  type ModeSettings,
  type MouseLayerSetting,
  MODE_NAME_BYTES,
  type MouseLayerSettings,
  nameMode,
  nameProblem,
  listPointerModes,
  type PointerModes,
  resetMode,
  resetMouseLayer,
  writeAcceleration,
  writeMode,
  writeMouseLayer,
} from '../subsystems/dax-pointer'
import { type DaxSettingsApi, DaxSettingsError, DaxSettingsErrorCode } from '../subsystems/dax-settings'
import { readResolution, resetResolution, writeResolution } from '../subsystems/dax-trackball'
import { useUntilSettled } from './until-settled'
import { type Jump, type LayerLabel, layerLabels } from './context'
import { reveal } from './drawer-focus'
import { TrackballIcon } from './icons'
import { Body, EmptyNote, Inspector, LayerPicker, Main, NameForm, NumberField, Rail, RailGroup, RailItem, ResetButton, Section, Segmented, SelectField, Switch, TextField } from './kit'
import { type FastBeforeOff, SpeedFields, SpeedGraph } from './ModeSpeed'
import { baseOf, keepOthers, plan, rangeText, readsOff, type Sensor, type SpeedTarget, type SpeedValues, type SpeedWrite } from './pointer-speed'
import { rowAfterDelete, useFocusRailRow } from './rail-focus'
import { loadOtherBindings, slotUses } from './slot-users'
import { cleanName, tooLongFor } from './text'
import { sentAs } from './trackball-preview'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  revision: number
  /** A mode to show, by slot, asked for from outside the screen. */
  jump?: Jump
  /**
   * By slot, the Fast and Fast from each mode had before its acceleration was switched off in this
   * visit. Kept off the screen, so it outlives leaving it; a Reset of the mode forgets its own.
   */
  fastBeforeOff: ReadonlyMap<number, FastBeforeOff> | null
  onFastBeforeOff: (next: ReadonlyMap<number, FastBeforeOff>) => void
}

const APPLIES = 'Applies at once. Save keeps it after a restart.'

const loadCallers = (session: DeviceSession) => loadOtherBindings(session, { macros: true })

/** A ratio to three significant digits, for a keyboard that lists no sensor resolution to give speeds by. */
const ratio = (mode: ModeSettings) => `×${Number((mode.scaleMultiplier / mode.scaleDivisor).toPrecision(3))}`

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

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
 * What one movement of the sensor is sent as, in the mode's own numbers, at the size of a line of text.
 * It says nothing about where the pointer goes or which way a page scrolls: that depends on how the
 * sensor is mounted and on what the output codes drive, and the app knows neither.
 */
function DirectionArrow({ mode }: { mode: ModeSettings }) {
  return (
    <svg viewBox="0 0 72 72" width="24" height="24" aria-hidden="true" className="shrink-0">
      <rect x="3" y="3" width="66" height="66" rx="12" fill="#fff" stroke="#c9cdd8" strokeWidth={4} />
      <path d={arrowPath(sentAs(mode))} fill="none" stroke="#1b1d27" strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** The direction settings in a few words. */
function directionWords(mode: ModeSettings) {
  const parts = [
    mode.xyToScrollEnabled ? 'Turned into scrolling' : '',
    mode.xySwapEnabled && !mode.xyToScrollEnabled ? 'Axes swapped' : '',
    mode.xInvert ? 'Left-right reversed' : '',
    mode.yInvert ? 'Up-down reversed' : '',
    mode.rotationDegrees ? `Rotated ${mode.rotationDegrees}°` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(', ') : 'As the sensor reports it'
}

/** Shows an inspector section and focuses its first control, opening the inspector where a narrow window hides it. */
function editSection(title: string) {
  const section = document.querySelector<HTMLElement>(`.insp section[aria-label="${title}"]`)
  const control = section?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled]), [tabindex="0"]')
  if (!section || !control) return
  reveal(control)
  section.scrollIntoView?.({ block: 'nearest' })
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
  const opener = useRef<HTMLButtonElement>(null)
  // Closing the field with Escape gives the focus back to the row that opened it.
  const closed = useRef(false)
  useEffect(() => {
    if (open || !closed.current) return
    closed.current = false
    opener.current?.focus()
  }, [open])
  if (props.full) return <span className="help px-3 pt-2">The keyboard holds no more modes. Delete one to make room.</span>
  if (!open) {
    return (
      <button ref={opener} type="button" aria-expanded={false} className="row add" onClick={() => setOpen(true)}>
        + New mode
      </button>
    )
  }
  return (
    <NameForm
      label="New mode"
      submit="Create"
      hint="It starts off unless something calls it, at the speed of the modes that are always on, so making it changes nothing yet."
      check={(typed) => modeNameProblem(typed, null, props.modes)}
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

type View = { kind: 'mode'; slot: number } | { kind: 'mouse-layer' }

/** What a jump to this screen asks for to show the mouse layer rather than a mode: no slot is negative. */
export const MOUSE_LAYER_JUMP = -1

export function TrackballTab({ keyboard, store, busy, revision, jump, fastBeforeOff, onFastBeforeOff }: Props) {
  const { data, write } = useDeviceData(store, revision, pointerModeList)
  const { data: callers } = useDeviceData(store, revision, loadCallers)
  const { data: resolution } = useDeviceData(store, revision, sensorResolution)
  const [view, setView] = useState<View | null>(null)
  // "On layers" chosen for a mode without a layer writes nothing until one is ticked.
  const [choosingLayers, setChoosingLayers] = useUntilSettled<{ slot: number }>(revision)
  // By slot, the curve last chosen for a mode, shown while its factors read as Off: Fast set equal to
  // Slow leaves 100 and 100, and the fields stay until Acceleration is switched off.
  const [heldCurves, setHeldCurves] = useUntilSettled<ReadonlyMap<number, AccelerationCurve>>(revision)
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
        <Main center>
          {data ? <p className="err max-w-[480px] text-center">{data.problem}</p> : <p className="help">Reading trackball settings…</p>}
        </Main>
      </Body>
    )
  }

  const sensor: Sensor | null = resolution ? { value: resolution.value, min: resolution.min, max: resolution.max } : null
  const current: View =
    view?.kind === 'mode' && data.modes.some((mode) => mode.slot === view.slot)
      ? view
      : view?.kind === 'mouse-layer'
        ? view
        : data.modes[0]
          ? { kind: 'mode', slot: data.modes[0].slot }
          : { kind: 'mouse-layer' }
  const mode = current.kind === 'mode' ? data.modes.find((each) => each.slot === current.slot) : undefined
  const select = (next: View | null) => {
    setView(next)
    setChoosingLayers(null)
  }
  const choosing = (slot: number) => choosingLayers?.slot === slot

  /**
   * Every change, making, renaming and deleting a mode included, stays in RAM until the shared Save.
   * `change` is handed the modes as the keyboard holds them when it runs.
   */
  const run = (change: (settings: DaxSettingsApi, held: PointerModes | undefined, sensorApi: () => DaxSettingsApi) => Promise<void>) =>
    write(async (session, current) => {
      const settings = api(session)
      // Opened only by a change that writes the sensor, so its own changes are what mark it unsaved.
      const sensorClient: { api: DaxSettingsApi | null } = { api: null }
      try {
        await change(settings, current && 'modes' in current ? current : undefined, () => (sensorClient.api ??= sensorSettings(session)))
        return true
      } catch (error) {
        // The keyboard checks a name as the app does; a refusal means another mode took it meanwhile.
        if (error instanceof DaxSettingsError && error.code === DaxSettingsErrorCode.INVALID) throw new Error('The keyboard refused that value. Another mode may have the name already.')
        throw error
      } finally {
        if (sensorClient.api?.changed) {
          // The write reads the modes again; the sensor is another read, which every screen shows.
          forgetReads(session)
          await sensorResolution(session)
        }
      }
    })
  const heldMode = (held: PointerModes | undefined, target: Mode) => held?.modes.find((each) => each.slot === target.slot) ?? target
  const change = <K extends ModeSetting>(slot: number, setting: K, value: ModeSettings[K]) => void run((settings) => writeMode(settings, slot, setting, value))
  /** Writes what a speed change asks for: the sensor first, then each mode's values. */
  const writeSpeeds = async (settings: DaxSettingsApi, sensorApi: () => DaxSettingsApi, writes: SpeedWrite[]) => {
    for (const each of writes) {
      if ('sensor' in each) {
        await writeResolution(sensorApi(), each.sensor)
        continue
      }
      for (const [key, value] of Object.entries(each.values) as [keyof SpeedValues, SpeedValues[keyof SpeedValues]][]) {
        if (key === 'scaleMultiplier' || key === 'scaleDivisor') await writeMode(settings, each.slot, key, value as number)
        else await writeAcceleration(settings, each.slot, key, value)
      }
    }
  }
  const bySlot = <T,>(map: ReadonlyMap<number, T> | null, slot: number, value: T | null) => {
    const next = new Map(map ?? [])
    if (value === null) next.delete(slot)
    else next.set(slot, value)
    return next
  }
  const rememberFast = (slot: number, before: FastBeforeOff | null) => onFastBeforeOff(bySlot(fastBeforeOff, slot, before))
  const heldOn = new Set(heldCurves?.keys())
  /** Makes the mode give `target`, from the modes and the sensor as the keyboard holds them when the write runs. */
  const setSpeed = (target: Mode, speed: SpeedTarget) => {
    const before = heldCurves
    const after = bySlot(before, target.slot, speed.off ? null : speed.curve)
    // An edit made with acceleration on holds its curve before the write, so a Fast set equal to Slow keeps
    // its fields through the answer. Switching on from Off waits for the keyboard to take it: held now,
    // the fields of a curve it may refuse would show while the write runs.
    if (speed.off || before?.has(target.slot) || !readsOff(target)) setHeldCurves(after)
    void run(async (settings, held, sensorApi) => {
      if (!held) return
      const cpi = await readResolution(sensorApi())
      await writeSpeeds(settings, sensorApi, plan(heldMode(held, target), held.modes, { value: cpi.value, min: cpi.min, max: cpi.max }, speed, heldOn))
    }).then((done) => setHeldCurves(done ? after : before))
  }
  /**
   * Forgets what was written to the mode. The base mode's reset forgets the sensor's resolution too,
   * which is part of its speed; the other modes then get what keeps their speeds. What the screen kept
   * for the mode goes too once the reset went through, so no value from before it comes back.
   */
  const resetKeeping = (target: Mode) =>
    run(async (settings, held, sensorApi) => {
      const before = held?.modes ?? data.modes
      const keeps = sensor !== null && conditionOf(heldMode(held, target)) === 'always'
      const beforeCpi = keeps ? (await readResolution(sensorApi())).value : 0
      await resetMode(settings, target.slot)
      if (sensor !== null && baseOf(before)?.slot === target.slot) {
        const now = await readResolution(sensorApi())
        if (now.written) await resetResolution(sensorApi())
      }
      if (!keeps) return
      const after = await listPointerModes(settings)
      const afterCpi = (await readResolution(sensorApi())).value
      await writeSpeeds(settings, sensorApi, keepOthers(target.slot, before, beforeCpi, after.modes, afterCpi, heldOn))
    }).then((done) => {
      if (done) {
        setHeldCurves(bySlot(heldCurves, target.slot, null))
        rememberFast(target.slot, null)
      }
      return done
    })
  const changeMouseLayer = <K extends MouseLayerSetting>(setting: K, value: MouseLayerSettings[K]) => void run((settings) => writeMouseLayer(settings, setting, value))
  const setCondition = (target: Mode, condition: ModeCondition) => {
    const opensPicker = condition === 'layers' && target.activeLayers === 0
    setChoosingLayers(opensPicker ? { slot: target.slot } : null)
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
  /** What calls the mode, in one line. */
  const calledBy = (target: Mode) => {
    if (!callers) return 'Reading what calls it…'
    const { keys, others } = uses(target.slot)
    const byKeys = keys === '' ? [] : keys.split(', ').map((each) => each.replace(/^(\d+) on /, (_, count: string) => `${count} ${count === '1' ? 'key' : 'keys'} on `))
    const all = [...byKeys, ...others]
    if (all.length === 0) return conditionOf(target) === 'called' ? 'Nothing calls it yet, so it stays off.' : 'Nothing calls it.'
    return `Called by ${all.join(', ')}.`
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
            <RailItem key={each.slot} selected={current.kind === 'mode' && current.slot === each.slot} onSelect={() => select({ kind: 'mode', slot: each.slot })} detail={`${sensor ? rangeText(each, data.modes, sensor.value, heldOn) : ratio(each)} · ${conditionWords(each, layers)}`}>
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
        </RailGroup>
      </Rail>

      {current.kind === 'mouse-layer' && (
        <Main title="Mouse layer" label="Mouse layer" help={`A layer the keyboard switches to while the ball moves, whichever modes are on. ${APPLIES}`}>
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
        </Main>
      )}

      {current.kind === 'mode' && !mode && (
        <Main center>
          <EmptyNote icon={<TrackballIcon size={20} />} title="No modes yet" className="max-w-[420px] text-center">
            <span className="help">A mode changes the ball's speed or direction while a key calls it. Name one under New mode on the left to start.</span>
          </EmptyNote>
        </Main>
      )}

      {mode && (
        <>
          <Main
            title={mode.name}
            label={`Mode ${mode.name}`}
            help={
              <>
                Roll the ball while you change a value. To call it from a key, a combo, an encoder turn or a gesture, give it Hold Pointer Mode or Toggle Pointer Mode and choose{' '}
                <strong className="text-fg">{mode.name}</strong>.
              </>
            }
          >
            <div className="stack">
              {sensor ? (
                <SpeedGraph mode={mode} modes={data.modes} sensor={sensor} busy={busy} held={heldCurves?.get(mode.slot)} heldOn={heldOn} onSet={(speed) => setSpeed(mode, speed)} />
              ) : (
                <p className="help">This keyboard does not list its sensor's resolution, so its speeds cannot be shown. Update its firmware to set them here.</p>
              )}
              <div className="link-cards">
                <button type="button" className="link-card" onClick={() => editSection('When it is on')}>
                  <span className="caps">What turns it on</span>
                  <span className="link-card-value">{capital(conditionWords(mode, layers))}</span>
                  <span className="help">{calledBy(mode)}</span>
                  <span className="link-card-go" aria-hidden="true">
                    Edit →
                  </span>
                </button>
                <button type="button" className="link-card" onClick={() => editSection('Direction')}>
                  <span className="caps">Direction</span>
                  <span className="link-card-value">
                    <DirectionArrow mode={mode} />
                    {directionWords(mode)}
                  </span>
                  <span className="help">What one move of the sensor is sent as.</span>
                  <span className="link-card-go" aria-hidden="true">
                    Edit →
                  </span>
                </button>
              </div>
            </div>
            <div className="hstack mt-auto flex-wrap pt-2">
              {mode.builtIn ? (
                // The base mode's speed is the sensor's as well, so a written resolution is its to reset.
                (mode.written || (resolution?.written && baseOf(data.modes)?.slot === mode.slot)) && (
                  <>
                    <ResetButton
                      disabled={busy}
                      onReset={() => {
                        setChoosingLayers(null)
                        return resetKeeping(mode).then((done) => done && focusRail())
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
                      void resetKeeping(mode).then((done) => {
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
          </Main>
          <Inspector label={mode.name} title={mode.name} subtitle="Speed, acceleration, direction and when it is on" selection={mode.slot} footer={<span>{APPLIES}</span>}>
            <TextField
              key={mode.slot}
              label="Name"
              value={mode.name}
              disabled={busy}
              hint="Whatever calls the mode keeps calling it."
              check={(typed) => modeNameProblem(typed, mode.slot, data)}
              onCommit={(typed) => {
                const name = cleanName(typed)
                if (name !== mode.name) void run((settings) => nameMode(settings, mode.slot, name))
              }}
            />

            {sensor && (
              <SpeedFields
                mode={mode}
                modes={data.modes}
                sensor={sensor}
                busy={busy}
                held={heldCurves?.get(mode.slot)}
                fastBeforeOff={fastBeforeOff?.get(mode.slot)}
                onFastBeforeOff={(before) => rememberFast(mode.slot, before)}
                onSet={(speed) => setSpeed(mode, speed)}
                gestures={gestureOrder(data.modes)}
              />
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
