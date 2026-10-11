import { HID_PAGE_KEYBOARD, withModifiers } from './keycodes'

/** `KeyboardEvent.code` to the USB keyboard usage id. Codes name physical keys, so the result does not depend on the OS layout. */
const USAGE_BY_CODE: Record<string, number> = {
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c, Minus: 0x2d, Equal: 0x2e,
  BracketLeft: 0x2f, BracketRight: 0x30, Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35,
  Comma: 0x36, Period: 0x37, Slash: 0x38, CapsLock: 0x39, PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48,
  Insert: 0x49, Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e,
  ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
  IntlRo: 0x87, KanaMode: 0x88, IntlYen: 0x89, Convert: 0x8a, NonConvert: 0x8b, Lang1: 0x90, Lang2: 0x91,
  NumLock: 0x53, NumpadDivide: 0x54, NumpadMultiply: 0x55, NumpadSubtract: 0x56, NumpadAdd: 0x57, NumpadEnter: 0x58,
  Numpad1: 0x59, Numpad2: 0x5a, Numpad3: 0x5b, Numpad4: 0x5c, Numpad5: 0x5d, Numpad6: 0x5e, Numpad7: 0x5f, Numpad8: 0x60, Numpad9: 0x61,
  Numpad0: 0x62, NumpadDecimal: 0x63, IntlBackslash: 0x64, ContextMenu: 0x65,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3,
  ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
}

const MODIFIER_CODE = /^(Control|Shift|Alt|Meta)(Left|Right)$/

const usageOf = (code: string): number | null => {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return 0x04 + letter[1].charCodeAt(0) - 65
  const digit = /^Digit([0-9])$/.exec(code)
  if (digit) return digit[1] === '0' ? 0x27 : 0x1d + Number(digit[1])
  const fn = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code)
  if (fn) return Number(fn[1]) <= 12 ? 0x39 + Number(fn[1]) : 0x68 + Number(fn[1]) - 13
  return USAGE_BY_CODE[code] ?? null
}

export const isModifierCode = (code: string) => MODIFIER_CODE.test(code)

interface PressedKey {
  code: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}

/**
 * The ZMK key parameter for a key as it was pressed, held modifiers included. A modifier pressed on
 * its own is that modifier key. Null for a key ZMK has no keyboard usage for.
 */
export function keyParameterFromEvent(event: PressedKey): number | null {
  const usage = usageOf(event.code)
  if (usage === null) return null
  const base = (HID_PAGE_KEYBOARD << 16) | usage
  if (isModifierCode(event.code)) return base
  // The event does not say which side a held modifier is on; left is what a keymap normally means.
  const mods = (event.ctrlKey ? 0x01 : 0) | (event.shiftKey ? 0x02 : 0) | (event.altKey ? 0x04 : 0) | (event.metaKey ? 0x08 : 0)
  return withModifiers(base, mods)
}
