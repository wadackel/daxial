import { clone, create, equals, fromBinary, toBinary } from '@bufbuild/protobuf'
import * as behaviors from '../gen/behaviors_pb.js'
import * as core from '../gen/core_pb.js'
import * as custom from '../gen/custom_pb.js'
import * as keymap from '../gen/keymap_pb.js'
import { ErrorConditions, ResponseSchema as MetaResponseSchema } from '../gen/meta_pb.js'
import * as studio from '../gen/studio_pb.js'
import type { KeyboardSeed } from '../device/snapshot'
import { encodeFrame, FrameDecoder } from '../rpc/framing'
import type { Transport } from '../rpc/transport'
import { defaultFakeSubsystems, type FakeSubsystem } from '../subsystems/fakes'

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))

type ResponseBody = studio.RequestResponse['subsystem']

export interface FakeDevice {
  /** A new connection to the same keyboard, as when a port is opened again. */
  connect(): Transport
  /** What a power cycle does: what was not saved is gone from the keymap and from every subsystem that implements `restart`. */
  restart(): void
}

/**
 * An in-memory keyboard that speaks framed Studio RPC, seeded from a snapshot.
 * It mirrors the firmware's storage rules: keymap edits stay in RAM until
 * saved. Custom subsystems are plugged in and get the index of their position.
 */
export function createFakeKeyboard(seed: KeyboardSeed, subsystems: FakeSubsystem[] = defaultFakeSubsystems(seed)): Transport {
  return createFakeDevice(seed, subsystems).connect()
}

