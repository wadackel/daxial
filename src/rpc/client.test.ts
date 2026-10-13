import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as core from '../gen/core_pb.js'
import * as keymap from '../gen/keymap_pb.js'
import { ErrorConditions, ResponseSchema as MetaResponseSchema } from '../gen/meta_pb.js'
import * as studio from '../gen/studio_pb.js'
import { ClosedError, MetaError, type RequestBody, RpcClient, TimeoutError, UnreadableResponseError } from './client'
import { encodeFrame, FrameDecoder } from './framing'
import type { Transport } from './transport'

/** A transport whose device side is driven by the test. */
function scriptedTransport() {
  let output!: ReadableStreamDefaultController<Uint8Array>
  const requests: studio.Request[] = []
  const closedWhileLocked: boolean[] = []
  const decoder = new FrameDecoder()
  const transport: Transport = {
    label: 'scripted',
    readable: new ReadableStream({ start: (controller) => void (output = controller) }),
    writable: new WritableStream({
      write(chunk) {
        for (const frame of decoder.push(chunk)) requests.push(fromBinary(studio.RequestSchema, frame))
      },
    }),
    close: async () => {
      closedWhileLocked.push(transport.readable.locked || transport.writable.locked)
    },
  }
  const send = (type: studio.Response['type']) =>
    output.enqueue(encodeFrame(toBinary(studio.ResponseSchema, create(studio.ResponseSchema, { type }))))
  return {
    transport,
    requests,
    closedWhileLocked,
    respond(requestId: number, subsystem: studio.RequestResponse['subsystem']) {
      send({ case: 'requestResponse', value: create(studio.RequestResponseSchema, { requestId, subsystem }) })
    },
    notify(subsystem: studio.Notification['subsystem']) {
      send({ case: 'notification', value: create(studio.NotificationSchema, { subsystem }) })
    },
    /** A frame whose payload is not a Studio response. */
    sendRaw: (payload: Uint8Array) => output.enqueue(encodeFrame(payload)),
    end: () => output.close(),
  }
}

/** A varint that never ends: the decoder throws on it. */
const GARBAGE = Uint8Array.of(0xff, 0xff, 0xff)
/** Decodes without an error, to a response that is neither an answer nor a notification. */
const EMPTY = new Uint8Array()

const lockStateRequest: RequestBody = {
  case: 'core',
  value: create(core.RequestSchema, { requestType: { case: 'getLockState', value: true } }),
}

const lockState = (state: core.LockState): studio.RequestResponse['subsystem'] => ({
  case: 'core',
  value: create(core.ResponseSchema, { responseType: { case: 'getLockState', value: state } }),
})

const flush = () => vi.advanceTimersByTimeAsync(0)

