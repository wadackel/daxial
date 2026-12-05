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
 * A name read from the keyboard comes in this form, every request that writes one passes it through this,
 * and `NameField` and `NameForm` hand their checks this, never what was typed.
 */
export const cleanName = (text: string) => {
  // Removed before NFC, or a zero-width character between a letter and its accent keeps them apart.
  const name = text.replace(UNDRAWN, '').normalize('NFC').replace(LOOSE_ENDS, '')
  return NOTHING_VISIBLE.test(name) ? '' : name
}
