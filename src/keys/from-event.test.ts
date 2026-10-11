import { describe, expect, it } from 'vitest'
import { keyParameterFromEvent } from './from-event'
import { keycodeLabel } from './keycodes'

const press = (code: string, mods: Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>> = {}) =>
  keyParameterFromEvent({ code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods })

describe('keyParameterFromEvent', () => {
  it('maps physical keys to the key ZMK would send', () => {
    const labels = ['KeyA', 'KeyZ', 'Digit1', 'Digit0', 'Space', 'Enter', 'F1', 'F12', 'ArrowLeft', 'Lang2'].map((code) =>
      keycodeLabel(press(code)!),
    )
    expect(labels).toEqual(['A', 'Z', '1', '0', 'Space', 'Enter', 'F1', 'F12', '←', 'Lang2'])
  })

  it('carries the held modifiers, so Shift + 1 reads as the symbol', () => {
    expect(keycodeLabel(press('Digit1', { shiftKey: true })!)).toBe('!')
    expect(keycodeLabel(press('KeyT', { metaKey: true })!)).toBe('⌘T')
  })

  it('takes a modifier pressed alone as that modifier key', () => {
    expect(keycodeLabel(press('ShiftLeft', { shiftKey: true })!)).toBe('Shift')
  })

  it('has no answer for a key without a keyboard usage', () => {
    expect(press('AudioVolumeUp')).toBeNull()
  })
})
