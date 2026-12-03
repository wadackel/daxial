// @vitest-environment jsdom
import { fromBinary } from '@bufbuild/protobuf'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import * as daxSettings from '../gen/dax/settings/settings_pb.js'
import * as studio from '../gen/studio_pb.js'
import { FrameDecoder } from '../rpc/framing'
import { DAX_ENCODER_IDENTIFIER } from '../subsystems/dax-encoder'
import { DAX_POINTER_IDENTIFIER } from '../subsystems/dax-pointer'
import { DAX_SETTINGS_IDENTIFIER } from '../subsystems/dax-settings'
import { DAX_TRACKBALL_IDENTIFIER } from '../subsystems/dax-trackball'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'

/**
 * A connected app, and how many requests the settings subsystem has had so far. Reading the gestures
 * is a few pages of its list, so their number says how often the gestures were read. The encoder
 * bindings, the pointer modes and the sensor's resolution are read from the same subsystem, by the
 * store rather than a screen, so their requests are not counted.
 */
async function connect() {
  const model = fromSnapshot(snapshot as DeviceSnapshot)
  const subsystems = defaultFakeSubsystems(model)
  const settings = subsystems.findIndex((subsystem) => subsystem.identifier === DAX_SETTINGS_IDENTIFIER)
  const inner = createFakeKeyboard(model, subsystems)
  const decoder = new FrameDecoder()
  const forward = inner.writable.getWriter()
  let requests = 0
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      for (const frame of decoder.push(chunk)) {
        const { subsystem } = fromBinary(studio.RequestSchema, frame)
        if (subsystem.case !== 'custom' || subsystem.value.requestType.case !== 'call') continue
        const { subsystemIndex, payload } = subsystem.value.requestType.value
        if (subsystemIndex !== settings) continue
        const { requestType } = fromBinary(daxSettings.RequestSchema, payload)
        if (!requestType.value || !('owner' in requestType.value) || !KEPT_BY_STORE.has(requestType.value.owner)) requests++
      }
      await forward.write(chunk)
    },
  })
  const store = new KeyboardStore()
  const user = userEvent.setup()
  render(<App store={store} connectors={[{ id: 'fake', label: 'Fake keyboard', description: 'In memory', open: async () => ({ ...inner, writable }) }]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  /** Once the keyboard has nothing left to answer. */
  const settled = async () => {
    await store.settled()
    return requests
  }
  return { user, settled }
}

const KEPT_BY_STORE = new Set([DAX_ENCODER_IDENTIFIER, DAX_POINTER_IDENTIFIER, DAX_TRACKBALL_IDENTIFIER])

afterEach(cleanup)

describe('what several screens read from the keyboard', () => {
  it('is not read again by a screen that opens when nothing was written since', async () => {
    const { user, settled } = await connect()
    const atConnect = await settled()
    expect(atConnect).toBeGreaterThan(0)

    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    await screen.findByRole('navigation', { name: 'Gesture sets' })
    expect(await settled()).toBe(atConnect)

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('navigation', { name: 'Macros' })
    expect(await settled()).toBe(atConnect)
  })

  it('is read once after a write, and once after a save, whoever shows it', async () => {
    const { user, settled } = await connect()
    const oneRead = await settled()
    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    await user.click(await screen.findByRole('button', { name: 'Recognition' }))
    const stroke = screen.getByRole('spinbutton', { name: 'Stroke length' })
    await user.clear(stroke)
    await user.type(stroke, '450{Enter}')
    await screen.findByText('Unsaved changes')
    // The write itself, then the screen reading what it left.
    const afterWrite = await settled()
    expect(afterWrite).toBe(oneRead + 1 + oneRead)

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('navigation', { name: 'Macros' })
    expect(await settled()).toBe(afterWrite)

    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    // The save, then one read for every screen.
    expect(await settled()).toBe(afterWrite + 1 + oneRead)
  })
})
