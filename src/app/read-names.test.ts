import { describe, expect, it } from 'vitest'
import daxs from '../../fixtures/daxs.snapshot.json' with { type: 'json' }
import { DeviceSession } from '../device/session'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { listPointerModes } from '../subsystems/dax-pointer'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { comboApi, macroApi, trackballApi } from './features'

const hex = (text: string) => Array.from(new TextEncoder().encode(text), (byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * daxs with every kind of name spelled as a devicetree or an older app could have stored it: around
 * characters nothing draws, and in two Unicode forms.
 */
function untidy(): DeviceSnapshot {
  const snapshot = structuredClone(daxs) as unknown as {
    keymap: { layers: { name: string }[] }
    macros: { macros: { name: string }[] }
    combos: { combos: { name: string }[] }
    settings: { owner: string; settings: { key: string; defaults: (string | null)[] }[] }[]
  }
  snapshot.keymap.layers[0]!.name = '​Base '
  snapshot.macros.macros[0]!.name = 'esc_lang2 '
  snapshot.combos.combos[0]!.name = ' to_device﻿'
  const name = snapshot.settings.find(({ owner }) => owner === 'dax_pointer')!.settings.find(({ key }) => key === 'name')!
  name.defaults[0] = hex('Pointé ')
  return snapshot as unknown as DeviceSnapshot
}

// A screen compares names with ===: a name it reads and one typed into a kit field are both as the
// keyboard holds them after a write, so a look-alike is the same name wherever it is checked.
describe('a name read from the keyboard', () => {
  it('comes as a write would store it, from every subsystem that names something', async () => {
    const session = await DeviceSession.open(createFakeKeyboard(fromSnapshot(untidy())))
    try {
      expect((await session.studio.getKeymap()).layers[0]!.name).toBe('Base')
      const macros = await macroApi(session).listMacros()
      expect(macros.macros.find(({ slot }) => slot === 0)!.name).toBe('esc_lang2')
      expect((await macroApi(session).getMacro(0)).name).toBe('esc_lang2')
      expect((await comboApi(session).listSlots()).slots[0]!.name).toBe('to_device')
      const modes = await listPointerModes(trackballApi(session))
      expect(modes.modes[0]!.name).toBe('Pointé')
      expect(modes.reserved[0]!.name).toBe('Pointé')
    } finally {
      await session.close()
    }
  })
})
