import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'
import * as combo from '../gen/dax/combo/combo_pb.js'
import * as macro from '../gen/dax/macro/macro_pb.js'
import { oneofCaller, type SubsystemChannel, SubsystemError } from './channel'
import { DaxMacroError } from './dax-macro'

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
  it('sends the request as a member of the oneof and returns the value of the answer it names', async () => {
    const { sent, call } = answering(encode({ case: 'status', value: create(combo.StatusResponseSchema, { affectedCount: 2 }) }))
    const answer = await call({ case: 'save', value: {} }, 'status')
    expect(sent).toHaveLength(1)
    expect(sent[0].requestType).toMatchObject({ case: 'save', value: {} })
    expect(answer.affectedCount).toBe(2)
  })

  it('does not take an answer of another kind for an empty one', async () => {
    const { call } = answering(encode({ case: 'status', value: create(combo.StatusResponseSchema) }))
    const refusal = await call({ case: 'listCombos', value: {} }, 'listCombos').catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(SubsystemError)
    expect(refusal).toMatchObject({ message: 'It failed: expected a listCombos answer, got status' })
  })

  it('does not take an answer it cannot read for an empty one', async () => {
    // Field 15, length 0: no member this app knows, so the oneof decodes to nothing.
    const { call } = answering(Uint8Array.of(0x7a, 0x00))
    await expect(call({ case: 'listCombos', value: {} }, 'listCombos')).rejects.toThrow('expected a listCombos answer, got one this app cannot read')
  })

  it("throws the subsystem's own refusal with its sentence kept apart from the wording", async () => {
    const { call } = answering(encode({ case: 'error', value: create(combo.ErrorResponseSchema, { message: 'Unknown request' }) }))
    const refusal = await call({ case: 'save', value: {} }, 'status').catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(SubsystemError)
    expect(refusal).toMatchObject({ subsystem: 'the_subsystem', reason: 'Unknown request', message: 'It failed: Unknown request' })
  })

  it('builds a refusal that carries a code with the builder it is given', async () => {
    const refused = create(macro.ResponseSchema, { responseType: { case: 'error', value: { code: macro.ErrorCode.EXISTS, message: 'taken' } } })
    const call = oneofCaller({
      channel: { call: async () => toBinary(macro.ResponseSchema, refused), onNotification: () => () => undefined },
      subsystem: 'dax_macro',
      prefix: 'Macro request failed: ',
      request: macro.RequestSchema,
      response: macro.ResponseSchema,
      refusal: ({ code, message }) => new DaxMacroError(code, message),
    })
    await expect(call({ case: 'saveMacros', value: {} }, 'status')).rejects.toMatchObject({ name: 'DaxMacroError', code: macro.ErrorCode.EXISTS })
  })

  it('throws on an answer that is not the subsystem’s response at all', async () => {
    const { call } = answering(Uint8Array.of(0xff, 0xff, 0xff))
    await expect(call({ case: 'save', value: {} }, 'status')).rejects.toThrow()
  })
})
