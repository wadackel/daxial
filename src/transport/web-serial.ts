import { ConnectCancelled, type Transport } from '../rpc/transport'

/** USB CDC-ACM ignores the baud rate; ZMK Studio uses this value by convention. */
const BAUD_RATE = 12500

export const isWebSerialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator

/** Must be called from a user gesture: the browser shows its port chooser. */
export async function openWebSerial(): Promise<Transport> {
  const port = await navigator.serial.requestPort().catch((error: unknown) => {
    // Matched by name: a DOMException from another realm is not an instance of this one's.
    if ((error as { name?: unknown } | null)?.name === 'NotFoundError') throw new ConnectCancelled()
    throw error
  })
  try {
    await port.open({ baudRate: BAUD_RATE })
  } catch (error) {
    throw new Error('Could not open the serial port. Another tab or app may be connected to the keyboard.', {
      cause: error,
    })
  }
  const { readable, writable } = port
  if (!readable || !writable) throw new Error('The serial port did not open for reading and writing.')
  const { usbVendorId, usbProductId } = port.getInfo()
  return {
    label: `usb:${usbVendorId?.toString(16) ?? '?'}:${usbProductId?.toString(16) ?? '?'}`,
    readable,
    writable,
    close: async () => {
      await readable.cancel().catch(() => undefined)
      await writable.abort().catch(() => undefined)
      await port.close().catch(() => undefined)
    },
  }
}
