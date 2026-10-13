import type { BindingValue } from '../keymap/params'
import { type SubsystemChannel, SubsystemError } from './channel'
import type { CustomSettingsApi } from './custom-settings'

/**
 * Owner of the trackball gesture settings in the dax firmware module. It serves no request
 * itself; everything lives in the custom-settings registry under the keys below.
 */
export const DAX_GESTURE_IDENTIFIER = 'dax_gesture'

export const GESTURE_DIRECTIONS = ['up', 'down', 'left', 'right'] as const
export type GestureDirection = (typeof GESTURE_DIRECTIONS)[number]
export const MAX_STROKES = 8

export interface GestureTuning {
  /** Movement, |x| + |y|, that makes one stroke. */
  strokeSize: number
  /** Pause after which a recognized pattern fires; 0 turns the pause off. */
  idleMs: number
  /** Movement is ignored for this long after a gesture fired. */
  cooldownMs: number
  /** Pause after which unfinished movement is forgotten; 0 turns it off. */
  partialMs: number
  /** Fire as soon as the strokes match a pattern no longer pattern starts with. */
  eager: boolean
}

export interface GestureProfile {
  index: number
  name: string
  /** Bit n is the nth layer in keymap order. The profile applies while one of them is active. */
  layers: number
  /** Layers that must all be active as well. */
  requireLayers: number
  /** The pointer stands still while the profile applies. */
  suppressMovement: boolean
}

export interface Gesture {
  profile: number
  pattern: GestureDirection[]
  binding: BindingValue
}

export interface GestureConfig {
  tuning: GestureTuning
  profiles: GestureProfile[]
  /** One entry per slot the firmware has; null where the slot is free. */
  slots: (Gesture | null)[]
}

const fail = (reason: string) => new SubsystemError(DAX_GESTURE_IDENTIFIER, 'Gesture settings: ', reason)

const TUNING_KEYS = {
  strokeSize: 'stroke_size',
  idleMs: 'idle_ms',
  cooldownMs: 'cooldown_ms',
  partialMs: 'partial_ms',
  eager: 'eager',
} as const satisfies Record<keyof GestureTuning, string>

const PROFILE_KEYS = {
  layers: 'layers',
  requireLayers: 'require',
  suppressMovement: 'suppress',
} as const satisfies Partial<Record<keyof GestureProfile, string>>

/** The firmware never has more than these; the bounds only stop a registry that answers forever. */
const MAX_PROFILES = 16
const MAX_SLOTS = 64

const SLOT_SIZE = 15
/** A one-byte slot: removed, the firmware default included. */
const SLOT_DELETED = 0xfe

/** What the firmware reports while recognizing (after `setEvents(true)`) or capturing. */
export type GestureEvent =
  | { kind: 'stroke'; profile: number; pattern: GestureDirection[] }
  | { kind: 'fired'; profile: number; slot: number }
  | { kind: 'captureStroke'; pattern: GestureDirection[] }
  /** The capture ended by itself; the pattern is empty when nothing was drawn. */
  | { kind: 'captureDone'; pattern: GestureDirection[] }

const REQUEST = { setEvents: 0x01, captureBegin: 0x02, captureCancel: 0x03 } as const
const EVENT = { stroke: 0x01, fired: 0x02, captureStroke: 0x03, captureDone: 0x04 } as const

/** Four bits a stroke, first stroke lowest; null when a stroke is not a direction. */
export function unpackPattern(packed: number): GestureDirection[] | null {
  const pattern: GestureDirection[] = []
  for (let rest = packed; rest > 0; rest = Math.floor(rest / 16)) {
    const direction = GESTURE_DIRECTIONS[(rest % 16) - 1]
    if (!direction) return null
    pattern.push(direction)
  }
  return pattern
}

export const packPattern = (pattern: GestureDirection[]) =>
  pattern.reduce((packed, direction, index) => packed + (GESTURE_DIRECTIONS.indexOf(direction) + 1) * 16 ** index, 0)

export function decodeGestureEvent(payload: Uint8Array): GestureEvent | null {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const pattern = (offset: number) => (payload.length >= offset + 4 ? unpackPattern(view.getUint32(offset, true)) : null)
  switch (payload[0]) {
    case EVENT.stroke: {
      const strokes = pattern(2)
      return strokes ? { kind: 'stroke', profile: payload[1], pattern: strokes } : null
    }
    case EVENT.fired:
      return payload.length >= 3 ? { kind: 'fired', profile: payload[1], slot: payload[2] } : null
    case EVENT.captureStroke: {
      const strokes = pattern(1)
      return strokes ? { kind: 'captureStroke', pattern: strokes } : null
    }
    case EVENT.captureDone: {
      const strokes = pattern(1)
      return strokes ? { kind: 'captureDone', pattern: strokes } : null
    }
    default:
      return null
  }
}

export function isValidPattern(pattern: GestureDirection[]): boolean {
  return (
    pattern.length >= 1 &&
    pattern.length <= MAX_STROKES &&
    pattern.every((direction, index) => direction !== pattern[index - 1])
  )
}

