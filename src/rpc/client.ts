import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { ErrorConditions } from '../gen/meta_pb.js'
import {
  type Notification,
  type Request,
  type RequestResponse,
  RequestSchema,
  ResponseSchema,
} from '../gen/studio_pb.js'
import { encodeFrame, FrameDecoder } from './framing'
import type { Transport } from './transport'

export type RequestBody = Exclude<Request['subsystem'], { case: undefined }>
export type ResponseBody = Exclude<RequestResponse['subsystem'], { case: undefined }>

/** The firmware rejected the request before it reached a subsystem handler. */
export class MetaError extends Error {
  readonly condition: ErrorConditions
  constructor(condition: ErrorConditions) {
    super(
      condition === ErrorConditions.UNLOCK_REQUIRED
        ? 'The keyboard is locked. Press its Studio Unlock key, then try again.'
        : `The keyboard refused the request: ${ErrorConditions[condition] ?? condition}`,
    )
    this.name = 'MetaError'
    this.condition = condition
  }
}

export class NoResponseError extends Error {
  constructor() {
    super('The keyboard handled the request but returned no response')
    this.name = 'NoResponseError'
  }
}

export class TimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`No response from the keyboard within ${timeoutMs} ms`)
    this.name = 'TimeoutError'
  }
}

/** Something came back while the request waited, but not an answer this app can read. */
export class UnreadableResponseError extends Error {
  constructor() {
    super('The keyboard answered with something this app cannot read. The firmware and the app may be out of step.')
    this.name = 'UnreadableResponseError'
  }
}

export class ClosedError extends Error {
  constructor(cause?: unknown) {
    super('The connection to the keyboard is closed', { cause })
    this.name = 'ClosedError'
  }
}

interface Pending {
  id: number
  /** A frame that could not be read arrived while this request waited. */
  unreadable: boolean
  resolve(response: RequestResponse): void
  reject(error: Error): void
}

export interface RpcClientOptions {
  timeoutMs?: number
}

/**
 * One request is in flight at a time: the firmware answers serially over a
 * single pipe. Responses are matched by request id, so an answer that arrives
 * after its request timed out is dropped instead of being handed to the next
 * caller.
 */
export class RpcClient {
  readonly label: string
  private readonly transport: Transport
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>
  private readonly timeoutMs: number
  private readonly notificationListeners = new Set<(n: Notification) => void>()
  private readonly closeListeners = new Set<(cause?: unknown) => void>()
  private queue: Promise<unknown> = Promise.resolve()
  private pending: Pending | null = null
  private nextId = 1
  private closedWith: { cause?: unknown } | null = null

  constructor(transport: Transport, options: RpcClientOptions = {}) {
    this.transport = transport
    this.label = transport.label
    this.timeoutMs = options.timeoutMs ?? 5000
    this.reader = transport.readable.getReader()
    this.writer = transport.writable.getWriter()
    void this.readLoop()
  }

  get closed(): boolean {
    return this.closedWith !== null
  }

  call(body: RequestBody): Promise<ResponseBody> {
    const run = this.queue.then(() => this.exchange(body))
    this.queue = run.catch(() => undefined)
    return run
  }

  onNotification(listener: (notification: Notification) => void): () => void {
    this.notificationListeners.add(listener)
    return () => this.notificationListeners.delete(listener)
  }

  onClose(listener: (cause?: unknown) => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  close(): Promise<void> {
    return this.shutdown()
  }

  private async exchange(body: RequestBody): Promise<ResponseBody> {
    if (this.closedWith) throw new ClosedError(this.closedWith.cause)
    const id = this.nextId++
    const frame = encodeFrame(toBinary(RequestSchema, create(RequestSchema, { requestId: id, subsystem: body })))

    const response = await new Promise<RequestResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        const unreadable = this.pending?.unreadable
        this.pending = null
        reject(unreadable ? new UnreadableResponseError() : new TimeoutError(this.timeoutMs))
      }, this.timeoutMs)
      const settle = () => {
        clearTimeout(timer)
        this.pending = null
      }
      this.pending = {
        id,
        unreadable: false,
        resolve: (value) => {
          settle()
          resolve(value)
        },
        reject: (error) => {
          settle()
          reject(error)
        },
      }
      this.writer.write(frame).catch((error) => void this.shutdown(error))
    })

    const { subsystem } = response
    if (subsystem.case === undefined) throw new NoResponseError()
    if (subsystem.case === 'meta') {
      const meta = subsystem.value.responseType
      if (meta.case === 'simpleError') throw new MetaError(meta.value)
      throw new NoResponseError()
    }
    return subsystem
  }

  private async readLoop(): Promise<void> {
    const decoder = new FrameDecoder()
    try {
      for (;;) {
        const { done, value } = await this.reader.read()
        if (done) break
        for (const frame of decoder.push(value)) this.dispatch(frame)
      }
      await this.shutdown()
    } catch (error) {
      await this.shutdown(error)
    }
  }

  private dispatch(frame: Uint8Array): void {
    let type
    try {
      type = fromBinary(ResponseSchema, frame).type
    } catch {
      return this.unreadable(frame)
    }
    // A oneof member this app does not know decodes without an error, to nothing.
    if (type.case === undefined) return this.unreadable(frame)
    if (type.case === 'notification') {
      for (const listener of this.notificationListeners) isolate(() => listener(type.value))
    } else if (type.case === 'requestResponse' && this.pending?.id === type.value.requestId) {
      this.pending.resolve(type.value)
    }
  }

  /**
   * The waiting request is not failed here: the frame may have been a notification or what an
   * earlier session left in the pipe, and the real answer may still follow.
   */
  private unreadable(frame: Uint8Array): void {
    console.warn(`The keyboard sent a frame of ${frame.length} bytes that is not a Studio response.`)
    if (this.pending) this.pending.unreadable = true
  }

  /**
   * The one way a connection ends, whether asked for or not. Both stream locks
   * are released before the transport closes: Web Serial refuses to close a
   * port whose streams are still locked, which would leave it unopenable.
   */
  private async shutdown(cause?: unknown): Promise<void> {
    if (this.closedWith) return
    this.closedWith = { cause }
    this.pending?.reject(new ClosedError(cause))
    await this.reader.cancel().catch(() => undefined)
    this.reader.releaseLock()
    // abort, not close: close waits for queued writes to drain, which a dead pipe never does.
    await this.writer.abort().catch(() => undefined)
    this.writer.releaseLock()
    await this.transport.close().catch(() => undefined)
    for (const listener of this.closeListeners) isolate(() => listener(cause))
  }
}

/** A listener that throws must not take the connection or the other listeners down with it. */
function isolate(notify: () => void): void {
  try {
    notify()
  } catch (error) {
    console.error(error)
  }
}
