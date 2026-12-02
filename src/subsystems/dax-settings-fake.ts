import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import * as settings from '../gen/dax/settings/settings_pb.js'
import { DAX_SETTINGS_IDENTIFIER } from './dax-settings'
import type { FakeSubsystem } from './fake'

/**
 * One setting as a firmware owner declares it. A fake keyboard takes the keys, forms and defaults
 * from its snapshot (`settingsOwnersOf`); the encoder bindings follow
 * proto/modules/dax/settings/settings.proto (`encoderSettings`).
 */
export interface FakeSettingDefinition {
  key: string
  slots: number
  kind: settings.Kind
  /** The most bytes a BYTES slot holds. */
  size?: number
  min?: number
  max?: number
  readOnly?: boolean
  /** Null where the slot has no default. */
  defaultValue(slot: number): Uint8Array | null
  /**
   * What the owner refuses beyond its kind, as the firmware's `validate`. `shown` gives what another
   * slot of the owner holds, unchecked: what was written, else its default.
   */
  accepts?(slot: number, value: Uint8Array, shown: (key: string, slot: number) => Uint8Array | null): boolean
}

export interface FakeSettingsOwner {
  owner: string
  settings: FakeSettingDefinition[]
}

export interface FakeDaxSettings extends FakeSubsystem {
  /** Stores bytes in a slot without checking them, as a firmware of another version would have. */
  storeRaw(owner: string, key: string, slot: number, value: Uint8Array): void
  /** What a slot holds as the firmware reads it: what was written, else its default; null for neither. */
  shown(owner: string, key: string, slot: number): Uint8Array | null
}

const PAGE_SIZE = 16

const same = (left: Uint8Array | null, right: Uint8Array | null) =>
  left === right || (left !== null && right !== null && left.length === right.length && left.every((byte, index) => byte === right[index]))

const sizeOf = (definition: FakeSettingDefinition) =>
  definition.kind === settings.Kind.INT32 ? 4 : definition.kind === settings.Kind.BOOL ? 1 : (definition.size ?? 32)

type Shown = (key: string, slot: number) => Uint8Array | null

function accepts(definition: FakeSettingDefinition, slot: number, value: Uint8Array, shown: Shown): boolean {
  if (value.length === 0 || value.length > sizeOf(definition)) return false
  switch (definition.kind) {
    case settings.Kind.INT32: {
      if (value.length !== 4) return false
      const number = new DataView(value.buffer, value.byteOffset, 4).getInt32(0, true)
      return number >= (definition.min ?? -0x80000000) && number <= (definition.max ?? 0x7fffffff)
    }
    case settings.Kind.BOOL:
      if (value.length !== 1 || value[0] > 1) return false
      break
    case settings.Kind.BYTES:
      break
  }
  return definition.accepts?.(slot, value, shown) ?? true
}

