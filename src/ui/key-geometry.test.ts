import { create } from '@bufbuild/protobuf'
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { type KeyPhysicalAttrs, KeyPhysicalAttrsSchema } from '../gen/keymap_pb.js'
import { placeBlock } from './key-geometry'

/** A board of rows that do not overlap, listed row by row as layouts are, keys of any width with gaps between. */
const board = fc
  .array(fc.array(fc.record({ width: fc.constantFrom(100, 125, 150, 200), gap: fc.nat(60) }), { minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 5 })
  .chain((rows) => fc.tuple(...rows.map(() => fc.nat(40))).map((indents) => ({ rows, indents })))
  .map(({ rows, indents }): KeyPhysicalAttrs[] =>
    rows.flatMap((row, index) => {
      let x = indents[index]
      return row.map(({ width, gap }) => {
        const key = create(KeyPhysicalAttrsSchema, { x: x + gap, y: index * 110, width, height: 100 })
        x += gap + width
        return key
      })
    }),
  )

const withBlock = board.chain((keys) =>
  fc.record({
    keys: fc.constant(keys),
    block: fc.shuffledSubarray([...keys.keys()], { minLength: 1 }),
    anchor: fc.nat(keys.length - 1),
  }),
)

describe('placeBlock', () => {
  it.prop([withBlock])('puts no two keys of a block on one key, and only on keys the board has', ({ keys, block, anchor }) => {
    const placed = placeBlock(keys, block, anchor)
    const targets = [...placed.values()]
    expect(new Set(targets).size).toBe(targets.length)
    for (const [from, to] of placed) {
      expect(block).toContain(from)
      expect(to).toBeGreaterThanOrEqual(0)
      expect(to).toBeLessThan(keys.length)
    }
  })

  it.prop([withBlock])('puts a block back on itself when its first key is the anchor', ({ keys, block }) => {
    expect(placeBlock(keys, block, block[0])).toEqual(new Map(block.map((position) => [position, position])))
  })
})
