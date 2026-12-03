import * as settings from '../gen/dax/settings/settings_pb.js'
import { leavesNothing, type OneofCall, oneofCaller, type SubsystemChannel, SubsystemError } from './channel'

/** The typed settings of every dax feature, by owner (the feature's subsystem identifier) and key. */
export const DAX_SETTINGS_IDENTIFIER = 'dax_settings'

export const { ErrorCode: DaxSettingsErrorCode, Kind: DaxSettingKind } = settings
export type DaxSettingsErrorCode = settings.ErrorCode
export type DaxSettingKind = settings.Kind

const PREFIX = 'Settings request failed: '

/** The keyboard refused a request; `code` says why, so a caller never reads the sentence. */
export class DaxSettingsError extends SubsystemError {
  readonly code: DaxSettingsErrorCode
  constructor(code: DaxSettingsErrorCode, reason: string) {
    super(DAX_SETTINGS_IDENTIFIER, PREFIX, reason)
    this.name = 'DaxSettingsError'
    this.code = code
  }
}

/** One slot of a setting, as the keyboard lists it. */
export interface DaxSetting {
  key: string
  slot: number
  kind: DaxSettingKind
  /** The stored value, or the default when nothing was written or what was stored is unreadable. */
  value: Uint8Array
  defaultValue: Uint8Array | null
  /** For an INT32 setting. */
  min: number
  max: number
  /** A value was written, saved or not. */
  written: boolean
  /** The slot differs from what was last saved. */
  unsaved: boolean
  readOnly: boolean
  /** What was stored is not a value of this kind, so the default stands in for it. */
  unreadable: boolean
}

export const encodeInt32 = (value: number) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, value, true)
  return bytes
}

export const encodeBool = (value: boolean) => Uint8Array.of(value ? 1 : 0)

/** Null for anything that is not four bytes. */
export const decodeInt32 = (bytes: Uint8Array | null): number | null =>
  bytes?.length === 4 ? new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true) : null

/** Null for anything that is not one byte. */
export const decodeBool = (bytes: Uint8Array | null): boolean | null => (bytes?.length === 1 ? bytes[0] !== 0 : null)
const fail = (reason: string) => new SubsystemError(DAX_SETTINGS_IDENTIFIER, PREFIX, reason)

/** The firmware never holds more; the bound only stops a keyboard that pages forever. */
const MAX_SETTINGS = 1024

/** Writes and resets go to RAM; `save` and `discard` cover every setting of one owner. */
export class DaxSettingsApi {
  private readonly call: OneofCall<settings.Request, settings.Response>
  /** A write or reset through this instance went through: what failed after it still left that in RAM. */
  changed = false
  constructor(channel: SubsystemChannel) {
    this.call = oneofCaller({
      channel,
      subsystem: DAX_SETTINGS_IDENTIFIER,
      prefix: PREFIX,
      request: settings.RequestSchema,
      response: settings.ResponseSchema,
      // A setting waits for Save under its owner, which is the subsystem a screen saves.
      unsaved: { list: leavesNothing, write: ({ owner }) => owner ?? '', reset: ({ owner }) => owner ?? '', save: leavesNothing, discard: leavesNothing },
      refusal: ({ code, message }) => new DaxSettingsError(code, message),
    })
  }

  /** Every slot of every setting the owner has, in the order the keyboard keeps them. */
  async list(owner: string): Promise<DaxSetting[]> {
    const listed: DaxSetting[] = []
    for (;;) {
      const page = await this.call({ case: 'list', value: { owner, offset: listed.length } }, 'list')
      for (const setting of page.settings) {
        listed.push({
          key: setting.key,
          slot: setting.slot,
          kind: setting.kind,
          value: setting.value,
          defaultValue: setting.hasDefault ? setting.defaultValue : null,
          min: setting.min,
          max: setting.max,
          written: setting.written,
          unsaved: setting.unsaved,
          readOnly: setting.readOnly,
          unreadable: setting.unreadable,
        })
      }
      if (listed.length >= page.total) return listed
      if (page.settings.length === 0 || listed.length > MAX_SETTINGS) throw fail('the keyboard listed fewer settings than it counted')
    }
  }

  async write(owner: string, key: string, slot: number, value: Uint8Array): Promise<void> {
    await this.call({ case: 'write', value: { owner, key, slot, value } }, 'status')
    this.changed = true
  }

  /** Forgets what was written, so the default shows again. Discard brings back what was saved. */
  async reset(owner: string, key: string, slot: number): Promise<void> {
    await this.call({ case: 'reset', value: { owner, key, slot } }, 'status')
    this.changed = true
  }

  /** How many slots it wrote. */
  async save(owner: string): Promise<number> {
    return (await this.call({ case: 'save', value: { owner } }, 'status')).affectedCount
  }

  /** How many slots it put back. */
  async discard(owner: string): Promise<number> {
    return (await this.call({ case: 'discard', value: { owner } }, 'status')).affectedCount
  }
}
