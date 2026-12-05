import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { layerLabelsOf, nodeLabel, sensorLabel } from './names'

describe('nodeLabel', () => {
  it('reads a devicetree node name as words, whether its words are joined by hyphens or underscores', () => {
    expect(nodeLabel('android')).toBe('Android')
    expect(nodeLabel('android-tv')).toBe('Android tv')
    expect(nodeLabel('web_browse')).toBe('Web browse')
  })
})

describe('sensorLabel', () => {
  it('names the known encoders and reads any other sensor as words', () => {
    expect(sensorLabel('encoder_left')).toBe('Left encoder')
    expect(sensorLabel('scroll-wheel')).toBe('Scroll wheel')
  })
})

describe('layerLabelsOf', () => {
  const labels = (names: string[]) => layerLabelsOf(names.map((name, index) => ({ id: 10 + index, name }))).map((layer) => layer.label)

  it('shows unique names as they are and an unnamed layer by its position', () => {
    expect(labels(['Base', '', 'Nav'])).toEqual(['Base', 'Layer 1', 'Nav'])
  })

  it('adds the position to every layer whose name another layer has', () => {
    expect(labels(['Base', 'Dup', 'Dup', 'Nav', 'Dup'])).toEqual(['Base', 'Dup (1)', 'Dup (2)', 'Nav', 'Dup (4)'])
  })

  it('tells a layer named like an unnamed one apart from it', () => {
    expect(labels(['', 'Layer 0'])).toEqual(['Layer 0 (0)', 'Layer 0 (1)'])
  })

  it('tells a name that looks like a told-apart label apart from that label', () => {
    expect(labels(['Dup', 'Dup', 'Dup (1)'])).toEqual(['Dup (0)', 'Dup (1)', 'Dup (1) (2)'])
  })

  it.prop([fc.array(fc.oneof(fc.constantFrom('', 'Dup', 'Dup (1)', 'Dup (1) (2)', 'Layer 0', 'Layer 1', 'Layer 0 (1)', 'Nav'), fc.string({ maxLength: 4 })), { maxLength: 12 })])(
    'gives every layer a label no other layer has, starting with its name, its ids in keymap order',
    (names) => {
      const layers = names.map((name, index) => ({ id: 100 - index, name }))
      const labelled = layerLabelsOf(layers)
      expect(labelled.map((layer) => layer.id)).toEqual(layers.map((layer) => layer.id))
      expect(new Set(labelled.map((layer) => layer.label)).size).toBe(layers.length)
      labelled.forEach(({ label }, index) => expect(label.startsWith(names[index] || `Layer ${index}`)).toBe(true))
    },
  )
})
