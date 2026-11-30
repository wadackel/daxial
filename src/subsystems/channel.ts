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

type OneofRequest = Message & { requestType: { case: string | undefined; value?: unknown } }
type OneofResponse = Message & {
  responseType: { case: 'error'; value: { message: string } } | { case: string | undefined; value?: unknown }
}
type RequestTypeOf<Req extends OneofRequest> = NonNullable<MessageInitShape<GenMessage<Req>>['requestType']>
type ResponseTypeOf<Res extends OneofResponse> = MessageShape<GenMessage<Res>>['responseType']
type RefusalOf<Res extends OneofResponse> = Extract<ResponseTypeOf<Res>, { case: 'error' }>['value']
type AnswerOf<Res extends OneofResponse> = Exclude<ResponseTypeOf<Res>, { case: 'error' } | { case: undefined }>

/** Sends one request and resolves with the value of the answer it names; a refusal or any other answer throws. */
export type OneofCall<Req extends OneofRequest, Res extends OneofResponse> = <C extends AnswerOf<Res>['case']>(
  requestType: RequestTypeOf<Req>,
  answer: C,
) => Promise<Extract<AnswerOf<Res>, { case: C }>['value']>

/**
 * The exchange every subsystem that speaks protobuf shares: one request, a member of the `request_type`
 * oneof, is answered by one member of `response_type`, where `error` carries the refusal. Each request
 * names the answer it expects, so a client never holds an answer of another kind that it could take
 * for an empty one. `refusal` builds the error of a subsystem whose refusals carry a code.
 */
export function oneofCaller<Req extends OneofRequest, Res extends OneofResponse>(options: {
  channel: SubsystemChannel
  subsystem: string
  prefix: string
  request: GenMessage<Req>
  response: GenMessage<Res>
  refusal?: (refused: RefusalOf<Res>) => SubsystemError
}): OneofCall<Req, Res> {
  const { channel, subsystem, prefix, request, response, refusal } = options
  return async (requestType, answer) => {
    const message = create(request, { requestType } as MessageInitShape<GenMessage<Req>>)
    const { responseType } = fromBinary(response, await channel.call(toBinary(request, message)))
    // Inside the generic the oneof does not narrow by its case; the constraint on `Res` vouches for the shape.
    if (responseType.case === 'error') {
      const refused = (responseType as { value: RefusalOf<Res> & { message: string } }).value
      throw refusal ? refusal(refused) : new SubsystemError(subsystem, prefix, refused.message)
    }
    if (responseType.case !== answer) {
      throw new SubsystemError(subsystem, prefix, `expected a ${answer} answer, got ${responseType.case ?? 'one this app cannot read'}`)
    }
    return (responseType as { value: unknown }).value as Extract<AnswerOf<Res>, { case: typeof answer }>['value']
  }
}
