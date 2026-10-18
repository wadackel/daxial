import { describe, expect, it } from 'vitest'
import { shapePath } from './gesture-shape'

describe('shapePath', () => {
  it('starts every shape at the origin', () => {
    expect(shapePath([])).toEqual([[0, 0]])
  })

  it('adds one unit per stroke in its direction, y down', () => {
    expect(shapePath(['left'])).toEqual([
      [0, 0],
      [-1, 0],
    ])
    expect(shapePath(['up', 'right'])).toEqual([
      [0, 0],
      [0, -1],
      [1, -1],
    ])
  })

  it('draws a shape that doubles back over itself as it is', () => {
    expect(shapePath(['left', 'right', 'left'])).toEqual([
      [0, 0],
      [-1, 0],
      [0, 0],
      [-1, 0],
    ])
  })
})
