import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import * as settings from '../gen/cormoran/zmk/custom_settings/custom_settings_pb.js'
import { CUSTOM_SETTINGS_IDENTIFIER, type SettingValue } from './custom-settings'
import type { FakeSubsystem } from './fake'

export interface FakeSetting {
  /** Identifier of the subsystem that owns the setting. */
  owner: string
  key: string
  defaultValue: SettingValue
  /** For numbers: the registered range. */
  min?: number
  max?: number
  /** What the owner writes into memory after boot, as the gesture module does for its defaults. */
  seeded?: SettingValue
}

/** A subsystem that exists only to own settings: it answers no request of its own. */
export const createFakeSettingsOwner = (identifier: string): FakeSubsystem => ({
  identifier,
  handle: () => new Uint8Array(),
})

const same = (left: SettingValue, right: SettingValue) =>
  left instanceof Uint8Array && right instanceof Uint8Array
    ? left.length === right.length && left.every((byte, index) => byte === right[index])
    : left === right

function wire(value: SettingValue): MessageInitShape<typeof settings.SettingValueSchema> {
  if (typeof value === 'number') return { valueType: { case: 'int32Value', value } }
  if (typeof value === 'boolean') return { valueType: { case: 'boolValue', value } }
  if (typeof value === 'string') return { valueType: { case: 'stringValue', value } }
  return { valueType: { case: 'bytesValue', value } }
}

function unwire(value: settings.SettingValue | undefined): SettingValue | null {
  const type = value?.valueType
  if (type?.case === 'int32Value' || type?.case === 'boolValue' || type?.case === 'stringValue' || type?.case === 'bytesValue') {
    return type.value
  }
  return null
}

/**
 * Typed settings kept as default / saved / live like the firmware registry.
 * `indexOf` resolves an owner's identifier to its subsystem index on the fake keyboard.
 */
export function createFakeCustomSettings(seed: FakeSetting[], indexOf: (owner: string) => number): FakeSubsystem {
  const entries = seed.map((setting) => ({
    ...setting,
    saved: null as SettingValue | null,
    live: setting.seeded ?? setting.defaultValue,
  }))
  type Entry = (typeof entries)[number]
  const stored = (entry: Entry) => entry.saved ?? entry.defaultValue
  // Without a saved value the live one falls back to the default, and the owner seeds it again.
  const fallback = (entry: Entry) => entry.saved ?? entry.seeded ?? entry.defaultValue

  const error = (message: string): settings.Response['responseType'] => ({
    case: 'error',
    value: create(settings.ErrorResponseSchema, { message }),
  })
  const status = (affectedCount: number): settings.Response['responseType'] => ({
    case: 'status',
    value: create(settings.StatusResponseSchema, { affectedCount }),
  })
  const find = (ref: settings.SettingRef | undefined) =>
    entries.find((entry) => indexOf(entry.owner) === ref?.customSubsystemIndex && entry.key === ref.key)
  const inScope = (scope: settings.SettingScope | undefined) =>
    entries.filter(
      (entry) =>
        (scope?.customSubsystemIndex === undefined || indexOf(entry.owner) === scope.customSubsystemIndex) &&
        (scope?.key === undefined || entry.key === scope.key),
    )
  const range = (entry: Entry): MessageInitShape<typeof settings.SettingConstraintSchema>[] =>
    entry.min === undefined || entry.max === undefined
      ? []
      : [
          {
            constraintType: {
              case: 'range',
              value: {
                min: { valueType: { case: 'int32Value', value: entry.min } },
                max: { valueType: { case: 'int32Value', value: entry.max } },
              },
            },
          },
        ]

  const respond = (request: settings.Request): settings.Response['responseType'] => {
    const type = request.requestType
    switch (type.case) {
      case 'getSetting': {
        const entry = find(type.value.setting)
        if (!entry) return error('Setting not found')
        const setting = create(settings.SettingSchema, {
          customSubsystemIndex: indexOf(entry.owner),
          key: entry.key,
          value: wire(entry.live),
          hasUnsavedValue: !same(entry.live, stored(entry)),
          defaultValue: type.value.requireDefault && !same(entry.live, entry.defaultValue) ? wire(entry.defaultValue) : undefined,
          meta: type.value.requireMeta
            ? { confidentiality: settings.SettingConfidentiality.RPC_PUBLIC, constraints: range(entry) }
            : undefined,
        })
        return { case: 'getSetting', value: create(settings.GetSettingResponseSchema, { setting }) }
      }
      case 'writeSetting': {
        const entry = find(type.value.setting)
        const value = unwire(type.value.value)
        if (!entry) return error('Setting not found')
        if (value === null || typeof value !== typeof entry.defaultValue) return error('Invalid setting value')
        if (typeof value === 'number' && entry.min !== undefined && entry.max !== undefined && (value < entry.min || value > entry.max)) {
          return error('Invalid setting value')
        }
        entry.live = value
        if (type.value.mode === settings.SettingWriteMode.PERSIST) entry.saved = value
        return status(1)
      }
      case 'saveSettings': {
        const matched = inScope(type.value.scope)
        for (const entry of matched) entry.saved = entry.live
        return status(matched.length)
      }
      case 'discardSettings': {
        const matched = inScope(type.value.scope)
        for (const entry of matched) entry.live = fallback(entry)
        return status(matched.length)
      }
      case 'resetSettings': {
        const matched = inScope(type.value.scope)
        for (const entry of matched) {
          entry.saved = null
          entry.live = fallback(entry)
        }
        return status(matched.length)
      }
      default:
        return error('Unsupported request')
    }
  }

  return {
    identifier: CUSTOM_SETTINGS_IDENTIFIER,
    handle: (payload) => {
      const responseType = respond(fromBinary(settings.RequestSchema, payload))
      return toBinary(settings.ResponseSchema, create(settings.ResponseSchema, { responseType }))
    },
  }
}
