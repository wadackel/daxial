import { useState } from 'react'
import type { AccelerationCurve, Mode } from '../subsystems/dax-pointer'
import { NumberField, Section, Segmented } from './kit'
import {
  afterWrites,
  baseOf,
  canAccelerate,
  perInchOf,
  plan,
  roundCm,
  type Sensor,
  shownIn,
  speedAt,
  type SpeedTarget,
  type SpeedUnit,
  stackOf,
  targetOf,
  unitOf,
} from './pointer-speed'
import { type ChartLine, type ChartPoint, SpeedChart } from './SpeedChart'

interface Props {
  mode: Mode
  modes: Mode[]
  sensor: Sensor
  busy: boolean
  /**
   * The curve chosen for the mode while this screen is open, if any. It keeps the choice while the
   * keyboard's factors read as Off, as they do once Fast is set equal to Slow.
   */
  held?: AccelerationCurve
  /** Writes what makes the mode give `target`, the sensor and the other modes included. */
  onSet: (target: SpeedTarget) => void
}

/** What the Acceleration choice offers: the mode's own acceleration off, or the curve it rises along. */
export type AccelerationChoice = 'off' | AccelerationCurve

/** The Fast and the Fast from a mode had before its acceleration was switched off, to bring back. */
export interface FastBeforeOff {
  fast: number
  fastCm: number
}

/** The fastest ball speed the fast point can be moved to, and what a field takes. */
const FAST_CM = { min: 0.5, max: 100, step: 0.5 }

/** The fastest ball speed the graph shows: well past the fast point, so the level after it shows. */
const cmMaxFor = (fastCm: number) => Math.max(20, Math.ceil(Math.min(fastCm * 1.7, FAST_CM.max) / 5) * 5)

const names = (modes: Mode[]) => modes.map((each) => each.name).join(' + ')

/**
 * The target with each speed as the fields show it: equal speeds typed into Slow and Fast are then
 * equal, rather than one a fraction of a unit off, which would leave the mode accelerating.
 */
const asShown = (unit: SpeedUnit, target: SpeedTarget): SpeedTarget => ({ ...target, slow: perInchOf(unit, shownIn(unit, target.slow)), fast: perInchOf(unit, shownIn(unit, target.fast)) })

/** What the screen needs about a mode's speed, for the graph and the fields alike. */
function modelOf({ mode, modes, sensor, held }: Props) {
  const stack = stackOf(mode, modes)
  const unit = unitOf(stack)
  const accelerates = canAccelerate(mode, modes)
  const read = asShown(unit, targetOf(mode, modes, sensor.value))
  const choice: AccelerationChoice = !read.off ? read.curve : (held ?? 'off')
  // A curve held over factors that read as Off is on: the next edit of Fast must not switch it off.
  const current = accelerates ? { ...read, off: choice === 'off' } : read
  return {
    stack,
    unit,
    base: baseOf(modes)?.slot === mode.slot,
    accelerates,
    choice,
    /** Slow, Fast and Fast from show: the mode accelerates, or may once Fast is set. */
    twoSpeeds: accelerates && choice !== 'off',
    current,
    others: stack.filter((each) => each.slot !== mode.slot),
  }
}

const speedTitle = (mode: Mode, modes: Mode[]) => (baseOf(modes)?.slot === mode.slot ? 'Normal speed' : 'Speed')

/**
 * The speed the mode gives over the ball's speed, with its points to drag. A drag shows the speed it
 * would give and writes it once the point is let go.
 */
export function SpeedGraph(props: Props & { heldOn: ReadonlySet<number> }) {
  const { mode, modes, sensor, busy, onSet } = props
  const { unit, twoSpeeds, current, others, base } = modelOf(props)
  // What a drag would set, kept until the keyboard's answer replaces the modes it was made on.
  const [draft, setDraft] = useState<{ target: SpeedTarget; on: Mode[]; dropped: boolean } | null>(null)
  const live = draft && draft.on === modes ? draft : null
  const target = live?.target ?? current
  const shown = live ? afterWrites(modes, sensor.value, plan(mode, modes, sensor, live.target, props.heldOn)) : { modes, cpi: sensor.value }
  const shownStack = stackOf(mode, shown.modes)
  const cmMax = cmMaxFor(current.fastCm)
  // The modes it is compared with, in the same unit: a mode that scrolls is not compared with the pointer.
  const compared = base || others.length === 0 || unitOf(others).unit !== unit.unit ? null : others
  const valueRange: [number, number] = [unit.min, unit.max]
  const lines: ChartLine[] = [
    { id: 'mode', at: (cm) => speedAt(shownStack, shown.cpi, cm) * unit.per, kind: 'main', label: mode.name },
    ...(compared ? [{ id: 'others', at: (cm: number) => speedAt(compared, sensor.value, cm) * unit.per, kind: 'compare' as const, label: `${names(compared)} alone` }] : []),
  ]
  const shownValue = (perInch: number) => `${shownIn(unit, perInch)} ${unit.unit}`
  const points: ChartPoint[] = twoSpeeds
    ? [
        { id: 'slow', cm: 0, value: target.slow * unit.per, along: 'value', label: 'Slow speed', valueText: `${shownValue(target.slow)} at rest`, cmRange: [0, 0], valueRange, cmStep: 0, valueStep: unit.step },
        {
          id: 'fast',
          cm: target.fastCm,
          value: target.fast * unit.per,
          along: 'both',
          label: 'Fast speed',
          valueText: `${shownValue(target.fast)} from ${roundCm(target.fastCm)} cm/s`,
          cmRange: [FAST_CM.min, cmMax * 0.95],
          valueRange,
          cmStep: FAST_CM.step,
          valueStep: unit.step,
        },
      ]
    : [{ id: 'slow', cm: 0, value: target.slow * unit.per, along: 'value', label: 'Speed', valueText: shownValue(target.slow), cmRange: [0, 0], valueRange, cmStep: 0, valueStep: unit.step }]
  const move = (id: string, cm: number, value: number) => {
    const snapped = perInchOf(unit, Math.max(unit.min, Math.round(value / unit.step) * unit.step))
    const next = id === 'fast' ? { ...target, fast: snapped, fastCm: roundCm(cm) } : twoSpeeds ? { ...target, slow: snapped } : { ...target, slow: snapped, fast: snapped }
    setDraft({ target: next, on: modes, dropped: false })
  }
  const drop = () => {
    if (!live || live.dropped) return
    setDraft({ ...live, dropped: true })
    onSet(live.target)
  }
  return (
    <Section title={speedTitle(mode, modes)} className="speed">
      <SpeedChart
        label={`${mode.name}'s speed over the ball's speed`}
        lines={lines}
        points={points}
        unit={unit.unit}
        format={(value) => String(Number(value.toFixed(unit.decimals)))}
        cmMax={cmMax}
        valueMax={Math.max(current.slow, current.fast, compared ? speedAt(compared, sensor.value, cmMax) : 0) * unit.per * 1.5}
        mark={twoSpeeds && Math.abs(target.fast - target.slow) > 1e-6 ? target.fastCm : undefined}
        disabled={busy}
        onMove={move}
        onDrop={drop}
      />
      <p className="help">Drag a point, or focus it and use the arrow keys.</p>
    </Section>
  )
}

