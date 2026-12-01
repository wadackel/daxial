import { useState } from 'react'
import { comboApi as api, comboSlots } from '../app/features'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import { bindingPhrase } from '../keymap/describe'
import { type BindingValue, normalizeBinding } from '../keymap/params'
import {
  COMBO_LIMITS,
  type ComboConfig,
  comboConfigOf,
  ComboSource,
  isEmptyCombo,
  RUNTIME_COMBO_IDENTIFIER,
  RuntimeComboApi,
  SlowReleaseOverride,
} from '../subsystems/runtime-combo'
import { BindingEditor } from './BindingEditor'
import { describeContext, type Jump, keyLegends, layerLabels } from './context'
import { neighborKey } from './key-geometry'
import { KeyboardView } from './KeyboardView'
import { ArrowIcon, ClockIcon } from './icons'
import { Body, Inspector, LayerPicker, NumberField, Rail, RailGroup, RailItem, ResetButton, ScreenHead, Section, SelectField, Switch, TextField } from './kit'
import { rowAfterDelete, useFocusRailRow } from './rail-focus'
import { cleanName, fitBytes, tooLongFor } from './text'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  revision: number
  /** The slot of the combo to show. */
  jump?: Jump
}

const SOURCE_TEXT: Record<ComboSource, string> = {
  [ComboSource.EMPTY]: 'New combo · not added yet',
  [ComboSource.DEFAULT]: 'Comes with the firmware · unchanged',
  [ComboSource.OVERRIDDEN]: 'Comes with the firmware · changed',
  [ComboSource.RUNTIME]: 'Added by you',
}

/** The combo's layer mask counts layers by their place in the keymap, not by layer id. */
const MASK_BITS = 32

const bindingText = bindingPhrase

const COPY_SUFFIX = ' copy'

/** The source is cut rather than the whole, so a long name does not lose the word that tells the two apart. */
const copyName = (name: string) => (name ? `${fitBytes(name, COMBO_LIMITS.nameBytes - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}` : '')

/**
 * A draft nothing was put into yet: `config` null stands for the starting values. `revision` is the
 * store's when the draft began; a Save or a Discard since then has settled the keyboard, and the draft
 * goes with it.
 */
interface Draft {
  slot: number
  revision: number
  name: string
  config: ComboConfig | null
}
const blankDraft = (slot: number, revision: number): Draft => ({ slot, revision, name: '', config: null })

/** Two key presses landing inside the window a combo waits for. A picture of the number below it. */
function TimingPicture({ ms }: { ms: number }) {
  return (
    <div className="timing-picture" aria-hidden="true">
      <div className="timing-track">
        <i className="timing-axis" />
        <span className="timing-window" />
        <span className="timing-tick" style={{ left: '22%' }} />
        <span className="timing-tick" style={{ left: '44%' }} />
      </div>
      <div className="timing-labels">
        <span>First key</span>
        <span className="mono">within {ms} ms</span>
        <span>counts as a combo</span>
      </div>
    </div>
  )
}

/** A time that either follows the shared setting (0 on the wire) or replaces it for this combo. */
function InheritedMs(props: {
  label: string
  /** The least the keyboard takes for this time; 0 where 0 turns the check off. */
  min: number
  value: number
  shared: number
  busy: boolean
  onChange: (value: number) => void
}) {
  const inherits = props.value === 0
  return (
    <div className="stack">
      <NumberField
        label={props.label}
        value={inherits ? props.shared : props.value}
        min={props.min}
        max={COMBO_LIMITS.maxMs}
        unit="ms"
        hint={inherits ? (props.shared === 0 ? 'Shared setting · off' : 'Shared setting') : props.min === 0 ? 'Only this combo · 0 goes back to the shared setting' : 'Only this combo'}
        disabled={props.busy}
        // Typing the shared number makes it this combo's own, so it stays when the shared one changes.
        // A typed 0 already means "follow the shared setting", so it writes nothing while following.
        borrowed={inherits}
        onCommit={(next) => {
          if (next !== props.value) props.onChange(next)
        }}
      />
      {!inherits && (
        <button type="button" className="btn sm h-auto min-h-[30px] max-w-full self-start py-1.5 whitespace-normal" disabled={props.busy} onClick={() => props.onChange(0)}>
          Use the shared {props.shared === 0 ? 'setting' : `${props.shared} ms`}
        </button>
      )}
    </div>
  )
}

