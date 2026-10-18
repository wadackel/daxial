import table from './keycodes.gen.json'

export const HID_PAGE_KEYBOARD = 0x07
export const HID_PAGE_CONSUMER = 0x0c

/** ZMK packs a key parameter as modifiers << 24 | usage page << 16 | usage id. */
export const MODIFIERS = [
  { bit: 0x01, name: 'Left Control', short: 'Ctrl', glyph: '⌃' },
  { bit: 0x02, name: 'Left Shift', short: 'Shift', glyph: '⇧' },
  { bit: 0x04, name: 'Left Alt', short: 'Alt', glyph: '⌥' },
  { bit: 0x08, name: 'Left GUI', short: 'GUI', glyph: '⌘' },
  { bit: 0x10, name: 'Right Control', short: 'R Ctrl', glyph: 'R⌃' },
  { bit: 0x20, name: 'Right Shift', short: 'R Shift', glyph: 'R⇧' },
  { bit: 0x40, name: 'Right Alt', short: 'R Alt', glyph: 'R⌥' },
  { bit: 0x80, name: 'Right GUI', short: 'R GUI', glyph: 'R⌘' },
] as const

export const KEY_CATEGORIES = [
  'Letters',
  'Numbers',
  'Symbols',
  'Editing',
  'Navigation',
  'Modifiers',
  'Function',
  'Keypad',
  'Media',
  'Language',
  'Other',
] as const
export type KeyCategory = (typeof KEY_CATEGORIES)[number]

export interface Keycode {
  /** Full parameter value, implicit modifiers included (EXCL is Shift + 1). */
  value: number
  names: string[]
  /** The short name, as on a key. */
  label: string
  category: KeyCategory
  /** Set when another key in the category has the same label: which kind of key this one is. */
  family?: string
}

const LABELS: Record<string, string> = {
  N1: '1', N2: '2', N3: '3', N4: '4', N5: '5', N6: '6', N7: '7', N8: '8', N9: '9', N0: '0',
  EXCL: '!', AT: '@', HASH: '#', DLLR: '$', PRCNT: '%', CARET: '^', AMPS: '&', STAR: '*',
  LPAR: '(', RPAR: ')', MINUS: '-', UNDER: '_', EQUAL: '=', PLUS: '+', LBKT: '[', RBKT: ']',
  LBRC: '{', RBRC: '}', BSLH: '\\', PIPE: '|', SEMI: ';', COLON: ':', SQT: "'", DQT: '"',
  GRAVE: '`', TILDE: '~', COMMA: ',', DOT: '.', LT: '<', GT: '>', FSLH: '/', QMARK: '?',
  RET: 'Enter', ESC: 'Esc', BSPC: 'Bksp', TAB: 'Tab', SPACE: 'Space', DEL: 'Del', INS: 'Ins',
  CAPS: 'Caps', HOME: 'Home', END: 'End', PG_UP: 'PgUp', PG_DN: 'PgDn', PSCRN: 'PrtSc',
  LEFT: '←', RIGHT: '→', UP: '↑', DOWN: '↓',
  LCTRL: 'Ctrl', LSHFT: 'Shift', LALT: 'Alt', LGUI: 'GUI',
  RCTRL: 'R Ctrl', RSHFT: 'R Shift', RALT: 'R Alt', RGUI: 'R GUI',
  LANG1: 'Lang1', LANG2: 'Lang2', INT_HENKAN: '変換', INT_MUHENKAN: '無変換', INT_KANA: 'かな',
  INT_YEN: '¥', INT_RO: 'ろ',
  C_VOL_UP: 'Vol +', C_VOL_DN: 'Vol −', C_MUTE: 'Mute', C_BRI_UP: 'Bri +', C_BRI_DN: 'Bri −',
  C_PP: 'Play/Pause', C_NEXT: 'Next', C_PREV: 'Prev', C_STOP: 'Stop',
  KP_PLUS: 'KP +', KP_MINUS: 'KP -', KP_MULTIPLY: 'KP *', KP_DIVIDE: 'KP /', KP_DOT: 'KP .',
  KP_ENTER: 'KP Enter', KP_EQUAL: 'KP =', KP_COMMA: 'KP ,', KP_LPAR: 'KP (', KP_RPAR: 'KP )', KP_CLEAR: 'KP Clear',
  KP_NUM: 'Num Lock', KP_EQUAL_AS400: 'KP = alt', SLCK: 'Scroll Lock', PAUSE_BREAK: 'Pause', SYSREQ: 'SysRq',
  NUHS: 'Non-US #', TILDE2: 'Non-US ~', NUBS: 'Non-US \\', PIPE2: 'Non-US |',
  LCAPS: 'Locking Caps', LNLCK: 'Locking Num', LSLCK: 'Locking Scroll',
  C_PIP: 'PiP', C_AL_IM: 'Messaging', C_AL_WWW: 'Browser', K_WWW: 'Browser',
  K_STOP2: 'Stop', K_STOP3: 'Stop', K_MUTE2: 'Mute', K_VOLUME_UP2: 'Volume up', K_VOLUME_DOWN2: 'Volume down', K_FIND2: 'Find',
  // Shift with the keypad's "Num Lock and Clear" key, which is all ZMK's CLEAR2 is.
  CLEAR2: '⇧Num Lock',
}

