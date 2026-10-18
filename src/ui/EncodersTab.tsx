import { useRef, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { Binding as RsrBindingMessage } from '../gen/cormoran/rsr/custom_pb.js'
import { describeBinding, type DescribeContext, phraseOf } from '../keymap/describe'
import { sensorLabel } from '../keymap/names'
import { isTwoAxisBehavior, twoAxisKind } from '../keymap/two-axis'
import { splitModifiers } from '../keys/keycodes'
import type { RotationDirection, RsrBinding } from '../subsystems/rsr'
import { BindingEditor } from './BindingEditor'
import { describeContext, layerLabels } from './context'
import { BrightnessIcon, ClockwiseIcon, CounterclockwiseIcon, EncoderIcon, PointerIcon, VolumeIcon, WheelIcon, WriteIcon } from './icons'
import { EmptyNote, Inspector, NumberField, ScreenHead } from './kit'

interface Selection {
  sensorIndex: number
  layer: number
  direction: RotationDirection
}

/** The turn being edited and what it would be written as. */
export interface EncoderEdit {
  selection: Selection
  draft: RsrBinding
}

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  /** Held by the workspace, so an edit not written yet is still there after a visit to another screen. */
  edit: EncoderEdit | null
  onEdit(edit: EncoderEdit): void
}

/** ZMK's pointer behaviors emit on a 16 ms tick, so a shorter tap produces no movement at all. */
const POINTER_MIN_TAP_MS = 16

const toDraft = (binding: RsrBindingMessage | undefined): RsrBinding => ({
  behaviorId: binding?.behaviorId ?? 0,
  param1: binding?.param1 ?? 0,
  param2: binding?.param2 ?? 0,
  tapMs: binding?.tapMs ?? 0,
})

const same = (a: RsrBinding, b: RsrBinding) =>
  a.behaviorId === b.behaviorId && a.param1 === b.param1 && a.param2 === b.param2 && a.tapMs === b.tapMs

const directionLabel = { cw: 'Clockwise', ccw: 'Counterclockwise' } as const

const phrase = phraseOf

/** Usages by HID page, as `page << 16 | id`: consumer and keyboard volume, consumer brightness. */
const VOLUME = new Set([0x0c00e9, 0x0c00ea, 0x0c00e2, 0x07007f, 0x070080, 0x070081])
const BRIGHTNESS = new Set([0x0c006f, 0x0c0070])

/** A picture of what a turn does, where one helps: scrolling, the pointer, volume, brightness. */
function turnIcon(binding: RsrBinding, context: DescribeContext) {
  const name = context.behaviors.get(binding.behaviorId)?.displayName ?? ''
  const twoAxis = twoAxisKind(name)
  if (twoAxis) return twoAxis.label === 'Scroll' ? <WheelIcon size={14} className="shrink-0" /> : <PointerIcon size={14} className="shrink-0" />
  if (name !== 'Key Press') return null
  const { usage } = splitModifiers(binding.param1)
  if (VOLUME.has(usage)) return <VolumeIcon size={14} className="shrink-0" />
  if (BRIGHTNESS.has(usage)) return <BrightnessIcon size={14} className="shrink-0" />
  return null
}

