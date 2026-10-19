import { rebootAndReconnect } from '../../dev/reboot'
import { findStudioPort, openSerialTransport } from '../../dev/serial-transport'
import { describeKeyboard, FEATURE_SUBSYSTEMS } from '../keyboard-scenarios'

const required = (process.env.DAXIAL_REQUIRE_SUBSYSTEMS ?? '')
  .split(',')
  .map((identifier) => identifier.trim())
  .filter(Boolean)
// A misspelt identifier would match nothing and turn "fail" back into "skip".
const unknown = required.filter((identifier) => !(FEATURE_SUBSYSTEMS as readonly string[]).includes(identifier))
if (unknown.length > 0) throw new Error(`DAXIAL_REQUIRE_SUBSYSTEMS names no subsystem the contract covers: ${unknown.join(', ')}`)

describeKeyboard('keyboard on the USB serial port', {
  open: async () => openSerialTransport(await findStudioPort()),
  flashWrites: process.env.DAXIAL_FLASH_WRITES === '1',
  requiredSubsystems: required,
  // The port can come back under another name, so it is opened where the unit was found again.
  restart: async (keyboard) => openSerialTransport((await rebootAndReconnect({ keyboard })).path),
})