/** The dax settings layer: each slot is unset or holds bytes, in RAM and as last saved. */
export function createFakeDaxSettings(owners: FakeSettingsOwner[]): FakeDaxSettings {
  const slots = owners.flatMap(({ owner, settings: definitions }) =>
    definitions.flatMap((definition) =>
      Array.from({ length: definition.slots }, (_, slot) => ({
        owner,
        definition,
        slot,
        live: null as Uint8Array | null,
        saved: null as Uint8Array | null,
      })),
    ),
  )
  type Slot = (typeof slots)[number]
  const ownerExists = (owner: string) => owners.some((candidate) => candidate.owner === owner)
  const find = (owner: string, key: string, slot: number) =>
    slots.find((entry) => entry.owner === owner && entry.definition.key === key && entry.slot === slot)
  const shownBy =
    (owner: string): Shown =>
    (key, slot) => {
      const entry = find(owner, key, slot)
      return entry ? (entry.live ?? entry.definition.defaultValue(slot)) : null
    }

  const error = (code: settings.ErrorCode, message: string): settings.Response['responseType'] => ({
    case: 'error',
    value: create(settings.ErrorResponseSchema, { code, message }),
  })
  const status = (affectedCount: number): settings.Response['responseType'] => ({
    case: 'status',
    value: create(settings.StatusResponseSchema, { affectedCount }),
  })
  const notFound = () => error(settings.ErrorCode.NOT_FOUND, 'No such setting')

  const describe = (entry: Slot) => {
    const { definition, slot, live } = entry
    const fallback = definition.defaultValue(slot)
    const readable = live !== null && !definition.readOnly && accepts(definition, slot, live, shownBy(entry.owner))
    return create(settings.SettingSchema, {
      key: definition.key,
      slot,
      kind: definition.kind,
      value: readable ? live : (fallback ?? new Uint8Array()),
      hasDefault: fallback !== null,
      defaultValue: fallback ?? new Uint8Array(),
      min: definition.min ?? 0,
      max: definition.max ?? 0,
      written: live !== null,
      unsaved: !same(live, entry.saved),
      readOnly: definition.readOnly ?? false,
      unreadable: live !== null && !readable,
    })
  }

  /** The slot a write or a reset names, or the refusal. */
  const target = (owner: string, key: string, slot: number): Slot | settings.Response['responseType'] => {
    const entry = find(owner, key, slot)
    if (!entry) return notFound()
    if (entry.definition.readOnly) return error(settings.ErrorCode.READ_ONLY, 'The setting is read only')
    return entry
  }

  const respond = (request: settings.Request): settings.Response['responseType'] => {
    const type = request.requestType
    switch (type.case) {
      case 'list': {
        if (!ownerExists(type.value.owner)) return error(settings.ErrorCode.NOT_FOUND, 'No such owner')
        const owned = slots.filter((entry) => entry.owner === type.value.owner)
        const page = owned.slice(type.value.offset, type.value.offset + PAGE_SIZE).map(describe)
        return { case: 'list', value: create(settings.ListResponseSchema, { settings: page, total: owned.length }) }
      }
      case 'write': {
        const entry = target(type.value.owner, type.value.key, type.value.slot)
        if (!('definition' in entry)) return entry
        if (!accepts(entry.definition, entry.slot, type.value.value, shownBy(entry.owner))) return error(settings.ErrorCode.INVALID, 'Not a value of this setting')
        entry.live = type.value.value.slice()
        return status(1)
      }
      case 'reset': {
        const entry = target(type.value.owner, type.value.key, type.value.slot)
        if (!('definition' in entry)) return entry
        entry.live = null
        return status(1)
      }
      case 'save': {
        if (!ownerExists(type.value.owner)) return error(settings.ErrorCode.NOT_FOUND, 'No such owner')
        const changed = slots.filter((entry) => entry.owner === type.value.owner && !same(entry.live, entry.saved))
        for (const entry of changed) entry.saved = entry.live
        return status(changed.length)
      }
      case 'discard': {
        if (!ownerExists(type.value.owner)) return error(settings.ErrorCode.NOT_FOUND, 'No such owner')
        const changed = slots.filter((entry) => entry.owner === type.value.owner && !same(entry.live, entry.saved))
        for (const entry of changed) entry.live = entry.saved
        return status(changed.length)
      }
      case undefined:
        return error(settings.ErrorCode.INVALID, 'Unknown request')
    }
  }

  return {
    identifier: DAX_SETTINGS_IDENTIFIER,
    handle: (payload) => {
      const responseType = respond(fromBinary(settings.RequestSchema, payload))
      return toBinary(settings.ResponseSchema, create(settings.ResponseSchema, { responseType }))
    },
    restart: () => {
      for (const entry of slots) entry.live = entry.saved
    },
    shown: (owner, key, slot) => shownBy(owner)(key, slot),
    storeRaw: (owner, key, slot, value) => {
      const entry = find(owner, key, slot)
      if (!entry) throw new Error(`no setting ${owner}/${key}/${slot}`)
      entry.live = entry.saved = value.slice()
    },
  }
}
