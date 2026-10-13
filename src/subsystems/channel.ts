import { create, fromBinary, type Message, type MessageInitShape, type MessageShape, toBinary } from '@bufbuild/protobuf'
import type { GenMessage } from '@bufbuild/protobuf/codegenv2'

/** A custom Studio subsystem on this keyboard: opaque payloads in both directions. */
export interface SubsystemChannel {
  call(payload: Uint8Array): Promise<Uint8Array>
  onNotification(listener: (payload: Uint8Array) => void): () => void
}

/** A custom subsystem refused a request, or answered with something its client cannot use. */
export class SubsystemError extends Error {
  /** Identifier of the subsystem whose client raised it. */
  readonly subsystem: string
  /** One sentence naming the failure: the firmware's own, word for word, when it was the one to answer. */
  readonly reason: string
  /** `prefix` is how the client words a failure of its own to the person using the app. */
  constructor(subsystem: string, prefix: string, reason: string) {
    super(`${prefix}${reason}`)
    this.name = 'SubsystemError'
    this.subsystem = subsystem
    this.reason = reason
  }
}

/** Null where the subsystem itself refused; a lost connection or a timeout is still thrown. */
export const refusedAsNull = <T>(answer: Promise<T>): Promise<T | null> =>
  answer.catch((error: unknown) => {
    if (error instanceof SubsystemError) return null
    throw error
  })

type OneofRequest = Message & { requestType: { case: string | undefined; value?: unknown } }
type OneofResponse = Message & {
  responseType: { case: 'error'; value: { message: string } } | { case: string | undefined; value?: unknown }
}
type RequestTypeOf<Req extends OneofRequest> = NonNullable<MessageInitShape<GenMessage<Req>>['requestType']>
type AnswerOf<Res extends OneofResponse> = Exclude<MessageShape<GenMessage<Res>>['responseType'], { case: 'error' }>

/**
 * The exchange every subsystem that speaks protobuf shares: one request, a member of the `request_type`
 * oneof, is answered by one member of `response_type`, where `error` carries a sentence. The result is
 * that answer, never the error.
 */
export function oneofCaller<Req extends OneofRequest, Res extends OneofResponse>(options: {
  channel: SubsystemChannel
  subsystem: string
  prefix: string
  request: GenMessage<Req>
  response: GenMessage<Res>
}): (requestType: RequestTypeOf<Req>) => Promise<AnswerOf<Res>> {
  const { channel, subsystem, prefix, request, response } = options
  return async (requestType) => {
    const message = create(request, { requestType } as MessageInitShape<GenMessage<Req>>)
    const { responseType } = fromBinary(response, await channel.call(toBinary(request, message)))
    // Inside the generic the oneof does not narrow by its case; the constraint on `Res` vouches for the shape.
    if (responseType.case === 'error') {
      throw new SubsystemError(subsystem, prefix, (responseType as { value: { message: string } }).value.message)
    }
    return responseType as AnswerOf<Res>
  }
}
