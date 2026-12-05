import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { encodeFrame, FrameDecoder } from './framing'

const bytes = (...values: number[]) => Uint8Array.from(values)

describe('encodeFrame', () => {
  it('wraps the payload and escapes the three reserved bytes', () => {
    expect(encodeFrame(bytes(0x01, 0xab, 0xac, 0xad, 0x02))).toEqual(
      bytes(0xab, 0x01, 0xac, 0xab, 0xac, 0xac, 0xac, 0xad, 0x02, 0xad),
    )
  })
})

/** Bytes a link may carry between frames: anything but a start marker, which would open one. */
const noise = fc.uint8Array({ maxLength: 4 }).map((junk) => junk.filter((byte) => byte !== 0xab))

describe('FrameDecoder', () => {
  it.prop([fc.array(fc.tuple(noise, fc.uint8Array({ maxLength: 40 }))), fc.array(fc.nat(), { maxLength: 20 })])(
    'returns every frame once, whatever lies between frames and however the bytes are cut into chunks',
    (frames, cuts) => {
      const stream = Uint8Array.from(frames.flatMap(([junk, payload]) => [...junk, ...encodeFrame(payload)]))
      const at = [...new Set(cuts.map((cut) => cut % (stream.length + 1)))].toSorted((a, b) => a - b)
      const decoder = new FrameDecoder()
      const got = [0, ...at].flatMap((start, index) => decoder.push(stream.slice(start, at[index] ?? stream.length)))
      expect(got).toEqual(frames.map(([, payload]) => payload))
    },
  )

  it('skips bytes outside a frame and restarts on a start marker inside one', () => {
    expect(new FrameDecoder().push(bytes(0x99, 0xab, 0x01, 0xab, 0x02, 0xad))).toEqual([bytes(0x02)])
  })
})
