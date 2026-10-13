import { create } from '@bufbuild/protobuf'
import * as rsr from '../gen/cormoran/rsr/custom_pb.js'
import { oneofCaller, type SubsystemChannel, SubsystemError } from './channel'

export const RSR_IDENTIFIER = 'cormoran_rsr'

export type RsrBinding = Pick<rsr.Binding, 'behaviorId' | 'param1' | 'param2' | 'tapMs'>
export type RotationDirection = 'cw' | 'ccw'

export interface RsrBindingTarget {
  sensorIndex: number
  /** Layer id, not display order. */
  layer: number
  direction: RotationDirection
  binding: RsrBinding
}

const PREFIX = 'Encoder binding request failed: '
const fail = (reason: string) => new SubsystemError(RSR_IDENTIFIER, PREFIX, reason)

/** Every write is persisted to flash by the firmware at once; there is no discard. */
export class RsrApi {
  private readonly call: ReturnType<typeof oneofCaller<rsr.Request, rsr.Response>>
  constructor(channel: SubsystemChannel) {
    this.call = oneofCaller({ channel, subsystem: RSR_IDENTIFIER, prefix: PREFIX, request: rsr.RequestSchema, response: rsr.ResponseSchema })
  }

  async getSensors(): Promise<rsr.SensorInfo[]> {
    const response = await this.call({ case: 'getSensors', value: create(rsr.GetSensorsRequestSchema) })
    if (response.case !== 'getSensors') throw fail(`unexpected response ${response.case}`)
    return response.value.sensors
  }

  async getAllLayerBindings(sensorIndex: number): Promise<rsr.LayerBindings[]> {
    const request = create(rsr.GetAllLayerBindingsRequestSchema, { sensorIndex })
    const response = await this.call({ case: 'getAllLayerBindings', value: request })
    if (response.case !== 'getAllLayerBindings') throw fail(`unexpected response ${response.case}`)
    return response.value.bindings
  }

  async setBinding({ sensorIndex, layer, direction, binding }: RsrBindingTarget): Promise<void> {
    const fields = { sensorIndex, layer, binding }
    const response =
      direction === 'cw'
        ? await this.call({ case: 'setLayerCwBinding', value: create(rsr.SetLayerCwBindingRequestSchema, fields) })
        : await this.call({ case: 'setLayerCcwBinding', value: create(rsr.SetLayerCcwBindingRequestSchema, fields) })
    if (response.case !== 'setLayerCwBinding' && response.case !== 'setLayerCcwBinding') {
      throw fail(`unexpected response ${response.case}`)
    }
    if (!response.value.success) throw fail('the keyboard rejected the binding')
  }
}
