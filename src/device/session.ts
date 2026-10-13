import { MetaError, RpcClient, type RpcClientOptions } from '../rpc/client'
import { StudioApi } from '../rpc/studio'
import type { Transport } from '../rpc/transport'
import type { SubsystemChannel } from '../subsystems/channel'
import { RSR_IDENTIFIER, RsrApi } from '../subsystems/rsr'

export interface DeviceIdentity {
  name: string
  /** Hex of the hardware id. Stable per unit, so it keys anything stored per keyboard. */
  serialNumber: string
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/**
 * One connected keyboard. Custom subsystem indexes differ per build, so they
 * are resolved here once and callers only ever name a subsystem by identifier.
 */
export class DeviceSession {
  readonly client: RpcClient
  readonly studio: StudioApi
  readonly identity: DeviceIdentity
  private readonly subsystemIndexes: Map<string, number>
  private readonly subsystemListeners = new Map<number, Set<(payload: Uint8Array) => void>>()

  private constructor(client: RpcClient, identity: DeviceIdentity, subsystemIndexes: Map<string, number>) {
    this.client = client
    this.studio = new StudioApi(client)
    this.identity = identity
    this.subsystemIndexes = subsystemIndexes
    client.onNotification(({ subsystem }) => {
      if (subsystem.case !== 'custom' || subsystem.value.notificationType.case !== 'customNotification') return
      const { subsystemIndex, payload } = subsystem.value.notificationType.value
      for (const listener of this.subsystemListeners.get(subsystemIndex) ?? []) listener(payload)
    })
  }

  static async open(transport: Transport, options?: RpcClientOptions): Promise<DeviceSession> {
    const client = new RpcClient(transport, options)
    try {
      const studio = new StudioApi(client)
      const info = await studio.getDeviceInfo()
      // Stock ZMK has no custom subsystems and refuses the request; any other failure is a real one.
      const subsystems = await studio.listCustomSubsystems().catch((error) => {
        if (error instanceof MetaError) return []
        throw error
      })
      const indexes = new Map(subsystems.map((subsystem) => [subsystem.identifier, subsystem.index]))
      return new DeviceSession(client, { name: info.name, serialNumber: toHex(info.serialNumber) }, indexes)
    } catch (error) {
      await client.close()
      throw error
    }
  }

  get subsystemIdentifiers(): string[] {
    return [...this.subsystemIndexes.keys()]
  }

  /** The build-specific index of a subsystem, for requests that name another subsystem by index. */
  subsystemIndex(identifier: string): number | null {
    return this.subsystemIndexes.get(identifier) ?? null
  }

  /** Null when the firmware was built without that subsystem. */
  subsystem(identifier: string): SubsystemChannel | null {
    const index = this.subsystemIndexes.get(identifier)
    if (index === undefined) return null
    return {
      call: (payload) => this.studio.callCustom(index, payload),
      onNotification: (listener) => {
        const listeners = this.subsystemListeners.get(index) ?? new Set()
        this.subsystemListeners.set(index, listeners)
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }

  /** Null when the firmware was built without the runtime sensor rotate module. */
  get rsr(): RsrApi | null {
    const channel = this.subsystem(RSR_IDENTIFIER)
    return channel ? new RsrApi(channel) : null
  }

  close(): Promise<void> {
    return this.client.close()
  }
}
