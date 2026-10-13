import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import type { SubsystemChannel } from '../device/session'
import * as settings from '../gen/cormoran/zmk/custom_settings/custom_settings_pb.js'

/** The registry other firmware modules store their plain values in. */
export const CUSTOM_SETTINGS_IDENTIFIER = 'cormoran_custom_settings'

/** What the firmware answers for a key its owner never registered. It sends no code, only the sentence. */
const SETTING_NOT_FOUND = 'Setting not found'

export class CustomSettingsError extends Error {
  /** One sentence naming the failure: the firmware's own, word for word, when it was the one to answer. */
  readonly reason: string
  constructor(reason: string) {
    super(`Settings request failed: ${reason}`)
    this.name = 'CustomSettingsError'
    this.reason = reason
  }
}

export type SettingValue = number | boolean | string | Uint8Array

/** A whole-number setting with the range its owner registered, if any. */
export interface NumberSetting {
  key: string
  value: number
  defaultValue: number | null
  min: number | null
  max: number | null
  /** Written to RAM but not yet saved. */
  unsaved: boolean
}

type RequestType = NonNullable<MessageInitShape<typeof settings.RequestSchema>['requestType']>
type WireValue = settings.SettingValue | settings.SettingScalarValue | undefined

const int32 = (value: WireValue) => (value?.valueType.case === 'int32Value' ? value.valueType.value : null)

function unwrap(value: WireValue): SettingValue | null {
  switch (value?.valueType.case) {
    case 'int32Value':
    case 'boolValue':
    case 'stringValue':
    case 'bytesValue':
      return value.valueType.value
    default:
      return null
  }
}

function wrap(value: SettingValue): MessageInitShape<typeof settings.SettingValueSchema> {
  if (typeof value === 'number') return { valueType: { case: 'int32Value', value } }
  if (typeof value === 'boolean') return { valueType: { case: 'boolValue', value } }
  if (typeof value === 'string') return { valueType: { case: 'stringValue', value } }
  return { valueType: { case: 'bytesValue', value } }
}

/**
 * Settings are addressed by the owning subsystem's index plus a key. Writes go to RAM;
 * `save` and `discard` cover every setting of one owner.
 */
export class CustomSettingsApi {
  private readonly channel: SubsystemChannel
  constructor(channel: SubsystemChannel) {
    this.channel = channel
  }

  /**
   * Null when the owner has no setting under that key, and only then: a caller that walks keys
   * until one is missing would take any other refusal for the end of the list.
   */
  async read(ownerIndex: number, key: string): Promise<SettingValue | null> {
    try {
      const value = unwrap((await this.getSetting(ownerIndex, key, false)).value)
      if (value === null) throw new CustomSettingsError(`${key} has a value of a kind this app does not know`)
      return value
    } catch (error) {
      if (error instanceof CustomSettingsError && error.reason === SETTING_NOT_FOUND) return null
      throw error
    }
  }

  async write(ownerIndex: number, key: string, value: SettingValue): Promise<void> {
    await this.call({
      case: 'writeSetting',
      value: { setting: { customSubsystemIndex: ownerIndex, key }, value: wrap(value), mode: settings.SettingWriteMode.MEMORY },
    })
  }

  async getNumber(ownerIndex: number, key: string): Promise<NumberSetting> {
    const found = await this.getSetting(ownerIndex, key, true)
    const value = int32(found.value)
    if (value === null) throw new CustomSettingsError(`${key} is not a number setting`)
    const range = found.meta?.constraints.find((constraint) => constraint.constraintType.case === 'range')
    const bounds = range?.constraintType.case === 'range' ? range.constraintType.value : undefined
    return {
      key,
      value,
      defaultValue: int32(found.defaultValue),
      min: int32(bounds?.min),
      max: int32(bounds?.max),
      unsaved: found.hasUnsavedValue,
    }
  }

  writeNumber(ownerIndex: number, key: string, value: number): Promise<void> {
    return this.write(ownerIndex, key, value)
  }

  async save(ownerIndex: number): Promise<void> {
    await this.call({ case: 'saveSettings', value: { scope: { customSubsystemIndex: ownerIndex } } })
  }

  async discard(ownerIndex: number): Promise<void> {
    await this.call({ case: 'discardSettings', value: { scope: { customSubsystemIndex: ownerIndex } } })
  }

  /** Erases the saved value, so the firmware's built-in default applies again. */
  async reset(ownerIndex: number, key: string): Promise<void> {
    await this.call({ case: 'resetSettings', value: { scope: { customSubsystemIndex: ownerIndex, key } } })
  }

  private async getSetting(ownerIndex: number, key: string, details: boolean): Promise<settings.Setting> {
    const setting = { customSubsystemIndex: ownerIndex, key }
    const response = await this.call({ case: 'getSetting', value: { setting, requireMeta: details, requireDefault: details } })
    if (response.case !== 'getSetting') throw new CustomSettingsError(`unexpected response ${response.case}`)
    if (!response.value.setting) throw new CustomSettingsError('the keyboard sent no setting')
    return response.value.setting
  }

  private async call(requestType: RequestType): Promise<settings.Response['responseType']> {
    const request = create(settings.RequestSchema, { requestType })
    const payload = await this.channel.call(toBinary(settings.RequestSchema, request))
    const { responseType } = fromBinary(settings.ResponseSchema, payload)
    if (responseType.case === 'error') throw new CustomSettingsError(responseType.value.message)
    return responseType
  }
}
