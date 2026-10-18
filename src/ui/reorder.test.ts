import { describe, expect, it } from 'vitest'
import { dropIndex, movedIndex } from './reorder'

describe('dropIndex', () => {
  const midpoints = [10, 30, 50, 70]

  it('counts the other rows above the pointer', () => {
    expect(dropIndex(midpoints, 3, 20)).toBe(1)
    expect(dropIndex(midpoints, 3, 5)).toBe(0)
    expect(dropIndex(midpoints, 0, 60)).toBe(2)
    expect(dropIndex(midpoints, 0, 80)).toBe(3)
  })
})

describe('movedIndex', () => {
  it('moves the dragged row and shifts the ones it passes', () => {
    expect(movedIndex(1, 1, 3)).toBe(3)
    expect(movedIndex(2, 1, 3)).toBe(1)
    expect(movedIndex(3, 1, 3)).toBe(2)
    expect(movedIndex(0, 1, 3)).toBe(0)
    expect(movedIndex(2, 3, 1)).toBe(3)
    expect(movedIndex(3, 3, 1)).toBe(1)
  })
})
