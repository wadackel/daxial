import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { KEYCODES, withModifiers } from '../keys/keycodes'
import { bindingKeywords, describeBinding, layersOf } from './describe'
import { normalizeBinding, paramEditors, switchBinding } from './params'
import { decodeTwoAxis, encodeTwoAxis } from './two-axis'

const model = fromSnapshot(snapshot as DeviceSnapshot)
const behavior = (displayName: string) => {
  const found = model.behaviors.find((candidate) => candidate.displayName === displayName)
  if (!found) throw new Error(`the snapshot has no behavior named ${displayName}`)
  return found
}
const key = (name: string) => KEYCODES.find((keycode) => keycode.names.includes(name))!.value
const layerIds = model.keymap.layers.map((layer) => layer.id)
const context = {
  behaviors: new Map(model.behaviors.map((candidate) => [candidate.id, candidate])),
  layers: model.keymap.layers.map((layer, index) => ({ id: layer.id, label: layer.name || `Layer ${index}` })),
}
const binding = (displayName: string, param1 = 0, param2 = 0) => ({ behaviorId: behavior(displayName).id, param1, param2 })
const kinds = (displayName: string, param1 = 0) => {
  const editors = paramEditors(behavior(displayName), binding(displayName, param1), { layerIds })
  return [editors.param1.kind, editors.param2.kind]
}

describe('paramEditors', () => {
  it('offers no parameters for a behavior that takes none', () => {
    expect(kinds('Transparent')).toEqual(['none', 'none'])
    expect(kinds('Bootloader')).toEqual(['none', 'none'])
  })

  it('offers number fields when the firmware publishes no metadata', () => {
    expect(kinds('mouse_scroll')).toEqual(['raw', 'raw'])
  })

  it('offers one described parameter for a key press and two for a hold-tap', () => {
    expect(kinds('Key Press', key('A'))).toEqual(['described', 'none'])
    expect(kinds('Layer-Tap', layerIds[1])).toEqual(['described', 'described'])
  })

  it('offers the second Bluetooth parameter only for commands that take a profile', () => {
    const next = behavior('Bluetooth').metadata[0].param1.find((d) => d.name === 'Next Profile')!
    const select = behavior('Bluetooth').metadata[1].param1.find((d) => d.name === 'Select Profile')!
    expect(kinds('Bluetooth', next.valueType.value as number)).toEqual(['described', 'none'])
    expect(kinds('Bluetooth', select.valueType.value as number)).toEqual(['described', 'described'])
  })
})

describe('normalizeBinding', () => {
  const normalize = (displayName: string, param1: number, param2: number) =>
    normalizeBinding(behavior(displayName), { behaviorId: 0, param1, param2 }, { layerIds })

  it('keeps parameters the new behavior accepts', () => {
    expect(normalize('Key Press', key('Q'), 0)).toEqual(binding('Key Press', key('Q')))
  })

  it('replaces a parameter the new behavior rejects and clears one it does not take', () => {
    expect(normalize('Momentary Layer', key('Q'), 7)).toEqual(binding('Momentary Layer', layerIds[0]))
    expect(normalize('Transparent', key('Q'), 7)).toEqual(binding('Transparent'))
  })

  it('fills both halves of a hold-tap', () => {
    expect(normalize('Layer-Tap', 9999, 0)).toEqual(binding('Layer-Tap', layerIds[0], key('A')))
  })

  it('leaves metadata-less parameters untouched', () => {
    expect(normalize('mouse_scroll', 120, 5)).toEqual(binding('mouse_scroll', 120, 5))
  })
})

