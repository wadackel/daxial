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

/**
 * Layers as people see them, in keymap order. An unnamed layer is shown by its position. A label
 * that another layer would show too gets the position after it, "Dup (1)" and "Dup (2)", since
 * names from a rename or from ZMK Studio need not be unique. That is checked again after the
 * positions are added, so a layer named "Dup (1)" is told apart from the second "Dup" as well.
 */
export const layerLabelsOf = (layers: readonly { id: number; name: string }[]) => {
  const plain = layers.map((layer, index) => layer.name || `Layer ${index}`)
  const labels = [...plain]
  for (;;) {
    const count = new Map<string, number>()
    for (const label of labels) count.set(label, (count.get(label) ?? 0) + 1)
    // Two labels that carry their positions differ, so every clash still has a plain label in it.
    const clashing = labels.flatMap((label, index) => ((count.get(label) ?? 0) > 1 && label === plain[index] ? [index] : []))
    if (clashing.length === 0) break
    for (const index of clashing) labels[index] = `${plain[index]} (${index})`
  }
  return layers.map((layer, index) => ({ id: layer.id, label: labels[index] }))
}