/**
 * The mode's speed as numbers, for the inspector. `fastBeforeOff` is what the mode had before its
 * acceleration was switched off in this visit, which switching it on again brings back.
 */
export function SpeedFields(props: Props & { gestures: string; fastBeforeOff?: FastBeforeOff; onFastBeforeOff: (before: FastBeforeOff | null) => void }) {
  const { mode, modes, sensor, busy, onSet } = props
  const { unit, accelerates, choice, twoSpeeds, current, others, base } = modelOf(props)
  const choose = (next: AccelerationChoice) => {
    if (next === choice) return
    if (next === 'off') {
      // A flat curve has no Fast worth bringing back: switching on again then starts from twice Slow.
      props.onFastBeforeOff(current.fast === current.slow ? null : { fast: current.fast, fastCm: current.fastCm })
      return onSet({ ...current, off: true })
    }
    if (choice !== 'off') return onSet({ ...current, curve: next })
    // Twice Slow, held to what the field takes, when this visit has no Fast to bring back.
    const before = props.fastBeforeOff ?? { fast: current.slow * 2, fastCm: current.fastCm }
    const fast = Math.min(before.fast, perInchOf(unit, unit.max))
    onSet({ ...current, fast: perInchOf(unit, shownIn(unit, fast)), fastCm: before.fastCm, curve: next, off: false })
  }
  const field = (label: string, perInch: number, set: (value: number) => SpeedTarget) => (
    <NumberField label={label} unit={unit.unit} decimals={unit.decimals} value={shownIn(unit, perInch)} min={unit.min} max={unit.max} disabled={busy} onCommit={(value) => onSet(set(perInchOf(unit, value)))} />
  )
  return (
    <Section title={speedTitle(mode, modes)}>
      {twoSpeeds ? (
        <>
          <div className="two">
            {field('Slow', current.slow, (slow) => ({ ...current, slow }))}
            {field('Fast', current.fast, (fast) => ({ ...current, fast }))}
          </div>
          <NumberField
            label="Fast from"
            unit="cm/s"
            decimals={1}
            value={roundCm(current.fastCm)}
            min={FAST_CM.min}
            max={FAST_CM.max}
            disabled={busy}
            onCommit={(fastCm) => onSet({ ...current, fastCm })}
          />
        </>
      ) : (
        field('Speed', current.slow, (slow) => ({ ...current, slow, fast: slow }))
      )}
      {accelerates && (
        <Segmented
          label="Acceleration"
          value={choice}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'smooth', label: 'Smooth' },
            { value: 'linear', label: 'Linear' },
          ]}
          disabled={busy}
          onChange={choose}
        />
      )}
      <span className="help">{speedHelp({ mode, base, others, sensor, unit, gestures: props.gestures })}</span>
    </Section>
  )
}

function speedHelp({ mode, base, others, sensor, unit, gestures }: { mode: Mode; base: boolean; others: Mode[]; sensor: Sensor; unit: SpeedUnit; gestures: string }) {
  if (base) return `The speed whenever no other mode is on. The sensor runs at ${sensor.value} CPI for it. Other modes keep their speeds when it changes; one whose acceleration is off keeps its speed at rest and takes on this mode's acceleration. ${gestures}`
  const scroll = unit.unit === 'steps/cm' ? ' Scroll steps per centimeter the ball rolls.' : ''
  const together = others.length ? ` With ${names(others)}, which ${others.length === 1 ? 'is' : 'are'} always on.` : ''
  return `The speed while ${mode.name} is on.${together}${scroll} ${gestures}`
}
