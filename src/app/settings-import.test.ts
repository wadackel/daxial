import { clone } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'
import { MacroDetailSchema } from '../gen/dax/macro/macro_pb.js'
import { MacroSource } from '../subsystems/dax-macro'
import type { KeyboardSeed } from '../device/snapshot'
import daxs from '../../fixtures/daxs.snapshot.json' with { type: 'json' }
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { macroApi } from './features'
import { KeyboardStore } from './keyboard-store'
import { readHeldSettings, type SettingsFile, settingsFileOf, settingsFileText } from './settings-file'
import { parseSettingsFile } from './settings-import'

/** The dax6 with a second macro from its devicetree, named Second, after the one it has. */
const withTwoDefaultMacros = (seed: KeyboardSeed): KeyboardSeed => {
  const [first] = seed.macros!.macros
  const second = { ...clone(MacroDetailSchema, first), slot: first.slot + 1, name: 'Second', source: MacroSource.DEFAULT }
  return { ...seed, macros: { ...seed.macros!, macros: [first, second] } }
}

/** `from` is dax6 unless a test needs room for a layer, which daxs has. */
async function connected(from: unknown = snapshot, change: (seed: KeyboardSeed) => KeyboardSeed = (seed) => seed) {
  const store = new KeyboardStore()
  const seed = change(fromSnapshot(from as DeviceSnapshot))
  await store.connect(async () => createFakeKeyboard(seed))
  const keyboard = () => store.getState().keyboard!
  /** The file the keyboard would export now, as text and read back, as a person would load it. */
  const exported = async (): Promise<SettingsFile> => {
    const held = (await store.use(readHeldSettings))!
    const made = settingsFileOf(held, { name: keyboard().identity.name, behaviors: keyboard().behaviors })
    if (!('file' in made)) throw new Error(made.problems.join(' '))
    const parsed = parseSettingsFile(settingsFileText(made.file))
    if (!('file' in parsed)) throw new Error(parsed.problems.join(' '))
    return parsed.file
  }
  const key = (layerId: number, position: number) => {
    const { behaviorId, param1, param2 } = keyboard().keymap.layers.find((layer) => layer.id === layerId)!.bindings[position]
    return { behaviorId, param1, param2 }
  }
  return { store, keyboard, exported, key }
}

const sameExport = (file: SettingsFile) => ({ ...file, exportedAt: '' })

describe('parseSettingsFile', () => {
  it('refuses text that is not JSON, a file of another kind, and a file of another version', () => {
    expect(parseSettingsFile('{')).toEqual({ problems: ['The file is not JSON. Choose a file that Export settings made.'] })
    expect(parseSettingsFile('{"layers": []}')).toEqual({ problems: ['The file is not a daxial settings file. Choose a file that Export settings made.'] })
    expect(parseSettingsFile('{"format": "daxial-settings", "version": 2}')).toEqual({ problems: ['The file is of version 2, which this version of daxial cannot read.'] })
  })

  it('names each part whose shape is wrong', () => {
    const text = JSON.stringify({ format: 'daxial-settings', version: 1, keyboard: 'dax6', exportedAt: '', layers: [{ id: 0, name: '', bindings: [{ behavior: 'Key Press', param1: -1, param2: 0 }] }], settings: null, macros: null, combos: null })
    expect(parseSettingsFile(text)).toEqual({ problems: ['Key 0 of layer 0 is not a binding.'] })
  })
})

