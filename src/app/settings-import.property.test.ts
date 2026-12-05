import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import dax6 from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import daxs from '../../fixtures/daxs.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { cleanName } from '../rpc/clean-name'
import { POINTER_NAME_KEY, DAX_POINTER_IDENTIFIER, MODE_NAME_BYTES } from '../subsystems/dax-pointer'
import { MACRO_LIMITS } from '../subsystems/dax-macro'
import { COMBO_LIMITS } from '../subsystems/runtime-combo'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { KeyboardStore } from './keyboard-store'
import { readHeldSettings, type SettingsFile, settingsFileOf } from './settings-file'

async function connected(snapshot: unknown) {
  const store = new KeyboardStore()
  await store.connect(async () => createFakeKeyboard(fromSnapshot(snapshot as DeviceSnapshot)))
  const keyboard = () => store.getState().keyboard!
  return { store, keyboard }
}

async function exportOf(store: KeyboardStore): Promise<SettingsFile> {
  const keyboard = store.getState().keyboard!
  const made = settingsFileOf((await store.use(readHeldSettings))!, { name: keyboard.identity.name, behaviors: keyboard.behaviors })
  if (!('file' in made)) throw new Error(made.problems.join(' '))
  return { ...made.file, exportedAt: '' }
}

const exportedFrom = async (snapshot: unknown) => exportOf((await connected(snapshot)).store)

/** Characters that show nothing, join, combine or look like a space: where names went wrong before. */
const TRICKY = [' ', '\t', '\u0000', '­', 'ᅟ', '​', '‌', '‍', '⁠', '　', '️', '﻿', '́', 'e', 'é', 'A', '\u{1F468}']

/** A name a person could put in a file: another name of the keyboard, dressed up or not, odd characters, or one near the byte limit. */
const nameOf = (names: readonly string[], limit: number) =>
  fc.oneof(
    fc.constantFrom('', ...names),
    fc.tuple(fc.constantFrom('', ...names), fc.constantFrom(' ', '​', '\t', '　'), fc.boolean()).map(([name, extra, before]) => (before ? extra + name : name + extra)),
    fc.constantFrom('', ...names).map((name) => name.normalize('NFD')),
    fc.array(fc.constantFrom(...TRICKY), { maxLength: 6 }).map((characters) => characters.join('')),
    fc.integer({ min: Math.max(0, limit - 2), max: limit + 2 }).map((length) => 'x'.repeat(length)),
  )

/** `kept` most of the time: a file with every name changed is refused for one of them, and the import never runs. */
const mostly = <T, U>(kept: T, changed: fc.Arbitrary<U>) => fc.oneof({ arbitrary: fc.constant(kept), weight: 4 }, { arbitrary: changed, weight: 1 })

/** A name for each of `names`: the same names in another order, or each one changed or not. */
const namesOf = (names: readonly string[], limit: number) =>
  fc.oneof(fc.shuffledSubarray([...names], { minLength: names.length }), fc.tuple(...names.map((name) => mostly(name, nameOf(names, limit)))))

const isModeName = (owner: string, key: string) => owner === DAX_POINTER_IDENTIFIER && key === POINTER_NAME_KEY

/** What a person changed in an exported file: its layers' ids and names, and the other names; a mode left out keeps its name. */
interface FileChange {
  layers: { id: number; name: string }[]
  macros: string[]
  combos: string[]
  modes: (string | undefined)[]
}

/** The default layer and the others dropped or put in another order, every name changed or not. */
function fileChange(file: SettingsFile, maxLayerName: number): fc.Arbitrary<FileChange> {
  const [base, ...rest] = file.layers
  const modes = modeSettings(file)
  const layerNames = file.layers.map((layer) => layer.name).filter(Boolean)
  const macroNames = (file.macros?.macros ?? []).map((macro) => macro.name)
  const comboNames = (file.combos?.combos ?? []).map((combo) => combo.name)
  const modeNames = modes.flatMap((setting) => (typeof setting.value === 'string' && setting.value ? [setting.value] : []))
  return fc.record({
    layers: fc.shuffledSubarray(rest).chain((kept) => fc.tuple(...[base, ...kept].map(({ id, name }) => mostly(name, nameOf(layerNames, maxLayerName)).map((changed) => ({ id, name: changed }))))),
    macros: namesOf(macroNames, MACRO_LIMITS.nameBytes),
    combos: namesOf(comboNames, COMBO_LIMITS.nameBytes),
    modes: fc.tuple(...modes.map(() => mostly(undefined, nameOf(modeNames, MODE_NAME_BYTES)))),
  })
}

const modeSettings = (file: SettingsFile) => (file.settings ?? []).flatMap((group) => group.settings.filter((setting) => isModeName(group.owner, setting.key)))

function changed(file: SettingsFile, change: FileChange): SettingsFile {
  const modes = modeSettings(file)
  return {
    ...file,
    layers: change.layers.map(({ id, name }) => ({ ...file.layers.find((layer) => layer.id === id)!, name })),
    macros: file.macros && { ...file.macros, macros: file.macros.macros.map((macro, index) => ({ ...macro, name: change.macros[index] })) },
    combos: file.combos && { ...file.combos, combos: file.combos.combos.map((combo, index) => ({ ...combo, name: change.combos[index] })) },
    settings:
      file.settings &&
      file.settings.map((group) => ({
        ...group,
        settings: group.settings.map((setting) => {
          const name = change.modes[modes.indexOf(setting)]
          return name === undefined ? setting : { ...setting, written: true, value: name }
        }),
      })),
  }
}

const KEYBOARDS = [
  { name: 'daxs', snapshot: daxs, file: await exportedFrom(daxs), maxLayerName: daxs.keymap.maxLayerNameLength },
  { name: 'dax6', snapshot: dax6, file: await exportedFrom(dax6), maxLayerName: dax6.keymap.maxLayerNameLength },
]

describe.each(KEYBOARDS)('importing a file on $name', ({ snapshot, file, maxLayerName }) => {
  it.prop([fileChange(file, maxLayerName)], { numRuns: 40 })('applies to the end a file the check accepts, after which its export loads back unchanged, and writes nothing of one it refuses', async (change) => {
    const typed = changed(file, change)
    const { store, keyboard } = await connected(snapshot)
    const checked = (await store.checkImport(typed))!
    const before = keyboard().keymap
    const result = await store.importSettings(typed)
    if (checked.problems.length > 0) {
      expect(result).toEqual({ problems: checked.problems })
      expect(keyboard().keymap).toBe(before)
      return
    }
    expect(store.getState().error).toBeNull()
    expect(result).toHaveProperty('keptNames')
    for (const layer of typed.layers) {
      const name = cleanName(layer.name)
      if (name) expect(keyboard().keymap.layers.find((held) => held.id === layer.id)?.name).toBe(name)
    }
    const after = await exportOf(store)
    expect(await store.importSettings(after)).toEqual({ keptNames: expect.any(Array) })
    expect(await exportOf(store)).toEqual(after)
  })
})
