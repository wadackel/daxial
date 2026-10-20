import { useId } from 'react'
import type { GetBehaviorDetailsResponse } from '../gen/behaviors_pb.js'
import {
  type BindingValue,
  normalizeBinding,
  type ParamDescriptor,
  type ParamEditor,
  paramEditors,
  type ParamSlot,
} from '../keymap/params'
import { decodeTwoAxis, encodeTwoAxis, type TwoAxisKind, twoAxisKind } from '../keymap/two-axis'
import type { MacroName } from '../app/keyboard-store'
import { isMacroSlot, macroLabel } from '../keymap/describe'
import type { LayerLabel } from './context'
import { KeycodePicker } from './KeycodePicker'
import { NumberField } from './kit'
import { humanize } from './text'

interface Props {
  value: BindingValue
  behaviors: GetBehaviorDetailsResponse[]
  layers: LayerLabel[]
  /** The macros a key can play, by slot. Without it a macro is picked by its number. */
  macros?: MacroName[]
  disabled?: boolean
  /** Number fields update on every keystroke; for callers that hold a draft rather than writing through. */
  liveNumbers?: boolean
  onChange(binding: BindingValue): void
}

const of = (descriptors: ParamDescriptor[], kind: ParamDescriptor['valueType']['case']) =>
  descriptors.filter((descriptor) => descriptor.valueType.case === kind)

export { NumberField }

function DescribedParam(props: {
  live?: boolean
  title: string
  /** Show `title` rather than the name the firmware gives the parameter. */
  named?: boolean
  descriptors: ParamDescriptor[]
  value: number
  layers: LayerLabel[]
  macros?: MacroName[]
  disabled?: boolean
  onChange(value: number): void
}) {
  const id = useId()
  const constants = of(props.descriptors, 'constant')
  // A macro is chosen by name. The slot in use stays in the list even when no macro holds it.
  const macroSlot = props.macros ? props.descriptors.find(isMacroSlot) : undefined
  const ranges = of(props.descriptors, 'range').filter((descriptor) => descriptor !== macroSlot)
  const names = new Map(props.macros?.map((macro) => [macro.slot, macro.name]))
  const takesLayer = of(props.descriptors, 'layerId').length > 0
  const takesKey = of(props.descriptors, 'hidUsage').length > 0

  return (
    <>
      {constants.length > 0 && (
        <div className="field">
          <label htmlFor={`${id}-constant`} className="label">
            {props.title}
          </label>
          <select
            id={`${id}-constant`}
            value={props.value}
            disabled={props.disabled}
            onChange={(event) => props.onChange(Number(event.target.value))}
            className="control"
          >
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
            value={props.value}
            disabled={props.disabled}
            onChange={(event) => props.onChange(Number(event.target.value))}
            className="control"
          >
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
          <select id={`${id}-macro`} value={props.value} disabled={props.disabled} onChange={(event) => props.onChange(Number(event.target.value))} className="control">
            {!names.has(props.value) && <option value={props.value}>No macro yet</option>}
            {props.macros?.map((macro) => (
              <option key={macro.slot} value={macro.slot}>
                {macroLabel(macro.slot, names)}
              </option>
            ))}
          </select>
          {!names.has(props.value) && <span className="help">Nothing plays here yet. Make a macro on the Macros screen, then choose it here.</span>}
        </div>
      )}
      {ranges.map((descriptor) => {
        const range = descriptor.valueType.value as { min: number; max: number }
        return (
          <NumberField
            key={descriptor.name}
            label={`${descriptor.name || props.title} (${range.min}–${range.max})`}
            value={props.value}
            min={range.min}
            max={range.max}
            disabled={props.disabled}
            live={props.live}
            onCommit={props.onChange}
          />
        )
      })}
      {takesKey && (
        <div className="stack" role="group" aria-label={(props.named ? '' : props.descriptors[0].name) || props.title}>
          <span className="label">{(props.named ? '' : props.descriptors[0].name) || props.title}</span>
          <KeycodePicker value={props.value} disabled={props.disabled} onChange={props.onChange} />
        </div>
      )}
    </>
  )
}

