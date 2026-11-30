import { useEffect, useEffectEvent, useState, useRef } from 'react'
import { gestureApi as connect, gestureConfig } from '../app/features'
import type { ConnectedKeyboard, KeyboardStore } from '../app/keyboard-store'
import { bindingPhrase } from '../keymap/describe'
import { nodeLabel } from '../keymap/names'
import { type BindingValue, sameBinding } from '../keymap/params'
import {
  DAX_GESTURE_IDENTIFIER,
  DaxGestureApi,
  GESTURE_DIRECTIONS,
  type Gesture,
  type GestureConfig,
  type GestureDirection,
  type GestureEvent,
  type GestureProfile,
  type GestureTuning,
  isValidPattern,
  MAX_STROKES,
} from '../subsystems/dax-gesture'
import { BindingEditor } from './BindingEditor'
import { describeContext, type Jump, layerLabels } from './context'
import { GestureShape } from './GestureShape'
import { GestureIcon, LiveViewIcon, RecognitionIcon, RecordIcon } from './icons'
import { Body, EmptyNote, Inspector, LayerPicker, NumberField, Rail, RailGroup, RailItem, type Removed, ScreenHead, Section, Switch, UndoToast } from './kit'
import { walkItems } from './walk'
import { humanize } from './text'
import { useDeviceData } from './use-device-data'

interface Props {
  keyboard: ConnectedKeyboard
  store: KeyboardStore
  busy: boolean
  revision: number
  /** The index of the gesture set to show. */
  jump?: Jump
}

const ARROWS: Record<GestureDirection, string> = { up: '↑', down: '↓', left: '←', right: '→' }
const arrows = (pattern: GestureDirection[]) => pattern.map((direction) => ARROWS[direction]).join(' ')
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const inWords = (pattern: GestureDirection[]) => capitalize(pattern.join(', then '))

