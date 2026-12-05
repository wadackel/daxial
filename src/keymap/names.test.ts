import { describe, expect, it } from 'vitest'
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

  it('keeps the layer ids in keymap order', () => {
    expect(layerLabelsOf([{ id: 7, name: 'Dup' }, { id: 3, name: 'Dup' }]).map((layer) => layer.id)).toEqual([7, 3])
  })
})
