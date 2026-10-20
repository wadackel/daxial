import { fromJson, type JsonValue, toJson } from '@bufbuild/protobuf'
import { GetBehaviorDetailsResponseSchema } from '../gen/behaviors_pb.js'
import { KeymapSchema, PhysicalLayoutsSchema } from '../gen/keymap_pb.js'
import type { EncoderModel, KeyboardModel } from './model'
import type { DeviceIdentity } from './session'

/** A keyboard's readable state as plain JSON: the input of the fake keyboard and of tests. */
export interface DeviceSnapshot {
  identity: DeviceIdentity
  layouts: JsonValue
  keymap: JsonValue
  behaviors: JsonValue[]
  /** Each turn's binding as the firmware lists it; whether one is written or unsaved is not kept. */
  encoders: Pick<EncoderModel, 'sensor' | 'layers'>[] | null
}

const full = { alwaysEmitImplicit: true }

export function toSnapshot(model: KeyboardModel): DeviceSnapshot {
  return {
    identity: model.identity,
    layouts: toJson(PhysicalLayoutsSchema, model.layouts, full),
    keymap: toJson(KeymapSchema, model.keymap, full),
    behaviors: model.behaviors.map((behavior) => toJson(GetBehaviorDetailsResponseSchema, behavior, full)),
    encoders: model.encoders?.map(({ sensor, layers }) => structuredClone({ sensor, layers })) ?? null,
  }
}

export function fromSnapshot(snapshot: DeviceSnapshot): KeyboardModel {
  return {
    identity: snapshot.identity,
    layouts: fromJson(PhysicalLayoutsSchema, snapshot.layouts),
    keymap: fromJson(KeymapSchema, snapshot.keymap),
    behaviors: snapshot.behaviors.map((behavior) => fromJson(GetBehaviorDetailsResponseSchema, behavior)),
    encoders: snapshot.encoders?.map((encoder) => structuredClone(encoder)) ?? null,
  }
}
