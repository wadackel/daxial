import { create } from '@bufbuild/protobuf'
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { type KeyPhysicalAttrs, KeyPhysicalAttrsSchema } from '../gen/keymap_pb.js'
import { layoutSheet, type SheetKey, type SheetLabel } from './sheet'

const model = fromSnapshot(snapshot as DeviceSnapshot)
const keys = model.layouts.layouts[model.layouts.activeLayoutIndex]!.keys
const context = {
  behaviors: new Map(model.behaviors.map((behavior) => [behavior.id, behavior])),
  layers: model.keymap.layers.map((layer, index) => ({ id: layer.id, label: layer.name || `Layer ${index}` })),
}
const input = { title: 'dax6', keys, layers: model.keymap.layers, encoders: model.encoders, context }

const labels = (sheet: ReturnType<typeof layoutSheet>, kind: SheetLabel['kind']) =>
  sheet.items.filter((item): item is SheetLabel => item.kind === kind).map((item) => item.text)
const keysOf = (sheet: ReturnType<typeof layoutSheet>) => sheet.items.filter((item): item is SheetKey => item.kind === 'key')

describe('the keymap as one sheet', () => {
  it('shows every layer that changes something, under its own name, and leaves the marker layers out', () => {
    const sheet = layoutSheet(input)
    expect(labels(sheet, 'title')).toEqual(['dax6'])
    expect(labels(sheet, 'layer')).toEqual(['Layer 0', 'Layer 1', 'Layer 2', 'Layer 3', 'Layer 4', 'Layer 5', 'Layer 6', 'Layer 7'])
    expect(keysOf(sheet)).toHaveLength(8 * keys.length)
  })

  it('keeps a layer that changes only an encoder turn', () => {
    const encoders = model.encoders!.map((encoder) => ({
      ...encoder,
      layers: encoder.layers.map((each) => (each.layer === model.keymap.layers[9]!.id ? { ...each, cwBinding: { ...each.cwBinding!, tapMs: 99 } } : each)),
    }))
    expect(labels(layoutSheet({ ...input, encoders }), 'layer')).toContain('Layer 9')
  })

  it('writes the legends the screen shows, with the hold half in the band', () => {
    const sheetKeys = keysOf(layoutSheet(input))
    expect(sheetKeys[0]).toMatchObject({ legend: { main: '⇥', sub: 'Tab' }, tone: 'key', size: 15 })
    expect(sheetKeys[1]).toMatchObject({ legend: { main: 'Q' }, size: 15 })
    expect(sheetKeys[40]).toMatchObject({ legend: { main: 'Space', band: { text: '⇧ Shift', layer: false } }, size: 11 })
    expect(sheetKeys[42]).toMatchObject({ legend: { main: '↵', band: { layer: true } } })
  })

  it('adds what each encoder turn does on the layer', () => {
    const [first, , third] = labels(layoutSheet(input), 'encoders')
    expect(first).toBe('Left encoder: cw Scroll ↑120, ccw Scroll ↓120  ·  Right encoder: cw Scroll ↓120, ccw Scroll ↑120')
    expect(third).toContain('Left encoder: cw Scroll →120')
  })

  it('has no encoder lines for a keyboard without runtime encoder bindings', () => {
    expect(labels(layoutSheet({ ...input, encoders: null }), 'encoders')).toEqual([])
  })

  it('keeps every key inside the sheet, also one that is turned', () => {
    const turned = { ...keys[0]!, x: 0, y: 0, r: 4500, rx: 0, ry: 0 } as KeyPhysicalAttrs
    const sheet = layoutSheet({ ...input, keys: [turned, ...keys.slice(1)] })
    const [key] = keysOf(sheet)
    expect(key!.rotation).toMatchObject({ deg: 45 })
    // A key turned 45° about its own corner reaches left of where it started.
    expect(key!.x).toBeGreaterThan(32)
    for (const each of keysOf(sheet)) {
      expect(each.x).toBeGreaterThanOrEqual(32)
      expect(each.x + each.w).toBeLessThanOrEqual(sheet.width - 32 + 0.001)
      expect(each.y + each.h).toBeLessThanOrEqual(sheet.height)
    }
  })

  it.prop([
    fc.array(
      fc.record({
        x: fc.integer({ min: -300, max: 1500 }),
        y: fc.integer({ min: -300, max: 600 }),
        width: fc.integer({ min: 50, max: 300 }),
        height: fc.integer({ min: 50, max: 300 }),
        r: fc.oneof(fc.constant(0), fc.integer({ min: -18000, max: 18000 })),
        rx: fc.integer({ min: -300, max: 1500 }),
        ry: fc.integer({ min: -300, max: 600 }),
      }),
      { minLength: 1, maxLength: 12 },
    ),
  ])('keeps every key of any layout inside the margins of the sheet, turned keys included', (layout) => {
    const sheet = layoutSheet({ ...input, keys: layout.map((key) => create(KeyPhysicalAttrsSchema, key)) })
    for (const key of keysOf(sheet)) {
      const angle = ((key.rotation?.deg ?? 0) * Math.PI) / 180
      const { ox, oy } = key.rotation ?? { ox: 0, oy: 0 }
      const corners = [
        [key.x, key.y],
        [key.x + key.w, key.y],
        [key.x, key.y + key.h],
        [key.x + key.w, key.y + key.h],
      ].map(([x, y]) => [ox + (x - ox) * Math.cos(angle) - (y - oy) * Math.sin(angle), oy + (x - ox) * Math.sin(angle) + (y - oy) * Math.cos(angle)])
      for (const [x, y] of corners) {
        expect(x).toBeGreaterThanOrEqual(32 - 0.001)
        expect(x).toBeLessThanOrEqual(sheet.width - 32 + 0.001)
        expect(y).toBeGreaterThanOrEqual(32 - 0.001)
        expect(y).toBeLessThanOrEqual(sheet.height - 32 + 0.001)
      }
    }
  })
})
