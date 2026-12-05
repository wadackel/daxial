const byteLength = (text: string) => new TextEncoder().encode(text).length

import { cleanName } from '../rpc/clean-name'

export { cleanName }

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
