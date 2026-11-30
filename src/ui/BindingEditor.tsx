import { useId } from 'react'
import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import {
  type BindingEdit,
  type BindingValue,
  isMacroSlot,
  normalizeBinding,
  type ParamDescriptor,
  type ParamEditor,
  paramEditors,
  type ParamSlot,
  switchBinding,
} from '../keymap/params'
import { decodeTwoAxis, encodeTwoAxis, type TwoAxisKind, twoAxisKind } from '../keymap/two-axis'
import type { MacroName } from '../app/keyboard-store'
import { macroLabel } from '../keymap/describe'
import { isEncoderOnlyBehavior } from '../subsystems/dax-encoder'
import type { LayerLabel } from './context'
import { KeycodePicker, type NumberEdit } from './KeycodePicker'
import { NumberField } from './kit'
import { humanize } from './text'

interface CommonProps {
  behaviors: GetBehaviorDetailsResponse[]
  layers: LayerLabel[]
  /** The macros a key can play, by slot. Without it a macro is picked by its number. */
  macros?: MacroName[] | null
  disabled?: boolean
}

interface Props extends CommonProps {
  value: BindingValue
  /** The change, not the binding it makes: apply it to the binding as it is when it is written. */
  onChange: (edit: BindingEdit) => void
}

interface BindingsProps extends CommonProps {
  /** The bindings edited together, at least one. */
  values: BindingValue[]
  /** The change, for the caller to apply to each binding as it is when it is written. */
  onChange: (edit: BindingEdit) => void
}

const of = (descriptors: ParamDescriptor[], kind: ParamDescriptor['valueType']['case']) =>
  descriptors.filter((descriptor) => descriptor.valueType.case === kind)

/** The value every one of them has, or null when they differ. */
const common = (values: number[]) => (values.every((value) => value === values[0]) ? values[0] : null)

const MIXED = 'Mixed'

export { NumberField }

