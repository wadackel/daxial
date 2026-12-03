import * as system from '../gen/dax/system/system_pb.js'
import { leavesNothing, type OneofCall, oneofCaller, type SubsystemChannel } from './channel'

export const DAX_SYSTEM_IDENTIFIER = 'dax_system'

export const { RebootMode } = system
export type RebootMode = system.RebootMode

const PREFIX = 'System request failed: '

/** Requests about the keyboard itself. The app's screens do not use it; the dev tools and the device tests do. */
export class DaxSystemApi {
  private readonly call: OneofCall<system.Request, system.Response>
  constructor(channel: SubsystemChannel) {
    this.call = oneofCaller({ channel, subsystem: DAX_SYSTEM_IDENTIFIER, prefix: PREFIX, request: system.RequestSchema, response: system.ResponseSchema, unsaved: { reboot: leavesNothing } })
  }

  /**
   * The keyboard answers, then reboots about 200 ms later. The answer can still be lost when the port
   * closes first, so a caller that needs to know the reboot happened watches the port go away.
   */
  async reboot(mode: RebootMode): Promise<void> {
    await this.call({ case: 'reboot', value: { mode } }, 'reboot')
  }
}
