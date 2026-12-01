const byteLength = (text: string) => new TextEncoder().encode(text).length

// Zero-width and control characters (NUL, U+0001, a pasted tab) show nothing wherever they stand,
// so they are removed rather than refused: the user could not see what to take out. Joiners
// (U+200C, U+200D) are kept inside a name, where they join emoji into one and shape scripts, and
// removed only at its ends, where they join nothing.
const UNDRAWN = /[\p{Cc}\u200B\u2060\uFEFF]/gu
const LOOSE_ENDS = /^[\s‌‍]+|[\s‌‍]+$/g
const NOTHING_VISIBLE = /^[\s\p{Default_Ignorable_Code_Point}]*$/u

/**
 * A name as it is written to the keyboard: in NFC, so that two names that look the same are the same,
 * without zero-width or control characters and the spaces around them, and empty when nothing visible is left.
 * Every name field checks and writes this, never what was typed.
 */
export const cleanName = (text: string) => {
  // Removed before NFC, or a zero-width character between a letter and its accent keeps them apart.
  const name = text.replace(UNDRAWN, '').normalize('NFC').replace(LOOSE_ENDS, '')
  return NOTHING_VISIBLE.test(name) ? '' : name
}

/** A `TextField` check for a name the firmware stores in a fixed number of bytes. */
export const tooLongFor = (maxBytes: number) => (text: string) => {
  const name = cleanName(text)
  if (byteLength(name) <= maxBytes) return null
  // Plain letters take one place each; the limit only needs explaining when they are not all plain.
  return byteLength(name) === name.length
    ? `Too long: at most ${maxBytes} characters.`
    : `Too long: accented letters and kana take two or three of the ${maxBytes} places each, and an emoji four or more.`
}

/** The start of a text that fits in a number of bytes, cut between letters. */
export const fitBytes = (text: string, maxBytes: number) => {
  const letters = Array.from(text)
  while (byteLength(letters.join('')) > maxBytes) letters.pop()
  return letters.join('')
}

export { humanize } from '../keymap/names'
