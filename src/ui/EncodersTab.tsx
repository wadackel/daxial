import { useRef } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import { describeBinding, type DescribeContext, phraseOf } from '../keymap/describe'
import { sensorLabel } from '../keymap/names'
import { isModeSlot, paramEditors } from '../keymap/params'
import { isTwoAxisBehavior, twoAxisKind } from '../keymap/two-axis'
import { splitModifiers } from '../keys/keycodes'
import { ENCODER_MAX_TAP_MS, type EncoderBinding, type EncoderTurn } from '../subsystems/dax-encoder'
import { BindingEditor } from './BindingEditor'
import { describeContext, layerLabels } from './context'
import { BrightnessIcon, ClockwiseIcon, CounterclockwiseIcon, EncoderIcon, PointerIcon, TrackballIcon, VolumeIcon, WheelIcon } from './icons'
import { Body, EmptyNote, Inspector, NumberField, ResetButton, ScreenHead } from './kit'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  /** Held by the workspace, so the turn chosen is still chosen after a visit to another screen. */
  selection: EncoderTurn | null
  onSelect: (turn: EncoderTurn) => void
}

/** ZMK's pointer behaviors emit on a 16 ms tick, so a shorter tap produces no movement at all. */
const POINTER_MIN_TAP_MS = 16

const same = (a: EncoderBinding | undefined, b: EncoderBinding | undefined) =>
  !!a && !!b && a.behaviorId === b.behaviorId && a.param1 === b.param1 && a.param2 === b.param2 && a.tapMs === b.tapMs

const directionLabel = { cw: 'Clockwise', ccw: 'Counterclockwise' } as const

const phrase = phraseOf

/** Usages by HID page, as `page << 16 | id`: consumer and keyboard volume, consumer brightness. */
const VOLUME = new Set([0x0c00e9, 0x0c00ea, 0x0c00e2, 0x07007f, 0x070080, 0x070081])
const BRIGHTNESS = new Set([0x0c006f, 0x0c0070])

/** A picture of what a turn does, where one helps: scrolling, the pointer, a pointer mode, volume, brightness. */
function turnIcon(binding: EncoderBinding, context: DescribeContext) {
  const behavior = context.behaviors.get(binding.behaviorId)
  const name = behavior?.displayName ?? ''
  const twoAxis = twoAxisKind(name)
  if (twoAxis) return twoAxis.label === 'Scroll' ? <WheelIcon size={14} className="shrink-0" /> : <PointerIcon size={14} className="shrink-0" />
  const first = behavior && paramEditors(behavior, binding, { layerIds: context.layers.map((layer) => layer.id) }).param1
  if (first?.kind === 'described' && first.descriptors.some(isModeSlot)) return <TrackballIcon size={14} className="shrink-0" />
  if (name !== 'Key Press') return null
  const { usage } = splitModifiers(binding.param1)
  if (VOLUME.has(usage)) return <VolumeIcon size={14} className="shrink-0" />
  if (BRIGHTNESS.has(usage)) return <BrightnessIcon size={14} className="shrink-0" />
  return null
}

