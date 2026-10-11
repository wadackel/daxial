const byteLength = (text: string) => new TextEncoder().encode(text).length

/** A `TextField` check for a name the firmware stores in a fixed number of bytes. */
export const tooLongFor = (maxBytes: number) => (text: string) =>
  byteLength(text.trim()) > maxBytes ? `Too long: at most ${maxBytes} bytes.` : null

export { humanize } from '../keymap/names'
