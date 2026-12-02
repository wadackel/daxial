// @vitest-environment jsdom
import { create, fromBinary } from '@bufbuild/protobuf'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { withoutMacros } from '../../test/seeds'
import * as studio from '../gen/studio_pb.js'
import { MacroDetailSchema } from '../gen/dax/macro/macro_pb.js'
import { FrameDecoder } from '../rpc/framing'
import { ConnectCancelled } from '../rpc/transport'
import { MacroSource } from '../subsystems/dax-macro'
import { DAX_SETTINGS_IDENTIFIER } from '../subsystems/dax-settings'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { createMacro } from './macro-test-helpers'

const fake = (overrides: Partial<ReturnType<typeof fromSnapshot>> = {}): Connector => ({
  id: 'fake',
  label: 'Fake keyboard',
  description: 'In memory',
  open: async () => createFakeKeyboard({ ...withoutMacros(fromSnapshot(snapshot as DeviceSnapshot)), ...overrides }),
})

const bare: Connector = {
  id: 'bare',
  label: 'Fake keyboard',
  description: 'No custom subsystems',
  open: async () => createFakeKeyboard(withoutMacros(fromSnapshot(snapshot as DeviceSnapshot)), []),
}

async function connect(connector: Connector = fake()) {
  const user = userEvent.setup()
  render(<App store={new KeyboardStore()} connectors={[connector]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  return user
}

/** A connected app on the Trackball screen's base speed, and how many requests the settings registry has had so far. */
async function connectCounting() {
  const model = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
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
        if (subsystem.case === 'custom' && subsystem.value.requestType.case === 'call' && subsystem.value.requestType.value.subsystemIndex === settings) requests++
      }
      await forward.write(chunk)
    },
  })
  const store = new KeyboardStore()
  const user = userEvent.setup()
  render(<App store={store} connectors={[{ id: 'fake', label: 'Fake keyboard', description: 'In memory', open: async () => ({ ...inner, writable }) }]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  await user.click(screen.getByRole('tab', { name: 'Trackball' }))
  await user.click(await screen.findByRole('button', { name: /^Base speed/ }))
  const base = await screen.findByRole('main', { name: 'Base speed' })
  await within(base).findByRole('slider', { name: 'Point 1' })
  const settled = async () => {
    await store.settled()
    return requests
  }
  return { user, base, settled }
}

afterEach(cleanup)

describe('App', () => {
  it('shows why a connection failed and stays on the connect screen', async () => {
    const user = userEvent.setup()
    const failing: Connector = { ...fake(), open: async () => Promise.reject(new Error('Could not open the serial port.')) }
    render(<App store={new KeyboardStore()} connectors={[failing]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not open the serial port.')
  })

  it('stays on the connect screen without a complaint when the port chooser was closed', async () => {
    const user = userEvent.setup()
    const cancelled: Connector = { ...fake(), open: async () => Promise.reject(new ConnectCancelled()) }
    render(<App store={new KeyboardStore()} connectors={[cancelled]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /Fake keyboard/ })).toHaveProperty('disabled', false))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not offer a connector that cannot work in this browser', () => {
    render(<App store={new KeyboardStore()} connectors={[{ ...fake(), unavailable: 'No Web Serial here.' }]} />)
    expect(screen.getByRole('button', { name: 'Fake keyboard', description: 'No Web Serial here.' })).toHaveProperty('disabled', true)
  })

  it('draws every key of the selected layer and follows the layer list', async () => {
    const user = await connect()
    const keys = screen.getByRole('group', { name: 'Keys' })
    expect(within(keys).getAllByRole('button')).toHaveLength(44)
    expect(within(keys).getByRole('button', { name: 'Key 1: Q' })).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Layer 3' }))
    expect(within(keys).queryByRole('button', { name: 'Key 1: Q' })).toBeNull()
  })

  it('applies a picked key at once, marks the keymap unsaved, and reverts on discard', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Key 1: Q' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search keys' }), 'esc')
    await user.click(screen.getByRole('button', { name: 'Esc' }))

    expect(await screen.findByRole('button', { name: 'Key 1: Esc' })).toBeDefined()
    expect(await screen.findByText('Unsaved changes')).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(await screen.findByRole('button', { name: 'Key 1: Q' })).toBeDefined()
    expect(await screen.findByText('All changes saved')).toBeDefined()
  })

  it('adds a modifier to the selected key and keeps the edit after saving', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Key 1: Q' }))
    await user.click(screen.getByRole('button', { name: 'Left GUI' }))
    expect(await screen.findByRole('button', { name: 'Key 1: ⌘Q' })).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('All changes saved')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Key 1: ⌘Q' })).toBeDefined()
  })

  it('switches a key to another behavior with valid default parameters', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Key 1: Q' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Momentary Layer')
    expect(await screen.findByRole('button', { name: 'Key 1: Layer 0, Hold' })).toBeDefined()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Layer' }), 'Layer 4')
    expect(await screen.findByRole('button', { name: 'Key 1: Layer 4, Hold' })).toBeDefined()
  })

  it('applies an encoder binding at once, marks it unsaved, and warns about a tap too short to scroll', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Encoders' }))
    const cell = () => screen.getByRole('button', { name: /^Left encoder, Layer 2, Clockwise/ })
    await user.click(cell())
    expect(screen.queryByRole('button', { name: 'Write to keyboard' })).toBeNull()

    const tap = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(tap)
    await user.type(tap, '10{Enter}')
    await screen.findByRole('button', { name: /^Left encoder, Layer 2, Clockwise.*held 10 ms.*not saved yet/ })
    expect(screen.getByText(/Below 16 ms/)).toBeDefined()
    expect(screen.getByText('Unsaved changes')).toBeDefined()

    await user.clear(tap)
    await user.type(tap, '30{Enter}')
    await screen.findByRole('button', { name: /^Left encoder, Layer 2, Clockwise.*held 30 ms/ })
    expect(screen.queryByText(/Below 16 ms/)).toBeNull()
  })

  it('shows the picker for the newly selected key, not the previous one', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Key 1: Q' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search keys' }), 'esc')
    await user.click(screen.getByRole('button', { name: 'Key 0: Tab' }))
    expect(screen.getByRole('searchbox', { name: 'Search keys' })).toHaveProperty('value', '')
    const choices = screen.getByRole('group', { name: 'Key choices' })
    expect(within(choices).getByRole('button', { name: 'Tab' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('shows the real value again after a number the keyboard would not accept', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Encoders' }))
    await user.click(screen.getByRole('button', { name: /^Left encoder, Layer 2, Clockwise/ }))
    const tap = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(tap)
    expect(tap.getAttribute('aria-invalid')).toBe('true')
    await user.tab()
    expect(tap).toHaveProperty('value', '20')

    await user.clear(tap)
    await user.type(tap, '5000')
    expect(screen.getByText('A whole number between 0 and 1000')).toBeDefined()
    // A refused number stays with its reason, and is not written.
    await user.tab()
    expect(tap).toHaveProperty('value', '5000')
    expect(tap.getAttribute('aria-invalid')).toBe('true')
    // Escape puts the real value back.
    await user.click(tap)
    await user.keyboard('{Escape}')
    expect(tap).toHaveProperty('value', '20')
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })

  it('renames the selected layer and offers to save it', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Layer 2' }))
    await user.click(screen.getByRole('button', { name: 'Rename this layer' }))
    const field = screen.getByRole('textbox', { name: 'Layer name' })
    await user.type(field, 'Symbols{Enter}')
    expect(await screen.findByRole('button', { name: 'Symbols' })).toBeDefined()
    expect(await screen.findByText('Unsaved changes')).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('All changes saved')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Symbols' })).toBeDefined()
  })

  it('applies a trackball setting at once and lets the shared Discard undo it', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    const pointer = await screen.findByRole('region', { name: 'Pointer' })
    const invertY = within(pointer).getByRole('checkbox', { name: 'Reverse up-down' })
    expect(invertY).toHaveProperty('checked', false)
    expect(within(pointer).getByRole('checkbox', { name: 'Swap left-right with up-down' })).toHaveProperty('checked', true)

    await user.click(invertY)
    await screen.findByText('Unsaved changes')
    expect(within(screen.getByRole('region', { name: 'Pointer' })).getByRole('checkbox', { name: 'Reverse up-down' })).toHaveProperty('checked', true)

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() =>
      expect(within(screen.getByRole('region', { name: 'Pointer' })).getByRole('checkbox', { name: 'Reverse up-down' })).toHaveProperty('checked', false),
    )
  })

  it('changes the base pointer speed within its range, and resets it to the firmware default until Discard', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await screen.findByRole('button', { name: /^Base speed/ }))
    const shown = () => within(screen.getByRole('main', { name: 'Base speed' }))
    const speed = () => within(screen.getByRole('region', { name: 'Base speed' })).getByRole('spinbutton', { name: 'Speed' })
    // The firmware's default: flat at today's 1400 CPI.
    expect((await within(await screen.findByRole('main', { name: 'Base speed' })).findByRole('slider', { name: 'Point 1' })).getAttribute('aria-valuetext')).toBe('1400 CPI at 0.0 cm/s')
    await user.click(shown().getByRole('slider', { name: 'Point 1' }))
    expect(speed()).toHaveProperty('value', '1400')

    await user.clear(speed())
    await user.type(speed(), '99{Enter}')
    expect(speed().getAttribute('aria-invalid')).toBe('true')
    await user.clear(speed())
    await user.type(speed(), '1800{Enter}')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1800'))
    expect(screen.getByRole('button', { name: /^Base speed\s*1800 CPI/ })).toBeDefined()

    // A reset waits for Save like any other edit, so it asks nothing and Discard takes it back.
    await user.click(shown().getByRole('button', { name: 'Reset' }))
    await screen.findByText('Unsaved changes')
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1400'))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1800'))

    await user.click(shown().getByRole('button', { name: 'Reset' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1400'))
    // Nothing is written any more, so there is nothing left to reset.
    expect(shown().queryByRole('button', { name: 'Reset' })).toBeNull()
  })

  it('writes nothing while a point is dragged, and once when it is let go', async () => {
    const { base, settled } = await connectCounting()
    const point = within(base).getByRole('slider', { name: 'Point 1' })
    const graph = within(base).getByRole('group', { name: 'Pointer speed of the base speed' })
    const before = await settled()
    const pointerSettings = (snapshot as DeviceSnapshot).settings!.find(({ owner }) => owner === 'dax_pointer')!.settings.reduce((count, setting) => count + setting.defaults.length, 0)
    fireEvent.pointerDown(point, { pointerId: 1, clientX: 46, clientY: 200 })
    for (const clientY of [180, 160, 140, 120]) fireEvent.pointerMove(graph, { pointerId: 1, clientX: 46, clientY })
    expect(await settled()).toBe(before)
    fireEvent.pointerUp(graph, { pointerId: 1 })
    await screen.findByText('Unsaved changes')
    // The write, and the read back that follows every write: the pointer settings come in pages of 16.
    expect(await settled()).toBe(before + 1 + Math.ceil(pointerSettings / 16))
    expect(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('slider', { name: 'Point 1' }).getAttribute('aria-valuetext')).not.toBe('1400 CPI at 0.0 cm/s')
  })

  it('moves a point with the arrow keys, adds and deletes points, flattens the curve and steps back with Undo', async () => {
    const { user, base } = await connectCounting()
    const point = (index: number) => within(screen.getByRole('main', { name: 'Base speed' })).getByRole('slider', { name: `Point ${index}` })
    const inspector = () => within(screen.getByRole('region', { name: 'Base speed' }))
    point(1).focus()
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}')
    await vi.waitFor(() => expect(point(1).getAttribute('aria-valuetext')).toBe('1500 CPI at 0.0 cm/s'))
    await user.click(inspector().getByRole('button', { name: 'Add a point' }))
    await vi.waitFor(() => expect(point(2).getAttribute('aria-valuetext')).toBe('1500 CPI at 10.0 cm/s'))
    // The new point is selected, and its fields nudge it by a step.
    await user.click(inspector().getByRole('button', { name: 'Speed: up by 10 CPI' }))
    await vi.waitFor(() => expect(point(2).getAttribute('aria-valuetext')).toBe('1510 CPI at 10.0 cm/s'))
    await user.click(inspector().getByRole('button', { name: 'At ball speed: up by 0.5 cm/s' }))
    await vi.waitFor(() => expect(point(2).getAttribute('aria-valuetext')).toBe('1510 CPI at 10.5 cm/s'))
    expect(within(base).getByRole('button', { name: 'No acceleration' })).toHaveProperty('disabled', false)

    await user.click(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(point(2).getAttribute('aria-valuetext')).toBe('1510 CPI at 10.0 cm/s'))
    await user.click(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('button', { name: 'No acceleration' }))
    await vi.waitFor(() => expect(within(screen.getByRole('main', { name: 'Base speed' })).queryByRole('slider', { name: 'Point 2' })).toBeNull())
    await user.click(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(point(2).getAttribute('aria-valuetext')).toBe('1510 CPI at 10.0 cm/s'))

    // Undo steps back only the curve shown: the scroll curve has nothing to undo.
    await user.click(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('radio', { name: 'Scroll' }))
    expect(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('button', { name: 'Undo' })).toHaveProperty('disabled', true)
    await user.click(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('radio', { name: 'Pointer' }))
    expect(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('button', { name: 'Undo' })).toHaveProperty('disabled', false)

    point(2).focus()
    await user.click(inspector().getByRole('button', { name: 'Delete point' }))
    await vi.waitFor(() => expect(within(screen.getByRole('main', { name: 'Base speed' })).queryByRole('slider', { name: 'Point 2' })).toBeNull())

    // Discard takes every edit back, and leaves nothing to step back to.
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(point(1).getAttribute('aria-valuetext')).toBe('1400 CPI at 0.0 cm/s'))
    expect(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('button', { name: 'Undo' })).toHaveProperty('disabled', true)
  })

  it('gives a mode a curve of its own starting from the base one, keeps it saved, and shows it in the list', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await screen.findByRole('button', { name: /^Scroll/ }))
    const main = () => within(screen.getByRole('main', { name: 'Mode Scroll' }))
    expect(screen.getByRole('button', { name: /^Scroll\s*base speed · on Layer 6/ })).toBeDefined()
    await user.click(main().getByRole('radio', { name: 'Scroll' }))
    // Without a curve of its own, the mode shows the base one dashed, with no point to move.
    expect(main().queryByRole('slider')).toBeNull()
    await user.click(main().getByRole('checkbox', { name: 'Own scroll speed' }))
    await vi.waitFor(() => expect(main().getByRole('slider', { name: 'Point 1' }).getAttribute('aria-valuetext')).toBe('21.9 steps/in at 0.0 cm/s'))
    main().getByRole('slider', { name: 'Point 1' }).focus()
    await user.keyboard('{ArrowDown}')
    await vi.waitFor(() => expect(main().getByRole('slider', { name: 'Point 1' }).getAttribute('aria-valuetext')).toBe('21.4 steps/in at 0.0 cm/s'))
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(screen.getByRole('button', { name: /^Scroll\s*21\.4 steps\/in · on Layer 6/ })).toBeDefined()
    // The base speed stays as it was.
    expect(screen.getByRole('button', { name: /^Base speed\s*1400 CPI/ })).toBeDefined()

    // Turning it off leaves the speed to the base curve again.
    await user.click(main().getByRole('checkbox', { name: 'Own scroll speed' }))
    await vi.waitFor(() => expect(main().queryByRole('slider')).toBeNull())
  })

  it('shows where the ball\'s speed falls on the curve, and turns the reports off when the screen is left', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await screen.findByRole('button', { name: /^Base speed/ }))
    // The fake keyboard plays a roll as the reports are turned on.
    await screen.findByText('Ball at 8.0 cm/s gives 1400 CPI.')
    expect(document.querySelectorAll('.curve-live')).toHaveLength(3)
    await user.click(within(screen.getByRole('main', { name: 'Base speed' })).getByRole('radio', { name: 'Scroll' }))
    expect(screen.getByText('Ball at 8.0 cm/s gives 1400 CPI, from the base pointer speed.')).toBeDefined()
    expect(document.querySelectorAll('.curve-live')).toHaveLength(0)
  })

  it('shows the gesture sets with their layers and gestures, and reverts a tuning change on discard', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    const sets = await screen.findByRole('navigation', { name: 'Gesture sets' })
    expect(within(sets).getAllByRole('button').map((button) => button.textContent)).toEqual(['Android 1', 'Browse 4', 'Mac 4', 'Recognition', 'Live view'])
    expect(screen.getByRole('button', { name: /^Gesture ←: Back$/ })).toBeDefined()

    await user.click(within(sets).getByRole('button', { name: /^Browse/ }))
    expect(screen.getAllByRole('button', { name: /^Gesture / })).toHaveLength(4)
    const applies = () => screen.getByRole('group', { name: 'While one of these layers is active' })
    expect(within(applies()).getByRole('checkbox', { name: 'Layer 9' }).getAttribute('aria-checked')).toBe('true')
    expect(within(applies()).getByRole('checkbox', { name: 'Layer 8' }).getAttribute('aria-checked')).toBe('false')
    await user.click(within(sets).getByRole('button', { name: /^Mac/ }))
    expect(within(applies()).getByRole('checkbox', { name: 'Layer 8' }).getAttribute('aria-checked')).toBe('true')

    await user.click(within(sets).getByRole('button', { name: 'Recognition' }))
    const stroke = screen.getByRole('spinbutton', { name: 'Stroke length' })
    await user.clear(stroke)
    await user.type(stroke, '450{Enter}')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Stroke length' })).toHaveProperty('value', '300'))
  })

  it('adds a gesture, extends its pattern, and keeps it after saving', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    await user.click(within(await screen.findByRole('navigation', { name: 'Gesture sets' })).getByRole('button', { name: /^Android/ }))
    await user.click(screen.getByRole('button', { name: 'Add gesture' }))
    const editor = await screen.findByRole('region', { name: 'Gesture' })
    await vi.waitFor(() => expect(within(editor).getByRole('heading', { level: 2 }).textContent).toBe('Up'))

    expect(within(editor).getByRole('button', { name: 'Add a stroke up' })).toHaveProperty('disabled', true)
    await user.click(within(editor).getByRole('button', { name: 'Add a stroke right' }))
    await screen.findByRole('button', { name: /^Gesture ↑ →: / })

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(screen.getAllByRole('button', { name: /^Gesture / })).toHaveLength(2)

    await user.click(within(screen.getByRole('region', { name: 'Gesture' })).getByRole('button', { name: 'Remove gesture' }))
    await vi.waitFor(() => expect(screen.getAllByRole('button', { name: /^Gesture / })).toHaveLength(1))

    // One press puts it back, and the offer goes once anything else changes or is settled.
    expect(await screen.findByText('Removed the gesture ↑ →.')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(screen.getAllByRole('button', { name: /^Gesture / })).toHaveLength(2))
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    await user.click(within(screen.getByRole('region', { name: 'Gesture' })).getByRole('button', { name: 'Remove gesture' }))
    await screen.findByRole('button', { name: 'Undo' })
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
    expect(screen.getAllByRole('button', { name: /^Gesture / })).toHaveLength(2)
  })

  it('takes a pattern drawn on the trackball and shows what the keyboard recognizes', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    await user.click(within(await screen.findByRole('navigation', { name: 'Gesture sets' })).getByRole('button', { name: /^Android/ }))
    await user.click(screen.getByRole('button', { name: /^Gesture ←: / }))
    await user.click(within(screen.getByRole('region', { name: 'Gesture' })).getByRole('button', { name: 'Draw it on the trackball' }))
    await screen.findByRole('button', { name: /^Gesture ↑ →: / })
    await screen.findByText('Unsaved changes')
    expect(within(screen.getByRole('region', { name: 'Gesture' })).getByRole('button', { name: 'Draw it on the trackball' })).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Live view' }))
    await user.click(screen.getByRole('checkbox', { name: 'Show what the keyboard recognizes' }))
    const live = within(screen.getByRole('region', { name: 'Live view' }))
    await vi.waitFor(() => expect(live.getByRole('status').textContent).toContain('←'))
    expect(live.getByRole('status').textContent).toContain('Fired: ⌘[')
  })

  it('hides a feature screen the firmware has no subsystem for', async () => {
    await connect(fake({ encoders: null }))
    expect(screen.getByRole('tab', { name: 'Trackball' })).toBeDefined()
    cleanup()
    render(<App store={new KeyboardStore()} connectors={[bare]} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    expect(screen.queryByRole('tab', { name: 'Trackball' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Gestures' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Combos' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Macros' })).toBeNull()
  })

  it('lists the firmware default combos and keeps a saved change to one', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    const rail = await screen.findByRole('navigation', { name: 'Combos' })
    // Five combos, the row that starts a new one, and the shared timing.
    expect(within(rail).getAllByRole('button')).toHaveLength(7)
    expect(within(rail).getByRole('button', { name: /^to_device\s*Tab \+ B · Hold Layer 7$/ })).toBeDefined()
    expect(within(rail).getByRole('button', { name: '+ New combo' })).toBeDefined()

    const main = screen.getByRole('main')
    const editor = screen.getByRole('region', { name: 'Combo' })
    expect(within(main).getByRole('button', { name: /^Key 29:/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(editor).getByRole('heading', { name: 'Tab + B' })).toBeDefined()
    expect(within(editor).getByText('Comes with the firmware · unchanged')).toBeDefined()
    expect(within(editor).getByRole('checkbox', { name: 'Layer 1' }).getAttribute('aria-checked')).toBe('true')
    expect(within(editor).getByRole('checkbox', { name: 'Layer 2' }).getAttribute('aria-checked')).toBe('false')

    await user.click(within(main).getByRole('button', { name: /^Key 28:/ }))
    await screen.findByText('Unsaved changes')
    await screen.findByText('Comes with the firmware · changed')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'device{Enter}')
    await screen.findByRole('button', { name: /^device\s*Tab \+ B \+ V ·/ })

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /^device\s*Tab \+ B \+ V ·/ })).toBeDefined())

    // A reset waits for Save like any other edit, so Discard takes it back.
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await screen.findByRole('button', { name: /^to_device\s*Tab \+ B ·/ })
    await screen.findByText('Comes with the firmware · unchanged')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByRole('button', { name: /^device\s*Tab \+ B \+ V ·/ })
    expect(screen.getByText('All changes saved')).toBeDefined()
  })

  it('applies combo settings at once and lets the shared Discard undo them', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    const editor = await screen.findByRole('region', { name: 'Combo' })
    // The combo follows the shared timeout, so its field shows that value.
    const timeout = within(editor).getByRole('spinbutton', { name: 'Keys must land within' })
    expect(timeout).toHaveProperty('value', '50')
    expect(within(editor).getByText('Shared setting')).toBeDefined()

    await user.clear(timeout)
    await user.type(timeout, '70{Enter}')
    await screen.findByText('Only this combo')
    await user.click(screen.getByRole('checkbox', { name: 'Layer 2' }))
    await vi.waitFor(() => expect(screen.getByRole('checkbox', { name: 'Layer 2' }).getAttribute('aria-checked')).toBe('true'))
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByRole('button', { name: /^to_device\s*Tab \+ B · .*Off$/ })
    expect(screen.getByText('Unsaved changes')).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Timing' }))
    const shared = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(shared)
    await user.type(shared, '80{Enter}')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Keys must land within' })).toHaveProperty('value', '80'))

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Keys must land within' })).toHaveProperty('value', '50'))
    await user.click(await screen.findByRole('button', { name: /^to_device\s*Tab \+ B · Hold Layer 7$/ }))
    expect(screen.getByRole('checkbox', { name: 'Layer 2' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('spinbutton', { name: 'Keys must land within' })).toHaveProperty('value', '50')
    expect(screen.queryByText('Only this combo')).toBeNull()
  })

  it('adds a combo in an empty slot once two keys are picked', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    await user.click(await screen.findByRole('button', { name: '+ New combo' }))
    const main = screen.getByRole('main')
    const editor = screen.getByRole('region', { name: 'Combo' })
    const add = () => within(editor).getByRole('button', { name: 'Add combo' })
    expect(add()).toHaveProperty('disabled', true)

    await user.click(within(main).getByRole('button', { name: /^Key 1:/ }))
    expect(add()).toHaveProperty('disabled', true)
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    await user.click(within(main).getByRole('button', { name: /^Key 2:/ }))
    await user.selectOptions(within(editor).getByRole('combobox', { name: 'Behavior' }), 'Toggle Layer')
    await user.click(add())

    await screen.findByRole('button', { name: /^Unnamed\s*Q \+ W · Toggle Layer 0$/ })
    expect(within(editor).getByText('Added by you')).toBeDefined()
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })

  it('creates a macro and holds it and its steps until saved', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByText('No macros yet')

    const editor = await createMacro(user, 'hello')
    expect(within(editor).getByText('hello', { selector: 'strong' })).toBeDefined()
    expect(await screen.findByText('Unsaved changes')).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Type text' }))
    await user.type(await screen.findByRole('textbox', { name: 'Text to type' }), 'Hi there{Enter}')
    await screen.findByRole('button', { name: 'Step 1: Type “Hi there”' })
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await user.click(screen.getByRole('button', { name: 'Tap a key' }))
    await vi.waitFor(() => expect(within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem')).toHaveLength(3))
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    expect(screen.getByRole('button', { name: /^hello\s*3 steps · not saved yet$/ })).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Move step 3 up' }))
    await user.click(await screen.findByRole('button', { name: 'Step 1: Type “Hi there”' }))
    await user.click(within(screen.getByRole('region', { name: 'Step' })).getByRole('button', { name: 'Remove step' }))
    const texts = () =>
      within(screen.getByRole('list', { name: 'Steps' }))
        .getAllByRole('listitem')
        .map((item) => within(item).getAllByRole('button')[0].getAttribute('aria-label'))
    await vi.waitFor(() => expect(texts()).toHaveLength(2))
    expect(texts()[0]).toBe('Step 1: Tap A')
    expect(screen.getByText('Removed step 1.')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(texts()).toHaveLength(3))
    expect(texts()[0]).toBe('Step 1: Type “Hi there”')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    await user.click(within(screen.getByRole('region', { name: 'Step' })).getByRole('button', { name: 'Remove step' }))
    await vi.waitFor(() => expect(texts()).toHaveLength(2))
    expect(texts()[1]).toBe('Step 2: Wait 100 ms')

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /^hello\s*2 steps$/ })).toBeDefined())
    expect(texts()).toHaveLength(2)
  })

  it('takes back a new macro, a rename and the tap time on discard, and keeps a renamed macro in its slot', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'held{Enter}')
    await screen.findByRole('main', { name: 'Macro held' })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')

    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'm')
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await screen.findByRole('button', { name: 'Step 1: Wait 100 ms' })
    await user.click(screen.getByRole('button', { name: 'Timing' }))
    const tap = screen.getByRole('spinbutton', { name: 'Tap time' })
    await user.clear(tap)
    await user.type(tap, '45{Enter}')
    await screen.findByText('Unsaved changes')

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Tap time' })).toHaveProperty('value', '30'))
    expect(screen.queryByRole('button', { name: /^m\s/ })).toBeNull()

    await user.click(screen.getByRole('button', { name: /^held\s*0 steps$/ }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed{Enter}')
    const editor = await screen.findByRole('main', { name: 'Macro renamed' })
    expect(within(editor).getByText('renamed', { selector: 'strong' })).toBeDefined()
    // The thumb key of the fixture plays macro 0, held's slot, and still does after the rename.
    expect(within(editor).getByText(/Keys that play it/)).toBeDefined()

    // A key still plays it, so it cannot be deleted.
    expect(within(editor).getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    expect(await screen.findByRole('button', { name: /^held\s*0 steps$/ })).toBeDefined()
  })

  it('shows the firmware error when a macro name is refused', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    const field = await screen.findByRole('textbox', { name: 'New macro' })
    await user.type(field, 'x'.repeat(25))
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true)
    expect(screen.getByText('Too long: at most 24 characters.')).toBeDefined()

    await user.clear(field)
    await createMacro(user, 'twin')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await user.type(screen.getByRole('textbox', { name: 'New macro' }), 'twin{Enter}')
    // A name that is taken is refused in the field, before the keyboard is asked.
    expect(screen.getByText('A macro has that name already.')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('textbox', { name: 'New macro' })).toHaveProperty('value', 'twin')
  })

  it('refuses a macro name with nothing visible in it, or one that looks like a name already there', async () => {
    const user = await connect()
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    const field = await screen.findByRole('textbox', { name: 'New macro' })
    await user.type(field, ' ​ ')
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true)

    await user.clear(field)
    await createMacro(user, 'café')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await user.type(screen.getByRole('textbox', { name: 'New macro' }), 'café')
    expect(screen.getByText('A macro has that name already.')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true)
  })

  it('refuses a macro name that looks like one the keyboard came with', async () => {
    const model = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const macros = { ...model.macros!, macros: [create(MacroDetailSchema, { slot: 0, name: 'cafe\u0301', source: MacroSource.DEFAULT })] }
    const user = await connect({ ...fake(), open: async () => createFakeKeyboard({ ...model, macros }) })
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await user.click(await screen.findByRole('button', { name: '+ New macro' }))
    await user.type(screen.getByRole('textbox', { name: 'New macro' }), 'caf\u00E9')
    expect(screen.getByText('A macro has that name already.')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true)
  })

  it('explains the missing encoder screen when the firmware has no runtime encoder bindings', async () => {
    const user = await connect(fake({ encoders: null }))
    await user.click(screen.getByRole('tab', { name: 'Encoders' }))
    expect(screen.getByText(/no runtime encoder bindings/)).toBeDefined()
  })

  it('returns to the connect screen on disconnect', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('button', { name: /Fake keyboard/ })).toBeDefined()
  })
})
