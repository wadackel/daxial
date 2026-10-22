import { describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { describeBinding } from './describe'
import { keyLegend } from './legend'

describe('what a key shows where', () => {
  it('shows a plain key as its legend, with the second line under it', () => {
    expect(keyLegend({ primary: 'Q', tone: 'key' })).toEqual({ main: 'Q', sizeAs: 'Q' })
    expect(keyLegend({ primary: '3', secondary: 'Hold', tone: 'layer' })).toEqual({ main: '3', sizeAs: '3', sub: 'Hold' })
  })

  it('shows a bare modifier or editing key as its glyph, sized as one character, over its word', () => {
    expect(keyLegend({ primary: 'Shift', tone: 'key' })).toEqual({ main: '⇧', sizeAs: 'x', sub: 'Shift' })
    expect(keyLegend({ primary: 'R Shift', tone: 'key' })).toEqual({ main: 'R⇧', sizeAs: 'x', sub: 'R Shift' })
    expect(keyLegend({ primary: 'Tab', tone: 'key' })).toEqual({ main: '⇥', sizeAs: 'x', sub: 'Tab' })
  })

  it('keeps the word of a modifier that comes with a behavior name', () => {
    expect(keyLegend({ primary: 'Shift', secondary: 'Sticky', tone: 'action' })).toEqual({ main: 'Shift', sizeAs: 'Shift', sub: 'Sticky' })
  })

  it('puts the hold of a hold-tap in the band: a modifier by its glyph and word', () => {
    expect(keyLegend({ primary: 'Space', secondary: 'Shift', tone: 'key', holdTap: true })).toEqual({
      main: 'Space',
      sizeAs: 'Space',
      band: { text: '⇧ Shift', layer: false },
    })
  })

  it('puts a layer hold in the band by its number when it has no name of its own', () => {
    expect(keyLegend({ primary: 'Enter', secondary: 'Layer 3', tone: 'layer', holdTap: true })).toEqual({
      main: '↵',
      sizeAs: 'x',
      band: { text: '3', layer: true },
    })
    expect(keyLegend({ primary: 'A', secondary: 'Nav', tone: 'layer', holdTap: true })).toEqual({ main: 'A', sizeAs: 'A', band: { text: 'Nav', layer: true } })
  })

  it('reads the hold-taps of the dax6 keymap the same way', () => {
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    const context = {
      behaviors: new Map(model.behaviors.map((behavior) => [behavior.id, behavior])),
      layers: model.keymap.layers.map((layer, index) => ({ id: layer.id, label: layer.name || `Layer ${index}` })),
    }
    const legendAt = (position: number) => keyLegend(describeBinding(model.keymap.layers[0]!.bindings[position]!, context))
    expect(legendAt(40)).toMatchObject({ main: 'Space', band: { text: '⇧ Shift', layer: false } })
    expect(legendAt(42)).toMatchObject({ main: '↵', band: { layer: true } })
  })
})
