import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import * as settings from '../gen/dax/settings/settings_pb.js'
import { type SubsystemChannel, SubsystemError } from './channel'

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

type RequestType = NonNullable<MessageInitShape<typeof settings.RequestSchema>['requestType']>

const fail = (reason: string) => new SubsystemError(DAX_SETTINGS_IDENTIFIER, PREFIX, reason)

/** The firmware never holds more; the bound only stops a keyboard that pages forever. */
const MAX_SETTINGS = 1024

/** Writes and resets go to RAM; `save` and `discard` cover every setting of one owner. */
export class DaxSettingsApi {
  private readonly channel: SubsystemChannel
  constructor(channel: SubsystemChannel) {
    this.channel = channel
  }

  /** Every slot of every setting the owner has, in the order the keyboard keeps them. */
  async list(owner: string): Promise<DaxSetting[]> {
    const listed: DaxSetting[] = []
    for (;;) {
      const page = await this.call({ case: 'list', value: { owner, offset: listed.length } })
      if (page.case !== 'list') throw fail(`unexpected response ${page.case}`)
      for (const setting of page.value.settings) {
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
      if (listed.length >= page.value.total) return listed
      if (page.value.settings.length === 0 || listed.length > MAX_SETTINGS) throw fail('the keyboard listed fewer settings than it counted')
    }
  }

  async write(owner: string, key: string, slot: number, value: Uint8Array): Promise<void> {
    await this.call({ case: 'write', value: { owner, key, slot, value } })
  }

  /** Forgets what was written, so the default shows again. Discard brings back what was saved. */
  async reset(owner: string, key: string, slot: number): Promise<void> {
    await this.call({ case: 'reset', value: { owner, key, slot } })
  }

  /** How many slots it wrote. */
  async save(owner: string): Promise<number> {
    return this.status(await this.call({ case: 'save', value: { owner } }))
  }

  /** How many slots it put back. */
  async discard(owner: string): Promise<number> {
    return this.status(await this.call({ case: 'discard', value: { owner } }))
  }

  private status(answer: settings.Response['responseType']): number {
    if (answer.case !== 'status') throw fail(`unexpected response ${answer.case}`)
    return answer.value.affectedCount
  }

  /** Not `oneofCaller`: it carries only the refusal's sentence, and a caller here needs its code. */
  private async call(requestType: RequestType): Promise<settings.Response['responseType']> {
    const request = create(settings.RequestSchema, { requestType })
    const reply = await this.channel.call(toBinary(settings.RequestSchema, request))
    const { responseType } = fromBinary(settings.ResponseSchema, reply)
    if (responseType.case === 'error') throw new DaxSettingsError(responseType.value.code, responseType.value.message)
    return responseType
  }
}
