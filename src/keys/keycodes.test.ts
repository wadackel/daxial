import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { findKeycode, KEYCODES, keycodeLabel, legendGlyph, splitModifiers, withModifiers } from './keycodes'

const value = (name: string) => {
  const keycode = KEYCODES.find((candidate) => candidate.names.includes(name))
  if (!keycode) throw new Error(`no keycode named ${name}`)
  return keycode.value
}

describe('keycodes', () => {
  it('carries the values ZMK compiles for plain, shifted, and consumer keys', () => {
    expect(value('A')).toBe(0x070004)
    expect(value('EXCL')).toBe(0x0207001e)
    expect(value('C_VOL_UP')).toBe(0x0c00e9)
  })

  it('labels a key by its glyph, falling back to its shortest name', () => {
    expect(keycodeLabel(value('N1'))).toBe('1')
    expect(keycodeLabel(value('EXCL'))).toBe('!')
    expect(keycodeLabel(value('C_VOL_DN'))).toBe('Vol −')
    expect(keycodeLabel(value('F13'))).toBe('F13')
    expect(keycodeLabel(value('KP_N7'))).toBe('KP 7')
  })

  it('prefixes modifier glyphs when the combination has no name of its own', () => {
    expect(keycodeLabel(withModifiers(value('C'), 0x08))).toBe('⌘C')
    expect(keycodeLabel(withModifiers(value('TAB'), 0x01 | 0x02))).toBe('⌃⇧Tab')
  })

  it('gives a bare modifier or editing key its glyph, and nothing else one', () => {
    expect(legendGlyph('Shift')).toBe('⇧')
    expect(legendGlyph('R GUI')).toBe('R⌘')
    expect(legendGlyph('Enter')).toBe('↵')
    expect(legendGlyph('Q')).toBeNull()
  })

  it('shows the raw usage for a value outside the table', () => {
    expect(keycodeLabel(0x07ffff)).toBe('0x7ffff')
  })

  it('round-trips modifiers through the top byte, including the sign bit', () => {
    const packed = withModifiers(value('A'), 0x80)
    expect(packed).toBe(0x80070004)
    expect(splitModifiers(packed)).toEqual({ mods: 0x80, usage: 0x070004 })
  })

  it.prop([fc.nat(0xffffff), fc.nat(0xff)])('splits back every usage and modifier byte', (usage, mods) => {
    expect(splitModifiers(withModifiers(usage, mods))).toEqual({ mods, usage })
  })

  it('files keys under the category a picker would show them in', () => {
    const category = (name: string) => findKeycode(value(name))?.category
    expect(category('Q')).toBe('Letters')
    expect(category('N5')).toBe('Numbers')
    expect(category('PIPE')).toBe('Symbols')
    expect(category('LEFT')).toBe('Navigation')
    expect(category('RSHFT')).toBe('Modifiers')
    expect(category('F5')).toBe('Function')
    expect(category('C_BRI_UP')).toBe('Media')
    expect(category('LANG1')).toBe('Language')
  })

  it('names a look-alike by what it sends, not by a number after its name', () => {
    const shown = (name: string) => {
      const keycode = findKeycode(value(name))
      return [keycode?.label, keycode?.family]
    }
    expect(shown('K_STOP')).toEqual(['Stop', undefined])
    expect(shown('C_STOP')).toEqual(['Stop', 'media'])
    expect(shown('C_AC_STOP')).toEqual(['Stop', 'in app'])
    expect(shown('K_STOP2')).toEqual(['Stop', 'media, non-standard keyboard code'])
    expect(shown('K_STOP3')).toEqual(['Stop', 'in app, non-standard keyboard code'])
    expect(shown('K_MUTE')).toEqual(['Mute', 'keyboard'])
    expect(shown('K_MUTE2')).toEqual(['Mute', 'non-standard keyboard code'])
    expect(shown('K_VOLUME_UP')).toEqual(['Volume up', 'keyboard'])
    expect(shown('K_VOLUME_UP2')).toEqual(['Volume up', 'non-standard keyboard code'])
    expect(shown('K_VOLUME_DOWN2')).toEqual(['Volume down', 'non-standard keyboard code'])
    expect(shown('C_AC_FIND')).toEqual(['Find', 'in app'])
    expect(shown('K_FIND2')).toEqual(['Find', 'in app, non-standard keyboard code'])
    expect(shown('CLEAR')).toEqual(['Clear', undefined])
    expect(shown('CLEAR2')).toEqual(['⇧Num Lock', undefined])
  })

  it('never shows two keys of one category the same way', () => {
    const seen = new Map<string, string[]>()
    for (const { category, label, family, names } of KEYCODES) {
      const shown = `${category}: ${label} ${family ?? ''}`
      seen.set(shown, [...(seen.get(shown) ?? []), names[0]])
    }
    expect([...seen].filter(([, names]) => names.length > 1)).toEqual([])
  })
})