describe('importing settings', () => {
  it('puts back what the file holds after edits to keys, layers, settings and macros, as unsaved changes Save keeps', async () => {
    const { store, keyboard, exported, key } = await connected(daxs)
    const file = await exported()
    const transparent = keyboard().behaviors.find((behavior) => behavior.displayName === 'Transparent')!.id
    const original = key(0, 1)
    await store.setKeyBinding(0, 1, { behaviorId: transparent, param1: 0, param2: 0 })
    await store.addLayer('Extra')
    await store.moveLayer(keyboard().keymap.layers.at(-2)!.id, 1)
    await store.use((session) => macroApi(session).createMacro('Spare'))
    expect(sameExport(await exported())).not.toEqual(sameExport(file))

    expect(await store.checkImport(file)).toEqual({ problems: [], unsaved: true })
    expect(await store.importSettings(file)).toEqual({ keptNames: [] })
    expect(store.getState().error).toBeNull()
    expect(sameExport(await exported())).toEqual(sameExport(file))
    expect(key(0, 1)).toEqual(original)
    // The keymap is back as saved, so the firmware counts nothing; the macro deleted waits for Save.
    expect(store.getState().pending.has('dax_macro')).toBe(true)
    expect(keyboard().macros?.map((macro) => macro.name)).not.toContain('Spare')

    await store.saveChanges()
    expect(store.getState().pendingFeatures).toBe(false)
    expect(sameExport(await exported())).toEqual(sameExport(file))
  })

  it('loads macros from the firmware that swapped names, though each name is refused while another macro shows it', async () => {
    const { store, keyboard, exported } = await connected(snapshot, withTwoDefaultMacros)
    const [first, second] = keyboard().macros!
    await store.use((session) => macroApi(session).renameMacro(second.slot, 'Third'))
    await store.use((session) => macroApi(session).renameMacro(first.slot, 'Second'))
    const file = await exported()
    await store.discardChanges()
    expect(keyboard().macros!.map((macro) => macro.name)).toEqual([first.name, 'Second'])

    expect(await store.importSettings(file)).toEqual({ keptNames: [] })
    expect(store.getState().error).toBeNull()
    expect(sameExport(await exported())).toEqual(sameExport(file))
  })

  it('writes every name in the file as a name field would, in NFC and without what shows nothing', async () => {
    const { store, exported } = await connected(daxs)
    const file = await exported()
    // Café with its accent as a second character, a zero-width space and a trailing space.
    const typed = (name: string) => `${name}e\u0301\u200B `
    const pointer = file.settings!.find(({ owner }) => owner === 'dax_pointer')!
    const changed: SettingsFile = {
      ...file,
      layers: file.layers.map((layer, index) => (index === 1 ? { ...layer, name: typed('Layer caf') } : layer)),
      macros: { ...file.macros!, macros: file.macros!.macros.map((macro, index) => (index === 0 ? { ...macro, name: typed('Macro caf') } : macro)) },
      combos: { ...file.combos!, combos: file.combos!.combos.map((combo, index) => (index === 0 ? { ...combo, name: typed('Combo caf') } : combo)) },
      settings: file.settings!.map((group) =>
        group !== pointer ? group : { ...group, settings: group.settings.map((setting) => (setting.key === 'name' && setting.slot === 0 ? { ...setting, written: true, value: typed('Mode caf') } : setting)) },
      ),
    }
    expect(await store.importSettings(changed)).toEqual({ keptNames: [] })
    const after = await exported()
    expect(after.layers[1].name).toBe('Layer café')
    expect(after.macros!.macros[0].name).toBe('Macro café')
    expect(after.combos!.combos[0].name).toBe('Combo café')
    expect(after.settings!.find(({ owner }) => owner === 'dax_pointer')!.settings.find((setting) => setting.key === 'name' && setting.slot === 0)!.value).toBe('Mode café')
  })

  it('takes a layer name with nothing visible in it as no name, which keeps the name the layer has', async () => {
    const { store, keyboard, exported } = await connected(daxs)
    const file = await exported()
    const named = file.layers.findIndex((layer) => layer.name !== '')
    const changed: SettingsFile = { ...file, layers: file.layers.map((layer, index) => (index === named ? { ...layer, name: '​' } : layer)) }
    expect(await store.checkImport(changed)).toEqual({ problems: [], unsaved: false })
    expect(await store.importSettings(changed)).toEqual({ keptNames: [file.layers[named].name] })
    expect(store.getState().error).toBeNull()
    expect(keyboard().keymap.layers[named].name).toBe(file.layers[named].name)
  })

  it('refuses a macro name that is another macro name once cleaned, before writing anything', async () => {
    const { store, keyboard, exported } = await connected(daxs)
    const file = await exported()
    const [first] = file.macros!.macros
    const free = Math.max(...file.macros!.macros.map((macro) => macro.slot)) + 1
    const changed: SettingsFile = { ...file, macros: { ...file.macros!, macros: [...file.macros!.macros, { slot: free, name: `${first.name} `, source: 'runtime', steps: [] }] } }
    expect(await store.checkImport(changed)).toEqual({ problems: [`The file's macro ${first.name} has no name of its own.`], unsaved: false })
    const before = keyboard().keymap
    expect(await store.importSettings(changed)).toEqual({ problems: [`The file's macro ${first.name} has no name of its own.`] })
    expect(keyboard().keymap).toBe(before)
  })

  it('loads a file that gives the firmware macros each other names, though a reset gives each its own name back', async () => {
    const { store, exported } = await connected(daxs)
    const file = await exported()
    const names = file.macros!.macros.map((macro) => macro.name)
    const changed: SettingsFile = { ...file, macros: { ...file.macros!, macros: file.macros!.macros.map((macro, index) => ({ ...macro, name: names[names.length - 1 - index] })) } }
    expect(await store.importSettings(changed)).toEqual({ keptNames: [] })
    expect(store.getState().error).toBeNull()
    expect((await exported()).macros!.macros.map((macro) => macro.name)).toEqual(names.toReversed())
  })

  it('refuses a pointer mode name that is empty once cleaned, or that another mode has, before writing anything', async () => {
    const { store, keyboard, exported } = await connected(daxs)
    const file = await exported()
    const named = (slot: number, value: string) => ({ ...file, settings: file.settings!.map((group) => (group.owner !== 'dax_pointer' ? group : { ...group, settings: group.settings.map((setting) => (setting.key === 'name' && setting.slot === slot ? { ...setting, written: true, value } : setting)) })) })
    const pointer = file.settings!.find(({ owner }) => owner === 'dax_pointer')!.settings.find((setting) => setting.key === 'name' && setting.slot === 0)!.value as string
    const before = keyboard().keymap
    expect(await store.importSettings(named(7, ' ​'))).toEqual({ problems: ["The file's dax_pointer name[7] is empty, and a mode needs a name."] })
    expect(await store.importSettings(named(2, `${pointer} `))).toEqual({ problems: ["The file's dax_pointer name[2] is the name of mode 0."] })
    expect(keyboard().keymap).toBe(before)
  })

  it('says the keyboard holds no unsaved changes when it holds none', async () => {
    const { store, exported } = await connected()
    expect(await store.checkImport(await exported())).toEqual({ problems: [], unsaved: false })
  })

  it('refuses a file made on another model without writing anything', async () => {
    const { store, keyboard, exported } = await connected()
    const file = { ...(await exported()), keyboard: 'daxs' }
    const before = keyboard().keymap
    expect(await store.importSettings(file)).toEqual({ problems: ['The file is for a daxs, and this keyboard is a dax6.'] })
    expect(keyboard().keymap).toBe(before)
    expect(keyboard().unsaved).toBe(false)
  })

  it('lists every part the keyboard cannot take, and writes nothing', async () => {
    const { store, keyboard, exported } = await connected()
    const file = await exported()
    const [first, ...rest] = file.layers
    const changed: SettingsFile = {
      ...file,
      layers: [{ ...first, bindings: [{ behavior: 'Hyper Key', param1: 0, param2: 0 }, ...first.bindings.slice(1)] }, ...rest, { id: 40, name: 'Far', bindings: first.bindings }],
      macros: { ...file.macros!, macros: [...file.macros!.macros, { slot: 1, name: 'Enter', source: 'runtime', steps: [{ keys: { hex: '7f' } }] }] },
    }
    const before = keyboard().keymap
    const result = await store.importSettings(changed)
    expect(result).toEqual({
      problems: expect.arrayContaining([
        'The file plays Hyper Key, which this keyboard does not have.',
        'The file has 11 layers, and this keyboard holds 10.',
        "Layer Far of the file has id 40, and this keyboard's ids end at 9.",
        'Step 1 of macro Enter types {"hex":"7f"}, which a key sequence cannot type.',
      ]),
    })
    expect(keyboard().keymap).toBe(before)
  })

  it('discards everything back to the last save when the keyboard refuses a write partway, and says which', async () => {
    const { store, keyboard, exported } = await connected()
    const file = await exported()
    const delays = Array.from({ length: 200 }, () => ({ delayMs: 1000 }))
    const changed: SettingsFile = {
      ...file,
      // Written before the macros, so the refusal comes after the keyboard changed.
      layers: file.layers.slice(0, -1),
      macros: { ...file.macros!, macros: [...file.macros!.macros, { slot: 1, name: 'Long', source: 'runtime', steps: delays }] },
    }
    expect(await store.importSettings(changed)).toBeUndefined()
    expect(store.getState().error).toMatch(/^The import stopped: Writing the steps of macro Long: Macro request failed: .*\. Everything was discarded back to the last save\.$/)
    expect(keyboard().keymap.layers).toHaveLength(file.layers.length)
    expect(keyboard().unsaved).toBe(false)
    expect(store.getState().pendingFeatures).toBe(false)
    expect(sameExport(await exported())).toEqual(sameExport(file))
  })
})
