import { create, fromBinary, type Message, type MessageInitShape, type MessageShape, toBinary } from '@bufbuild/protobuf'
import type { GenMessage } from '@bufbuild/protobuf/codegenv2'

/** A custom Studio subsystem on this keyboard: opaque payloads in both directions. */
export interface SubsystemChannel {
  call(payload: Uint8Array): Promise<Uint8Array>
  onNotification(listener: (payload: Uint8Array) => void): () => void
  /** Told, once the keyboard took a request, which part of it waits for Save now (an owner, a subsystem). */
  unsaved?(part: string): void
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
type RequestCase<Req extends OneofRequest> = Exclude<RequestTypeOf<Req>['case'], undefined>

/**
 * For every request a subsystem takes, the part of the keyboard it leaves waiting for Save, or null
 * when it leaves nothing: a read, a save, a discard. Every request is listed, so a request added to
 * the `.proto` does not compile until it says whether it marks the keyboard unsaved.
 */
export type UnsavedBy<Req extends OneofRequest> = {
  [C in RequestCase<Req>]: (value: Extract<RequestTypeOf<Req>, { case: C }>['value']) => string | null
}

/** For a request that leaves nothing for Save. */
export const leavesNothing = () => null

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
  unsaved: UnsavedBy<Req>
  refusal?: (refused: RefusalOf<Res>) => SubsystemError
}): OneofCall<Req, Res> {
  const { channel, subsystem, prefix, request, response, unsaved, refusal } = options
  return async (requestType, answer) => {
    const message = create(request, { requestType } as MessageInitShape<GenMessage<Req>>)
    const { responseType } = fromBinary(response, await channel.call(toBinary(request, message)))
    // Inside the generic the oneof does not narrow by its case; the constraint on `Res` vouches for the shape.
    if (responseType.case === 'error') {
      const refused = (responseType as { value: RefusalOf<Res> & { message: string } }).value
      throw refusal ? refusal(refused) : new SubsystemError(subsystem, prefix, refused.message)
    }
    // Marked as soon as the keyboard took it: a change of several requests that fails later left this one in RAM.
    const part = (unsaved as Record<string, (value: unknown) => string | null>)[requestType.case as string]!(requestType.value)
    if (part !== null) channel.unsaved?.(part)
    if (responseType.case !== answer) {
      throw new SubsystemError(subsystem, prefix, `expected a ${answer} answer, got ${responseType.case ?? 'one this app cannot read'}`)
    }
    return (responseType as { value: unknown }).value as Extract<AnswerOf<Res>, { case: typeof answer }>['value']
  }
}
