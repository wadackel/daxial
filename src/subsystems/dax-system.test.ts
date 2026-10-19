import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'
import * as system from '../gen/dax/system/system_pb.js'
import type { SubsystemChannel } from './channel'
import { DaxSystemApi, RebootMode } from './dax-system'

/** A channel that answers every request with `answer` and keeps what it was sent. */
function channelAnswering(answer: system.Response['responseType']) {
  const sent: system.Request[] = []
  const channel: SubsystemChannel = {
    call: async (payload) => {
      sent.push(fromBinary(system.RequestSchema, payload))
      return toBinary(system.ResponseSchema, create(system.ResponseSchema, { responseType: answer }))
    },
    onNotification: () => () => undefined,
  }
  return { channel, sent }
}

describe('DaxSystemApi', () => {
  it('asks for the reboot mode it is given', async () => {
    const { channel, sent } = channelAnswering({ case: 'reboot', value: create(system.RebootResponseSchema) })
    const api = new DaxSystemApi(channel)
    await api.reboot(RebootMode.BOOTLOADER)
    await api.reboot(RebootMode.RESTART)
    expect(sent.map((request) => request.requestType)).toEqual([
      { case: 'reboot', value: expect.objectContaining({ mode: RebootMode.BOOTLOADER }) },
      { case: 'reboot', value: expect.objectContaining({ mode: RebootMode.RESTART }) },
    ])
  })

  it('throws the sentence the keyboard refuses with', async () => {
    const { channel } = channelAnswering({ case: 'error', value: create(system.ErrorResponseSchema, { message: 'Unknown reboot mode' }) })
    await expect(new DaxSystemApi(channel).reboot(RebootMode.RESTART)).rejects.toThrow('System request failed: Unknown reboot mode')
  })
})
