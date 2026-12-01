import type { ConnectedKeyboard } from '../app/keyboard-store'
import { type DescribeContext, describeBinding } from '../keymap/describe'

export interface LayerLabel {
  id: number
  label: string
}

/** Layers in the keyboard's display order. An unnamed layer is shown by its position. */
export const layerLabels = (keyboard: ConnectedKeyboard): LayerLabel[] =>
  keyboard.keymap.layers.map((layer, index) => ({ id: layer.id, label: layer.name || `Layer ${index}` }))

/** A request from outside a screen to show one of its items. A new `nonce` tells a new request from a re-render. */
export interface Jump {
  id: number
  nonce: number
}

export const describeContext = (keyboard: ConnectedKeyboard): DescribeContext => ({
  behaviors: new Map(keyboard.behaviors.map((behavior) => [behavior.id, behavior])),
  layers: layerLabels(keyboard),
  macros: keyboard.macros ? new Map(keyboard.macros.map((macro) => [macro.slot, macro.name])) : undefined,
  modes: keyboard.modes ? new Map(keyboard.modes.map((mode) => [mode.slot, mode.name])) : undefined,
})

/** Keys by their legends on the first layer, which is how a combo's keys are named wherever it is listed. */
export const keyLegends = (keyboard: ConnectedKeyboard, context: DescribeContext) => {
  const layer = keyboard.keymap.layers[0]
  const legendOf = (position: number) => {
    const binding = layer?.bindings[position]
    return (binding && describeBinding(binding, context).primary) || 'Blank key'
  }
  return { legendOf, keysText: (positions: readonly number[]) => positions.map(legendOf).join(' + ') }
}
