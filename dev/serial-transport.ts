import { Duplex } from 'node:stream'
import { SerialPort } from 'serialport'
import { DeviceSession } from '../src/device/session.ts'
import type { Transport } from '../src/rpc/transport.ts'

/** The baud rate is ignored by USB CDC-ACM; ZMK Studio uses this value by convention. */
const BAUD_RATE = 12500

/** macOS lists the dial-in node (tty.*), whose open() blocks until carrier detect; cu.* does not. */
export const toCallout = (path: string) => path.replace('/dev/tty.', '/dev/cu.')

export const usbmodemPaths = async () => (await SerialPort.list()).filter((port) => port.path.includes('usbmodem')).map((port) => toCallout(port.path))

export interface StudioPort {
  path: string
  name: string
  serialNumber: string
  subsystems: string[]
}

/** Who answers ZMK Studio on `path`, or undefined for a port that does not (yet) answer it. */
export async function askStudioPort(path: string, timeoutMs: number): Promise<StudioPort | undefined> {
  try {
    const session = await DeviceSession.open(await openSerialTransport(path), { timeoutMs })
    await session.close()
    return { path, ...session.identity, subsystems: session.subsystemIdentifiers }
  } catch {
    return undefined
  }
}

/**
 * The port of the keyboard that answers ZMK Studio: DAXIAL_PORT, the only usbmodem port, or the one
 * among several that answers. One keyboard can list two ports (both halves on USB, or a second
 * interface), and only one of them answers, so "more than one port" alone says nothing.
 */
export async function findStudioPort(): Promise<string> {
  const fromEnv = process.env.DAXIAL_PORT
  if (fromEnv) return fromEnv
  const paths = await usbmodemPaths()
  if (paths.length === 0) throw new Error('No usbmodem port: the keyboard is not on USB.')
  if (paths.length === 1) return paths[0]!
  const answered = (await Promise.all(paths.map((path) => askStudioPort(path, 1500)))).filter((port) => port !== undefined)
  if (answered.length === 1) return answered[0]!.path
  if (answered.length === 0) {
    throw new Error(`None of ${paths.join(', ')} answers ZMK Studio; a browser tab or the bridge may hold the port. Set DAXIAL_PORT to see why.`)
  }
  const keyboards = answered.map((port) => `${port.name} on ${port.path}`).join(', ')
  throw new Error(`More than one keyboard answers ZMK Studio: ${keyboards}. Set DAXIAL_PORT to the one to use.`)
}

export async function openSerialTransport(path: string): Promise<Transport> {
  const port = new SerialPort({ path, baudRate: BAUD_RATE, autoOpen: false })
  await new Promise<void>((resolve, reject) => port.open((error) => (error ? reject(error) : resolve())))
  const { readable, writable } = Duplex.toWeb(port)
  return {
    label: path,
    readable: readable as ReadableStream<Uint8Array>,
    writable: writable as WritableStream<Uint8Array>,
    close: () => new Promise<void>((resolve) => (port.isOpen ? port.close(() => resolve()) : resolve())),
  }
}