/** A slot on the wire: profile, then pattern (four bits a stroke), behavior id and two parameters, little-endian. */
export function encodeGesture(gesture: Gesture): Uint8Array {
  const bytes = new Uint8Array(SLOT_SIZE)
  const view = new DataView(bytes.buffer)
  const packed = packPattern(gesture.pattern)
  view.setUint8(0, gesture.profile)
  view.setUint32(1, packed, true)
  view.setUint16(5, gesture.binding.behaviorId, true)
  view.setUint32(7, gesture.binding.param1, true)
  view.setUint32(11, gesture.binding.param2, true)
  return bytes
}

/** Null for anything that is not a whole gesture: a free slot, a removed one, or a malformed value. */
export function decodeGesture(bytes: Uint8Array): Gesture | null {
  if (bytes.length !== SLOT_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const pattern = unpackPattern(view.getUint32(1, true))
  if (!pattern) return null
  return {
    profile: view.getUint8(0),
    pattern,
    binding: { behaviorId: view.getUint16(5, true), param1: view.getUint32(7, true), param2: view.getUint32(11, true) },
  }
}

/** Writes go to RAM; `save` and `discard` cover all gesture settings at once. */
export class DaxGestureApi {
  private readonly settings: CustomSettingsApi
  private readonly owner: number
  private readonly channel: SubsystemChannel
  /** `channel` is the gesture subsystem's own; `ownerIndex` is its index, which its settings are filed under. */
  constructor(settings: CustomSettingsApi, ownerIndex: number, channel: SubsystemChannel) {
    this.settings = settings
    this.owner = ownerIndex
    this.channel = channel
  }

  /** Turns the stroke and fired events on or off. They stay on across reconnects until turned off. */
  setEvents(enabled: boolean): Promise<void> {
    return this.request(REQUEST.setEvents, enabled ? 1 : 0)
  }

  /**
   * The next thing drawn is recorded instead of recognized, with the pointer held still. It ends
   * by itself, with a `captureDone` event, once the drawing pauses or nothing is drawn for a while.
   */
  beginCapture(): Promise<void> {
    return this.request(REQUEST.captureBegin)
  }

  cancelCapture(): Promise<void> {
    return this.request(REQUEST.captureCancel)
  }

  onEvent(listener: (event: GestureEvent) => void): () => void {
    return this.channel.onNotification((payload) => {
      const event = decodeGestureEvent(payload)
      if (event) listener(event)
    })
  }

  async load(): Promise<GestureConfig> {
    const tuning: GestureTuning = {
      strokeSize: await this.number(TUNING_KEYS.strokeSize),
      idleMs: await this.number(TUNING_KEYS.idleMs),
      cooldownMs: await this.number(TUNING_KEYS.cooldownMs),
      partialMs: await this.number(TUNING_KEYS.partialMs),
      eager: (await this.settings.read(this.owner, TUNING_KEYS.eager)) === true,
    }

    const profiles: GestureProfile[] = []
    for (let index = 0; index < MAX_PROFILES; index++) {
      const name = await this.settings.read(this.owner, `p${index}/name`)
      if (typeof name !== 'string') break
      profiles.push({
        index,
        name,
        layers: await this.number(`p${index}/${PROFILE_KEYS.layers}`),
        requireLayers: await this.number(`p${index}/${PROFILE_KEYS.requireLayers}`),
        suppressMovement: (await this.settings.read(this.owner, `p${index}/${PROFILE_KEYS.suppressMovement}`)) === true,
      })
    }

    const slots: (Gesture | null)[] = []
    for (let index = 0; index < MAX_SLOTS; index++) {
      const bytes = await this.settings.read(this.owner, `g${index}`)
      if (!(bytes instanceof Uint8Array)) break
      const gesture = decodeGesture(bytes)
      slots.push(gesture && gesture.profile < profiles.length ? gesture : null)
    }
    return { tuning, profiles, slots }
  }

  setTuning<K extends keyof GestureTuning>(setting: K, value: GestureTuning[K]): Promise<void> {
    return this.settings.write(this.owner, TUNING_KEYS[setting], value)
  }

  setProfile<K extends keyof typeof PROFILE_KEYS>(index: number, setting: K, value: GestureProfile[K]): Promise<void> {
    return this.settings.write(this.owner, `p${index}/${PROFILE_KEYS[setting]}`, value)
  }

  /** Null frees the slot. A firmware default removed this way stays removed once saved. */
  setSlot(index: number, gesture: Gesture | null): Promise<void> {
    if (gesture && !isValidPattern(gesture.pattern)) {
      throw fail(`a pattern has 1 to ${MAX_STROKES} strokes and never repeats one in a row`)
    }
    return this.settings.write(this.owner, `g${index}`, gesture ? encodeGesture(gesture) : Uint8Array.of(SLOT_DELETED))
  }

  save(): Promise<void> {
    return this.settings.save(this.owner)
  }

  discard(): Promise<void> {
    return this.settings.discard(this.owner)
  }

  private async request(...bytes: number[]): Promise<void> {
    const response = await this.channel.call(Uint8Array.from(bytes))
    if (response[0] !== 0) throw fail('the keyboard did not accept the request')
  }

  private async number(key: string): Promise<number> {
    const value = await this.settings.read(this.owner, key)
    if (typeof value !== 'number') throw fail(`${key} is missing`)
    return value
  }
}
