import { fromBinary, type MessageInitShape } from '@bufbuild/protobuf'
import * as rip from '../gen/cormoran/rip/custom_pb.js'
import { oneofCaller, refusedAsNull, type SubsystemChannel, SubsystemError } from './channel'

export const RIP_IDENTIFIER = 'cormoran_rip'

export type Processor = rip.InputProcessorInfo

/** The settings this app edits. Each maps to one setter request on the firmware. */
export interface ProcessorSettings {
  scaleMultiplier: number
  scaleDivisor: number
  rotationDegrees: number
  xInvert: boolean
  yInvert: boolean
  xySwapEnabled: boolean
  xyToScrollEnabled: boolean
  tempLayerEnabled: boolean
  tempLayerLayer: number
  tempLayerActivationDelayMs: number
  tempLayerDeactivationDelayMs: number
  activeLayers: number
}

export type ProcessorSetting = keyof ProcessorSettings

const PREFIX = 'Trackball settings request failed: '

type RequestType = NonNullable<MessageInitShape<typeof rip.RequestSchema>['requestType']>
const { MEMORY } = rip.WriteMode

/** Every setter writes RAM only; `saveAll` persists and `discardAll` reverts, like the keymap. */
const SETTERS: { [K in ProcessorSetting]: (id: number, value: ProcessorSettings[K]) => RequestType } = {
  scaleMultiplier: (id, value) => ({ case: 'setScaleMultiplier', value: { id, value, writeMode: MEMORY } }),
  scaleDivisor: (id, value) => ({ case: 'setScaleDivisor', value: { id, value, writeMode: MEMORY } }),
  rotationDegrees: (id, value) => ({ case: 'setRotation', value: { id, value, writeMode: MEMORY } }),
  xInvert: (id, invert) => ({ case: 'setXInvert', value: { id, invert, writeMode: MEMORY } }),
  yInvert: (id, invert) => ({ case: 'setYInvert', value: { id, invert, writeMode: MEMORY } }),
  xySwapEnabled: (id, enabled) => ({ case: 'setXySwapEnabled', value: { id, enabled, writeMode: MEMORY } }),
  xyToScrollEnabled: (id, enabled) => ({ case: 'setXyToScrollEnabled', value: { id, enabled, writeMode: MEMORY } }),
  tempLayerEnabled: (id, enabled) => ({ case: 'setTempLayerEnabled', value: { id, enabled, writeMode: MEMORY } }),
  tempLayerLayer: (id, layer) => ({ case: 'setTempLayerLayer', value: { id, layer, writeMode: MEMORY } }),
  tempLayerActivationDelayMs: (id, activationDelayMs) => ({
    case: 'setTempLayerActivationDelay',
    value: { id, activationDelayMs, writeMode: MEMORY },
  }),
  tempLayerDeactivationDelayMs: (id, deactivationDelayMs) => ({
    case: 'setTempLayerDeactivationDelay',
    value: { id, deactivationDelayMs, writeMode: MEMORY },
  }),
  activeLayers: (id, layers) => ({ case: 'setActiveLayers', value: { id, layers, writeMode: MEMORY } }),
}

/** No keyboard has this many; the bound only stops a firmware that never reports "not found". */
const MAX_PROCESSORS = 32

/** The firmware paces list notifications from a low-priority queue; this is generous for a handful. */
const LIST_TIMEOUT_MS = 3000

export class RipApi {
  private readonly channel: SubsystemChannel
  private readonly call: ReturnType<typeof oneofCaller<rip.Request, rip.Response>>
  constructor(channel: SubsystemChannel) {
    this.channel = channel
    this.call = oneofCaller({ channel, subsystem: RIP_IDENTIFIER, prefix: PREFIX, request: rip.RequestSchema, response: rip.ResponseSchema })
  }

  /**
   * The list request answers with nothing and sends each processor as a notification. That is the
   * only complete source: the get request leaves out `xy_swap_enabled` and `xy_to_scroll_enabled`.
   * Get is still used first, to learn how many notifications to wait for.
   */
  async listProcessors(): Promise<Processor[]> {
    const count = await this.countProcessors()
    if (count === 0) return []

    const received = new Map<number, Processor>()
    let complete!: () => void
    const all = new Promise<void>((resolve) => void (complete = resolve))
    const unsubscribe = this.channel.onNotification((payload) => {
      const { notificationType } = fromBinary(rip.NotificationSchema, payload)
      if (notificationType.case !== 'inputProcessorChanged' || !notificationType.value.processor) return
      received.set(notificationType.value.processor.id, notificationType.value.processor)
      if (received.size >= count) complete()
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await this.call({ case: 'listInputProcessors', value: {} })
      const timedOut = new Promise<void>((resolve) => void (timer = setTimeout(resolve, LIST_TIMEOUT_MS)))
      await Promise.race([all, timedOut])
    } finally {
      clearTimeout(timer)
      unsubscribe()
    }
    if (received.size < count) throw new SubsystemError(RIP_IDENTIFIER, PREFIX, `the keyboard listed ${received.size} of ${count} processors`)
    return [...received.values()].sort((left, right) => left.id - right.id)
  }

  async getProcessor(id: number): Promise<Processor | null> {
    return (await this.listProcessors()).find((processor) => processor.id === id) ?? null
  }

  private async countProcessors(): Promise<number> {
    for (let id = 0; id < MAX_PROCESSORS; id++) {
      const response = await refusedAsNull(this.call({ case: 'getInputProcessor', value: { id } }))
      if (response?.case !== 'getInputProcessor') return id
    }
    return MAX_PROCESSORS
  }

  async set<K extends ProcessorSetting>(id: number, setting: K, value: ProcessorSettings[K]): Promise<void> {
    await this.call(SETTERS[setting](id, value))
  }

  /** Back to the values the firmware was built with, discarding what was saved. */
  async reset(id: number): Promise<void> {
    await this.call({ case: 'resetInputProcessor', value: { id } })
  }

  async saveAll(): Promise<void> {
    await this.call({ case: 'saveAllSettings', value: {} })
  }

  async discardAll(): Promise<void> {
    await this.call({ case: 'discardAllSettings', value: {} })
  }

}
