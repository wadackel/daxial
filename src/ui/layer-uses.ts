import type { ConnectedKeyboard } from '../app/keyboard-store'
import { pointerModeList } from '../app/features'
import { settle } from '../app/settle'
import type { DeviceSession } from '../device/session'
import { describeBinding, type DescribeContext, layersOf } from '../keymap/describe'
import { nodeLabel, sensorLabel } from '../keymap/names'
import type { BindingValue } from '../keymap/params'
import type { EncoderTurn } from '../subsystems/dax-encoder'
import type { GestureDirection } from '../subsystems/dax-gesture'
import type { PointerModes } from '../subsystems/dax-pointer'
import { comboConfigOf, isEmptyCombo } from '../subsystems/runtime-combo'
import { loadOtherBindings, type OtherBindings } from './slot-users'
import { cleanName } from './text'

/**
 * What uses a layer: what switches to it, and the settings limited to it. A layer is deleted only
 * once nothing does, because the next layer added takes its id, and whatever still named the id
 * would name that one. A mask with its bit dropped cannot do instead: no bit left means every layer.
 */

/** Where a use is edited, for a link to go there. */
export type UsePlace =
  | { screen: 'Keymap'; layerId: number; position: number }
  | { screen: 'Combos'; slot: number }
  | { screen: 'Gestures'; set: number }
  | { screen: 'Macros'; slot: number }
  | { screen: 'Trackball'; mode: number }
  | { screen: 'Trackball'; mouseLayer: true }
  | { screen: 'Encoders'; turn: EncoderTurn }

export interface LayerUse {
  /** A few words: "LT on Base", "the combo Nav". */
  text: string
  place: UsePlace
}

export interface LayerUses {
  uses: LayerUse[]
  /** Features the keyboard has but would not list, or has not answered yet: what there uses it is not known. */
  unknown: string[]
}

/** What else than keys and encoders can use a layer, read once for the screen that deletes layers. */
export interface LayerUsers extends OtherBindings {
  modes: PointerModes | null
}

export async function loadLayerUsers(session: DeviceSession): Promise<LayerUsers> {
  const others = await loadOtherBindings(session, { macros: true })
  if (!session.subsystem(pointerModeList.subsystem)) return { ...others, modes: null }
  const listed = await settle(pointerModeList(session))
  const modes = listed.ok && 'modes' in listed.value ? listed.value : null
  return { ...others, modes, unread: modes ? others.unread : [...others.unread, 'pointer modes'] }
}

const ARROWS: Record<GestureDirection, string> = { up: '↑', down: '↓', left: '←', right: '→' }
const hasBit = (mask: number, id: number) => id < 32 && Math.floor(mask / 2 ** id) % 2 === 1

/**
 * Every use of `layerId`, the keys first. `users` undefined while it is being read; keys and
 * encoder turns on the layer itself go with it and do not count.
 */
export function layerUses(params: { keyboard: ConnectedKeyboard; context: DescribeContext; users: LayerUsers | undefined; layerId: number }): LayerUses {
  const { keyboard, context, users, layerId } = params
  const labelOf = (id: number) => context.layers.find((layer) => layer.id === id)?.label ?? `Layer ${id}`
  const switches = (binding: BindingValue | undefined) => !!binding && layersOf(binding, context).includes(layerId)
  const legendOf = (binding: BindingValue) => {
    const { primary, secondary } = describeBinding(binding, context)
    const target = labelOf(layerId)
    return [primary, secondary].filter((part) => part && part !== target).join(' ') || 'Key'
  }
  const uses: LayerUse[] = []
  for (const layer of keyboard.keymap.layers) {
    if (layer.id === layerId) continue
    layer.bindings.forEach((binding, position) => {
      if (switches(binding)) uses.push({ text: `${legendOf(binding)} on ${labelOf(layer.id)}`, place: { screen: 'Keymap', layerId: layer.id, position } })
    })
  }
  for (const encoder of keyboard.encoders ?? []) {
    for (const turn of encoder.layers) {
      // A turn on a layer the keymap does not list plays nowhere.
      if (turn.layer === layerId || !keyboard.keymap.layers.some((layer) => layer.id === turn.layer)) continue
      for (const [direction, words] of [['cw', 'clockwise'], ['ccw', 'counterclockwise']] as const) {
        if (!switches(direction === 'cw' ? turn.cwBinding : turn.ccwBinding)) continue
        uses.push({
          text: `${sensorLabel(encoder.sensor.name)} turned ${words} on ${labelOf(turn.layer)}`,
          place: { screen: 'Encoders', turn: { sensorIndex: encoder.sensor.index, layer: turn.layer, direction } },
        })
      }
    }
  }
  if (!users) return { uses, unknown: ['combos, gestures, macros and pointer modes'] }
  users.combos?.slots.forEach((combo, slot) => {
    if (!combo || isEmptyCombo(combo)) return
    const config = comboConfigOf(combo)
    const name = `the combo ${cleanName(combo.name) || `in slot ${slot}`}`
    if (switches(config.binding)) uses.push({ text: `${name}, which switches to it`, place: { screen: 'Combos', slot } })
    else if (hasBit(config.layerMask, layerId)) uses.push({ text: `${name}, which works only on chosen layers`, place: { screen: 'Combos', slot } })
  })
  for (const profile of users.gestures?.profiles ?? []) {
    if (hasBit(profile.layers, layerId) || hasBit(profile.requireLayers, layerId)) {
      uses.push({ text: `the gesture set ${nodeLabel(profile.name)}`, place: { screen: 'Gestures', set: profile.index } })
    }
  }
  for (const gesture of users.gestures?.slots ?? []) {
    if (!gesture || !switches(gesture.binding)) continue
    const set = users.gestures?.profiles.find((profile) => profile.index === gesture.profile)
    uses.push({ text: `the gesture ${gesture.pattern.map((direction) => ARROWS[direction]).join(' ')}${set ? ` in ${nodeLabel(set.name)}` : ''}`, place: { screen: 'Gestures', set: gesture.profile } })
  }
  for (const [slot, { name, steps }] of users.macros ?? []) {
    if (steps.some(({ step }) => (step.case === 'down' || step.case === 'up' || step.case === 'tap') && switches(step.value))) {
      uses.push({ text: `the macro ${name}`, place: { screen: 'Macros', slot } })
    }
  }
  for (const mode of users.modes?.modes ?? []) {
    if (!mode.calledOnly && hasBit(mode.activeLayers, layerId)) uses.push({ text: `the pointer mode ${mode.name}, which is on there`, place: { screen: 'Trackball', mode: mode.slot } })
  }
  const mouseLayer = users.modes?.mouseLayer
  if (mouseLayer?.enabled && mouseLayer.layer === layerId) uses.push({ text: 'the mouse layer', place: { screen: 'Trackball', mouseLayer: true } })
  return { uses, unknown: users.unread }
}
