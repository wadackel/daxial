import { findStudioPort, openSerialTransport } from '../../dev/serial-transport'
import { describeKeyboard } from '../keyboard-scenarios'

describeKeyboard('keyboard on the USB serial port', {
  open: async () => openSerialTransport(await findStudioPort()),
  flashWrites: process.env.DAXIAL_FLASH_WRITES === '1',
  requiredSubsystems: (process.env.DAXIAL_REQUIRE_SUBSYSTEMS ?? '').split(',').filter(Boolean),
})
