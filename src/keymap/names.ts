/**
 * A name as the firmware spells it, made readable: `encoder_left` reads "Encoder left". Names the
 * firmware already wrote for people ("Key Press") are left alone.
 */
export const humanize = (name: string) => {
  if (!/^[a-z0-9]+(_[a-z0-9]+)*$/.test(name)) return name
  const words = name.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
