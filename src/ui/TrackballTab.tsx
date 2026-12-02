import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { pointerApi, pointerModeList, trackballApi as api } from '../app/features'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { DeviceSession } from '../device/session'
import { isModeSlot } from '../keymap/params'
import {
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
  resetBaseSpeed,
  resetMode,
  resetMouseLayer,
  type SpeedReport,
  writeBaseCurve,
  writeMode,
  writeModeCurve,
  writeMouseLayer,
} from '../subsystems/dax-pointer'
import { type DaxSettingsApi, DaxSettingsError, DaxSettingsErrorCode } from '../subsystems/dax-settings'
import { CURVE_MAX_POINTS, type Curve, type CurveKind, type CurvePoint, curveSummary, flatten, formatScaled, X_SCALE, yScale, yUnit } from '../subsystems/speed-curve'
import { type Jump, type LayerLabel, layerLabels } from './context'
import { ArrowIcon, TrackballIcon } from './icons'
import { Body, EmptyNote, Inspector, LayerPicker, NumberField, PanelToggle, Rail, RailGroup, RailItem, ResetButton, ScreenHead, Section, Segmented, SelectField, Switch, TextField } from './kit'
import { rowAfterDelete, useFocusRailRow } from './rail-focus'
import { loadOtherBindings, slotUses } from './slot-users'
import { nudged, pointBounds, pointToAdd, stepOf } from './curve-edit'
import { type Behind, CurveGraph } from './SpeedCurve'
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

/** The speed a mode sets, in a few words: the curve of the movement it gives, or none of its own. */
function speedWords(mode: Mode): string {
  const kind: CurveKind = mode.xyToScrollEnabled ? 'scroll' : 'pointer'
  const own = mode.curves[kind]
  return own ? curveSummary(own, kind) : 'base speed'
}

const KIND_WORDS: Record<CurveKind, { tab: string; noun: string }> = {
  pointer: { tab: 'Pointer', noun: 'pointer speed' },
  scroll: { tab: 'Scroll', noun: 'scroll speed' },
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
        {problem ?? 'It starts off unless something calls it, at the base speed, so making it changes nothing yet.'}
      </span>
    </form>
  )
}

type View = { kind: 'mode'; slot: number } | { kind: 'mouse-layer' } | { kind: 'base' }

/** A curve the screen edits: a mode's, by slot, or the base one (slot null). */
interface CurveTarget {
  slot: number | null
  kind: CurveKind
}

/** What a curve was before an edit, for Undo: null for a mode without one, or a base curve the firmware's default gave. */
interface UndoStep {
  target: CurveTarget
  before: Curve | null
}

const sameCurve = (left: Curve | null, right: Curve | null) =>
  left === right || (left !== null && right !== null && left.length === right.length && left.every((point, index) => point.x === right[index].x && point.y === right[index].y))

/** The curve as the keyboard holds it, and whether one was written over the default. */
function heldCurve(held: PointerModes, { slot, kind }: CurveTarget): { curve: Curve | null; written: boolean } | null {
  if (slot === null) return { curve: held.base.curves[kind], written: held.base.written[kind] }
  const mode = held.modes.find((each) => each.slot === slot)
  return mode ? { curve: mode.curves[kind], written: mode.curves[kind] !== null } : null
}

const TRAIL = 5

const CURVE_REFUSED = 'The keyboard refused that curve. Another edit may have moved its points meanwhile.'

/** What a jump to this screen asks for to show the mouse layer rather than a mode: no slot is negative. */
export const MOUSE_LAYER_JUMP = -1

