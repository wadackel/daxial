import { describe, expect, it } from 'vitest'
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
