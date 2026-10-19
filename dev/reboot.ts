import { readdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { SerialPort } from 'serialport'
import { DeviceSession } from '../src/device/session.ts'
import { ClosedError, TimeoutError } from '../src/rpc/client.ts'
import { DAX_SYSTEM_IDENTIFIER, DaxSystemApi, RebootMode } from '../src/subsystems/dax-system.ts'
import { findStudioPort, openSerialTransport } from './serial-transport.ts'

/** Said wherever a keyboard has to be put into its bootloader by hand. */
export const BOOTLOADER_BY_HAND =
  'Put the half with the Studio port into its bootloader by hand: on daxs, hold the to_device combo (top-left key and position 25) with the left hand and press position 15 on the right half (Tab on the base layer), or double-tap the reset button of the right XIAO. Then copy the UF2 onto the drive that appears.'

const VOLUMES = '/Volumes'
const UF2_MARKER = 'INFO_UF2.TXT'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const toCallout = (path: string) => path.replace('/dev/tty.', '/dev/cu.')

const usbmodemPaths = async () => (await SerialPort.list()).filter((port) => port.path.includes('usbmodem')).map((port) => toCallout(port.path))

const volumes = () => new Set(readdirSync(VOLUMES))

/** A drive that is still mounting, or going away, cannot be read yet; it is looked at again. */
const isUf2Volume = (name: string) => {
  try {
    return readdirSync(join(VOLUMES, name)).includes(UF2_MARKER)
  } catch {
    return false
  }
}

async function waitFor<T>(what: string, timeoutMs: number, intervalMs: number, probe: () => Promise<T | undefined> | T | undefined): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = await probe()
    if (found !== undefined) return found
    if (Date.now() > deadline) throw new Error(`Gave up after ${timeoutMs / 1000} s waiting for ${what}.`)
    await sleep(intervalMs)
  }
}

/**
 * The bootloader resets the chip as soon as the last block lands, so the final write or the close
 * can fail although the copy worked. Whether it did is told by the drive going away afterwards.
 */
async function writeUf2(uf2: Uint8Array, volume: string) {
  const file = await open(join(VOLUMES, volume, 'firmware.uf2'), 'w').catch((error: Error) => {
    throw new Error(`Could not open the bootloader drive ${volume} (${error.message}). The keyboard is still in its bootloader: copy the UF2 onto it by hand.`)
  })
  try {
    await file.writeFile(uf2)
    await file.sync()
  } catch (error) {
    console.warn(`The copy ended with ${(error as Error).message}; the drive going away will tell whether it worked.`)
  } finally {
    await file.close().catch(() => undefined)
  }
}

async function findBySerial(serialNumber: string): Promise<{ path: string; subsystems: string[] } | undefined> {
  for (const path of await usbmodemPaths()) {
    try {
      const session = await DeviceSession.open(await openSerialTransport(path), { timeoutMs: 1500 })
      const found = session.identity.serialNumber === serialNumber ? { path, subsystems: session.subsystemIdentifiers } : undefined
      await session.close()
      if (found) return found
    } catch {
      // Not a Studio port, or the keyboard is still starting.
    }
  }
  return undefined
}

export interface RebootOptions {
  /** The keyboard name the firmware reports; anything else on the port is left alone. */
  keyboard: string
  /** With a UF2, the keyboard reboots into its bootloader and the file is written to it. */
  uf2?: Uint8Array
}

/**
 * Reboots the keyboard on the Studio port over `dax_system`, normally or into its bootloader to write
 * `uf2`, and waits for the same unit to answer again. Resolves with where it came back.
 */
export async function rebootAndReconnect({ keyboard, uf2 }: RebootOptions): Promise<{ path: string; subsystems: string[] }> {
  const path = toCallout(await findStudioPort())
  const before = uf2 ? volumes() : new Set<string>()
  const session = await DeviceSession.open(await openSerialTransport(path), { timeoutMs: 3000 })
  const { name, serialNumber } = session.identity
  try {
    const channel = session.subsystem(DAX_SYSTEM_IDENTIFIER)
    if (name !== keyboard) throw new Error(`The keyboard on ${path} is ${name}, not ${keyboard}. Nothing was sent.`)
    if (!channel) throw new Error(`${name} on ${path} has no ${DAX_SYSTEM_IDENTIFIER} subsystem. ${BOOTLOADER_BY_HAND}`)
    try {
      await new DaxSystemApi(channel).reboot(uf2 ? RebootMode.BOOTLOADER : RebootMode.RESTART)
    } catch (error) {
      // The port can close before the answer leaves; the port going away below is what counts.
      if (!(error instanceof TimeoutError || error instanceof ClosedError)) throw error
    }
  } finally {
    await session.close().catch(() => undefined)
  }

  await waitFor('the keyboard to restart', 5000, 100, async () => ((await usbmodemPaths()).includes(path) ? undefined : true)).catch(() => {
    throw new Error(`${name} did not restart: its port stayed. ${DAX_SYSTEM_IDENTIFIER} may be off, or the firmware older than this tool.`)
  })

  if (uf2) {
    const volume = await waitFor('the bootloader drive', 30_000, 250, () => {
      const appeared = [...volumes()].filter((each) => !before.has(each) && isUf2Volume(each))
      if (appeared.length > 1) throw new Error(`More than one bootloader drive appeared (${appeared.join(', ')}); copy the UF2 by hand.`)
      return appeared[0]
    })
    console.log(`Writing ${uf2.length} bytes to ${join(VOLUMES, volume)}`)
    await writeUf2(uf2, volume)
    await waitFor('the bootloader drive to go away', 30_000, 250, () => (volumes().has(volume) ? undefined : true)).catch(() => {
      throw new Error(`The bootloader drive ${volume} stayed. The keyboard is still in its bootloader: copy the UF2 onto it by hand.`)
    })
  }

  return waitFor(`${name} (${serialNumber}) to answer again`, 60_000, 1000, () => findBySerial(serialNumber))
}