export function GesturesTab({ keyboard, store, busy, revision, jump }: Props) {
  const { data: config, write: writeToKeyboard } = useDeviceData(store, revision, gestureConfig)
  const [view, setView] = useState<'set' | 'recognition' | 'live'>('set')
  const [profileIndex, setProfileIndex] = useState(0)
  const [slotIndex, setSlotIndex] = useState<number | null>(null)
  const [jumped, setJumped] = useState(0)
  if (jump && jump.nonce !== jumped) {
    setJumped(jump.nonce)
    setView('set')
    setProfileIndex(jump.id)
    setSlotIndex(null)
  }
  const [live, setLive] = useState(false)
  const [seen, setSeen] = useState<{ pattern: GestureDirection[]; firedSlot: number | null } | null>(null)
  /** The gesture being redrawn on the trackball, and what has been drawn so far. */
  const [capture, setCapture] = useState<{ index: number; drawn: GestureDirection[] } | null>(null)
  const [removed, setRemoved] = useState<Removed | null>(null)
  /** `operation` resolves to whether it wrote anything. */
  const write = (operation: (api: DaxGestureApi, now: GestureConfig | undefined) => Promise<boolean>) => {
    // Whatever changes next may take the slot the removed gesture had: putting it back is off the table.
    setRemoved(null)
    return writeToKeyboard(async (session, now) => {
      const wrote = await operation(connect(session), now)
      if (wrote) store.markPending(DAX_GESTURE_IDENTIFIER)
      return wrote
    })
  }
  const writeSetting = (operation: (api: DaxGestureApi) => Promise<void>) => void write((api) => operation(api).then(() => true))
  /**
   * A gesture slot changes from what it holds when the write runs, not from what the screen showed:
   * an edit written meanwhile, or a removal, stays. An edit that returns the slot as it was writes nothing.
   */
  const changeSlot = (index: number, edit: (now: Gesture | null) => Gesture | null) =>
    write(async (api, now) => {
      const before = now?.slots[index] ?? null
      const after = edit(before)
      if (after === before) return false
      await api.setSlot(index, after)
      return true
    })
  const changeGesture = (index: number, edit: (gesture: Gesture) => Gesture) => void changeSlot(index, (now) => now && edit(now))

  const onEvent = useEffectEvent((event: GestureEvent) => {
    switch (event.kind) {
      case 'stroke':
        setSeen({ pattern: event.pattern, firedSlot: null })
        break
      case 'fired':
        setSeen((previous) => ({ pattern: config?.slots[event.slot]?.pattern ?? previous?.pattern ?? [], firedSlot: event.slot }))
        break
      case 'captureStroke':
        setCapture((current) => current && { ...current, drawn: event.pattern })
        break
      case 'captureDone': {
        // It may have been edited, or removed, while it was drawn.
        if (capture && isValidPattern(event.pattern)) changeGesture(capture.index, (gesture) => ({ ...gesture, pattern: event.pattern }))
        setCapture(null)
        break
      }
    }
  })

  useEffect(() => {
    let stale = false
    let unsubscribe: (() => void) | undefined
    // Listening sends nothing to the keyboard, so it is a read: a write would make every screen read again.
    // oxlint-disable-next-line no-restricted-properties -- it keeps no copy: each event goes to onEvent as it comes
    void store
      .read(async (session) => connect(session).onEvent((event) => onEvent(event)))
      .then((stop) => {
        if (stale) stop?.()
        else unsubscribe = stop
      })
    return () => {
      stale = true
      unsubscribe?.()
    }
  }, [store])

  // A gesture added to a long list would otherwise be selected out of sight.
  const gestureList = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (slotIndex !== null) gestureList.current?.querySelector('.item.on')?.scrollIntoView?.({ block: 'nearest' })
  }, [slotIndex, config])

  // Leaving the screen with live view on would keep the keyboard reporting to nobody.
  useEffect(() => {
    if (!live) return
    return () => void store.use((session) => connect(session).setEvents(false))
  }, [live, store])

  // A capture left waiting would hold the pointer still until the keyboard gives up on it. Read from
  // a ref on unmount only: a cleanup keyed on `capture` would also cancel after every finished capture.
  const captureWaits = useRef(false)
  useEffect(() => {
    captureWaits.current = capture !== null
  }, [capture])
  useEffect(
    () => () => {
      if (captureWaits.current) void store.use((session) => connect(session).cancelCapture())
    },
    [store],
  )

  if (!config) return <p className="p-6 text-sm text-fg-muted">Reading gesture settings…</p>
  if (config.profiles.length === 0) {
    return <p className="p-6 text-sm text-fg-muted">This firmware declares no gesture sets.</p>
  }

  const layers = layerLabels(keyboard)
  const context = describeContext(keyboard)
  const profile: GestureProfile = config.profiles[Math.min(profileIndex, config.profiles.length - 1)]
  const gestures = config.slots
    .map((gesture, index) => ({ gesture, index }))
    .filter((entry): entry is { gesture: Gesture; index: number } => entry.gesture?.profile === profile.index)
  const shapeCount = new Map<string, number>()
  for (const { gesture } of gestures) shapeCount.set(gesture.pattern.join(), (shapeCount.get(gesture.pattern.join()) ?? 0) + 1)
  const sharesShape = (gesture: Gesture) => (shapeCount.get(gesture.pattern.join()) ?? 0) > 1
  const selected = slotIndex === null ? null : (gestures.find((entry) => entry.index === slotIndex) ?? null)
  const freeSlot = config.slots.findIndex((gesture) => gesture === null)

  const legendOf = (binding: BindingValue) => bindingPhrase(binding, context)

  const tune = <K extends keyof GestureTuning>(setting: K, value: GestureTuning[K]) => writeSetting((api) => api.setTuning(setting, value))

  const addGesture = () => {
    // The first shape this set does not use yet: one stroke, else two.
    const taken = new Set(gestures.map(({ gesture }) => gesture.pattern.join()))
    const candidates: GestureDirection[][] = [
      ...GESTURE_DIRECTIONS.map((first) => [first]),
      ...GESTURE_DIRECTIONS.flatMap((first) => GESTURE_DIRECTIONS.filter((second) => second !== first).map((second) => [first, second])),
    ]
    const pattern = candidates.find((candidate) => !taken.has(candidate.join())) ?? ['up']
    const keyPress = keyboard.behaviors.find((behavior) => behavior.displayName === 'Key Press')
    const binding: BindingValue = { behaviorId: keyPress?.id ?? keyboard.behaviors[0]?.id ?? 0, param1: 0x070004, param2: 0 }
    setSlotIndex(freeSlot)
    void changeSlot(freeSlot, (now) => now ?? { profile: profile.index, pattern, binding })
  }

  const toggleLive = (on: boolean) => {
    setLive(on)
    setSeen(null)
    void store.use((session) => connect(session).setEvents(on))
  }
  const beginCapture = (index: number) => {
    setCapture({ index, drawn: [] })
    void store.use((session) => connect(session).beginCapture())
  }
  const firedGesture = seen?.firedSlot === null || seen?.firedSlot === undefined ? null : config.slots[seen.firedSlot]

  const setName = nodeLabel(profile.name)
  const capturing = selected !== null && capture?.index === selected.index ? capture : null

  return (
    <Body>
      <Rail label="Gesture sets">
        <RailGroup title="Sets">
          {config.profiles.map((each) => (
            <RailItem
              key={each.index}
              selected={view === 'set' && each.index === profile.index}
              onSelect={() => {
                setView('set')
                setProfileIndex(each.index)
                setSlotIndex(null)
              }}
              trailing={<span className="meta">{config.slots.filter((gesture) => gesture?.profile === each.index).length}</span>}
            >
              {nodeLabel(each.name)}
            </RailItem>
          ))}
        </RailGroup>
        <RailGroup title="All sets">
          <RailItem selected={view === 'recognition'} onSelect={() => setView('recognition')}>
            <RecognitionIcon size={14} />
            Recognition
          </RailItem>
          <RailItem selected={view === 'live'} onSelect={() => setView('live')}>
            <LiveViewIcon size={14} />
            Live view
          </RailItem>
        </RailGroup>
      </Rail>

      {view === 'set' && (
        <main className="panel main">
          <ScreenHead title={setName}>Draw on the trackball while this set applies to run one of its gestures.</ScreenHead>

          <Section title="When it applies" className="max-w-[760px]">
            <LayerPicker
              label="While one of these layers is active"
              hint={profile.layers === 0 ? 'None chosen: this set never applies.' : 'When several sets match, the one on the highest active layer wins.'}
              mask={profile.layers}
              layers={layers}
              disabled={busy}
              onChange={(mask) => writeSetting((api) => api.setProfile(profile.index, 'layers', mask))}
            />
            <LayerPicker
              label="Only if all of these are active too"
              hint="Lets two sets share a layer and differ by what else is on."
              mask={profile.requireLayers}
              layers={layers}
              disabled={busy}
              onChange={(mask) => writeSetting((api) => api.setProfile(profile.index, 'requireLayers', mask))}
            />
            <Switch
              key={profile.index}
              label="Keep the pointer still while this set applies"
              checked={profile.suppressMovement}
              disabled={busy}
              onChange={(value) => writeSetting((api) => api.setProfile(profile.index, 'suppressMovement', value))}
            />
          </Section>

          <Section
            title="Gestures"
            className="max-w-[760px]"
            action={
              <button type="button" className="btn sm" disabled={busy || freeSlot < 0} onClick={addGesture}>
                Add gesture
              </button>
            }
          >
            {freeSlot < 0 && <span className="help">All {config.slots.length} gestures the keyboard can hold are in use.</span>}
            <ul ref={gestureList} className="stack gap-1.5" onKeyDown={walkItems}>
              {gestures.map(({ gesture, index }) => {
                const legend = legendOf(gesture.binding)
                return (
                  <li key={index}>
                    <button
                      type="button"
                      aria-pressed={index === selected?.index}
                      aria-label={`Gesture ${arrows(gesture.pattern)}: ${legend}${sharesShape(gesture) ? ', same shape as another gesture' : ''}`}
                      onClick={() => setSlotIndex(index)}
                      className={`item ${index === selected?.index ? 'on' : ''}`}
                    >
                      <GestureShape pattern={gesture.pattern} size={28} selected={index === selected?.index} />
                      <span className="what mono min-w-[64px] flex-1 truncate">{legend || 'Nothing'}</span>
                      <span className={`kind whitespace-nowrap ${sharesShape(gesture) ? '!text-danger' : ''}`}>
                        {sharesShape(gesture) ? 'Same shape as another' : humanize(context.behaviors.get(gesture.binding.behaviorId)?.displayName ?? '')}
                      </span>
                    </button>
                  </li>
                )
              })}
              {gestures.length === 0 && <li className="help">This set has no gestures yet.</li>}
            </ul>
          </Section>
        </main>
      )}

      {view === 'recognition' && (
        <main className="panel main">
          <ScreenHead title="Recognition">How the keyboard reads a movement as a gesture. These apply to every set. Applies at once. Save keeps it after a restart.</ScreenHead>
          <section aria-label="Recognition" className="stack max-w-[760px] gap-5">
            <div className="two gap-x-6 gap-y-5">
              <NumberField
                label="Stroke length"
                unit="counts"
                hint="How far the ball rolls in one direction before it counts as a stroke."
                value={config.tuning.strokeSize}
                min={10}
                max={10000}
                disabled={busy}
                onCommit={(value) => tune('strokeSize', value)}
              />
              <NumberField
                label="Fire after a pause of"
                unit="ms"
                hint="A gesture runs once the ball has been still this long."
                value={config.tuning.idleMs}
                min={0}
                max={10000}
                disabled={busy}
                onCommit={(value) => tune('idleMs', value)}
              />
              <NumberField
                label="Ignore movement after firing"
                unit="ms"
                hint="Keeps the tail of one gesture from starting the next."
                value={config.tuning.cooldownMs}
                min={0}
                max={10000}
                disabled={busy}
                onCommit={(value) => tune('cooldownMs', value)}
              />
              <NumberField
                label="Forget a half-drawn stroke after"
                unit="ms"
                hint="A stroke that stalls before reaching full length is dropped."
                value={config.tuning.partialMs}
                min={0}
                max={10000}
                disabled={busy}
                onCommit={(value) => tune('partialMs', value)}
              />
            </div>
            <div className="field">
              <Switch
                label="Fire early when no longer gesture could follow"
                checked={config.tuning.eager}
                disabled={busy}
                onChange={(value) => tune('eager', value)}
              />
              <span className="help">When off, every gesture waits for the pause.</span>
            </div>
          </section>
        </main>
      )}

      {view === 'live' && (
        <main className="panel main">
          <ScreenHead title="Live view">Watch the strokes as the keyboard reads them, to see why a gesture does or does not run.</ScreenHead>
          <section aria-label="Live view" className="stack max-w-[760px] gap-5">
            <Switch label="Show what the keyboard recognizes" checked={live} disabled={busy} onChange={toggleLive} />
            {live && (
              <div role="status" className="card min-h-[132px] justify-center">
                {seen ? (
                  <>
                    <div className="hstack min-h-[38px] flex-wrap">
                      {seen.pattern.length > 0 ? <GestureShape pattern={seen.pattern} size={40} /> : <span className="help">…</span>}
                      <span className="sr-only">{arrows(seen.pattern)}</span>
                    </div>
                    {firedGesture ? (
                      <h2 className="mono">Fired: {legendOf(firedGesture.binding)}</h2>
                    ) : (
                      <span className="help">No gesture fired yet</span>
                    )}
                  </>
                ) : (
                  <span className="help">Draw a gesture with its key held.</span>
                )}
              </div>
            )}
          </section>
        </main>
      )}

      {view === 'set' &&
        (selected ? (
          <Inspector
            label="Gesture"
            selection={selected.index}
            title={inWords(selected.gesture.pattern)}
            subtitle={`${setName} set`}
            footer={
              <>
                <div className="hstack">
                  <button
                    type="button"
                    className="btn danger"
                    disabled={busy}
                    onClick={() => {
                      const gone = selected
                      setSlotIndex(null)
                      // A shape still being drawn would land on whatever gesture takes this slot next.
                      if (capture?.index === gone.index) {
                        setCapture(null)
                        void store.use((session) => connect(session).cancelCapture())
                      }
                      // What the keyboard held, which may be newer than what the screen showed.
                      let held = gone.gesture
                      void changeSlot(gone.index, (now) => {
                        if (now) held = now
                        return null
                      }).then((done) => {
                        if (!done) return
                        setRemoved({
                          message: `Removed the gesture ${arrows(gone.gesture.pattern)}.`,
                          revision,
                          undo: () => {
                            setProfileIndex(held.profile)
                            setSlotIndex(gone.index)
                            // Only into a slot still free: whatever took it since stays.
                            void changeSlot(gone.index, (now) => now ?? held)
                          },
                        })
                      })
                    }}
                  >
                    Remove gesture
                  </button>
                </div>
                <span>Applies at once. Save keeps it after a restart.</span>
              </>
            }
          >
            <Section title="Shape">
              <div className="hstack flex-wrap rounded-[6px] bg-[#f7f8fa] p-4">
                <GestureShape pattern={selected.gesture.pattern} size={160} />
                <span className="help ml-2">
                  {selected.gesture.pattern.length} of {MAX_STROKES} strokes
                </span>
              </div>
              <div className="hstack flex-wrap">
                <span className="help whitespace-nowrap">Add a stroke</span>
                {GESTURE_DIRECTIONS.map((direction) => {
                  const next = [...selected.gesture.pattern, direction]
                  const allowed = isValidPattern(next)
                  return (
                    <button
                      key={direction}
                      type="button"
                      aria-label={`Add a stroke ${direction}`}
                      disabled={busy || !allowed}
                      onClick={() =>
                        changeGesture(selected.index, (gesture) => {
                          const longer = [...gesture.pattern, direction]
                          return isValidPattern(longer) ? { ...gesture, pattern: longer } : gesture
                        })
                      }
                      className={`sq ${allowed ? '' : 'off'}`}
                    >
                      {ARROWS[direction]}
                    </button>
                  )
                })}
                <button
                  type="button"
                  aria-label="Remove the last stroke"
                  title="Remove the last stroke"
                  className={`sq ${selected.gesture.pattern.length <= 1 ? 'off' : ''}`}
                  disabled={busy || selected.gesture.pattern.length <= 1}
                  onClick={() => changeGesture(selected.index, (gesture) => (gesture.pattern.length <= 1 ? gesture : { ...gesture, pattern: gesture.pattern.slice(0, -1) }))}
                >
                  ⌫
                </button>
              </div>
              <span className="help">A stroke cannot repeat the one before it: a long roll is still one stroke.</span>
              {sharesShape(selected.gesture) && <p className="note">Another gesture in this set has the same shape. Only one of them can run.</p>}
              {capturing ? (
                <>
                  <div className="listen flex-wrap" role="status">
                    <i aria-hidden="true" />
                    Draw now, then pause
                    <span className="hstack flex-wrap gap-1">
                      <GestureShape pattern={capturing.drawn} size={40} />
                      <span className="sr-only">{arrows(capturing.drawn)}</span>
                    </span>
                  </div>
                  <button type="button" className="btn" onClick={() => void store.use((session) => connect(session).cancelCapture())}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" className="btn" disabled={busy || capture !== null} onClick={() => beginCapture(selected.index)}>
                  <RecordIcon size={12} />
                  Draw it on the trackball
                </button>
              )}
              <span className="help">Draw without holding a key, then pause. The shape replaces the one above.</span>
            </Section>

            <Section title="What it does">
              <BindingEditor
                key={selected.index}
                value={selected.gesture.binding}
                behaviors={keyboard.behaviors}
                layers={layers}
                names={keyboard}
                tapOnly
                disabled={busy}
                onChange={(edit) =>
                  changeGesture(selected.index, (gesture) => {
                    const binding = edit(gesture.binding)
                    return sameBinding(binding, gesture.binding) ? gesture : { ...gesture, binding }
                  })
                }
              />
              <span className="help">One behavior per gesture. For several actions, make a macro and choose it here.</span>
            </Section>
          </Inspector>
        ) : (
          <Inspector
            label="Gesture"
            empty={
              <EmptyNote icon={<GestureIcon size={20} />} title="Select a gesture">
                <span>Change its shape and what it does here, or add a new one to this set.</span>
              </EmptyNote>
            }
          />
        ))}
      <UndoToast removed={removed} revision={revision} disabled={busy} onDismiss={() => setRemoved(null)} />
    </Body>
  )
}