function DescribedParam(props: {
  title: string
  /** Show `title` rather than the name the firmware gives the parameter. */
  named?: boolean
  descriptors: ParamDescriptor[]
  values: number[]
  layers: LayerLabel[]
  macros?: MacroName[] | null
  disabled?: boolean
  onChange: (edit: NumberEdit) => void
}) {
  const id = useId()
  const value = common(props.values)
  const set = (next: number) => props.onChange(() => next)
  const constants = of(props.descriptors, 'constant')
  // A macro is chosen by name. The slot in use stays in the list even when no macro holds it.
  const macroSlot = props.macros ? props.descriptors.find(isMacroSlot) : undefined
  const ranges = of(props.descriptors, 'range').filter((descriptor) => descriptor !== macroSlot)
  const names = new Map(props.macros?.map((macro) => [macro.slot, macro.name]))
  const takesLayer = of(props.descriptors, 'layerId').length > 0
  const takesKey = of(props.descriptors, 'hidUsage').length > 0
  const mixedOption = value === null && (
    <option value="" disabled>
      {MIXED}
    </option>
  )
  const unplayed = value !== null && !names.has(value)

  return (
    <>
      {constants.length > 0 && (
        <div className="field">
          <label htmlFor={`${id}-constant`} className="label">
            {props.title}
          </label>
          <select
            id={`${id}-constant`}
            value={value ?? ''}
            disabled={props.disabled}
            onChange={(event) => set(Number(event.target.value))}
            className="control"
          >
            {mixedOption}
            {constants.map((descriptor) => (
              <option key={descriptor.name} value={descriptor.valueType.value as number}>
                {descriptor.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {takesLayer && (
        <div className="field">
          <label htmlFor={`${id}-layer`} className="label">
            {(props.named ? '' : props.descriptors[0].name) || props.title}
          </label>
          <select
            id={`${id}-layer`}
            value={value ?? ''}
            disabled={props.disabled}
            onChange={(event) => set(Number(event.target.value))}
            className="control"
          >
            {mixedOption}
            {props.layers.map((layer) => (
              <option key={layer.id} value={layer.id}>
                {layer.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {macroSlot && (
        <div className="field">
          <label htmlFor={`${id}-macro`} className="label">
            Macro
          </label>
          <select id={`${id}-macro`} value={value ?? ''} disabled={props.disabled} onChange={(event) => set(Number(event.target.value))} className="control">
            {mixedOption}
            {unplayed && <option value={value}>No macro yet</option>}
            {props.macros?.map((macro) => (
              <option key={macro.slot} value={macro.slot}>
                {macroLabel(macro.slot, names)}
              </option>
            ))}
          </select>
          {unplayed && <span className="help">Nothing plays here yet. Make a macro on the Macros screen, then choose it here.</span>}
        </div>
      )}
      {ranges.map((descriptor) => {
        const range = descriptor.valueType.value as { min: number; max: number }
        return (
          <NumberField
            key={descriptor.name}
            label={`${descriptor.name || props.title} (${range.min}–${range.max})`}
            value={value}
            min={range.min}
            max={range.max}
            disabled={props.disabled}
            onCommit={set}
          />
        )
      })}
      {takesKey && (
        <div className="stack" role="group" aria-label={(props.named ? '' : props.descriptors[0].name) || props.title}>
          <span className="label">{(props.named ? '' : props.descriptors[0].name) || props.title}</span>
          {value === null && <span className="help">{MIXED}</span>}
          <KeycodePicker values={props.values} disabled={props.disabled} onChange={props.onChange} />
        </div>
      )}
    </>
  )
}

function TwoAxisParam(props: { kind: TwoAxisKind; values: number[]; disabled?: boolean; onChange: (edit: NumberEdit) => void }) {
  const axes = props.values.map(decodeTwoAxis)
  return (
    <div className="two">
      <NumberField
        label="Sideways"
        hint="Right is positive"
        value={common(axes.map(({ x }) => x))}
        min={-32768}
        max={32767}
        disabled={props.disabled}
        onCommit={(x) => props.onChange((current) => encodeTwoAxis({ x, y: decodeTwoAxis(current).y }))}
      />
      <NumberField
        label="Up and down"
        hint={`${props.kind.positiveY === 'up' ? 'Up' : 'Down'} is positive`}
        value={common(axes.map(({ y }) => y))}
        min={-32768}
        max={32767}
        disabled={props.disabled}
        onCommit={(y) => props.onChange((current) => encodeTwoAxis({ x: decodeTwoAxis(current).x, y }))}
      />
    </div>
  )
}

// The descriptors come from the behavior's own metadata, so the same choices are the same objects.
const sameEditor = (a: ParamEditor, b: ParamEditor) =>
  a.kind === b.kind &&
  (a.kind !== 'described' || (b.kind === 'described' && a.descriptors.length === b.descriptors.length && a.descriptors.every((descriptor, index) => descriptor === b.descriptors[index])))

/**
 * Edits several bindings at once. A field changes only itself in each binding, so each keeps what
 * its other fields hold, and a field whose values differ shows as mixed. A behavior is switched
 * from each binding's own, keeping what still means the same (`switchBinding`). It hands out the
 * change rather than the bindings it shows, which may be older than what the keyboard holds.
 */
export function BindingsEditor({ values, behaviors, layers, macros, disabled, onChange }: BindingsProps) {
  const behaviorFieldId = useId()
  const context = { layerIds: layers.map((layer) => layer.id) }
  const find = (behaviorId: number) => behaviors.find((candidate) => candidate.id === behaviorId)
  const behaviorId = common(values.map((binding) => binding.behaviorId))
  const behavior = behaviorId === null ? undefined : find(behaviorId)
  // The firmware tells nothing apart about a behavior that only an encoder turn can run, and bound
  // anywhere else it does nothing. The one already chosen stays, so the select can show it.
  const sorted = behaviors
    .filter((candidate) => !isEncoderOnlyBehavior(candidate.displayName) || candidate.id === behaviorId)
    .sort((a, b) => humanize(a.displayName).localeCompare(humanize(b.displayName)))

  const setParam = (slot: ParamSlot, edit: NumberEdit) =>
    onChange((current) => {
      const next = { ...current, [slot]: edit(current[slot]) }
      const target = find(next.behaviorId)
      return target ? normalizeBinding(target, next, context) : next
    })
  const switched = (current: BindingValue, behaviorId: number): BindingValue => {
    if (current.behaviorId === behaviorId) return current
    const target = find(behaviorId)
    const settled = target ? switchBinding(find(current.behaviorId), current, target, context) : { behaviorId, param1: 0, param2: 0 }
    // A macro slot kept from the old behavior, or the first of the range, may hold no macro: start on one that does.
    const first = macros?.[0]
    if (target && first) {
      const editors = paramEditors(target, settled, context)
      for (const slot of ['param1', 'param2'] as const) {
        const editor = editors[slot]
        const holdsMacro = editor.kind === 'described' && editor.descriptors.some(isMacroSlot)
        if (holdsMacro && !macros.some((macro) => macro.slot === settled[slot])) settled[slot] = first.slot
      }
    }
    return settled
  }

  // The second parameter's choices follow the first, so bindings whose first differs may not share one.
  const each = behavior ? values.map((binding) => paramEditors(behavior, binding, context)) : null
  const shared = (slot: ParamSlot): ParamEditor =>
    each && each.every((editors) => sameEditor(editors[slot], each[0][slot])) ? each[0][slot] : { kind: 'none' }
  const editors = each && { param1: shared('param1'), param2: shared('param2') }
  const twoAxis = behavior ? twoAxisKind(behavior.displayName) : undefined
  // A behavior that takes a key as its second parameter is a hold-tap: the first is what holding does.
  const takesKey = (editor: ParamEditor | undefined) =>
    editor?.kind === 'described' && editor.descriptors.some((descriptor) => descriptor.valueType.case === 'hidUsage')
  const holdTap = !!editors && editors.param1.kind !== 'none' && takesKey(editors.param2)

  const renderParam = (slot: ParamSlot, fallback: string, editor: ParamEditor) => {
    if (editor.kind === 'none') return null
    // A parameter that only offers named choices picks what the behavior does.
    const choices = editor.kind === 'described' && editor.descriptors.every((descriptor) => descriptor.valueType.case === 'constant')
    const title = choices && !holdTap ? 'Action' : fallback
    const slotValues = values.map((binding) => binding[slot])
    if (editor.kind === 'raw') {
      return (
        <NumberField
          key={slot}
          label={`${title} (raw)`}
          value={common(slotValues)}
          min={0}
          max={0xffffffff}
          disabled={disabled}
          onCommit={(next) => setParam(slot, () => next >>> 0)}
        />
      )
    }
    return (
      <DescribedParam
        key={slot}
        title={title}
        named={holdTap}
        descriptors={editor.descriptors}
        values={slotValues}
        layers={layers}
        macros={macros}
        disabled={disabled}
        onChange={(edit) => setParam(slot, edit)}
      />
    )
  }

  return (
    <div className="flex flex-col gap-[22px]">
      <div className="field">
        <label htmlFor={behaviorFieldId} className="label">
          Behavior
        </label>
        <select
          id={behaviorFieldId}
          value={behaviorId ?? ''}
          disabled={disabled}
          onChange={(event) => {
            const next = Number(event.target.value)
            onChange((current) => switched(current, next))
          }}
          className="control"
        >
          {behaviorId === null && (
            <option value="" disabled>
              {MIXED}
            </option>
          )}
          {behaviorId !== null && !behavior && <option value={behaviorId}>Unknown (#{behaviorId})</option>}
          {sorted.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {humanize(candidate.displayName)}
            </option>
          ))}
        </select>
      </div>
      {twoAxis ? (
        <TwoAxisParam kind={twoAxis} values={values.map((binding) => binding.param1)} disabled={disabled} onChange={(edit) => setParam('param1', edit)} />
      ) : (
        editors && (
          <>
            {renderParam('param1', holdTap ? 'When held' : 'Parameter 1', editors.param1)}
            {renderParam('param2', holdTap ? 'When tapped' : 'Parameter 2', editors.param2)}
          </>
        )
      )}
    </div>
  )
}

export function BindingEditor({ value, ...rest }: Props) {
  return <BindingsEditor {...rest} values={[value]} />
}
