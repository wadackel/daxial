import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import * as system from '../gen/dax/system/system_pb.js'
import { DAX_SYSTEM_IDENTIFIER } from './dax-system'
import type { FakeSubsystem } from './fake'

/**
 * Answers a reboot as the firmware does. The fake keyboard itself does the restart, because a real
 * one also closes the port: a test reconnects through `createFakeDevice` and calls `restart()` there.
 */
export function createFakeDaxSystem(): FakeSubsystem {
  return {
    identifier: DAX_SYSTEM_IDENTIFIER,
    handle: (payload) => {
      const request = fromBinary(system.RequestSchema, payload)
      const responseType: system.Response['responseType'] =
        request.requestType.case === 'reboot'
          ? { case: 'reboot', value: create(system.RebootResponseSchema) }
          : { case: 'error', value: create(system.ErrorResponseSchema, { message: 'Unknown request' }) }
      return toBinary(system.ResponseSchema, create(system.ResponseSchema, { responseType }))
    },
  }
}
