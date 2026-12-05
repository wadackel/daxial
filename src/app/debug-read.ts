import type { DeviceSession } from '../device/session'
import type { Keymap } from '../gen/keymap_pb.js'
import { DAX_MACRO_IDENTIFIER, DaxMacroApi, type MacroDetail, type MacroGlobalSettings, type MacroList } from '../subsystems/dax-macro'
import { DAX_SETTINGS_IDENTIFIER, type DaxSetting, DaxSettingsApi, DaxSettingsError, DaxSettingsErrorCode } from '../subsystems/dax-settings'
import { type ComboSlots, RUNTIME_COMBO_IDENTIFIER, RuntimeComboApi } from '../subsystems/runtime-combo'
import { type Settled, settle } from './settle'

/** One owner's typed settings, every slot as the keyboard lists it. */
export interface OwnerSettings {
  owner: string
  listed: Settled<DaxSetting[]>
}

/**
 * What the keyboard holds, read afresh for a person debugging the app or the firmware. Each part is
 * read on its own, so one the keyboard refuses still leaves the rest; null is a subsystem it lacks.
 */
export interface DebugRead {
  at: Date
  keymap: Settled<Keymap>
  unsaved: Settled<boolean>
  settings: OwnerSettings[] | null
  macros: Settled<{ list: MacroList; settings: MacroGlobalSettings; details: Settled<MacroDetail>[] }> | null
  combos: Settled<ComboSlots> | null
}

/**
 * Every subsystem is asked for typed settings, so an owner this app has no screen for shows too. An
 * owner with none answers NOT_FOUND, which is no failure.
 */
const readOwners = async (session: DeviceSession): Promise<OwnerSettings[] | null> => {
  const channel = session.subsystem(DAX_SETTINGS_IDENTIFIER)
  if (!channel) return null
  const api = new DaxSettingsApi(channel)
  const owners: OwnerSettings[] = []
  for (const owner of session.subsystemIdentifiers) {
    if (owner === DAX_SETTINGS_IDENTIFIER) continue
    const listed = await settle(api.list(owner))
    if (!listed.ok && listed.error instanceof DaxSettingsError && listed.error.code === DaxSettingsErrorCode.NOT_FOUND) continue
    owners.push({ owner, listed })
  }
  return owners
}

const readMacros = async (session: DeviceSession): Promise<DebugRead['macros']> => {
  const channel = session.subsystem(DAX_MACRO_IDENTIFIER)
  if (!channel) return null
  const api = new DaxMacroApi(channel)
  return settle(
    (async () => {
      const list = await api.listMacros()
      const settings = await api.getGlobalSettings()
      const details: Settled<MacroDetail>[] = []
      for (const { slot } of list.macros) details.push(await settle(api.getMacro(slot)))
      return { list, settings, details }
    })(),
  )
}

const readCombos = (session: DeviceSession): Promise<DebugRead['combos']> => {
  const channel = session.subsystem(RUNTIME_COMBO_IDENTIFIER)
  return channel ? settle(new RuntimeComboApi(channel).listSlots()) : Promise.resolve(null)
}

/** Only reads: nothing is written, so the store's copies and the keyboard's unsaved state stay as they were. */
export async function readForDebug(session: DeviceSession): Promise<DebugRead> {
  return {
    at: new Date(),
    keymap: await settle(session.studio.getKeymap()),
    unsaved: await settle(session.studio.checkUnsavedChanges()),
    settings: await readOwners(session),
    macros: await readMacros(session),
    combos: await readCombos(session),
  }
}