function TwoAxisParam(props: { kind: TwoAxisKind; value: number; disabled?: boolean; live?: boolean; onChange(value: number): void }) {
  const { x, y } = decodeTwoAxis(props.value)
  return (
    <div className="two">
      <NumberField label="Sideways" hint="Right is positive" value={x} min={-32768} max={32767} disabled={props.disabled} live={props.live} onCommit={(next) => props.onChange(encodeTwoAxis({ x: next, y }))} />
      <NumberField label="Up and down" hint={`${props.kind.positiveY === 'up' ? 'Up' : 'Down'} is positive`} value={y} min={-32768} max={32767} disabled={props.disabled} live={props.live} onCommit={(next) => props.onChange(encodeTwoAxis({ x, y: next }))} />
    </div>
  )
}

/**
 * Encoder behaviors carry no display name, and by convention are named `dax_enc_*` (zmk-dax-modules)
 * or `rsr_*` (cormoran's runtime sensor rotate, still in the dax6 fixture).
 */
const isEncoderOnly = (displayName: string) => /^(dax_enc|rsr)_/.test(displayName)

export function BindingEditor({ value, behaviors, layers, macros, disabled, liveNumbers, onChange }: Props) {
  const behaviorFieldId = useId()
  const context = { layerIds: layers.map((layer) => layer.id) }
  const behavior = behaviors.find((candidate) => candidate.id === value.behaviorId)
  // The firmware tells nothing apart about a behavior that only an encoder turn can run, and bound
  // anywhere else it does nothing. The one already chosen stays, so the select can show it.
  const sorted = behaviors
    .filter((candidate) => !isEncoderOnly(candidate.displayName) || candidate.id === value.behaviorId)
    .sort((a, b) => humanize(a.displayName).localeCompare(humanize(b.displayName)))

  const change = (next: BindingValue) => {
    const target = behaviors.find((candidate) => candidate.id === next.behaviorId)
    onChange(target ? normalizeBinding(target, next, context) : next)
  }
  // A described parameter is checked against what the new behavior accepts. An undescribed one takes
  // any number, so the old behavior's value would be read as something it never meant.
  const switchBehavior = (behaviorId: number) => {
    const target = behaviors.find((candidate) => candidate.id === behaviorId)
    const described = target !== undefined && paramEditors(target, value, context).param1.kind === 'described'
    const next = described ? { ...value, behaviorId } : { behaviorId, param1: 0, param2: 0 }
    const settled = target ? normalizeBinding(target, next, context) : next
    // A number carried over from the old behavior is not a choice of macro: start on one that exists.
    const first = macros?.[0]
    if (target && first) {
      const editors = paramEditors(target, settled, context)
      for (const slot of ['param1', 'param2'] as const) {
        const editor = editors[slot]
        const holdsMacro = editor.kind === 'described' && editor.descriptors.some(isMacroSlot)
        if (holdsMacro && !macros.some((macro) => macro.slot === settled[slot])) settled[slot] = first.slot
      }
    }
    onChange(settled)
  }
  const editors = behavior ? paramEditors(behavior, value, context) : null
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
    if (editor.kind === 'raw') {
      return (
        <NumberField
          key={slot}
          label={`${title} (raw)`}
          value={value[slot]}
          min={0}
          max={0xffffffff}
          disabled={disabled}
          live={liveNumbers}
          onCommit={(next) => change({ ...value, [slot]: next >>> 0 })}
        />
      )
    }
    return (
      <DescribedParam
        key={slot}
        title={title}
        named={holdTap}
        descriptors={editor.descriptors}
        value={value[slot]}
        layers={layers}
        macros={macros}
        disabled={disabled}
        live={liveNumbers}
        onChange={(next) => change({ ...value, [slot]: next })}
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
          value={value.behaviorId}
          disabled={disabled}
          onChange={(event) => switchBehavior(Number(event.target.value))}
          className="control"
        >
          {!behavior && <option value={value.behaviorId}>Unknown (#{value.behaviorId})</option>}
          {sorted.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {humanize(candidate.displayName)}
            </option>
          ))}
        </select>
      </div>
      {twoAxis ? (
        <TwoAxisParam kind={twoAxis} value={value.param1} disabled={disabled} live={liveNumbers} onChange={(param1) => change({ ...value, param1 })} />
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
