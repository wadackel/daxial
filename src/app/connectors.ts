import type { Transport } from '../rpc/transport'
import { openDemoKeyboard } from '../transport/demo'
import { isWebSerialSupported, openWebSerial } from '../transport/web-serial'

/** One way to reach a keyboard, as offered on the connect screen. */
export interface Connector {
  id: string
  label: string
  description: string
  /** Why this connector cannot be used here, if it cannot. */
  unavailable?: string
  open: () => Promise<Transport>
}

export const defaultConnectors = (): Connector[] => [
  {
    id: 'usb',
    label: 'Connect over USB',
    description: 'Pick the keyboard from the browser’s serial port list.',
    unavailable: isWebSerialSupported() ? undefined : 'This browser has no Web Serial. Use a Chromium-based browser.',
    open: openWebSerial,
  },
  {
    id: 'demo',
    label: 'Open the demo keyboard',
    description: 'A simulated dax6. Changes are lost on reload.',
    open: openDemoKeyboard,
  },
]
