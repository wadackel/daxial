import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { cleanName, tooLongFor } from './text'

describe('cleanName', () => {
  it('leaves nothing of a name with nothing visible in it', () => {
    expect(cleanName('​')).toBe('')
    expect(cleanName(' ​　 ⁠﻿ ')).toBe('')
    expect(cleanName('‍‌')).toBe('')
    expect(cleanName('ㅤ')).toBe('')
  })

  it('removes zero-width characters along with the spaces around them', () => {
    expect(cleanName(' ​ macro ​ ')).toBe('macro')
    expect(cleanName('mac​ro')).toBe('macro')
    expect(cleanName('‍macro‌')).toBe('macro')
  })

  it('removes control characters, which no field shows', () => {
    expect(cleanName('a\u0001b')).toBe('ab')
    expect(cleanName('mac\0ro\u007F')).toBe('macro')
    expect(cleanName('Fast\tmode\n')).toBe('Fastmode')
    expect(cleanName('\u0001\u0085')).toBe('')
  })

  it('writes a letter the same way however it was typed', () => {
    const composed = 'café'
    const decomposed = 'café'
    expect(cleanName(decomposed)).toBe(composed)
    expect(cleanName(composed)).toBe(composed)
    expect(cleanName('cafe\u200B\u0301')).toBe(composed)
  })

  it('keeps the joiners and selectors that make an emoji', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}'
    const heart = '❤️'
    expect(cleanName(family)).toBe(family)
    expect(cleanName(` ${heart} `)).toBe(heart)
  })
})

/** Characters that show nothing, join, combine or look like a space, among plain letters. */
const TRICKY = [' ', '\t', '\n', '\u0000', '\u0085', '\u00A0', '\u00AD', '\u115F', '\u3164', '\u200B', '\u200C', '\u200D', '\u2060', '\u3000', '\uFE0F', '\uFEFF', '\u0301', '\u0308', 'e', 'a', 'A', '\u1100', '\u1161', '\u{1F468}']
const typed = fc.oneof(fc.string({ unit: fc.constantFrom(...TRICKY), maxLength: 10 }), fc.string({ unit: 'grapheme', maxLength: 10 }))

describe('cleanName, on any text', () => {
  it.prop([typed])('changes nothing when run again', (text) => {
    expect(cleanName(cleanName(text))).toBe(cleanName(text))
  })

  it.prop([typed])('gives NFC with no control or zero-width character, and nothing loose at its ends', (text) => {
    const name = cleanName(text)
    expect(name.normalize('NFC')).toBe(name)
    expect(name).not.toMatch(/[\p{Cc}\u200B\u2060\uFEFF]/u)
    expect(name).not.toMatch(/^[\s\u200C\u200D]|[\s\u200C\u200D]$/u)
  })
})

describe('tooLongFor', () => {
  const check = tooLongFor(8)

  it('counts the name as it will be written', () => {
    expect(check('​'.repeat(20))).toBeNull()
    expect(check('é'.repeat(4))).toBeNull()
    expect(check('é'.repeat(5))).not.toBeNull()
  })

  it('explains the limit in characters when they are all plain', () => {
    expect(check('x'.repeat(9))).toBe('Too long: at most 8 characters.')
  })

  it('says what an emoji takes', () => {
    expect(check('\u{1F600}\u{1F600}\u{1F600}')).toBe('Too long: accented letters and kana take two or three of the 8 places each, and an emoji four or more.')
  })
})
