import { create } from '@bufbuild/protobuf'
import * as behaviors from '../gen/behaviors_pb.js'
import * as core from '../gen/core_pb.js'
import * as custom from '../gen/custom_pb.js'
import * as keymap from '../gen/keymap_pb.js'
import { cleanName } from './clean-name'
import type { RpcClient } from './client'

/** Whether `setLayerName` gives a layer exactly `name`: not a name it would clean first, nor one it refuses. */
export const takesLayerName = (name: string, maxLength: number): boolean => {
  const bytes = new TextEncoder().encode(name).length
  return cleanName(name) === name && bytes > 0 && bytes < maxLength
}

export class UnexpectedResponseError extends Error {
  constructor(expected: string, actual: string | undefined) {
    super(`Expected a ${expected} response, got ${actual ?? 'an empty one'}`)
    this.name = 'UnexpectedResponseError'
  }
}

/** A subsystem answered, and the answer was a refusal. */
export class StudioRequestError extends Error {
  readonly code: string
  constructor(operation: string, code: string) {
    super(`${operation} failed: ${code}`)
    this.name = 'StudioRequestError'
    this.code = code
  }
}

type Oneof = { case: string | undefined; value?: unknown }

function pick<T extends Oneof, C extends NonNullable<T['case']>>(oneof: T, kind: C): Extract<T, { case: C }>['value'] {
  if (oneof.case !== kind) throw new UnexpectedResponseError(kind, oneof.case)
  return oneof.value as Extract<T, { case: C }>['value']
}

export type Binding = Pick<keymap.BehaviorBinding, 'behaviorId' | 'param1' | 'param2'>

/** The firmware narrows a layer id and a key position to uint8 before its bounds check, so 256 + n reaches n. */
const fitsByte = (value: number) => Number.isInteger(value) && value >= 0 && value <= 0xff

export interface LayerBindingTarget {
  layerId: number
  keyPosition: number
  binding: Binding
}

/** Typed calls for the three standard subsystems plus the custom-subsystem envelope. */
export class StudioApi {
  private readonly client: RpcClient
  constructor(client: RpcClient) {
    this.client = client
  }

  async getDeviceInfo(): Promise<core.GetDeviceInfoResponse> {
    return pick(await this.core({ case: 'getDeviceInfo', value: true }), 'getDeviceInfo')
  }

  async getLockState(): Promise<core.LockState> {
    return pick(await this.core({ case: 'getLockState', value: true }), 'getLockState')
  }

  async listBehaviors(): Promise<number[]> {
    return pick(await this.behaviors({ case: 'listAllBehaviors', value: true }), 'listAllBehaviors').behaviors
  }

  async getBehaviorDetails(behaviorId: number): Promise<behaviors.GetBehaviorDetailsResponse> {
    const request = create(behaviors.GetBehaviorDetailsRequestSchema, { behaviorId })
    return pick(await this.behaviors({ case: 'getBehaviorDetails', value: request }), 'getBehaviorDetails')
  }

  async getKeymap(): Promise<keymap.Keymap> {
    return pick(await this.keymap({ case: 'getKeymap', value: true }), 'getKeymap')
  }

  async getPhysicalLayouts(): Promise<keymap.PhysicalLayouts> {
    return pick(await this.keymap({ case: 'getPhysicalLayouts', value: true }), 'getPhysicalLayouts')
  }

  /** Changes RAM only; `saveChanges` persists and `discardChanges` reverts. */
  async setLayerBinding({ layerId, keyPosition, binding }: LayerBindingTarget): Promise<void> {
    if (!fitsByte(layerId) || !fitsByte(keyPosition)) throw new StudioRequestError('set_layer_binding', 'INVALID_LOCATION')
    const request = create(keymap.SetLayerBindingRequestSchema, { layerId, keyPosition, binding })
    const result = pick(await this.keymap({ case: 'setLayerBinding', value: request }), 'setLayerBinding')
    if (result !== keymap.SetLayerBindingResponse.SET_LAYER_BINDING_RESP_OK) {
      const code = keymap.SetLayerBindingResponse[result]?.replace('SET_LAYER_BINDING_RESP_', '') ?? String(result)
      throw new StudioRequestError('set_layer_binding', code)
    }
  }

  /**
   * Changes RAM only. `maxLength` is the keymap's `maxLayerNameLength`, which counts the terminator:
   * the firmware refuses a name of exactly that many bytes, does not answer at all for a longer one,
   * and treats an empty name as "leave it unchanged". All three are rejected here instead.
   */
  async setLayerName(layerId: number, typed: string, maxLength: number): Promise<void> {
    if (!fitsByte(layerId)) throw new StudioRequestError('set_layer_props', 'INVALID_ID')
    const name = cleanName(typed)
    if (!takesLayerName(name, maxLength)) throw new StudioRequestError('set_layer_props', 'INVALID_NAME')
    const request = create(keymap.SetLayerPropsRequestSchema, { layerId, name })
    const result = pick(await this.keymap({ case: 'setLayerProps', value: request }), 'setLayerProps')
    if (result !== keymap.SetLayerPropsResponse.SET_LAYER_PROPS_RESP_OK) {
      const code = keymap.SetLayerPropsResponse[result]?.replace('SET_LAYER_PROPS_RESP_ERR_', '') ?? String(result)
      throw new StudioRequestError('set_layer_props', code)
    }
  }