/** The keyboard behind `createFakeKeyboard`, kept so that it can be connected to again after a restart. */
export function createFakeDevice(seed: KeyboardSeed, subsystems: FakeSubsystem[] = defaultFakeSubsystems(seed)): FakeDevice {
  const saved = clone(keymap.KeymapSchema, seed.keymap)
  let working = clone(keymap.KeymapSchema, seed.keymap)
  // Layer names follow the firmware's separate bookkeeping: they never count as unsaved, and a discard
  // restores only names that were saved at some point, leaving a never-saved rename in place.
  const savedNames = new Map<number, string>()
  const renamed = new Set<number>()
  const behaviorIds = new Set(seed.behaviors.map((behavior) => behavior.id))

  // The connection opened last; an earlier one is closed by then, as a real port is before it opens again.
  let output!: ReadableStreamDefaultController<Uint8Array>
  const send = (type: studio.Response['type']) =>
    output.enqueue(encodeFrame(toBinary(studio.ResponseSchema, create(studio.ResponseSchema, { type }))))

  const bindingsOf = (map: keymap.Keymap) =>
    create(keymap.KeymapSchema, { layers: map.layers.map(({ id, bindings }) => ({ id, bindings })) })
  const isUnsaved = () => !equals(keymap.KeymapSchema, bindingsOf(saved), bindingsOf(working))

  const mutateKeymap = (mutate: () => void) => {
    const before = isUnsaved()
    mutate()
    const after = isUnsaved()
    if (before === after) return
    const notification = create(keymap.NotificationSchema, {
      notificationType: { case: 'unsavedChangesStatusChanged', value: after },
    })
    queueMicrotask(() =>
      send({ case: 'notification', value: create(studio.NotificationSchema, { subsystem: { case: 'keymap', value: notification } }) }),
    )
  }

  const simpleError = (condition: ErrorConditions): ResponseBody => ({
    case: 'meta',
    value: create(MetaResponseSchema, { responseType: { case: 'simpleError', value: condition } }),
  })

  const handleCore = (request: core.Request): core.Response['responseType'] | null => {
    switch (request.requestType.case) {
      case 'getDeviceInfo': {
        const info = { name: seed.identity.name, serialNumber: fromHex(seed.identity.serialNumber) }
        return { case: 'getDeviceInfo', value: create(core.GetDeviceInfoResponseSchema, info) }
      }
      case 'getLockState':
        return { case: 'getLockState', value: core.LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED }
      case 'lock':
      case 'resetSettings':
      case undefined:
        return null
    }
  }

  const handleBehaviors = (request: behaviors.Request): behaviors.Response['responseType'] | null => {
    switch (request.requestType.case) {
      case 'listAllBehaviors': {
        const list = { behaviors: seed.behaviors.map((behavior) => behavior.id) }
        return { case: 'listAllBehaviors', value: create(behaviors.ListAllBehaviorsResponseSchema, list) }
      }
      case 'getBehaviorDetails': {
        const { behaviorId } = request.requestType.value
        const details = seed.behaviors.find((behavior) => behavior.id === behaviorId)
        return details ? { case: 'getBehaviorDetails', value: details } : null
      }
      case undefined:
        return null
    }
  }

  const setLayerBinding = (request: keymap.SetLayerBindingRequest): keymap.SetLayerBindingResponse => {
    const layer = working.layers.find((candidate) => candidate.id === request.layerId)
    if (!layer || request.keyPosition < 0 || request.keyPosition >= layer.bindings.length) {
      return keymap.SetLayerBindingResponse.SET_LAYER_BINDING_RESP_INVALID_LOCATION
    }
    const binding = request.binding ?? create(keymap.BehaviorBindingSchema)
    if (!behaviorIds.has(binding.behaviorId)) return keymap.SetLayerBindingResponse.SET_LAYER_BINDING_RESP_INVALID_BEHAVIOR
    mutateKeymap(() => void (layer.bindings[request.keyPosition] = clone(keymap.BehaviorBindingSchema, binding)))
    return keymap.SetLayerBindingResponse.SET_LAYER_BINDING_RESP_OK
  }

  const notifyUnsaved = () => {
    const notification = create(keymap.NotificationSchema, {
      notificationType: { case: 'unsavedChangesStatusChanged', value: true },
    })
    queueMicrotask(() =>
      send({ case: 'notification', value: create(studio.NotificationSchema, { subsystem: { case: 'keymap', value: notification } }) }),
    )
  }

  const setLayerProps = (request: keymap.SetLayerPropsRequest): keymap.SetLayerPropsResponse => {
    if (request.name === '') return keymap.SetLayerPropsResponse.SET_LAYER_PROPS_RESP_OK
    const layer = working.layers.find((candidate) => candidate.id === request.layerId)
    if (!layer) return keymap.SetLayerPropsResponse.SET_LAYER_PROPS_RESP_ERR_INVALID_ID
    if (new TextEncoder().encode(request.name).length >= working.maxLayerNameLength) {
      return keymap.SetLayerPropsResponse.SET_LAYER_PROPS_RESP_ERR_GENERIC
    }
    layer.name = request.name
    renamed.add(layer.id)
    notifyUnsaved()
    return keymap.SetLayerPropsResponse.SET_LAYER_PROPS_RESP_OK
  }

  const saveNames = () => {
    for (const id of renamed) savedNames.set(id, working.layers.find((layer) => layer.id === id)?.name ?? '')
    renamed.clear()
  }

  const discardKeymap = () => {
    const names = new Map(working.layers.map((layer) => [layer.id, layer.name]))
    working = clone(keymap.KeymapSchema, saved)
    for (const layer of working.layers) layer.name = savedNames.get(layer.id) ?? names.get(layer.id) ?? layer.name
    renamed.clear()
  }

  const handleKeymap = (request: keymap.Request): keymap.Response['responseType'] | null => {
    switch (request.requestType.case) {
      case 'getKeymap':
        return { case: 'getKeymap', value: clone(keymap.KeymapSchema, working) }
      case 'getPhysicalLayouts':
        return { case: 'getPhysicalLayouts', value: seed.layouts }
      case 'setLayerBinding':
        return { case: 'setLayerBinding', value: setLayerBinding(request.requestType.value) }
      case 'checkUnsavedChanges':
        return { case: 'checkUnsavedChanges', value: isUnsaved() }
      case 'setLayerProps':
        return { case: 'setLayerProps', value: setLayerProps(request.requestType.value) }
      case 'saveChanges':
        mutateKeymap(() => void (saved.layers = clone(keymap.KeymapSchema, working).layers))
        saveNames()
        return {
          case: 'saveChanges',
          value: create(keymap.SaveChangesResponseSchema, { result: { case: 'ok', value: true } }),
        }
      case 'discardChanges':
        mutateKeymap(discardKeymap)
        return { case: 'discardChanges', value: true }
      case 'addLayer':
      case 'removeLayer':
      case 'restoreLayer':
      case 'moveLayer':
      case 'setActivePhysicalLayout':
      case undefined:
        return null
    }
  }

  const sendCustom = (subsystemIndex: number, payload: Uint8Array) => {
    const notification = create(custom.NotificationSchema, {
      notificationType: { case: 'customNotification', value: create(custom.CustomNotificationSchema, { subsystemIndex, payload }) },
    })
    queueMicrotask(() =>
      send({ case: 'notification', value: create(studio.NotificationSchema, { subsystem: { case: 'custom', value: notification } }) }),
    )
  }

  const handleCustom = (request: custom.Request): custom.Response['responseType'] | null => {
    switch (request.requestType.case) {
      case 'listCustomSubsystems': {
        const list = subsystems.map(({ identifier }, index) => ({ index, identifier }))
        return {
          case: 'listCustomSubsystems',
          value: create(custom.ListCustomSubsystemResponseSchema, { subsystems: list }),
        }
      }
      case 'call': {
        const { subsystemIndex, payload } = request.requestType.value
        const subsystem = subsystems[subsystemIndex]
        if (!subsystem) return null
        const reply = subsystem.handle(payload, (notification) => sendCustom(subsystemIndex, notification))
        return { case: 'call', value: create(custom.CallResponseSchema, { subsystemIndex, payload: reply }) }
      }
      case undefined:
        return null
    }
  }

  const handle = (request: studio.Request): ResponseBody => {
    const { subsystem } = request
    switch (subsystem.case) {
      case 'core': {
        const responseType = handleCore(subsystem.value)
        return responseType
          ? { case: 'core', value: create(core.ResponseSchema, { responseType }) }
          : simpleError(ErrorConditions.RPC_NOT_FOUND)
      }
      case 'behaviors': {
        const responseType = handleBehaviors(subsystem.value)
        return responseType
          ? { case: 'behaviors', value: create(behaviors.ResponseSchema, { responseType }) }
          : simpleError(ErrorConditions.RPC_NOT_FOUND)
      }
      case 'keymap': {
        const responseType = handleKeymap(subsystem.value)
        return responseType
          ? { case: 'keymap', value: create(keymap.ResponseSchema, { responseType }) }
          : simpleError(ErrorConditions.RPC_NOT_FOUND)
      }
      case 'custom': {
        const responseType = handleCustom(subsystem.value)
        return responseType
          ? { case: 'custom', value: create(custom.ResponseSchema, { responseType }) }
          : simpleError(ErrorConditions.RPC_NOT_FOUND)
      }
      case undefined:
        return simpleError(ErrorConditions.RPC_NOT_FOUND)
    }
  }

  const connect = (): Transport => {
    let own!: ReadableStreamDefaultController<Uint8Array>
    const readable = new ReadableStream<Uint8Array>({ start: (controller) => void (output = own = controller) })
    const decoder = new FrameDecoder()
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        for (const frame of decoder.push(chunk)) {
          const request = fromBinary(studio.RequestSchema, frame)
          const response = create(studio.RequestResponseSchema, { requestId: request.requestId, subsystem: handle(request) })
          send({ case: 'requestResponse', value: response })
        }
      },
    })

    let closed = false
    return {
      label: `fake:${seed.identity.name}`,
      readable,
      writable,
      close: async () => {
        if (closed) return
        closed = true
        own.close()
      },
    }
  }

  const restart = () => {
    working = clone(keymap.KeymapSchema, saved)
    renamed.clear()
    for (const subsystem of subsystems) subsystem.restart?.()
  }
  for (const subsystem of subsystems) subsystem.bindRestart?.(restart)

  return { connect, restart }
}
