import { describe, expect, it } from 'vitest'
import { sentAs } from './trackball-preview'

const none = { rotationDegrees: 0, xInvert: false, yInvert: false, xySwapEnabled: false, xyToScrollEnabled: false }

describe('sentAs', () => {
  it('sends the sensor move as it is when nothing is set', () => {
    expect(sentAs(none)).toEqual({ x: 1, y: -1 })
  })

  it('swaps, reverses and rotates as the firmware does', () => {
    expect(sentAs({ ...none, xySwapEnabled: true })).toEqual({ x: -1, y: 1 })
    expect(sentAs({ ...none, xInvert: true })).toEqual({ x: -1, y: -1 })
    expect(sentAs({ ...none, rotationDegrees: 90 })).toEqual({ x: 1, y: 1 })
  })

  it('ignores the swap while movement turns into scrolling', () => {
    expect(sentAs({ ...none, xySwapEnabled: true, xyToScrollEnabled: true })).toEqual({ x: 1, y: -1 })
  })

  it('reverses on the sensor axes before swapping', () => {
    expect(sentAs({ ...none, xInvert: true, xySwapEnabled: true })).toEqual({ x: -1, y: -1 })
  })
})
