import { describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { DeviceSession } from '../device/session'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { forgetReads, sharedRead } from './features'

const connect = () => DeviceSession.open(createFakeKeyboard(fromSnapshot(snapshot as DeviceSnapshot)))

/** A read that counts how often it went to the keyboard, and fails when told to. */
function counted() {
  const state = { reads: 0, failing: false }
  const read = sharedRead('test', async () => {
    state.reads++
    if (state.failing) throw new Error('the keyboard refused')
    return state.reads
  })
  return { state, read }
}

describe('a shared read', () => {
  it('goes to the keyboard once however often it is asked for', async () => {
    const session = await connect()
    const { state, read } = counted()
    expect(await Promise.all([read(session), read(session)])).toEqual([1, 1])
    expect(await read(session)).toBe(1)
    expect(state.reads).toBe(1)
  })

  it('goes to the keyboard again once something was written', async () => {
    const session = await connect()
    const { state, read } = counted()
    await read(session)
    forgetReads(session)
    expect(await read(session)).toBe(2)
    expect(state.reads).toBe(2)
  })

  it('does not keep a read that failed', async () => {
    const session = await connect()
    const { state, read } = counted()
    state.failing = true
    await expect(read(session)).rejects.toThrow('the keyboard refused')
    state.failing = false
    expect(await read(session)).toBe(2)
  })

  it('takes a read that throws before it sends anything for a failed read', async () => {
    const session = await connect()
    const read = sharedRead<number>('test', () => {
      throw new Error('this keyboard has no such feature')
    })
    await expect(read(session)).rejects.toThrow('no such feature')
  })

  it('is not shared between connections', async () => {
    const { state, read } = counted()
    await read(await connect())
    await read(await connect())
    expect(state.reads).toBe(2)
  })
})