export function CombosTab({ keyboard, store, busy, revision, jump }: Props) {
  const { data, write: writeToKeyboard } = useDeviceData(store, revision, comboSlots)
  const [selected, setSelected] = useState<number | 'timing'>(0)
  // A free slot has nothing on the keyboard to edit yet, so the combo collects here until added.
  const [draft, setDraft] = useState(blankDraft(0, revision))
  // Taking a key out of a two-key combo leaves something the keyboard would refuse. The keys are held
  // here, off the keyboard, until there are enough again.
  const [loose, setLoose] = useState<{ slot: number; revision: number; keyPositions: number[] } | null>(null)
  const [jumped, setJumped] = useState(0)
  // After something is deleted, reset or added its button is gone; the focus goes to what the list now shows.
  const focusSelected = useFocusRailRow()
  if (jump && jump.nonce !== jumped) {
    setJumped(jump.nonce)
    setSelected(jump.id)
    setLoose(null)
  }
  const layers = layerLabels(keyboard)
  const context = describeContext(keyboard)

  if (!data) return <p className="p-6 text-sm text-fg-muted">Reading combos…</p>
  const { settings, slots } = data
  if (slots.length === 0) return <p className="p-6 text-sm text-fg-muted">This firmware has no room for combos.</p>

  const select = (next: number | 'timing') => {
    setSelected(next)
    setLoose(null)
  }
  const timing = selected === 'timing'
  const slot = timing ? 0 : Math.min(selected, slots.length - 1)
  const combo = slots[slot]
  const empty = isEmptyCombo(combo)
  const keys = keyboard.layouts.layouts[keyboard.layouts.activeLayoutIndex]?.keys ?? []
  const legendLayer = keyboard.keymap.layers[0]
  const firstEmpty = slots.findIndex(isEmptyCombo)
  const used = slots.filter((each) => !isEmptyCombo(each)).length

  const { legendOf, keysText } = keyLegends(keyboard, context)

  const starter = keyboard.behaviors.find((behavior) => behavior.displayName === 'Key Press') ?? keyboard.behaviors[0]
  const starterBinding: BindingValue = starter
    ? normalizeBinding(starter, { behaviorId: starter.id, param1: 0, param2: 0 }, { layerIds: layers.map((layer) => layer.id) })
    : { behaviorId: 0, param1: 0, param2: 0 }
  const drafted = draft.slot === slot && draft.revision === revision ? draft : blankDraft(slot, revision)

  const config: ComboConfig =
    combo && !empty
      ? comboConfigOf(combo)
      : (drafted.config ?? {
          keyPositions: [],
          binding: starterBinding,
          layerMask: 0,
          enabled: true,
          timeoutMs: 0,
          requirePriorIdleMs: 0,
          slowReleaseOverride: SlowReleaseOverride.INHERIT,
        })

  const write = (change: (combos: RuntimeComboApi) => Promise<void>) =>
    writeToKeyboard(async (session) => {
      await change(api(session))
      store.markPending(RUNTIME_COMBO_IDENTIFIER)
    })
  const reset = () => {
    setLoose(null)
    return write((combos) => combos.resetCombo(slot)).then(focusSelected)
  }
  /** Deleting empties the slot; the next combo in the list, or the one before the last, is selected in its place. */
  const remove = () => {
    const rows = slots.flatMap((each, index) => (each && !isEmptyCombo(each) ? [index] : []))
    const next = rowAfterDelete(rows, rows.indexOf(slot))
    setLoose(null)
    void writeToKeyboard(async (session) => {
      await api(session).resetCombo(slot)
      store.markPending(RUNTIME_COMBO_IDENTIFIER)
      return true
    }).then((done) => {
      if (!done) return
      if (next !== undefined) select(next)
      focusSelected()
    })
  }
  /**
   * A combo on the keyboard changes from what the keyboard holds when the write runs, not from what
   * the screen showed, so an edit written meanwhile stays. A draft is the screen's own.
   */
  const apply = (patch: Partial<ComboConfig> | ((config: ComboConfig) => Partial<ComboConfig>)) => {
    const patched = (before: ComboConfig) => ({ ...before, ...(typeof patch === 'function' ? patch(before) : patch) })
    if (empty) return setDraft({ ...drafted, config: patched(config) })
    void writeToKeyboard(async (session, now) => {
      const held = now?.slots[slot]
      if (!held || isEmptyCombo(held)) return
      const before = comboConfigOf(held)
      const after = patched(before)
      if (JSON.stringify(after) === JSON.stringify(before)) return
      await api(session).setCombo(slot, after)
      store.markPending(RUNTIME_COMBO_IDENTIFIER)
    })
  }
  // A Save or a Discard settles what is on the keyboard, and keys held off it go with that.
  const held = !empty && loose?.slot === slot && loose.revision === revision ? loose.keyPositions : null
  const shownKeys = held ?? config.keyPositions
  const toggleKey = (position: number) => {
    const picked = shownKeys.includes(position)
    const keyPositions = picked ? shownKeys.filter((each) => each !== position) : [...shownKeys, position]
    if (keyPositions.length > COMBO_LIMITS.maxKeyPositions) return
    if (!empty && keyPositions.length < COMBO_LIMITS.minKeyPositions) return setLoose({ slot, revision, keyPositions })
    setLoose(null)
    apply({ keyPositions })
  }

  const sameKeys = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((position) => b.includes(position))
  // Two combos clash only where both are on and work on a common layer; no layers chosen means every layer.
  const meets = (a: number, b: number) => a === 0 || b === 0 || (a & b) !== 0
  const twin =
    shownKeys.length < COMBO_LIMITS.minKeyPositions || !config.enabled
      ? undefined
      : slots.find((each, index) => index !== slot && each && !isEmptyCombo(each) && each.enabled && meets(each.layerMask, config.layerMask) && sameKeys(each.keyPositions, shownKeys))
  const chosen = shownKeys.length
  const short = COMBO_LIMITS.minKeyPositions - chosen
  const source = empty ? ComboSource.EMPTY : (combo?.source ?? ComboSource.EMPTY)
  const full = firstEmpty === -1
  // Two live combos on the same keys would fight, so the copy is a draft until its keys are changed and it is added.
  const duplicate = () => {
    if (!combo || full) return
    setDraft({ slot: firstEmpty, revision, name: copyName(combo.name), config: { ...comboConfigOf(combo), enabled: true } })
    select(firstEmpty)
    focusSelected()
  }

  return (
    <Body>
      <Rail label="Combos" wide>
        <RailGroup title={`Combos · ${used} of ${slots.length}`}>
          {slots.map((each, index) =>
            !each || isEmptyCombo(each) ? null : (
              <RailItem
                key={index}
                selected={!timing && index === slot}
                onSelect={() => select(index)}
                detail={`${keysText(each.keyPositions)} · ${bindingText(comboConfigOf(each).binding, context)}`}
                detailView={
                  <>
                    {each.keyPositions.map((position, at) => (
                      <span key={at} className="keycap">
                        {legendOf(position)}
                      </span>
                    ))}
                    <ArrowIcon size={12} className="shrink-0" />
                    <span className="truncate">{bindingText(comboConfigOf(each).binding, context)}</span>
                  </>
                }
                trailing={each.enabled ? undefined : <span className="meta">Off</span>}
              >
                {cleanName(each.name) || 'Unnamed'}
              </RailItem>
            ),
          )}
          {!full && (
            <button
              type="button"
              aria-current={!timing && empty}
              className={`row add ${!timing && empty ? 'on' : ''}`}
              onClick={() => select(firstEmpty)}
            >
              + New combo
            </button>
          )}
          {full && <span className="help px-3 pt-2">All {slots.length} combos exist. Delete one to make room.</span>}
        </RailGroup>
        <RailGroup title="All combos">
          <RailItem selected={timing} onSelect={() => select('timing')}>
            <ClockIcon size={14} />
            Timing
          </RailItem>
        </RailGroup>
      </Rail>

      {timing ? (
        <>
          <main className="panel main">
            <ScreenHead title="Timing">These apply to every combo that does not set its own. Select a combo to give it its own. Applies at once. Save keeps it after a restart.</ScreenHead>
            <div className="stack max-w-[560px] gap-[22px]">
              <TimingPicture ms={settings.timeoutMs} />
              <div className="two">
                <NumberField
                  label="Keys must land within"
                  value={settings.timeoutMs}
                  min={1}
                  max={COMBO_LIMITS.maxMs}
                  unit="ms"
                  hint="How long after the first key the others may follow."
                  disabled={busy}
                  onCommit={(value) => void write((combos) => combos.setTimeoutMs(value))}
                />
                <NumberField
                  label="Quiet time before"
                  value={settings.requirePriorIdleMs}
                  min={0}
                  max={COMBO_LIMITS.maxMs}
                  unit="ms"
                  hint="Keys pressed sooner than this after typing do not start a combo. 0 turns the check off."
                  disabled={busy}
                  onCommit={(value) => void write((combos) => combos.setRequirePriorIdleMs(value))}
                />
              </div>
              <div className="stack">
                <Switch
                  label="Keep the action until every key is released"
                  checked={settings.slowRelease}
                  disabled={busy}
                  onChange={(value) => void write((combos) => combos.setSlowRelease(value))}
                />
                <span className="help">When off, the action ends as soon as one of the combo's keys is let go.</span>
              </div>
            </div>
          </main>
        </>
      ) : (
        <>
          <main className="panel main">
            <ScreenHead title={empty ? 'New combo' : cleanName(combo?.name ?? '') || 'Unnamed'}>
              {empty
                ? `Pick ${COMBO_LIMITS.minKeyPositions} to ${COMBO_LIMITS.maxKeyPositions} keys, choose what they do together, then add the combo.`
                : 'Press these keys together to run the combo. Click a key to add it or take it out.'}
            </ScreenHead>
            {legendLayer && (
              // The arrows walk the keys as they do on the keymap; here they move the focus only, and Space or Enter takes the key.
              <div
                className="contents"
                onKeyDown={(event) => {
                  const direction = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const)[event.key]
                  const from = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-key]') : null
                  if (!direction || !from) return
                  event.preventDefault()
                  const next = neighborKey(keys, Number(from.dataset.key), direction)
                  event.currentTarget.querySelector<HTMLElement>(`[data-key="${next}"]`)?.focus({ preventScroll: true })
                }}
              >
              <KeyboardView
                keys={keys}
                layer={legendLayer}
                context={context}
                selected={[]}
                marked={shownKeys}
                disabled={busy}
                onSelect={(positions) => positions[0] !== undefined && toggleKey(positions[0])}
              >
                <div className="legend">
                  <span>
                    <i className="b" aria-hidden="true" />
                    Tap above, hold below
                  </span>
                  <span>
                    <i className="m" aria-hidden="true" />
                    In this combo
                  </span>
                  <span role="status" className={held ? 'font-semibold text-accent' : ''}>
                    {held
                      ? `Pick ${short} more ${short === 1 ? 'key' : 'keys'}. The keyboard keeps ${keysText(config.keyPositions)} until then.`
                      : chosen >= COMBO_LIMITS.maxKeyPositions
                        ? `${chosen} keys chosen · that is the most a combo takes`
                        : `${chosen} ${chosen === 1 ? 'key' : 'keys'} chosen · a combo takes ${COMBO_LIMITS.minKeyPositions} to ${COMBO_LIMITS.maxKeyPositions}`}
                  </span>
                </div>
              </KeyboardView>
              </div>
            )}
          </main>

          <Inspector
            key={slot}
            label="Combo"
            selection={slot}
            title={chosen > 0 ? keysText(shownKeys) : 'No keys yet'}
            subtitle={SOURCE_TEXT[source]}
            footer={
              empty ? (
                <>
                  <div className="hstack">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || chosen < COMBO_LIMITS.minKeyPositions}
                      onClick={() => {
                        let added = false
                        void write(async (combos) => {
                          await combos.setCombo(slot, config)
                          added = true
                          // It is on the keyboard from here on: a name refused next must not leave it uncounted as unsaved.
                          store.markPending(RUNTIME_COMBO_IDENTIFIER)
                          if (drafted.name) await combos.setComboName(slot, drafted.name)
                        }).then(() => {
                          // A combo the keyboard refused is still a draft to correct.
                          if (!added) return
                          setDraft(blankDraft(slot, revision))
                          focusSelected()
                        })
                      }}
                    >
                      Add combo
                    </button>
                    {(drafted.config !== null || drafted.name !== '') && (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => {
                          setDraft(blankDraft(slot, revision))
                          focusSelected()
                        }}
                      >
                        Start over
                      </button>
                    )}
                  </div>
                  <span>Nothing reaches the keyboard until you add the combo. After that, changes apply at once and Save keeps them.</span>
                </>
              ) : (
                <>
                  <div className="hstack">
                    <button type="button" className="btn" disabled={busy || full} onClick={duplicate}>
                      Duplicate
                    </button>
                    {source === ComboSource.OVERRIDDEN && (
                      <ResetButton disabled={busy} onReset={reset} />
                    )}
                    {source === ComboSource.RUNTIME && (
                      <button type="button" className="btn" disabled={busy} onClick={remove}>
                        Delete
                      </button>
                    )}
                  </div>
                  {full && <span>All {slots.length} combos exist. Delete one to make room for a copy.</span>}
                  <span>
                    {source === ComboSource.DEFAULT && 'A combo that comes with the firmware cannot be deleted. Turn it off instead.'}
                    {source === ComboSource.OVERRIDDEN && 'Reset brings back the combo the firmware comes with. Applies at once. Save keeps it after a restart.'}
                    {source === ComboSource.RUNTIME && 'Delete removes the combo. Applies at once. Save keeps it after a restart.'}
                  </span>
                </>
              )
            }
          >
            {empty ? (
              <TextField
                label="Name"
                value={drafted.name}
                placeholder="Unnamed"
                disabled={busy}
                check={tooLongFor(COMBO_LIMITS.nameBytes)}
                onCommit={(name) => setDraft({ ...drafted, name: cleanName(name) })}
              />
            ) : (
              <div className="two">
                <TextField
                  key={slot}
                  label="Name"
                  value={combo?.name ?? ''}
                  placeholder="Unnamed"
                  disabled={busy}
                  check={tooLongFor(COMBO_LIMITS.nameBytes)}
                  onCommit={(name) => void write((combos) => combos.setComboName(slot, cleanName(name)))}
                />
                <div className="field">
                  {/* Takes the room of a label, so the switch lines up with the name field. */}
                  <span className="label invisible" aria-hidden="true">
                    State
                  </span>
                  <div className="flex h-[38px] items-center">
                    <Switch key={slot} label="Enabled" checked={config.enabled} disabled={busy} onChange={(enabled) => apply({ enabled })} />
                  </div>
                </div>
              </div>
            )}

            {twin && (
              <p className="note" role="status">
                {cleanName(twin.name) || 'Another combo'} uses the same keys. On a layer both work on, only one of them can run.
              </p>
            )}

            <Section title="What it does">
              <BindingEditor key={slot} value={config.binding} behaviors={keyboard.behaviors} layers={layers} names={keyboard} disabled={busy} onChange={(edit) => apply((before) => ({ binding: edit(before.binding) }))} />
            </Section>

            <LayerPicker
              label="Works on layers"
              hint="A combo looks only at the highest active layer. None chosen means every layer."
              mask={config.layerMask}
              layers={layers.slice(0, MASK_BITS)}
              disabled={busy}
              onChange={(layerMask) => apply({ layerMask })}
            />

            <Section title="Timing">
              <TimingPicture ms={config.timeoutMs || settings.timeoutMs} />
              <div className="two">
                <InheritedMs label="Keys must land within" min={1} value={config.timeoutMs} shared={settings.timeoutMs} busy={busy} onChange={(timeoutMs) => apply({ timeoutMs })} />
                <InheritedMs
                  min={0}
                  label="Quiet time before"
                  value={config.requirePriorIdleMs}
                  shared={settings.requirePriorIdleMs}
                  busy={busy}
                  onChange={(requirePriorIdleMs) => apply({ requirePriorIdleMs })}
                />
              </div>
              <SelectField
                label="Keep the action until every key is released"
                value={config.slowReleaseOverride}
                options={[
                  { value: SlowReleaseOverride.INHERIT, label: `Shared setting (${settings.slowRelease ? 'on' : 'off'})` },
                  { value: SlowReleaseOverride.ON, label: 'On' },
                  { value: SlowReleaseOverride.OFF, label: 'Off' },
                ]}
                disabled={busy}
                onChange={(slowReleaseOverride) => apply({ slowReleaseOverride })}
              />
            </Section>
          </Inspector>
        </>
      )}
    </Body>
  )
}