describe('switchBinding', () => {
  const action = (displayName: string, name: string) => {
    const found = behavior(displayName).metadata.flatMap((set) => set.param1).find((descriptor) => descriptor.name === name)
    if (!found) throw new Error(`${displayName} has no choice named ${name}`)
    return found.valueType.value as number
  }
  const mouse = (name: string) => action('Mouse Key Press', name)
  const to = (from: ReturnType<typeof binding>, displayName: string) =>
    switchBinding(model.behaviors.find((candidate) => candidate.id === from.behaviorId), from, behavior(displayName), { layerIds })
  const nextProfile = binding('Bluetooth', action('Bluetooth', 'Next Profile'))

  it('never lands Bluetooth on a choice that forgets pairings', () => {
    expect(to(binding('To Layer', layerIds[4]), 'Bluetooth')).toEqual(nextProfile)
    expect(to(binding('Mouse Key Press', mouse('MB3')), 'Bluetooth')).toEqual(nextProfile)
    expect(to(binding('To Layer', layerIds[0]), 'Bluetooth')).toEqual(nextProfile)
    expect(to(binding('None'), 'Bluetooth')).toEqual(nextProfile)
    expect(to(binding('Key Press', key('Q')), 'Bluetooth')).toEqual(nextProfile)
  })

  it('starts a named choice from its first, whatever the old number was', () => {
    for (const layer of [1, 2, 3]) {
      expect(to(binding('To Layer', layerIds[layer]), 'Output Selection')).toEqual(binding('Output Selection', action('Output Selection', 'Toggle Outputs')))
    }
    expect(to(binding('Mouse Key Press', mouse('MB1')), 'To Layer')).toEqual(binding('To Layer', layerIds[0]))
  })

  it('keeps a layer as a layer and a key as a key', () => {
    expect(to(binding('To Layer', layerIds[4]), 'Momentary Layer')).toEqual(binding('Momentary Layer', layerIds[4]))
    expect(to(binding('Layer-Tap', layerIds[3], key('X')), 'Toggle Layer')).toEqual(binding('Toggle Layer', layerIds[3]))
    expect(to(binding('Key Press', key('Q')), 'Sticky Key')).toEqual(binding('Sticky Key', key('Q')))
  })

  it('keeps a key as the tapped half of a hold-tap, and the tapped key when leaving one', () => {
    const commandT = withModifiers(key('T'), 0x08)
    expect(to(binding('Key Press', commandT), 'Mod-Tap')).toEqual(binding('Mod-Tap', key('A'), commandT))
    expect(to(binding('Key Press', commandT), 'Layer-Tap')).toEqual(binding('Layer-Tap', layerIds[0], commandT))
    expect(to(binding('Mod-Tap', key('LEFT_CONTROL'), key('ESCAPE')), 'Key Press')).toEqual(binding('Key Press', key('ESCAPE')))
    expect(to(binding('Momentary Layer', layerIds[2]), 'Layer-Tap')).toEqual(binding('Layer-Tap', layerIds[2], key('A')))
  })

  it('keeps a macro as a macro', () => {
    expect(to(binding('Runtime Macro', 5), 'Layer-Macro')).toEqual(binding('Layer-Macro', layerIds[0], 5))
  })

  it('starts an undescribed behavior from zero, and reads nothing from one', () => {
    expect(to(binding('Key Press', key('Q')), 'mouse_move')).toEqual(binding('mouse_move'))
    expect(to(binding('mouse_move', 4, 9), 'Momentary Layer')).toEqual(binding('Momentary Layer', layerIds[0]))
  })
})

describe('two-axis parameters', () => {
  it('decodes the values the dax6 encoders use', () => {
    expect(decodeTwoAxis(120)).toEqual({ x: 0, y: 120 })
    expect(decodeTwoAxis(65416)).toEqual({ x: 0, y: -120 })
    expect(decodeTwoAxis(7864320)).toEqual({ x: 120, y: 0 })
    expect(decodeTwoAxis(4287102976)).toEqual({ x: -120, y: 0 })
  })

  it.prop([fc.nat(0xffffffff)])('encodes back to the same unsigned parameter', (param) => {
    expect(encodeTwoAxis(decodeTwoAxis(param))).toBe(param)
  })

  it.prop([fc.integer({ min: -0x8000, max: 0x7fff }), fc.integer({ min: -0x8000, max: 0x7fff })])('decodes back every pair of signed 16-bit amounts', (x, y) => {
    expect(decodeTwoAxis(encodeTwoAxis({ x, y }))).toEqual({ x, y })
  })
})