  /**
   * Changes RAM only. Turns on the reserved layer with the lowest free id, at the end. The firmware
   * leaves what the layer held: an id a removed layer had brings back its keys and its name.
   */
  async addLayer(): Promise<{ index: number; layer: keymap.Layer }> {
    const { result } = pick(await this.keymap({ case: 'addLayer', value: create(keymap.AddLayerRequestSchema) }), 'addLayer')
    if (result.case !== 'ok' || !result.value.layer) {
      const code = result.case === 'err' ? (keymap.AddLayerErrorCode[result.value]?.replace('ADD_LAYER_ERR_', '') ?? String(result.value)) : 'GENERIC'
      throw new StudioRequestError('add_layer', code)
    }
    return { index: result.value.index, layer: result.value.layer }
  }

  /** Changes RAM only. The layer keeps its id and what it holds, for a discard or the next add. */
  async removeLayer(layerIndex: number): Promise<void> {
    const request = create(keymap.RemoveLayerRequestSchema, { layerIndex })
    const { result } = pick(await this.keymap({ case: 'removeLayer', value: request }), 'removeLayer')
    if (result.case === 'err') {
      throw new StudioRequestError('remove_layer', keymap.RemoveLayerErrorCode[result.value]?.replace('REMOVE_LAYER_ERR_', '') ?? String(result.value))
    }
  }

  /**
   * Changes RAM only. Positions in keymap order. The firmware checks both against every layer it
   * has, reserved ones included, so a position past the listed layers is refused here instead.
   */
  async moveLayer(startIndex: number, destIndex: number, layerCount: number): Promise<void> {
    const inside = (index: number) => Number.isInteger(index) && index >= 0 && index < layerCount
    if (!inside(startIndex) || !inside(destIndex)) throw new StudioRequestError('move_layer', 'INVALID_INDEX')
    const request = create(keymap.MoveLayerRequestSchema, { startIndex, destIndex })
    const { result } = pick(await this.keymap({ case: 'moveLayer', value: request }), 'moveLayer')
    if (result.case === 'err') {
      throw new StudioRequestError('move_layer', keymap.MoveLayerErrorCode[result.value]?.replace('MOVE_LAYER_ERR_', '') ?? String(result.value))
    }
  }

  async checkUnsavedChanges(): Promise<boolean> {
    return pick(await this.keymap({ case: 'checkUnsavedChanges', value: true }), 'checkUnsavedChanges')
  }

  async saveChanges(): Promise<void> {
    const { result } = pick(await this.keymap({ case: 'saveChanges', value: true }), 'saveChanges')
    if (result.case === 'err') {
      const code = keymap.SaveChangesErrorCode[result.value]?.replace('SAVE_CHANGES_ERR_', '') ?? String(result.value)
      throw new StudioRequestError('save_changes', code)
    }
  }

  /** The keymap went from saved to unsaved or back. The firmware does not count a renamed layer. */
  onUnsavedChanged(listener: (unsaved: boolean) => void): () => void {
    return this.client.onNotification(({ subsystem }) => {
      if (subsystem.case !== 'keymap') return
      const { notificationType } = subsystem.value
      if (notificationType.case === 'unsavedChangesStatusChanged') listener(notificationType.value)
    })
  }

  async discardChanges(): Promise<boolean> {
    return pick(await this.keymap({ case: 'discardChanges', value: true }), 'discardChanges')
  }

  async listCustomSubsystems(): Promise<custom.CustomSubsystemInfo[]> {
    const request = create(custom.ListCustomSubsystemRequestSchema)
    return pick(await this.custom({ case: 'listCustomSubsystems', value: request }), 'listCustomSubsystems').subsystems
  }

  async callCustom(subsystemIndex: number, payload: Uint8Array): Promise<Uint8Array> {
    const request = create(custom.CallRequestSchema, { subsystemIndex, payload })
    return pick(await this.custom({ case: 'call', value: request }), 'call').payload
  }

  private async core(requestType: core.Request['requestType']) {
    const response = await this.client.call({ case: 'core', value: create(core.RequestSchema, { requestType }) })
    return pick(response, 'core').responseType
  }

  private async behaviors(requestType: behaviors.Request['requestType']) {
    const value = create(behaviors.RequestSchema, { requestType })
    return pick(await this.client.call({ case: 'behaviors', value }), 'behaviors').responseType
  }

  private async keymap(requestType: keymap.Request['requestType']) {
    const value = create(keymap.RequestSchema, { requestType })
    return pick(await this.client.call({ case: 'keymap', value }), 'keymap').responseType
  }

  private async custom(requestType: custom.Request['requestType']) {
    const value = create(custom.RequestSchema, { requestType })
    return pick(await this.client.call({ case: 'custom', value }), 'custom').responseType
  }
}
