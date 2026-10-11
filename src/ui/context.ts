import type { ConnectedKeyboard } from '../app/keyboard-store'
import type { DescribeContext } from '../keymap/describe'

export interface LayerLabel {
  id: number
  label: string
}

/** Layers in the keyboard's display order. An unnamed layer is shown by its position. */
export const layerLabels = (keyboard: ConnectedKeyboard): LayerLabel[] =>
  keyboard.keymap.layers.map((layer, index) => ({ id: layer.id, label: layer.name || `Layer ${index}` }))

export const describeContext = (keyboard: ConnectedKeyboard): DescribeContext => ({
  behaviors: new Map(keyboard.behaviors.map((behavior) => [behavior.id, behavior])),
  layers: layerLabels(keyboard),
  macros: new Map(keyboard.macros.map((macro) => [macro.slot, macro.name])),
})
