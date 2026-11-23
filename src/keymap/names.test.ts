import { describe, expect, it } from 'vitest'
import { nodeLabel, sensorLabel } from './names'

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