export function TrackballTab({ keyboard, store, busy, revision, jump }: Props) {
  const { data, write } = useDeviceData(store, revision, pointerModeList)
  const { data: callers } = useDeviceData(store, revision, loadCallers)
  const [view, setView] = useState<View | null>(null)
  const [curveKind, setCurveKind] = useState<CurveKind>('pointer')
  /** The selected point of the curve shown, by the curve it belongs to. */
  const [selectedPoint, setSelectedPoint] = useState<{ curve: string; index: number } | null>(null)
  const [undo, setUndo] = useState<{ revision: number; steps: UndoStep[] }>({ revision, steps: [] })
  // A Save or a Discard, which brings a new revision, leaves nothing to step back to.
  const undoSteps = undo.revision === revision ? undo.steps : []
  const [live, setLive] = useState<SpeedReport[]>([])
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

  const onReport = useEffectEvent((report: SpeedReport) => {
    // A report at rest ends the roll: the dot and its trail go.
    setLive((previous) => (report.speed === 0 ? [] : [...previous.filter((each) => each.kind === report.kind && each.slot === report.slot), report].slice(-TRAIL)))
  })
  useEffect(() => {
    let stale = false
    let unsubscribe: (() => void) | undefined
    // oxlint-disable-next-line no-restricted-properties -- it keeps no copy: each report goes to onReport as it comes
    void store
      .read(async (session) => pointerApi(session).onSpeedReport((report) => onReport(report)))
      .then((stop) => {
        if (stale) stop?.()
        else unsubscribe = stop
      })
    return () => {
      stale = true
      unsubscribe?.()
    }
  }, [store])
  // The keyboard reports the ball's speed while the screen is open. Leaving it with the reports on
  // would keep the keyboard reporting to nobody; the store also turns them off on every disconnect.
  // Sent as reads: they change nothing a screen shows, and a write would clear what the error banner
  // says each time the screen is opened.
  useEffect(() => {
    // oxlint-disable-next-line no-restricted-properties -- it keeps no copy: the request only starts the reports
    void store.read((session) => pointerApi(session).setSpeedReports(true))
    // oxlint-disable-next-line no-restricted-properties -- it keeps no copy: the request only stops the reports
    return () => void store.read((session) => pointerApi(session).setSpeedReports(false))
  }, [store])

  if (!data || !('modes' in data)) {
    return (
      <Body>
        <main className="panel main center">
          {data ? <p className="err max-w-[480px] text-center">{data.problem}</p> : <p className="help">Reading trackball settings…</p>}
        </main>
      </Body>
    )
  }

  const current: View =
    view?.kind === 'mode' && data.modes.some((mode) => mode.slot === view.slot)
      ? view
      : view?.kind === 'mouse-layer' || view?.kind === 'base'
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
  const run = (change: (settings: DaxSettingsApi, held: PointerModes | undefined) => Promise<void>, refused = 'The keyboard refused that value. Another mode may have the name already.') =>
    write(async (session, current) => {
      const settings = api(session)
      try {
        await change(settings, current && 'modes' in current ? current : undefined)
        return true
      } catch (error) {
        // The keyboard checks a name and a curve as the app does; a refusal means something changed meanwhile.
        if (error instanceof DaxSettingsError && error.code === DaxSettingsErrorCode.INVALID) throw new Error(refused)
        throw error
      } finally {
        // A change of several writes that failed partway left the first ones in RAM, for Save to keep.
        if (settings.changed) store.markPending(DAX_POINTER_IDENTIFIER)
      }
    })
  const heldMode = (held: PointerModes | undefined, target: Mode) => held?.modes.find((each) => each.slot === target.slot) ?? target
  const change = <K extends ModeSetting>(slot: number, setting: K, value: ModeSettings[K]) => void run((settings) => writeMode(settings, slot, setting, value))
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

  /** Changes point `index` of the held curve, if it still has one there. */
  const editPoint = (target: CurveTarget, index: number, change: (now: Curve) => CurvePoint) =>
    editCurve(target, (now) => (now && index < now.length ? now.map((each, at) => (at === index ? change(now) : each)) : now))
  const writeCurve = (settings: DaxSettingsApi, { slot, kind }: CurveTarget, curve: Curve | null) =>
    slot === null ? writeBaseCurve(settings, kind, curve) : writeModeCurve(settings, slot, kind, curve)
  /**
   * Changes a curve from what the keyboard holds when the write runs, so edits queued behind each
   * other all count, and remembers what it was for Undo. An edit that leaves it as it was writes nothing.
   */
  const editCurve = (target: CurveTarget, edit: (now: Curve | null, held: PointerModes) => Curve | null) =>
    run(async (settings, held) => {
      const now = held && heldCurve(held, target)
      if (!held || !now) return
      const next = edit(now.curve, held)
      if (sameCurve(next, now.curve)) return
      await writeCurve(settings, target, next)
      const step = { target, before: now.written ? now.curve : null }
      setUndo((previous) => ({ revision, steps: [...(previous.revision === revision ? previous.steps : []), step] }))
    }, CURVE_REFUSED)
  const sameTarget = (left: CurveTarget, right: CurveTarget) => left.slot === right.slot && left.kind === right.kind
  /** Steps back the last edit of the curve shown, so Undo never changes one out of sight. */
  const stepBack = (shown: CurveTarget) => {
    const at = undoSteps.findLastIndex((each) => sameTarget(each.target, shown))
    if (at === -1) return
    const step = undoSteps[at]
    setUndo({ revision, steps: undoSteps.toSpliced(at, 1) })
    // A mode deleted since has nothing to step back to: a curve written to its free slot would go to the next mode made.
    void run(async (settings, held) => {
      if (held && heldCurve(held, step.target)) await writeCurve(settings, step.target, step.before)
    }, CURVE_REFUSED)
  }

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
  const { mouseLayer, base } = data

  /** The curve the screen shows: the selected mode's own (null when it has none) or the base one. */
  const target: CurveTarget | null = current.kind === 'base' ? { slot: null, kind: curveKind } : mode ? { slot: mode.slot, kind: curveKind } : null
  const curve = target && (target.slot === null ? base.curves[curveKind] : (mode?.curves[curveKind] ?? null))
  const curveKey = target ? `${target.slot ?? 'base'}:${curveKind}` : ''
  const pointIndex = curve && selectedPoint?.curve === curveKey && selectedPoint.index < curve.length ? selectedPoint.index : null
  const selectPoint = (index: number | null) => setSelectedPoint(index === null ? null : { curve: curveKey, index })
  const nameOf = (slot: number) => data.modes.find((each) => each.slot === slot)?.name ?? `mode ${slot}`
  /** Drawn dashed: what the speed falls back to, then every other mode's own curve of this kind. */
  const behind: Behind[] = [
    ...(target?.slot === null ? [] : [{ label: 'Base speed', curve: base.curves[curveKind] }]),
    ...data.modes.flatMap((each) => {
      const own = each.curves[curveKind]
      return own && each.slot !== target?.slot ? [{ label: each.name, curve: own }] : []
    }),
  ]
  // The dot shows on the curve the keyboard uses: this one, or the base one a mode without its own falls back to.
  const onShown = (report: SpeedReport) => !!target && report.kind === curveKind && (report.slot === target.slot || (curve === null && report.slot === null))
  const latest = live.at(-1)
  const trail: CurvePoint[] = latest && onShown(latest) ? live.map((report) => ({ x: report.speed, y: report.value })) : []
  const unit = yUnit(curveKind)
  const readout = !latest
    ? 'Roll the ball: a dot shows where its speed falls on the curve.'
    : `Ball at ${formatScaled(latest.speed, X_SCALE)} cm/s gives ${formatScaled(latest.value, yScale(latest.kind))} ${yUnit(latest.kind)}${
        onShown(latest) ? '' : `, from ${latest.slot === null ? 'the base' : `${nameOf(latest.slot)}'s`} ${KIND_WORDS[latest.kind].noun}`
      }.`

  const curveEditor = target && (
    <>
      <div className="hstack flex-wrap justify-between">
        <Segmented
          label="Curve"
          value={curveKind}
          options={[
            { value: 'pointer', label: KIND_WORDS.pointer.tab },
            { value: 'scroll', label: KIND_WORDS.scroll.tab },
          ]}
          onChange={setCurveKind}
        />
        <div className="hstack self-end">
          <button type="button" className="btn sm" disabled={busy || !undoSteps.some((each) => sameTarget(each.target, target))} onClick={() => stepBack(target)}>
            Undo
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={busy || !curve || curve.length === 1}
            onClick={() => {
              selectPoint(0)
              void editCurve(target, (now) => now && flatten(now))
            }}
          >
            No acceleration
          </button>
        </div>
      </div>
      {mode && (
        <Switch
          label={`Own ${KIND_WORDS[curveKind].noun}`}
          checked={curve !== null}
          disabled={busy}
          onChange={(own) => void editCurve(target, (_, held) => (own ? held.base.curves[curveKind] : null))}
        />
      )}
      <CurveGraph
        kind={curveKind}
        label={`${KIND_WORDS[curveKind].tab} speed of ${mode ? mode.name : 'the base speed'}`}
        curve={curve}
        behind={behind}
        selected={pointIndex}
        disabled={busy}
        live={trail}
        onSelect={selectPoint}
        onPlace={(index, point) => void editPoint(target, index, () => point)}
        onNudge={(index, by) => void editPoint(target, index, (now) => nudged(now, index, curveKind, by))}
        onAdd={(index, point) => {
          selectPoint(index)
          void editCurve(target, (now) => (now && now.length < CURVE_MAX_POINTS && !now.some((each) => each.x === point.x) ? now.toSpliced(index, 0, point) : now))
        }}
      />
      <p className="help">{readout}</p>
      <p className="help">
        {curve === null && mode
          ? `${mode.name} leaves the ${KIND_WORDS[curveKind].noun} to the other modes that are on, else to the base speed, drawn dashed.`
          : 'Drag a point, or Tab to it and move it with the arrow keys (Shift for ten steps). Click the curve to add a point.'}{' '}
        Of the modes that are on and have a {KIND_WORDS[curveKind].noun} of their own, one a key called wins over one on by itself, and the one that came on last wins among those.
      </p>
    </>
  )

  /** The selected point's numbers, and the buttons that add and delete points. */
  const pointSection = target && curve && (
    <Section title="Point">
      {pointIndex === null ? (
        <p className="help">Select a point on the curve, or Tab to it.</p>
      ) : (
        <>
          {(['y', 'x'] as const).map((axis) => {
            const bounds = pointBounds(curve, pointIndex, curveKind)[axis]
            const scale = axis === 'x' ? X_SCALE : yScale(curveKind)
            const stepWords = `${formatScaled(stepOf(axis, curveKind), scale)} ${axis === 'x' ? 'cm/s' : unit}`
            const label = axis === 'x' ? 'At ball speed' : 'Speed'
            const move = (by: number) => void editPoint(target, pointIndex, (now) => nudged(now, pointIndex, curveKind, axis === 'x' ? { x: by, y: 0 } : { x: 0, y: by }))
            return (
              <div key={`${curveKey}:${pointIndex}:${axis}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-end gap-2">
                <NumberField
                  label={label}
                  unit={axis === 'x' ? 'cm/s' : unit}
                  value={curve[pointIndex][axis]}
                  min={bounds.min}
                  max={bounds.max}
                  scale={scale === 1 ? 1 : 10}
                  disabled={busy}
                  onCommit={(value) => void editPoint(target, pointIndex, (now) => ({ ...now[pointIndex], [axis]: value }))}
                />
                <button type="button" className="btn icon mb-[1px]" disabled={busy || curve[pointIndex][axis] <= bounds.min} aria-label={`${label}: down by ${stepWords}`} title={`Down by ${stepWords}`} onClick={() => move(-1)}>
                  −
                </button>
                <button type="button" className="btn icon mb-[1px]" disabled={busy || curve[pointIndex][axis] >= bounds.max} aria-label={`${label}: up by ${stepWords}`} title={`Up by ${stepWords}`} onClick={() => move(1)}>
                  +
                </button>
              </div>
            )
          })}
        </>
      )}
      <div className="hstack flex-wrap">
        <button
          type="button"
          className="btn sm"
          disabled={busy || pointToAdd(curve) === null}
          onClick={() => {
            const added = pointToAdd(curve)
            if (!added) return
            selectPoint(added.index)
            void editCurve(target, (now) => (now && now.length < CURVE_MAX_POINTS && !now.some((each) => each.x === added.point.x) ? now.toSpliced(added.index, 0, added.point) : now))
          }}
        >
          Add a point
        </button>
        {pointIndex !== null && (
          <button
            type="button"
            className="btn sm"
            disabled={busy || curve.length === 1}
            onClick={() => {
              selectPoint(Math.max(0, pointIndex - 1))
              void editCurve(target, (now) => (now && now.length > 1 && pointIndex < now.length ? now.toSpliced(pointIndex, 1) : now))
            }}
          >
            Delete point
          </button>
        )}
      </div>
      <span className="help">
        Up to {CURVE_MAX_POINTS} points. Before the first and after the last, the speed stays as it is there.
      </span>
    </Section>
  )

  return (
    <Body>
      <Rail label="Trackball" wide>
        <RailGroup title={`Modes · ${data.modes.length} of ${total}`}>
          {data.modes.map((each) => (
            <RailItem key={each.slot} selected={current.kind === 'mode' && current.slot === each.slot} onSelect={() => select({ kind: 'mode', slot: each.slot })} detail={`${speedWords(each)} · ${conditionWords(each, layers)}`}>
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
          <RailItem selected={current.kind === 'base'} onSelect={() => select({ kind: 'base' })} detail={curveSummary(base.curves.pointer, 'pointer')}>
            Base speed
          </RailItem>
          <RailItem selected={current.kind === 'mouse-layer'} onSelect={() => select({ kind: 'mouse-layer' })} detail={mouseLayer.enabled ? `${layers.find((layer) => layer.id === mouseLayer.layer)?.label ?? `Layer ${mouseLayer.layer}`} while the ball moves` : 'Off'}>
            Mouse layer
          </RailItem>
        </RailGroup>
      </Rail>

      {current.kind === 'base' && (
        <>
          <main className="panel main" aria-label="Base speed">
            <ScreenHead title="Base speed">
              The speed while no mode that is on has a curve of its own. Roll the ball while you change the curve, with the computer's own pointer acceleration off, or both apply. {APPLIES}
            </ScreenHead>
            <div className="stack">{curveEditor}</div>
            {(base.written.pointer || base.written.scroll) && (
              <div className="hstack mt-auto flex-wrap pt-2">
                <ResetButton disabled={busy} onReset={() => run((settings) => resetBaseSpeed(settings))} />
                <span className="help">Reset brings back the speeds the firmware comes with.</span>
              </div>
            )}
          </main>
          <Inspector label="Base speed" title="Base speed" subtitle={`The ${KIND_WORDS[curveKind].noun} with no mode's own`} selection="base" footer={<span>{APPLIES}</span>}>
            {pointSection}
            <p className="help">The keyboard sets the sensor's resolution from the highest point of every pointer curve, and a gesture keeps its size whatever the curves are.</p>
          </Inspector>
        </>
      )}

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
              Roll the ball while you change the curve, with the computer's own pointer acceleration off, or both apply. To call the mode from a key, a combo, an encoder turn or a gesture, give it Hold
              Pointer Mode or Toggle Pointer Mode and choose <strong className="text-fg">{mode.name}</strong>.
            </ScreenHead>
            <div className="stack">{curveEditor}</div>
            <div className="hstack mt-auto flex-wrap pt-2">
              {mode.builtIn ? (
                mode.written && (
                  <>
                    <ResetButton
                      disabled={busy}
                      onReset={() => {
                        setChoosingLayers(null)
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
          <Inspector label={mode.name} title={mode.name} subtitle="Speed, direction and when it is on" selection={mode.slot} footer={<span>{APPLIES}</span>}>
            {pointSection}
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

            <Section title="Direction">
              <DirectionPreview mode={mode} />
              <Switch label="Swap left-right with up-down" checked={mode.xySwapEnabled} disabled={busy} onChange={(value) => change(mode.slot, 'xySwapEnabled', value)} />
              <Switch label="Reverse left-right" checked={mode.xInvert} disabled={busy} onChange={(value) => change(mode.slot, 'xInvert', value)} />
              <Switch label="Reverse up-down" checked={mode.yInvert} disabled={busy} onChange={(value) => change(mode.slot, 'yInvert', value)} />
              <div className="max-w-[160px]">
                <NumberField label="Rotate by" unit="degrees" value={mode.rotationDegrees} {...mode.ranges.rotationDegrees} disabled={busy} onCommit={(value) => change(mode.slot, 'rotationDegrees', value)} />
              </div>
              <Switch label="Turn movement into scrolling" checked={mode.xyToScrollEnabled} disabled={busy} onChange={(value) => change(mode.slot, 'xyToScrollEnabled', value)} />
              {mode.xyToScrollEnabled && mode.xySwapEnabled && <p className="help">Swap has no effect while movement turns into scrolling.</p>}
              <span className="help">Every mode that is on turns the movement, in this list's order.</span>
            </Section>

            <Section title="When it is on">
              <p className="help">{turnedOnBy(mode)}</p>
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