describe('bindingKeywords', () => {
  it('gives the full names of the keys a binding sends, its modifiers and its behavior, in words', () => {
    expect(bindingKeywords(binding('Key Press', key('PSCRN')), context)).toContain('printscreen')
    expect(bindingKeywords(binding('Key Press', withModifiers(key('PG_UP'), 0x02)), context)).toMatch(/page up.*left shift/)
    const holdTap = bindingKeywords(binding('Mod-Tap', key('LSHFT'), key('SPACE')), context)
    expect(holdTap).toContain('mod-tap')
    expect(holdTap).toContain('left shift')
    expect(holdTap).toContain('space')
    expect(bindingKeywords({ behaviorId: 9999, param1: 0, param2: 0 }, context)).toBe('')
  })
})

describe('describeBinding', () => {
  const describeIt = (displayName: string, param1 = 0, param2 = 0) =>
    describeBinding(binding(displayName, param1, param2), context)

  it('shows a key press as its legend alone', () => {
    expect(describeIt('Key Press', key('A'))).toEqual({ primary: 'A', tone: 'key' })
    expect(describeIt('Key Press', withModifiers(key('C'), 0x08))).toEqual({ primary: '⌘C', tone: 'key' })
  })

  it('shows a hold-tap as tap over hold', () => {
    expect(describeIt('Mod-Tap', key('LSHFT'), key('Z'))).toEqual({ primary: 'Z', secondary: 'Shift', tone: 'key', holdTap: true })
    expect(describeIt('Layer-Tap', layerIds[2], key('SPACE'))).toEqual({
      primary: 'Space',
      secondary: 'Layer 2',
      tone: 'layer',
      holdTap: true,
    })
  })

  it('does not take a two-parameter command for a hold-tap', () => {
    const select = behavior('Bluetooth').metadata[1].param1.find((d) => d.name === 'Select Profile')!
    const description = describeIt('Bluetooth', select.valueType.value as number, 1)
    expect(description).toEqual({ primary: '1', secondary: 'Select Profile', tone: 'key' })
    expect(description).not.toHaveProperty('holdTap')
  })

  it('shows a layer action with a short behavior name', () => {
    expect(describeIt('Momentary Layer', layerIds[3])).toEqual({ primary: 'Layer 3', secondary: 'Hold', tone: 'layer' })
  })

  it('names the layers a binding uses, each once, and none for a binding that uses no layer', () => {
    expect(layersOf(binding('Layer-Tap', layerIds[3], key('ENTER')), context)).toEqual([layerIds[3]])
    expect(layersOf(binding('Momentary Layer', layerIds[7]), context)).toEqual([layerIds[7]])
    expect(layersOf(binding('Key Press', key('A')), context)).toEqual([])
    expect(layersOf(binding('Mod-Tap', key('LSHFT'), key('Z')), context)).toEqual([])
    expect(layersOf(binding('Transparent'), context)).toEqual([])
  })

  it('names a constant parameter and marks transparent and empty keys', () => {
    expect(describeIt('Bluetooth', 1)).toMatchObject({ primary: 'Next Profile', secondary: 'BT' })
    expect(describeIt('Transparent')).toEqual({ primary: '▽', tone: 'transparent' })
    expect(describeIt('None')).toEqual({ primary: '', tone: 'none' })
  })

  it('shows pointer movement as a direction and amount, with Y up for scroll and down for move', () => {
    expect(describeIt('mouse_scroll', 65416)).toEqual({ primary: '↓120', secondary: 'Scroll', tone: 'action' })
    expect(describeIt('mouse_scroll', 120)).toMatchObject({ primary: '↑120' })
    expect(describeIt('mouse_move', 600)).toEqual({ primary: '↓600', secondary: 'Move', tone: 'action' })
    expect(describeIt('mouse_move', 0x10000 - 600)).toMatchObject({ primary: '↑600' })
  })

  it('falls back to the behavior name, and to its id when the behavior is unknown', () => {
    expect(describeIt('rsr_scroll')).toEqual({ primary: 'Rsr scroll', tone: 'action' })
    expect(describeBinding({ behaviorId: 9999, param1: 0, param2: 0 }, context)).toEqual({ primary: '#9999', tone: 'unknown' })
  })

  it('describes every binding in the snapshot without falling back to a raw id', () => {
    for (const layer of model.keymap.layers) {
      for (const each of layer.bindings) expect(describeBinding(each, context).tone).not.toBe('unknown')
    }
  })
})