describe('RpcClient', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('resolves a call with the response carrying its request id', async () => {
    const device = scriptedTransport()
    const client = new RpcClient(device.transport)
    const call = client.call(lockStateRequest)
    await flush()
    device.respond(device.requests[0].requestId, lockState(core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED))
    await expect(call).resolves.toMatchObject({ case: 'core' })
  })

  it('sends the next request only after the previous one settled', async () => {
    const device = scriptedTransport()
    const client = new RpcClient(device.transport)
    const first = client.call(lockStateRequest)
    const second = client.call(lockStateRequest)
    await flush()
    expect(device.requests).toHaveLength(1)
    device.respond(device.requests[0].requestId, lockState(core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED))
    await first
    await flush()
    expect(device.requests).toHaveLength(2)
    device.respond(device.requests[1].requestId, lockState(core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED))
    await second
  })

  it('drops a response that arrives after its request timed out instead of giving it to the next call', async () => {
    const device = scriptedTransport()
    const client = new RpcClient(device.transport, { timeoutMs: 100 })
    const late = client.call(lockStateRequest)
    const lateResult = expect(late).rejects.toBeInstanceOf(TimeoutError)
    await vi.advanceTimersByTimeAsync(100)
    await lateResult

    const next = client.call(lockStateRequest)
    await flush()
    device.respond(device.requests[0].requestId, lockState(core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED))
    device.respond(device.requests[1].requestId, lockState(core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED))
    const response = await next
    expect(response.case === 'core' && response.value.responseType.value).toBe(
      core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED,
    )
  })

  describe('a frame it cannot read', () => {
    let warn: ReturnType<typeof vi.spyOn>
    beforeEach(() => void (warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)))
    afterEach(() => warn.mockRestore())

    it.each([
      ['does not decode', GARBAGE],
      ['decodes to nothing', EMPTY],
    ])('that %s is named as the cause when the request then times out', async (_, payload) => {
      const device = scriptedTransport()
      const client = new RpcClient(device.transport, { timeoutMs: 100 })
      const call = client.call(lockStateRequest)
      const result = expect(call).rejects.toBeInstanceOf(UnreadableResponseError)
      await flush()
      device.sendRaw(payload)
      await vi.advanceTimersByTimeAsync(100)
      await result
      expect(warn).toHaveBeenCalledTimes(1)
    })

    it('does not fail a request whose answer follows it, nor mark the next request', async () => {
      const device = scriptedTransport()
      const client = new RpcClient(device.transport, { timeoutMs: 100 })
      const call = client.call(lockStateRequest)
      await flush()
      device.sendRaw(GARBAGE)
      device.respond(device.requests[0].requestId, lockState(core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED))
      await expect(call).resolves.toMatchObject({ case: 'core' })

      const next = client.call(lockStateRequest)
      const nextResult = expect(next).rejects.toBeInstanceOf(TimeoutError)
      await vi.advanceTimersByTimeAsync(100)
      await nextResult
      expect(warn).toHaveBeenCalledTimes(1)
    })

    it('that arrives while nothing is asked is not blamed on the next request', async () => {
      const device = scriptedTransport()
      const client = new RpcClient(device.transport, { timeoutMs: 100 })
      device.sendRaw(GARBAGE)
      await flush()
      const call = client.call(lockStateRequest)
      const result = expect(call).rejects.toBeInstanceOf(TimeoutError)
      await vi.advanceTimersByTimeAsync(100)
      await result
      expect(warn).toHaveBeenCalledTimes(1)
    })
  })

  it('reports a firmware-level refusal as MetaError, including the zero-valued GENERIC', async () => {
    const device = scriptedTransport()
    const client = new RpcClient(device.transport)
    const call = client.call(lockStateRequest)
    const result = expect(call).rejects.toMatchObject({ name: 'MetaError', condition: ErrorConditions.GENERIC })
    await flush()
    device.respond(device.requests[0].requestId, {
      case: 'meta',
      value: create(MetaResponseSchema, { responseType: { case: 'simpleError', value: ErrorConditions.GENERIC } }),
    })
    await result
    expect(MetaError).toBeDefined()
  })

  it('delivers notifications to listeners without disturbing a pending call', async () => {
    const device = scriptedTransport()
    const client = new RpcClient(device.transport)
    const seen: (string | undefined)[] = []
    client.onNotification((notification) => seen.push(notification.subsystem.case))
    const call = client.call(lockStateRequest)
    await flush()
    device.notify({
      case: 'keymap',
      value: create(keymap.NotificationSchema, {
        notificationType: { case: 'unsavedChangesStatusChanged', value: true },
      }),
    })
    device.respond(device.requests[0].requestId, lockState(core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED))
    await call
    expect(seen).toEqual(['keymap'])
  })

  it('rejects the pending and later calls once the device goes away', async () => {
    const device = scriptedTransport()
    const client = new RpcClient(device.transport)
    const closed = vi.fn()
    client.onClose(closed)
    const pending = client.call(lockStateRequest)
    const pendingResult = expect(pending).rejects.toBeInstanceOf(ClosedError)
    await flush()
    device.end()
    await pendingResult
    await expect(client.call(lockStateRequest)).rejects.toBeInstanceOf(ClosedError)
    expect(closed).toHaveBeenCalledOnce()
    expect(client.closed).toBe(true)
  })

  it('releases both stream locks before closing the transport, once, however the connection ends', async () => {
    const asked = scriptedTransport()
    const client = new RpcClient(asked.transport)
    await client.close()
    await client.close()
    expect(asked.closedWhileLocked).toEqual([false])

    const dropped = scriptedTransport()
    const closed = vi.fn()
    new RpcClient(dropped.transport).onClose(closed)
    dropped.end()
    await flush()
    expect(dropped.closedWhileLocked).toEqual([false])
    expect(closed).toHaveBeenCalledOnce()
  })

  it('keeps delivering notifications after one listener throws', async () => {
    const device = scriptedTransport()
    const client = new RpcClient(device.transport)
    const seen = vi.fn()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    client.onNotification(() => {
      throw new Error('listener bug')
    })
    client.onNotification(seen)
    device.notify({
      case: 'keymap',
      value: create(keymap.NotificationSchema, { notificationType: { case: 'unsavedChangesStatusChanged', value: true } }),
    })
    await flush()
    expect(seen).toHaveBeenCalledOnce()
    expect(client.closed).toBe(false)
    logged.mockRestore()
  })
})
