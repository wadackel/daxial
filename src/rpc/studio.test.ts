import { create, toBinary } from '@bufbuild/protobuf'
import { describe, expect, it } from 'vitest'
import * as custom from '../gen/custom_pb.js'
import * as keymap from '../gen/keymap_pb.js'
import * as studio from '../gen/studio_pb.js'
import { RpcClient } from './client'
import { encodeFrame } from './framing'
import { StudioApi } from './studio'

/** A keyboard that only ever notifies. */
function notifying() {
  let output!: ReadableStreamDefaultController<Uint8Array>
  const client = new RpcClient({
    label: 'notifying',
    readable: new ReadableStream({ start: (controller) => void (output = controller) }),
    writable: new WritableStream(),
    close: async () => undefined,
  })
  const notify = async (subsystem: studio.Notification['subsystem']) => {
    const type: studio.Response['type'] = { case: 'notification', value: create(studio.NotificationSchema, { subsystem }) }
    output.enqueue(encodeFrame(toBinary(studio.ResponseSchema, create(studio.ResponseSchema, { type }))))
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { api: new StudioApi(client), notify }
}

const unsavedChanged = (value: boolean): studio.Notification['subsystem'] => ({
  case: 'keymap',
  value: create(keymap.NotificationSchema, { notificationType: { case: 'unsavedChangesStatusChanged', value } }),
})

describe('StudioApi.onUnsavedChanged', () => {
  it('passes on whether the keymap now has unsaved changes', async () => {
    const { api, notify } = notifying()
    const seen: boolean[] = []
    api.onUnsavedChanged((unsaved) => seen.push(unsaved))
    await notify(unsavedChanged(true))
    await notify(unsavedChanged(false))
    expect(seen).toEqual([true, false])
  })

  it('stays quiet for a notification that is about something else', async () => {
    const { api, notify } = notifying()
    const seen: boolean[] = []
    api.onUnsavedChanged((unsaved) => seen.push(unsaved))
    const payload = create(custom.CustomNotificationSchema, { subsystemIndex: 1, payload: Uint8Array.of(1) })
    await notify({ case: 'custom', value: create(custom.NotificationSchema, { notificationType: { case: 'customNotification', value: payload } }) })
    await notify({ case: 'keymap', value: create(keymap.NotificationSchema) })
    expect(seen).toEqual([])
  })

  it('stops once the listener is taken off', async () => {
    const { api, notify } = notifying()
    const seen: boolean[] = []
    const stop = api.onUnsavedChanged((unsaved) => seen.push(unsaved))
    await notify(unsavedChanged(true))
    stop()
    await notify(unsavedChanged(false))
    expect(seen).toEqual([true])
  })
})