export function EncodersTab({ keyboard, store, busy, edit, onEdit }: Props) {
  const table = useRef<HTMLDivElement>(null)
  const write = useRef<HTMLButtonElement>(null)
  // Another turn was asked for while this one waits to be written.
  const [held, setHeld] = useState(false)
  const selection = edit?.selection ?? null
  const draft = edit?.draft ?? null
  const setDraft = (next: RsrBinding) => {
    setHeld(false)
    if (selection) onEdit({ selection, draft: next })
  }

  if (!keyboard.encoders) {
    return (
      <div className="body">
        <main className="panel main center">
          <p className="help max-w-[420px] text-center">
            This firmware has no runtime encoder bindings. Build it with the runtime sensor rotate module to edit them here.
          </p>
        </main>
      </div>
    )
  }

  const layers = layerLabels(keyboard)
  const context = describeContext(keyboard)
  const stored = (target: Selection) => {
    const entry = keyboard.encoders
      ?.find((encoder) => encoder.sensor.index === target.sensorIndex)
      ?.layers.find((layer) => layer.layer === target.layer)
    return toDraft(target.direction === 'cw' ? entry?.cwBinding : entry?.ccwBinding)
  }
  const current = selection ? stored(selection) : null
  const unwritten = !!draft && !!current && !same(draft, current)
  const select = (target: Selection) => {
    // Choosing the turn already being edited must not throw the edit away.
    if (selection && target.sensorIndex === selection.sensorIndex && target.layer === selection.layer && target.direction === selection.direction) return
    // A write goes to flash at once, so one turn at a time is open: moving on would drop this edit
    // without a word, or leave several waiting with nothing to say which were written.
    if (unwritten) {
      setHeld(true)
      write.current?.focus()
      return
    }
    setHeld(false)
    onEdit({ selection: target, draft: stored(target) })
  }
  const behavior = draft ? context.behaviors.get(draft.behaviorId) : undefined
  const tapTooShort = !!draft && !!behavior && isTwoAxisBehavior(behavior.displayName) && draft.tapMs < POINTER_MIN_TAP_MS
  const sensorName = (index: number) => keyboard.encoders?.find((encoder) => encoder.sensor.index === index)?.sensor.name ?? ''
  const selectionKey = selection ? `${selection.sensorIndex}:${selection.layer}:${selection.direction}` : ''

  return (
    <div className="body">
      <main className="panel main">
        <ScreenHead title="Encoders">What each turn does, layer by layer. Turns that match {layers[0].label} are greyed. Select a turn to change it.</ScreenHead>
        <div
          ref={table}
          className="grid grid-cols-[repeat(auto-fit,minmax(360px,1fr))] gap-[14px]"
          onKeyDown={(event) => {
            const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[event.key]
            if (step === undefined || !(event.target instanceof HTMLElement) || !event.target.classList.contains('cell')) return
            // Two turns a row, so a row up or down is two cells away within the same encoder.
            const cells = [...(event.target.closest('[role=table]')?.querySelectorAll<HTMLElement>('.cell') ?? [])]
            const at = cells.indexOf(event.target)
            // Left and right stay within the row.
            if ((step === -1 && at % 2 === 0) || (step === 1 && at % 2 === 1)) return
            const next = cells[at + step]
            // At the last row there is nowhere to go, and the panel must not scroll instead.
            event.preventDefault()
            if (!next) return
            // A turn that cannot be chosen yet does not take the focus either.
            if (!unwritten) next.focus()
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
                    <ClockwiseIcon size={14} />
                    Clockwise
                  </span>
                  <span role="columnheader" className="caps flex items-center gap-1.5">
                    <CounterclockwiseIcon size={14} />
                    Counterclockwise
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
                      const description = describeBinding(binding, context)
                      const dead = isTwoAxisBehavior(context.behaviors.get(binding.behaviorId)?.displayName ?? '') && binding.tapMs < POINTER_MIN_TAP_MS
                      const quiet = position > 0 && same(binding, stored({ ...target, layer: layers[0].id }))
                      const isSelected =
                        selection?.sensorIndex === target.sensorIndex &&
                        selection.layer === target.layer &&
                        selection.direction === direction
                      return (
                        <span key={direction} role="cell" className="min-w-0">
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            aria-label={`${sensorLabel(encoder.sensor.name)}, ${layer.label}, ${directionLabel[direction]}: ${phrase(description)}, held ${binding.tapMs} ms${dead ? ', too short to do anything' : ''}${quiet ? `, same as ${layers[0].label}` : ''}`}
                            onClick={() => select(target)}
                            className={`cell flex items-center gap-1.5 ${isSelected ? 'on' : quiet ? 'quiet' : ''}`}
                          >
                            {turnIcon(binding, context)}
                            <span className="truncate">
                              {phrase(description)}
                              {dead && <span className="warn"> · does nothing</span>}
                            </span>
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

      {selection && draft && current ? (
        <Inspector
          label="Encoder binding"
          title={phrase(describeBinding(current, context))}
          subtitle={`${sensorLabel(sensorName(selection.sensorIndex))} · ${layers.find((layer) => layer.id === selection.layer)?.label ?? ''} · ${directionLabel[selection.direction]}${same(draft, current) ? '' : ' · not written yet'}`}
          footer={
            <>
              <div className="hstack">
                <button
                  ref={write}
                  type="button"
                  disabled={busy || same(draft, current)}
                  onClick={() => {
                    // The button turns itself off once the write lands; the focus goes back to the turn it edited.
                    table.current?.querySelector<HTMLElement>('.cell.on')?.focus()
                    void store.setEncoderBinding({ ...selection, binding: draft })
                  }}
                  className="btn primary flex-1"
                >
                  <WriteIcon size={14} />
                  Write to keyboard
                </button>
                <button type="button" disabled={busy || same(draft, current)} onClick={() => setDraft(current)} className="btn">
                  Revert
                </button>
              </div>
              {held && unwritten && (
                <span role="status" className="err">
                  Write or revert this turn first.
                </span>
              )}
              <span>Stored for good as soon as it is written. Discard does not undo it.</span>
            </>
          }
        >
          {!same(draft, current) && (
            <div className="draft-tiles">
              <div className="draft-tile">
                <span className="draft-label">On the keyboard</span>
                <span className="draft-value">{phrase(describeBinding(current, context))}</span>
                <span className="draft-held">held {current.tapMs} ms</span>
              </div>
              <div className="draft-tile on">
                <span className="draft-label">Draft</span>
                <span className="draft-value">{phrase(describeBinding(draft, context))}</span>
                <span className="draft-held">held {draft.tapMs} ms</span>
              </div>
            </div>
          )}
          <BindingEditor
            key={selectionKey}
            liveNumbers
            value={draft}
            behaviors={keyboard.behaviors}
            layers={layers}
            macros={keyboard.macros}
            disabled={busy}
            onChange={(next) => setDraft({ ...next, tapMs: draft.tapMs })}
          />
          <NumberField
            key={`tap:${selectionKey}`}
            label="Hold time"
            hint={`How long the turn holds its action. Scrolling and pointer moves need ${POINTER_MIN_TAP_MS} ms or more.`}
            unit="ms"
            value={draft.tapMs}
            min={0}
            max={1000}
            disabled={busy}
            live
            onCommit={(tapMs) => setDraft({ ...draft, tapMs })}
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
              <span>Nothing reaches the keyboard until you press Write to keyboard.</span>
            </EmptyNote>
          }
        />
      )}
    </div>
  )
}
