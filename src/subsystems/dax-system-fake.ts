import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import * as system from '../gen/dax/system/system_pb.js'
import { DAX_SYSTEM_IDENTIFIER } from './dax-system'
import type { FakeSubsystem } from './fake'

/**
 * Answers a reboot as the firmware does, then restarts the keyboard it belongs to. A restart into the
 * bootloader changes nothing here: the fake has no firmware to replace.
 */
export function createFakeDaxSystem(): FakeSubsystem {
  let restart = () => {}
  return {
    identifier: DAX_SYSTEM_IDENTIFIER,
    bindRestart: (keyboardRestart) => void (restart = keyboardRestart),
    handle: (payload) => {
      const request = fromBinary(system.RequestSchema, payload)
      if (request.requestType.case !== 'reboot') {
        const error = create(system.ErrorResponseSchema, { message: 'Unknown request' })
        return toBinary(system.ResponseSchema, create(system.ResponseSchema, { responseType: { case: 'error', value: error } }))
      }
      // After the answer, as the firmware reboots a moment after it replies.
      if (request.requestType.value.mode === system.RebootMode.RESTART) queueMicrotask(restart)
      const reboot = create(system.RebootResponseSchema)
      return toBinary(system.ResponseSchema, create(system.ResponseSchema, { responseType: { case: 'reboot', value: reboot } }))
    },
  }
}