const NON_STANDARD = 'non-standard keyboard code'

/**
 * Keyboard-page ids past 0xE7, which the HID usage tables leave reserved. A host reads them, if at
 * all, the way Linux does: 0xE9 as stopping playback, 0xF3 and 0xF4 as the in-app Stop and Search.
 * Each has a twin in the tables that works everywhere, so the picker says which one this is.
 */
const NON_STANDARD_FAMILIES: Record<string, string> = {
  K_STOP2: `media, ${NON_STANDARD}`,
  K_STOP3: `in app, ${NON_STANDARD}`,
  K_FIND2: `in app, ${NON_STANDARD}`,
  K_MUTE2: NON_STANDARD,
  K_VOLUME_UP2: NON_STANDARD,
  K_VOLUME_DOWN2: NON_STANDARD,
}

/** Where a consumer or application key comes from, shown only when two keys would read the same. */
const FAMILIES: [RegExp, string][] = [
  [/^C_AC_/, 'in app'],
  [/^C_AL_/, 'open app'],
  [/^C_/, 'media'],
  [/^K_/, 'keyboard'],
]

const between = (id: number, low: number, high: number) => id >= low && id <= high

function categorize(value: number): KeyCategory {
  const mods = value >>> 24
  const page = (value >>> 16) & 0xff
  const id = value & 0xffff
  if (page === HID_PAGE_CONSUMER) return 'Media'
  if (page !== HID_PAGE_KEYBOARD) return 'Other'
  if (mods !== 0) return 'Symbols'
  if (between(id, 0x04, 0x1d)) return 'Letters'
  if (between(id, 0x1e, 0x27)) return 'Numbers'
  if (between(id, 0x2d, 0x38)) return 'Symbols'
  if (between(id, 0x28, 0x2c) || id === 0x39 || id === 0x49 || id === 0x4c) return 'Editing'
  if (between(id, 0x4a, 0x52) || between(id, 0x46, 0x48)) return 'Navigation'
  if (between(id, 0xe0, 0xe7)) return 'Modifiers'
  if (between(id, 0x3a, 0x45) || between(id, 0x68, 0x73)) return 'Function'
  if (between(id, 0x53, 0x63) || id === 0x67 || between(id, 0x85, 0x86) || between(id, 0xb6, 0xd8)) return 'Keypad'
  if (between(id, 0x7f, 0x81) || between(id, 0xe8, 0xfb)) return 'Media'
  if (between(id, 0x87, 0x98)) return 'Language'
  return 'Other'
}

