import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectCancelled } from '../rpc/transport'
import { openWebSerial } from './web-serial'

const withChooser = (requestPort: () => Promise<never>) => vi.stubGlobal('navigator', { serial: { requestPort } })

afterEach(() => vi.unstubAllGlobals())

describe('openWebSerial', () => {
  it('reports a chooser closed without a choice as a cancel, not a failure', async () => {
    withChooser(() => Promise.reject(new DOMException("Failed to execute 'requestPort' on 'Serial': No port selected by the user.", 'NotFoundError')))
    await expect(openWebSerial()).rejects.toBeInstanceOf(ConnectCancelled)
  })

  it('passes any other refusal of the chooser on as it is', async () => {
    const refused = new DOMException('Must be handling a user gesture to show a permission request.', 'SecurityError')
    withChooser(() => Promise.reject(refused))
    await expect(openWebSerial()).rejects.toBe(refused)
  })
})
