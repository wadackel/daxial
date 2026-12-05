import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { ErrorConditions, ResponseSchema as MetaResponseSchema } from '../src/gen/meta_pb.js'
import * as studio from '../src/gen/studio_pb.js'
import { encodeFrame, FrameDecoder } from '../src/rpc/framing'
import type { Transport } from '../src/rpc/transport'

/**
 * A keyboard that refuses whichever requests `refuses` picks, and passes the others to `inner`. A
 * refused request changes nothing and is answered with an error, as a firmware answers one it will
 * not carry out. While `honest` is set nothing is refused, so a test can read what the keyboard holds.
 */
export function refusingKeyboard(inner: Transport, refuses: (request: studio.Request) => boolean) {
  const control = { honest: false }
  let out!: ReadableStreamDefaultController<Uint8Array>
  let ended = false
  const readable = new ReadableStream<Uint8Array>({ start: (controller) => void (out = controller), cancel: () => void (ended = true) })
  const enqueue = (bytes: Uint8Array) => !ended && out.enqueue(bytes)
  const reader = inner.readable.getReader()
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        if (!ended) out.close()
        ended = true
        return
      }
      enqueue(value)
    }
  })()
  const writer = inner.writable.getWriter()
  const decoder = new FrameDecoder()
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      for (const frame of decoder.push(chunk)) {
        const request = fromBinary(studio.RequestSchema, frame)
        if (control.honest || !refuses(request)) {
          await writer.write(encodeFrame(frame))
          continue
        }
        const { requestId } = request
        const refusal = create(MetaResponseSchema, { responseType: { case: 'simpleError', value: ErrorConditions.GENERIC } })
        const response = create(studio.RequestResponseSchema, { requestId, subsystem: { case: 'meta', value: refusal } })
        enqueue(encodeFrame(toBinary(studio.ResponseSchema, create(studio.ResponseSchema, { type: { case: 'requestResponse', value: response } }))))
      }
    },
  })
  const transport: Transport = { label: `refusing ${inner.label}`, simulated: true, readable, writable, close: () => inner.close() }
  return { transport, control }
}