const kpDigit = /^KP_N(\d)$/

function labelFor(names: string[]): string {
  for (const name of names) {
    if (LABELS[name]) return LABELS[name]
    const digit = kpDigit.exec(name)
    if (digit) return `KP ${digit[1]}`
  }
  // Consumer and application keys have no short form worth showing: C_AC_BACK reads "Back".
  const prefixed = /^(?:C_AC_|C_AL_|C_|K_)(.+)$/.exec(names[0])
  const words = (prefixed ? prefixed[1] : names.reduce((shortest, name) => (name.length < shortest.length ? name : shortest)))
    .toLowerCase()
    .replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const familyOf = (names: string[]) => NON_STANDARD_FAMILIES[names[0]] ?? FAMILIES.find(([pattern]) => pattern.test(names[0]))?.[1]

const plain = table.keycodes.map(({ value, names }) => ({ value, names, label: labelFor(names), category: categorize(value) }))
const shared = new Map<string, number>()
for (const { label, category } of plain) shared.set(`${category}:${label}`, (shared.get(`${category}:${label}`) ?? 0) + 1)

// Where keys are chosen, two in one category never read the same: the one from a named family says which.
export const KEYCODES: Keycode[] = plain.map((keycode) => {
  const family = (shared.get(`${keycode.category}:${keycode.label}`) ?? 0) > 1 ? familyOf(keycode.names) : undefined
  return family ? { ...keycode, family } : keycode
})

const byValue = new Map(KEYCODES.map((keycode) => [keycode.value, keycode]))

export const splitModifiers = (value: number) => ({ mods: value >>> 24, usage: value & 0x00ffffff })
export const withModifiers = (usage: number, mods: number) => (((mods & 0xff) << 24) | (usage & 0x00ffffff)) >>> 0

export const modifierGlyphs = (mods: number) =>
  MODIFIERS.filter((modifier) => mods & modifier.bit)
    .map((modifier) => modifier.glyph)
    .join('')

const EDITING_GLYPHS = new Map([
  ['Tab', '⇥'],
  ['Bksp', '⌫'],
  ['Enter', '↵'],
])

/** The glyph a key's legend shows large for a bare modifier or editing key, or null. Display only: the label keeps its word. */
export function legendGlyph(label: string): string | null {
  return MODIFIERS.find((modifier) => modifier.short === label)?.glyph ?? EDITING_GLYPHS.get(label) ?? null
}

/** Looks up the whole value first so Shift + 1 reads as "!" rather than "⇧1". */
export function findKeycode(value: number): Keycode | undefined {
  return byValue.get(value >>> 0)
}

const byUsage = new Map<number, Keycode[]>()
for (const keycode of KEYCODES) {
  const { usage } = splitModifiers(keycode.value)
  byUsage.set(usage, [...(byUsage.get(usage) ?? []), keycode])
}
const bitCount = (mods: number) => MODIFIERS.filter((modifier) => mods & modifier.bit).length

/**
 * The named key inside a value that may carry more modifiers than the name implies: GUI + Shift + 1
 * is "!" with GUI added, not "1" with two modifiers.
 */
export function baseKeycode(value: number): Keycode | undefined {
  const { mods, usage } = splitModifiers(value)
  return (byUsage.get(usage) ?? [])
    .filter((keycode) => (splitModifiers(keycode.value).mods & ~mods) === 0)
    .sort((a, b) => bitCount(splitModifiers(b.value).mods) - bitCount(splitModifiers(a.value).mods))[0]
}

export function keycodeLabel(value: number): string {
  const { mods, usage } = splitModifiers(value)
  const base = baseKeycode(value)
  if (!base) return `${modifierGlyphs(mods)}0x${usage.toString(16)}`
  return `${modifierGlyphs(mods & ~splitModifiers(base.value).mods)}${base.label}`
}
