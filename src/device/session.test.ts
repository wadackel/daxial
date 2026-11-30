import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'
import * as core from '../gen/core_pb.js'
import { ErrorConditions, ResponseSchema as MetaResponseSchema } from '../gen/meta_pb.js'
import * as studio from '../gen/studio_pb.js'
import { encodeFrame, FrameDecoder } from '../rpc/framing'
import type { Transport } from '../rpc/transport'
import { DeviceSession } from './session'

/** A keyboard that names itself and refuses the list of custom subsystems with `condition`. */
function refusingSubsystems(condition: ErrorConditions): Transport {
  let output!: ReadableStreamDefaultController<Uint8Array>
  const decoder = new FrameDecoder()
  const answer = (requestId: number, subsystem: studio.RequestResponse['subsystem']) => {
    const response = create(studio.ResponseSchema, { type: { case: 'requestResponse', value: { requestId, subsystem } } })
    output.enqueue(encodeFrame(toBinary(studio.ResponseSchema, response)))
  }
  return {
    label: 'refusing',
    readable: new ReadableStream({ start: (controller) => void (output = controller) }),
    writable: new WritableStream({
      write(chunk) {
        for (const frame of decoder.push(chunk)) {
          const { requestId, subsystem } = fromBinary(studio.RequestSchema, frame)
          if (subsystem.case === 'core') {
            answer(requestId, { case: 'core', value: create(core.ResponseSchema, { responseType: { case: 'getDeviceInfo', value: { name: 'stock' } } }) })
          } else {
            answer(requestId, { case: 'meta', value: create(MetaResponseSchema, { responseType: { case: 'simpleError', value: condition } }) })
          }
        }
      },
    }),
    close: async () => undefined,
  }
}

describe('DeviceSession.open', () => {
  it('opens a keyboard with no custom subsystems when the firmware has no handler for them, as stock ZMK', async () => {
    const session = await DeviceSession.open(refusingSubsystems(ErrorConditions.RPC_NOT_FOUND))
    expect(session.identity.name).toBe('stock')
    expect(session.subsystemIdentifiers).toEqual([])
    await session.close()
  })

  it('does not take any other refusal of the list for a keyboard without custom subsystems', async () => {
    await expect(DeviceSession.open(refusingSubsystems(ErrorConditions.GENERIC))).rejects.toMatchObject({ name: 'MetaError', condition: ErrorConditions.GENERIC })
  })
})
