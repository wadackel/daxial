import { DAX_SETTINGS_IDENTIFIER, type DaxSettingsApi, decodeInt32, encodeInt32 } from './dax-settings'

/**
 * Owner of the trackball sensor settings in the dax firmware module. It serves no request
 * itself; its values are dax settings under these keys.
 */
export const DAX_TRACKBALL_IDENTIFIER = 'dax_trackball'
export const DAX_TRACKBALL_CPI_KEY = 'cpi'

export const hasSensorSettings = (subsystems: string[]) =>
  subsystems.includes(DAX_TRACKBALL_IDENTIFIER) && subsystems.includes(DAX_SETTINGS_IDENTIFIER)

/** The sensor's resolution and the range the keyboard accepts. */
export interface SensorResolution {
  value: number
  /** Null when the value is the default, so a field shows a default only while it is away from it. */
  defaultValue: number | null
  min: number
  max: number
  /** A value was written, so a reset has something to forget. */
  written: boolean
  unsaved: boolean
}

export async function readResolution(api: DaxSettingsApi): Promise<SensorResolution> {
  const cpi = (await api.list(DAX_TRACKBALL_IDENTIFIER)).find((setting) => setting.key === DAX_TRACKBALL_CPI_KEY)
  const value = decodeInt32(cpi?.value ?? null)
  if (!cpi || value === null) throw new Error('The keyboard lists no sensor resolution.')
  const defaultValue = decodeInt32(cpi.defaultValue)
  return {
    value,
    defaultValue: defaultValue === value ? null : defaultValue,
    min: cpi.min,
    max: cpi.max,
    written: cpi.written,
    unsaved: cpi.unsaved,
  }
}

export const writeResolution = (api: DaxSettingsApi, value: number) =>
  api.write(DAX_TRACKBALL_IDENTIFIER, DAX_TRACKBALL_CPI_KEY, 0, encodeInt32(value))

export const resetResolution = (api: DaxSettingsApi) => api.reset(DAX_TRACKBALL_IDENTIFIER, DAX_TRACKBALL_CPI_KEY, 0)
