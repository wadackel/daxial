import type { DeviceFeatures, SettingsOwnerDeclaration } from '../src/device/snapshot'
import { MacroSource } from '../src/subsystems/dax-macro'
import { ComboSource } from '../src/subsystems/runtime-combo'

/**
 * What the firmware declares of a keyboard's features, apart from anything written to it: the
 * settings' forms and defaults, the macro and combo limits, and which slots the devicetree fills.
 * A snapshot of the keyboard must still record the same, or the fake seeded from it plays another
 * keyboard.
 */
export function firmwareDeclarations({ settings, macros, combos }: DeviceFeatures) {
  return {
    settings,
    macros: macros && {
      ...macros.list,
      devicetree: macros.macros.filter(({ source }) => source === MacroSource.DEFAULT || source === MacroSource.OVERRIDDEN).map(({ slot }) => slot),
    },
    combos: combos && {
      maxCombo: combos.settings.maxCombo,
      devicetree: combos.combos.filter(({ source }) => source === ComboSource.DEFAULT || source === ComboSource.OVERRIDDEN).map(({ index }) => index),
    },
  }
}

/**
 * The form the dax modules give a setting on every keyboard: its key, kind and range, without the
 * slots and defaults a devicetree sets. A range that ends at the last layer follows the keyboard's
 * own number of layers.
 */
export function moduleForm(settings: SettingsOwnerDeclaration[] | null, layerCount: number) {
  return settings?.map(({ owner, settings: declared }) => ({
    owner,
    settings: declared
      .map(({ key, kind, readOnly, min, max }) => ({ key, kind, readOnly, min, max: max === layerCount - 1 ? 'the last layer' : max }))
      .toSorted((a, b) => a.key.localeCompare(b.key)),
  }))
}

type Forms = NonNullable<ReturnType<typeof moduleForm>>

/**
 * `a` and `b` cut to the owners and keys both declare. A snapshot records the firmware it was taken
 * from, and firmware of another age adds or lacks a key; a key both have keeps one form.
 */
export function sharedForms(a: Forms, b: Forms): [Forms, Forms] {
  const keysOf = (forms: Forms) => new Map(forms.map(({ owner, settings }) => [owner, new Set(settings.map(({ key }) => key))]))
  const cut = (forms: Forms, other: Map<string, Set<string>>) =>
    forms.filter(({ owner }) => other.has(owner)).map(({ owner, settings }) => ({ owner, settings: settings.filter(({ key }) => other.get(owner)!.has(key)) }))
  return [cut(a, keysOf(b)), cut(b, keysOf(a))]
}
