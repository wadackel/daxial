import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'
import * as combo from '../gen/dax/combo/combo_pb.js'
import { oneofCaller, type SubsystemChannel, SubsystemError } from './channel'

/** A keyboard that records what it was sent and gives the same answer to everything. */
function answering(payload: Uint8Array) {
  const sent: combo.Request[] = []
  const channel: SubsystemChannel = {
    call: async (request) => {
      sent.push(fromBinary(combo.RequestSchema, request))
      return payload
    },
    onNotification: () => () => undefined,
  }
  const call = oneofCaller({ channel, subsystem: 'the_subsystem', prefix: 'It failed: ', request: combo.RequestSchema, response: combo.ResponseSchema })
  return { sent, call }
}

const encode = (responseType: combo.Response['responseType']) => toBinary(combo.ResponseSchema, create(combo.ResponseSchema, { responseType }))

describe('oneofCaller', () => {
  it('sends the request as a member of the oneof and returns the member that answers it', async () => {
    const { sent, call } = answering(encode({ case: 'status', value: create(combo.StatusResponseSchema) }))
    const answer = await call({ case: 'getCombo', value: { index: 3 } })
    expect(sent).toHaveLength(1)
    expect(sent[0].requestType).toMatchObject({ case: 'getCombo', value: { index: 3 } })
    expect(answer.case).toBe('status')
  })

  it("throws the subsystem's own refusal with its sentence kept apart from the wording", async () => {
    const { call } = answering(encode({ case: 'error', value: create(combo.ErrorResponseSchema, { message: 'Unknown request' }) }))
    const refusal = await call({ case: 'save', value: {} }).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(SubsystemError)
    expect(refusal).toMatchObject({ subsystem: 'the_subsystem', reason: 'Unknown request', message: 'It failed: Unknown request' })
  })

  it('throws on an answer that is not the subsystem’s response at all', async () => {
    const { call } = answering(Uint8Array.of(0xff, 0xff, 0xff))
    await expect(call({ case: 'save', value: {} })).rejects.toThrow()
  })
})
