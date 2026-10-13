// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { useDeviceData } from './use-device-data'

afterEach(cleanup)

async function mounted() {
  const store = new KeyboardStore()
  await store.connect(async () => createFakeKeyboard(fromSnapshot(snapshot as DeviceSnapshot)))
  let reads = 0
  const load = async () => ++reads
  const hook = renderHook(() => useDeviceData(store, 0, load))
  await waitFor(() => expect(hook.result.current.data).toBe(1))
  return { store, hook }
}

describe('useDeviceData', () => {
  it('reads the data again after a write and hands back what the write returned', async () => {
    const { hook } = await mounted()
    let written: string | undefined
    await act(async () => void (written = await hook.result.current.write(async () => 'done')))
    expect(written).toBe('done')
    expect(hook.result.current.data).toBe(2)
  })

  it('reads the data again after a write the keyboard refused, and leaves the refusal on show', async () => {
    const { store, hook } = await mounted()
    let written: unknown = 'unset'
    await act(async () => {
      written = await hook.result.current.write(async () => {
        throw new Error('the keyboard refused')
      })
    })
    expect(written).toBeUndefined()
    expect(hook.result.current.data).toBe(2)
    expect(store.getState().error).toBe('the keyboard refused')
  })
})
