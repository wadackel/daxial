import { useRef, useState } from 'react'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import type { Binding as RsrBindingMessage } from '../gen/cormoran/rsr/custom_pb.js'
import { type BindingDescription, describeBinding } from '../keymap/describe'
import { isTwoAxisBehavior } from '../keymap/two-axis'
import type { RotationDirection, RsrBinding } from '../subsystems/rsr'
import { BindingEditor } from './BindingEditor'
import { describeContext, layerLabels } from './context'
import { Inspector, NumberField, ScreenHead } from './kit'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
}

interface Selection {
  sensorIndex: number
  layer: number
  direction: RotationDirection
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

const SENSOR_NAMES: Record<string, string> = { encoder_left: 'Left encoder', encoder_right: 'Right encoder' }

/** The firmware reports devicetree node names; the screen shows them as words. */
const humanize = (name: string) => {
  const words = name.replace(/[_-]+/g, ' ').trim().toLowerCase()
  return SENSOR_NAMES[name] ?? words.charAt(0).toUpperCase() + words.slice(1)
}

const phrase = (description: BindingDescription) => [description.secondary, description.primary].filter(Boolean).join(' ')

export function EncodersTab({ keyboard, store, busy }: Props) {
  const [selection, setSelection] = useState<Selection | null>(null)
  const [draft, setDraft] = useState<RsrBinding | null>(null)
  const table = useRef<HTMLDivElement>(null)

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
  const select = (target: Selection) => {
    // Choosing the turn already being edited must not throw the edit away.
    if (selection && target.sensorIndex === selection.sensorIndex && target.layer === selection.layer && target.direction === selection.direction) return
    setSelection(target)
    setDraft(stored(target))
  }
  const current = selection ? stored(selection) : null
  const behavior = draft ? context.behaviors.get(draft.behaviorId) : undefined
  const tapTooShort = !!draft && !!behavior && isTwoAxisBehavior(behavior.displayName) && draft.tapMs < POINTER_MIN_TAP_MS
  const sensorName = (index: number) => keyboard.encoders?.find((encoder) => encoder.sensor.index === index)?.sensor.name ?? ''
  const selectionKey = selection ? `${selection.sensorIndex}:${selection.layer}:${selection.direction}` : ''

  return (
    <div className="body">
      <main className="panel main">
        <ScreenHead title="Encoders">What each turn does, layer by layer. Select a turn to change it.</ScreenHead>
        <div
          ref={table}
          className="grid grid-cols-[repeat(auto-fit,minmax(400px,1fr))] gap-[14px]"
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
            next.focus()
            next.click()
          }}
        >
          {keyboard.encoders.map((encoder) => (
            <section key={encoder.sensor.index} aria-label={humanize(encoder.sensor.name)} className="card">
              <h2>{humanize(encoder.sensor.name)}</h2>
              {/* A real table cannot take the grid: giving its rows another display drops their table semantics in some browsers. */}
              <div role="table" aria-label={humanize(encoder.sensor.name)} className="tbl">
                <div role="row" className="contents">
                  <span role="columnheader" className="caps">
                    Layer
                  </span>
                  <span role="columnheader" className="caps">
                    Clockwise
                  </span>
                  <span role="columnheader" className="caps">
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
                      const isSelected =
                        selection?.sensorIndex === target.sensorIndex &&
                        selection.layer === target.layer &&
                        selection.direction === direction
                      return (
                        <span key={direction} role="cell" className="min-w-0">
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            aria-label={`${humanize(encoder.sensor.name)}, ${layer.label}, ${directionLabel[direction]}: ${phrase(description) || 'Nothing'}, held ${binding.tapMs} ms${dead ? ', too short to do anything' : ''}`}
                            onClick={() => select(target)}
                            className={`cell block truncate ${isSelected ? 'on' : ''}`}
                          >
                            {phrase(description)}
                            {dead && <span className="warn"> · does nothing</span>}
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
          title={phrase(describeBinding(current, context)) || 'Nothing'}
          subtitle={`${humanize(sensorName(selection.sensorIndex))} · ${layers.find((layer) => layer.id === selection.layer)?.label ?? ''} · ${directionLabel[selection.direction]}${same(draft, current) ? '' : ' · not written yet'}`}
          footer={
            <>
              <div className="hstack">
                <button
                  type="button"
                  disabled={busy || same(draft, current)}
                  onClick={() => {
                    // The button turns itself off once the write lands; the focus goes back to the turn it edited.
                    table.current?.querySelector<HTMLElement>('.cell.on')?.focus()
                    void store.setEncoderBinding({ ...selection, binding: draft })
                  }}
                  className="btn primary flex-1"
                >
                  Write to keyboard
                </button>
                <button type="button" disabled={busy || same(draft, current)} onClick={() => setDraft(current)} className="btn">
                  Revert
                </button>
              </div>
              <span>Stored for good as soon as it is written. Discard does not undo it.</span>
            </>
          }
        >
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
            <div className="stack items-center">
              <strong className="text-fg">Select a turn</strong>
              <span>Pick one to change what it does on that layer.</span>
              <span>Nothing reaches the keyboard until you press Write to keyboard.</span>
            </div>
          }
        />
      )}
    </div>
  )
}
