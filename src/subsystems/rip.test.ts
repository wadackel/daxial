import { describe, expect, it } from 'vitest'
import type { SubsystemChannel } from './channel'
import { RipApi } from './rip'
import { createFakeRip } from './rip-fake'

function connect() {
  const fake = createFakeRip()
  const listeners = new Set<(payload: Uint8Array) => void>()
  let notified = 0
  const channel: SubsystemChannel = {
    // Notifications reach the client after the response, as they do over the wire.
    call: async (payload) =>
      fake.handle(payload, (notification) => {
        notified++
        queueMicrotask(() => listeners.forEach((listener) => listener(notification)))
      }),
    onNotification: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return { api: new RipApi(channel), notified: () => notified, listening: () => listeners.size }
}

describe('RipApi against the fake', () => {
  it('lists every processor the keyboard declares, in id order', async () => {
    const { api } = connect()
    const processors = await api.listProcessors()
    expect(processors.map(({ id, name }) => [id, name])).toEqual([
      [0, 'pointer'],
      [1, 'scroll'],
    ])
    expect(processors[0]).toMatchObject({ xySwapEnabled: true, xInvert: true, scaleMultiplier: 1, scaleDivisor: 1 })
    expect(processors[1]).toMatchObject({ yInvert: true, scaleDivisor: 64 })
  })

  it('applies a setting at once and reverts it on discard', async () => {
    const { api, notified, listening } = connect()
    await api.set(0, 'scaleMultiplier', 3)
    await api.set(0, 'yInvert', true)
    expect(notified()).toBe(2)
    expect(await api.getProcessor(0)).toMatchObject({ scaleMultiplier: 3, yInvert: true })
    expect(listening()).toBe(0)

    await api.discardAll()
    expect(await api.getProcessor(0)).toMatchObject({ scaleMultiplier: 1, yInvert: false })
  })

  it('keeps a saved setting across a discard and drops it on reset', async () => {
    const { api } = connect()
    await api.set(1, 'scaleDivisor', 32)
    await api.saveAll()
    await api.set(1, 'scaleDivisor', 8)
    await api.discardAll()
    expect(await api.getProcessor(1)).toMatchObject({ scaleDivisor: 32 })

    await api.reset(1)
    expect(await api.getProcessor(1)).toMatchObject({ scaleDivisor: 64 })
  })

  it('reads the swap and scroll flags, which the get request does not carry', async () => {
    const { api } = connect()
    await api.set(1, 'xyToScrollEnabled', true)
    const [pointer, scroll] = await api.listProcessors()
    expect(pointer.xySwapEnabled).toBe(true)
    expect(scroll.xyToScrollEnabled).toBe(true)
  })

  it('reports a refused value and an unknown processor', async () => {
    const { api } = connect()
    await expect(api.set(0, 'scaleDivisor', 0)).rejects.toThrow('Invalid scale divisor')
    await expect(api.set(9, 'xInvert', true)).rejects.toThrow('not found')
    expect(await api.getProcessor(9)).toBeNull()
  })
})