export function EncodersTab({ keyboard, store, busy, selection, onSelect }: Props) {
  const table = useRef<HTMLDivElement>(null)

  if (!keyboard.encoders) {
    return (
      <Body>
        <main className="panel main center">
          <p className="help max-w-[420px] text-center">
            This firmware has no runtime encoder bindings. Build it with the encoder behavior of zmk-dax-modules to edit them here.
          </p>
        </main>
      </Body>
    )
  }

  const layers = layerLabels(keyboard)
  const context = describeContext(keyboard)
  const encoderOf = (sensorIndex: number) => keyboard.encoders?.find((encoder) => encoder.sensor.index === sensorIndex)
  const stored = (target: EncoderTurn) => {
    const entry = encoderOf(target.sensorIndex)?.layers.find((layer) => layer.layer === target.layer)
    return target.direction === 'cw' ? entry?.cwBinding : entry?.ccwBinding
  }
  const stateOf = (target: EncoderTurn) => encoderOf(target.sensorIndex)?.states?.[target.layer]?.[target.direction]
  const current = selection ? stored(selection) : undefined
  const currentState = selection ? stateOf(selection) : undefined
  const apply = (edit: (binding: EncoderBinding) => EncoderBinding) => {
    if (selection) void store.editEncoderBinding(selection, edit)
  }
  const behavior = current ? context.behaviors.get(current.behaviorId) : undefined
  const tapTooShort = !!current && !!behavior && isTwoAxisBehavior(behavior.displayName) && current.tapMs < POINTER_MIN_TAP_MS
  const sensorName = (index: number) => keyboard.encoders?.find((encoder) => encoder.sensor.index === index)?.sensor.name ?? ''
  const selectionKey = selection ? `${selection.sensorIndex}:${selection.layer}:${selection.direction}` : ''

  return (
    <Body>
      <main className="panel main">
        <ScreenHead title="Encoders">What each turn does, layer by layer. Turns that match {layers[0].label} are greyed. Select a turn to change it.</ScreenHead>
        <div
          ref={table}
          className="grid grid-cols-[repeat(auto-fit,minmax(min(360px,100%),1fr))] gap-[14px]"
          onKeyDown={(event) => {
            const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[event.key]
            if (step === undefined || !(event.target instanceof HTMLElement) || !event.target.classList.contains('cell')) return
            // Two turns a row, so a row up or down is two cells away within the same encoder.
            const cells = [...(event.target.closest('[role=table]')?.querySelectorAll<HTMLElement>('.cell') ?? [])]
            const at = cells.indexOf(event.target)
            // Left and right stay within the row.
            if ((step === -1 && at % 2 === 0) || (step === 1 && at % 2 === 1)) return
            // A turn the keymap sets cannot be chosen: up and down pass over it, left and right stop.
            let target = at + step
            while (Math.abs(step) === 2 && cells[target] && !(cells[target] instanceof HTMLButtonElement)) target += step
            const next = cells[target]
            // At the last row there is nowhere to go, and the panel must not scroll instead.
            event.preventDefault()
            if (!(next instanceof HTMLButtonElement)) return
            next.focus()
            next.click()
          }}
        >
          {keyboard.encoders.map((encoder) => (
            <section key={encoder.sensor.index} aria-label={sensorLabel(encoder.sensor.name)} className="card">
              <h2 className="flex items-center gap-2">
                <EncoderIcon />
                {sensorLabel(encoder.sensor.name)}
              </h2>
              {/* A real table cannot take the grid: giving its rows another display drops their table semantics in some browsers. */}
              <div role="table" aria-label={sensorLabel(encoder.sensor.name)} className="tbl">
                <div role="row" className="contents">
                  <span role="columnheader" className="caps">
                    Layer
                  </span>
                  <span role="columnheader" className="caps flex items-center gap-1.5">
                    <ClockwiseIcon size={14} className="shrink-0" />
                    Clockwise
                  </span>
                  <span role="columnheader" className="caps flex items-center gap-1.5">
                    <CounterclockwiseIcon size={14} className="shrink-0" />
                    {/* The soft hyphen lets the word break where its column is too narrow for it. */}
                    <span className="min-w-0">Counter{'\u00ad'}clockwise</span>
                  </span>
                </div>
                {layers.map((layer, position) => (
                  <div key={layer.id} role="row" className="contents">
                    <span role="rowheader" className="lname truncate">
                      <span className="n mono" aria-hidden="true">
                        {position}
                      </span>
                      {layer.label}
                    </span>
                    {(['cw', 'ccw'] as const).map((direction) => {
                      const target = { sensorIndex: encoder.sensor.index, layer: layer.id, direction }
                      const binding = stored(target)
                      if (!binding) {
                        return (
                          <span key={direction} role="cell" className="min-w-0">
                            <span className="cell quiet flex items-center">Set in the keymap</span>
                          </span>
                        )
                      }
                      const description = describeBinding(binding, context)
                      const dead = isTwoAxisBehavior(context.behaviors.get(binding.behaviorId)?.displayName ?? '') && binding.tapMs < POINTER_MIN_TAP_MS
                      const quiet = position > 0 && same(binding, stored({ ...target, layer: layers[0].id }))
                      const unsaved = stateOf(target)?.unsaved ?? false
                      const isSelected =
                        selection?.sensorIndex === target.sensorIndex &&
                        selection.layer === target.layer &&
                        selection.direction === direction
                      return (
                        <span key={direction} role="cell" className="min-w-0">
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            aria-label={`${sensorLabel(encoder.sensor.name)}, ${layer.label}, ${directionLabel[direction]}: ${phrase(description)}, held ${binding.tapMs} ms${dead ? ', too short to do anything' : ''}${quiet ? `, same as ${layers[0].label}` : ''}${unsaved ? ', not saved yet' : ''}`}
                            title={unsaved ? 'Not saved yet' : undefined}
                            onClick={() => onSelect(target)}
                            className={`cell relative flex items-center gap-1.5 ${isSelected ? 'on' : quiet ? 'quiet' : ''}`}
                          >
                            {turnIcon(binding, context)}
                            <span className="truncate">
                              {phrase(description)}
                              {dead && <span className="warn"> · does nothing</span>}
                            </span>
                            {unsaved && <i className="dot" aria-hidden="true" />}
                          </button>
                        </span>
                      )
                    })}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </main>

      {selection && current ? (
        <Inspector
          label="Encoder binding"
          selection={selectionKey}
          title={phrase(describeBinding(current, context))}
          subtitle={`${sensorLabel(sensorName(selection.sensorIndex))} · ${layers.find((layer) => layer.id === selection.layer)?.label ?? ''} · ${directionLabel[selection.direction]}${currentState?.unsaved ? ' · not saved yet' : ''}`}
          footer={
            <>
              {currentState?.written && (
                <div className="hstack">
                  <ResetButton disabled={busy} onReset={() => store.resetEncoderBinding(selection)} />
                </div>
              )}
              <span>
                {currentState?.written && 'Reset brings back the binding the keymap gives. '}
                Applies at once. Save keeps it after a restart.
              </span>
            </>
          }
        >
          <BindingEditor
            key={selectionKey}
            value={current}
            behaviors={keyboard.behaviors}
            layers={layers}
            names={keyboard}
            tapOnly
            disabled={busy}
            onChange={(edit) => apply((before) => ({ ...edit(before), tapMs: before.tapMs }))}
          />
          <NumberField
            key={`tap:${selectionKey}`}
            label="Hold time"
            hint={`How long the turn holds its action. Scrolling and pointer moves need ${POINTER_MIN_TAP_MS} ms or more.`}
            unit="ms"
            value={current.tapMs}
            min={0}
            max={ENCODER_MAX_TAP_MS}
            disabled={busy}
            onCommit={(tapMs) => apply((before) => ({ ...before, tapMs }))}
          />
          {tapTooShort && (
            <p className="note">
              Below {POINTER_MIN_TAP_MS} ms this turn does nothing. Use a hold time of {POINTER_MIN_TAP_MS} ms or more.
            </p>
          )}
        </Inspector>
      ) : (
        <Inspector
          label="Encoder binding"
          empty={
            <EmptyNote icon={<EncoderIcon size={20} />} title="Select a turn">
              <span>Pick one to change what it does on that layer.</span>
              <span>Applies at once. Save keeps it after a restart.</span>
            </EmptyNote>
          }
        />
      )}
    </Body>
  )
}
