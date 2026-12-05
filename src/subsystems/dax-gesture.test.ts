import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { SubsystemChannel } from './channel'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import * as wire from '../gen/dax/settings/settings_pb.js'
import { DAX_GESTURE_IDENTIFIER, DaxGestureApi, decodeGesture, encodeGesture, GESTURE_DIRECTIONS, type Gesture, type GestureEvent, isValidPattern, MAX_STROKES } from './dax-gesture'
import { createFakeDaxGesture } from './dax-gesture-fake'
import { DaxSettingsApi } from './dax-settings'
import { createFakeDaxSettings } from './dax-settings-fake'
import { settingsOwnersOf } from './fakes'

const REFUSAL = toBinary(
  wire.ResponseSchema,
  create(wire.ResponseSchema, { responseType: { case: 'error', value: { message: 'Failed to list' } } }),
)

/**
 * From `refusedOffset` on, the keyboard refuses to list, as when a page is lost. The setting named
 * `widened` is listed two bytes long, as by a firmware out of step with the app.
 */
function connect(refusedOffset?: number, widened?: string) {
  const settings = createFakeDaxSettings(settingsOwnersOf(fromSnapshot(snapshot as DeviceSnapshot)).filter(({ owner }) => owner === DAX_GESTURE_IDENTIFIER))
  const gesture = createFakeDaxGesture(['down', 'left'])
  const listeners = new Set<(payload: Uint8Array) => void>()
  const settingsChannel: SubsystemChannel = {
    call: async (payload) => {
      const { requestType } = fromBinary(wire.RequestSchema, payload)
      if (refusedOffset !== undefined && requestType.case === 'list' && requestType.value.offset >= refusedOffset) return REFUSAL
      const answer = fromBinary(wire.ResponseSchema, settings.handle(payload, () => undefined))
      if (answer.responseType.case === 'list') {
        for (const setting of answer.responseType.value.settings) if (setting.key === widened) setting.value = Uint8Array.of(1, 0)
      }
      return toBinary(wire.ResponseSchema, answer)
    },
    onNotification: () => () => undefined,
  }
  const gestureChannel: SubsystemChannel = {
    call: async (payload) =>
      gesture.handle(payload, (notification) => queueMicrotask(() => listeners.forEach((listener) => listener(notification)))),
    onNotification: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return new DaxGestureApi(new DaxSettingsApi(settingsChannel), gestureChannel)
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const sample: Gesture = { profile: 2, pattern: ['down', 'right', 'up'], binding: { behaviorId: 7, param1: 0x8007002c, param2: 3 } }

describe('gesture slot encoding', () => {
  it('lays a slot out the way the firmware reads it', () => {
    expect([...encodeGesture(sample)]).toEqual([2, 0x42, 0x01, 0, 0, 7, 0, 0x2c, 0x00, 0x07, 0x80, 3, 0, 0, 0])
  })

  it.prop([
    fc.record({
      profile: fc.nat(0xff),
      pattern: fc.array(fc.constantFrom(...GESTURE_DIRECTIONS), { minLength: 1, maxLength: MAX_STROKES }).filter(isValidPattern),
      binding: fc.record({ behaviorId: fc.nat(0xffff), param1: fc.nat(0xffffffff), param2: fc.nat(0xffffffff) }),
    }),
  ])('reads back every gesture a slot can hold', (gesture) => {
    expect(decodeGesture(encodeGesture(gesture))).toEqual(gesture)
  })

  it('reads a free or removed slot and a malformed value as no gesture', () => {
    expect(decodeGesture(new Uint8Array())).toBeNull()
    expect(decodeGesture(Uint8Array.of(0xfe))).toBeNull()
    const badStroke = encodeGesture(sample)
    badStroke[1] = 0x07
    expect(decodeGesture(badStroke)).toBeNull()
  })

  it('accepts one to eight strokes that never repeat in a row', () => {
    expect(isValidPattern(['up'])).toBe(true)
    expect(isValidPattern(['up', 'down', 'up', 'down', 'up', 'down', 'up', 'down'])).toBe(true)
    expect(isValidPattern([])).toBe(false)
    expect(isValidPattern(['up', 'up'])).toBe(false)
    expect(isValidPattern(['up', 'down', 'up', 'down', 'up', 'down', 'up', 'down', 'up'])).toBe(false)
  })
})

describe('DaxGestureApi against the fake', () => {
  it('loads the tuning, the profiles in order, and the default gestures', async () => {
    const config = await connect().load()
    expect(config.tuning).toEqual({ strokeSize: 300, idleMs: 150, cooldownMs: 200, partialMs: 400, eager: true })
    expect(config.profiles.map(({ name, layers, requireLayers }) => [name, layers, requireLayers])).toEqual([
      ['android', 1 << 9, 1 << 1],
      ['browse', 1 << 9, 0],
      ['mac', 1 << 8, 0],
    ])
    expect(config.slots).toHaveLength(16)
    expect(config.slots.filter(Boolean)).toHaveLength(9)
    expect(config.slots[0]).toMatchObject({ profile: 0, pattern: ['left'] })
    expect(config.slots[9]).toBeNull()
  })

  it('fails to load when the keyboard refuses a later page, and does not show fewer gestures', async () => {
    await expect(connect(16).load()).rejects.toThrow('Failed to list')
  })

  it('does not offer a gesture slot it cannot read as a free one', async () => {
    await expect(connect(undefined, 'gesture').load()).rejects.toThrow('a gesture slot holds 2 bytes that are no gesture this app can read')
  })

  it('does not take a switch it cannot read for one that is off', async () => {
    await expect(connect(undefined, 'eager').load()).rejects.toThrow('eager is not on or off')
  })

  it('applies edits at once and reverts them, defaults included, on discard', async () => {
    const api = connect()
    await api.setTuning('strokeSize', 500)
    await api.setProfile(1, 'suppressMovement', false)
    await api.setSlot(9, sample)
    await api.setSlot(0, null)
    const edited = await api.load()
    expect(edited.tuning.strokeSize).toBe(500)
    expect(edited.profiles[1].suppressMovement).toBe(false)
    expect(edited.slots[9]).toEqual(sample)
    expect(edited.slots[0]).toBeNull()

    await api.discard()
    const reverted = await api.load()
    expect(reverted.tuning.strokeSize).toBe(300)
    expect(reverted.profiles[1].suppressMovement).toBe(true)
    expect(reverted.slots[9]).toBeNull()
    expect(reverted.slots[0]).toMatchObject({ profile: 0, pattern: ['left'] })
  })

  it('keeps saved edits across a discard, a removed default included', async () => {
    const api = connect()
    await api.setSlot(0, null)
    await api.setSlot(9, sample)
    await api.save()
    await api.setTuning('idleMs', 0)
    await api.discard()
    const config = await api.load()
    expect(config.slots[0]).toBeNull()
    expect(config.slots[9]).toEqual(sample)
    expect(config.tuning.idleMs).toBe(150)
  })

  it('refuses a pattern the firmware would ignore, and a value outside its range', async () => {
    const api = connect()
    expect(() => api.setSlot(9, { ...sample, pattern: ['up', 'up'] })).toThrow('never repeats')
    await expect(api.setTuning('strokeSize', 5)).rejects.toThrow('Not a value of this setting')
    await expect(api.setSlot(9, { ...sample, profile: 3 })).rejects.toThrow('Not a value of this setting')
  })

  it('reports each captured stroke and then the finished pattern', async () => {
    const api = connect()
    const events: GestureEvent[] = []
    api.onEvent((event) => events.push(event))
    await api.beginCapture()
    await settle()
    expect(events).toEqual([
      { kind: 'captureStroke', pattern: ['down'] },
      { kind: 'captureStroke', pattern: ['down', 'left'] },
      { kind: 'captureDone', pattern: ['down', 'left'] },
    ])
  })

  it('ends a cancelled capture with an empty pattern', async () => {
    const api = connect()
    const events: GestureEvent[] = []
    api.onEvent((event) => events.push(event))
    await api.cancelCapture()
    await settle()
    expect(events).toEqual([{ kind: 'captureDone', pattern: [] }])
  })

  it('reports recognized strokes and fired gestures once events are on', async () => {
    const api = connect()
    const events: GestureEvent[] = []
    const stop = api.onEvent((event) => events.push(event))
    await api.setEvents(false)
    await settle()
    expect(events).toEqual([])
    await api.setEvents(true)
    await settle()
    expect(events).toEqual([
      { kind: 'stroke', profile: 1, pattern: ['left'] },
      { kind: 'fired', profile: 1, slot: 1 },
    ])
    stop()
    await api.setEvents(true)
    await settle()
    expect(events).toHaveLength(2)
  })
})
