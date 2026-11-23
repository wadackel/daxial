/**
 * A name as the firmware spells it, made readable: `encoder_left` reads "Encoder left". Names the
 * firmware already wrote for people ("Key Press") are left alone.
 */
export const humanize = (name: string) => {
  if (!/^[a-z0-9]+(_[a-z0-9]+)*$/.test(name)) return name
  const words = name.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const SENSOR_NAMES: Record<string, string> = { encoder_left: 'Left encoder', encoder_right: 'Right encoder' }

/** A devicetree node name, such as a gesture set's, as words: `android-tv` reads "Android tv". */
export const nodeLabel = (name: string) => {
  const words = name.replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The firmware reports a sensor by its devicetree node name; the screen shows it as words. */
export const sensorLabel = (name: string) => SENSOR_NAMES[name] ?? nodeLabel(name)
