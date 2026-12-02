// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { withoutMacros } from '../../test/seeds'
import { DAX_GESTURE_IDENTIFIER, packPattern } from '../subsystems/dax-gesture'
import { defaultFakeSubsystems, type FakeSubsystem } from '../subsystems/fakes'
import { openDemoKeyboard } from '../transport/demo'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { createMacro } from './macro-test-helpers'
import { fake, connect, keys, key } from './regressions-helpers'

afterEach(cleanup)

describe('what each screen puts where', () => {
  it('goes straight to a combo, a gesture set or a macro from the commands', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'first')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'second')
    const go = async (words: string) => {
      await user.click(screen.getByRole('button', { name: 'Commands' }))
      await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), `${words}{Enter}`)
    }

    await go('to_device_left')
    expect(screen.getByRole('tab', { name: 'Combos' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('heading', { name: 'to_device_left' })).toBeDefined()

    await go('macro first')
    expect(await screen.findByRole('main', { name: 'Macro first' })).toBeDefined()

    await go('gesture set mac')
    expect(screen.getByRole('tab', { name: 'Gestures' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('heading', { name: 'Mac' })).toBeDefined()

    // Opened by its tab, a screen shows what it would have shown, not the item last jumped to.
    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    expect(await screen.findByRole('heading', { name: 'to_device' })).toBeDefined()
  })

  it('marks the turns that match the first layer, and stops once one is changed', async () => {
    const user = await connect('Encoders')
    const cell = (layer: number) => screen.getByRole('button', { name: new RegExp(`^Left encoder, Layer ${layer}, Clockwise`) })
    await screen.findByRole('button', { name: /^Left encoder, Layer 0, Clockwise/ })
    expect(cell(0).getAttribute('aria-label')).not.toContain('same as')
    expect(cell(1).getAttribute('aria-label')).toContain('same as Layer 0')
    expect(cell(3).getAttribute('aria-label')).not.toContain('same as')

    await user.click(cell(1))
    const tap = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(tap)
    await user.type(tap, '30{Enter}')
    await screen.findByRole('button', { name: /^Left encoder, Layer 1, Clockwise.*held 30 ms, not saved yet$/ })
  })

  it('renames a layer from its heading, so the layer list can shrink to its numbers', async () => {
    const user = await connect()
    const rail = screen.getByRole('navigation', { name: 'Layers' })
    expect(within(rail).getByRole('button', { name: 'Layer 3' })).toBeDefined()
    expect(within(rail).queryByRole('button', { name: /Rename/ })).toBeNull()

    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Rename this layer' }))
    expect(within(screen.getByRole('main')).getByRole('textbox', { name: 'Layer name' })).toBeDefined()
  })

  it('lists the trackball modes in the rail, with the base speed and the mouse layer as items for every mode', async () => {
    const user = await connect('Trackball')
    const rail = await screen.findByRole('navigation', { name: 'Trackball' })
    expect(within(rail).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Pointerbase speed · always on',
      'Scrollbase speed · on Layer 6',
      '+ New mode',
      'Base speed1400 CPI',
      'Mouse layerOff',
    ])
    // The mouse layer is one setting of the whole trackball, not part of a mode.
    expect(within(screen.getByRole('region', { name: 'Pointer' })).queryByText(/layer while the ball moves/)).toBeNull()
    await user.click(within(rail).getByRole('button', { name: /^Mouse layer/ }))
    expect(within(screen.getByRole('main', { name: 'Mouse layer' })).getByRole('checkbox', { name: 'Switch to a layer while the ball moves' })).toBeDefined()
  })

  it('opens the demo keyboard with the macro its keymap plays, as the firmware declares it', async () => {
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'demo', label: 'Demo', description: 'In memory', open: openDemoKeyboard }]} />)
    await user.click(screen.getByRole('button', { name: /Demo/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    expect(key('Key 41: esc_lang2, Layer 4')).toBeDefined()
    expect(keys().queryByRole('button', { name: /No macro/ })).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    expect(await screen.findByRole('heading', { name: 'Macros · 1 of 8' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Step 1: Tap keys Esc' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Step 2: Tap Lang2' })).toBeDefined()
  })

  it('marks the demo keyboard as a demo next to its name, and no other keyboard', async () => {
    const user = userEvent.setup()
    const demo: Connector = { id: 'demo', label: 'Demo keyboard', description: 'In memory', open: openDemoKeyboard }
    const view = render(<App store={new KeyboardStore()} connectors={[demo]} />)
    await user.click(screen.getByRole('button', { name: /Demo keyboard/ }))
    const heading = await screen.findByRole('heading', { name: 'dax6' })
    const mark = screen.getByRole('note', { name: 'Demo', description: 'A simulated keyboard. Changes are lost on reload.' })
    expect(mark.textContent).toBe('Demo')
    expect(heading.parentElement!.contains(mark)).toBe(true)
    expect(heading.contains(mark)).toBe(false)
    view.unmount()

    render(<App store={new KeyboardStore()} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('counts a step of another macro among what plays a macro, and keeps that macro from being deleted', async () => {
    const user = await connect('Macros')
    for (const name of ['held', 'inner', 'outer']) {
      if (name !== 'held') await user.click(screen.getByRole('button', { name: '+ New macro' }))
      await createMacro(user, name)
    }
    await user.click(screen.getByRole('button', { name: 'Tap a key' }))
    const step = within(await screen.findByRole('region', { name: 'Step' }))
    await user.selectOptions(await step.findByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await user.selectOptions(await step.findByRole('combobox', { name: 'Macro' }), 'inner')
    await screen.findByRole('button', { name: /^Step 1: Tap .*inner/ })

    await user.click(screen.getByRole('button', { name: /^inner/ }))
    const editor = within(await screen.findByRole('main', { name: 'Macro inner' }))
    await vi.waitFor(() => expect(editor.queryByText(/Reading what/)).toBeNull())
    expect(editor.getByText(/Played by the macro outer\./)).toBeDefined()
    expect(editor.getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    expect(editor.getByText('Still played by the macro outer. Give them something else first.')).toBeDefined()
  })

  it('takes a space typed after a macro name as no change, not as a rename to the same name', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'first')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.click(name)
    await user.keyboard(' {Enter}')
    await vi.waitFor(() => expect(name).toHaveProperty('value', 'first'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('main', { name: 'Macro first' })).toBeDefined()
  })
})

describe('what the keyboard is left doing when the app lets go of it', () => {
  /** The gesture subsystem with every request noted, and a capture that waits for `finish` as on hardware. */
  async function gestures() {
    const requests: number[][] = []
    let finish = () => {}
    const u32 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff]
    const model = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const subsystems = defaultFakeSubsystems(model).map((each): FakeSubsystem => {
      if (each.identifier !== DAX_GESTURE_IDENTIFIER) return each
      return {
        identifier: each.identifier,
        handle: (payload, notify) => {
          requests.push([...payload])
          if (payload[0] !== 0x02) return each.handle(payload, notify)
          finish = () => notify(Uint8Array.from([0x04, ...u32(packPattern(['up', 'right']))]))
          return Uint8Array.of(0)
        },
      }
    })
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(model, subsystems) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Gestures' }))
    return { user, requests, finish: () => finish() }
  }

  const beginCapture = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(await screen.findByRole('navigation', { name: 'Gesture sets' })).getByRole('button', { name: /^Android/ }))
    await user.click(screen.getByRole('button', { name: /^Gesture ←: / }))
    const editor = within(screen.getByRole('region', { name: 'Gesture' }))
    await user.click(editor.getByRole('button', { name: 'Draw it on the trackball' }))
    await editor.findByText(/Draw now, then pause/)
  }

  it('turns the gesture events off before it disconnects with the live view on', async () => {
    const { user, requests } = await gestures()
    await user.click(await screen.findByRole('button', { name: 'Live view' }))
    await user.click(screen.getByRole('checkbox', { name: 'Show what the keyboard recognizes' }))
    await vi.waitFor(() => expect(requests).toContainEqual([0x01, 1]))
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    await screen.findByRole('button', { name: /Fake keyboard/ })
    await vi.waitFor(() => expect(requests).toContainEqual([0x01, 0]))
  })

  it('ends a capture that is still waiting when the screen is left', async () => {
    const { user, requests } = await gestures()
    await beginCapture(user)
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await vi.waitFor(() => expect(requests.map(([kind]) => kind)).toEqual([0x02, 0x03]))
  })

  it('ends a capture that is still waiting before it disconnects', async () => {
    const { user, requests } = await gestures()
    await beginCapture(user)
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    await screen.findByRole('button', { name: /Fake keyboard/ })
    await vi.waitFor(() => expect(requests.map(([kind]) => kind)).toContain(0x03))
  })

  it('keeps what the gesture was given to do while its shape was being drawn', async () => {
    const { user, finish } = await gestures()
    await beginCapture(user)
    const editor = within(screen.getByRole('region', { name: 'Gesture' }))
    await user.selectOptions(editor.getByRole('combobox', { name: 'Behavior' }), 'Bootloader')
    await screen.findByRole('button', { name: /^Gesture ←: Boot/ })
    finish()
    expect((await screen.findByRole('button', { name: /^Gesture ↑ →: / })).getAttribute('aria-label')).toBe('Gesture ↑ →: Boot')
  })

  it('keeps what the gesture was given to do when its shape arrives before that change is written', async () => {
    const { user, finish } = await gestures()
    await beginCapture(user)
    const editor = within(screen.getByRole('region', { name: 'Gesture' }))
    const behavior = editor.getByRole('combobox', { name: 'Behavior' })
    const bootloader = within(behavior).getByRole<HTMLOptionElement>('option', { name: 'Bootloader' })
    // The shape arrives in the same turn as the change, before the screen has read the change back.
    fireEvent.change(behavior, { target: { value: bootloader.value } })
    finish()
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /^Gesture ↑ →: / }).getAttribute('aria-label')).toBe('Gesture ↑ →: Boot'))
  })

  it('does not bring back a gesture that was removed while its shape was being drawn', async () => {
    const { user, requests, finish } = await gestures()
    await beginCapture(user)
    await user.click(within(screen.getByRole('region', { name: 'Gesture' })).getByRole('button', { name: 'Remove gesture' }))
    await screen.findByText('This set has no gestures yet.')
    await vi.waitFor(() => expect(requests.map(([kind]) => kind)).toContain(0x03))
    finish()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryAllByRole('button', { name: /^Gesture / })).toHaveLength(0)
  })
})

describe('going to an item from the commands', () => {
  it('goes to a combo after the open screen was chosen again by its tab', async () => {
    const user = await connect('Combos')
    await screen.findByRole('heading', { name: 'to_device' })
    const go = async (words: string) => {
      await user.click(screen.getByRole('button', { name: 'Commands' }))
      await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), `${words}{Enter}`)
    }
    await go('to_device_left')
    await screen.findByRole('heading', { name: 'to_device_left' })
    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    await go('kl_scroll')
    expect(await screen.findByRole('heading', { name: 'kl_scroll' })).toBeDefined()
  })
})

describe('the commands, the shortcuts list and number fields agree with the screens', () => {
  const commands = () => within(screen.getByRole('listbox', { name: 'Matching commands' })).queryAllByRole('option').map((option) => option.textContent)
  const search = async (user: ReturnType<typeof userEvent.setup>, words: string) => {
    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), words)
  }

  it('lists clearing the selection with Escape under the keymap, where it works', async () => {
    const user = await connect()
    await user.keyboard('?')
    const group = (title: string) => screen.getByRole('heading', { name: title }).parentElement!
    expect(within(group('Everywhere')).queryByText(/clear the selection/i)).toBeNull()
    expect(within(group('Keymap')).getByText('Clear the selection')).toBeDefined()
  })

  it('keeps the focus in the search box on Tab, where Up and Down choose a command', async () => {
    const user = await connect()
    await search(user, 'screen')
    const box = screen.getByRole('searchbox', { name: 'Search commands' })
    await user.keyboard('{Tab}')
    expect(document.activeElement).toBe(box)
    await user.keyboard('{Shift>}{Tab}{/Shift}')
    expect(document.activeElement).toBe(box)
    await user.keyboard('{ArrowDown}')
    const chosen = screen.getByRole('option', { selected: true })
    expect(chosen.textContent).toBe('EncodersScreen')
    expect(box.getAttribute('aria-activedescendant')).toBe(chosen.id)
    await user.keyboard('{Enter}')
    expect(screen.getByRole('tab', { name: 'Encoders' }).getAttribute('aria-selected')).toBe('true')
  })

  it('gives the focus back to the macro name after the commands close, a rename on the way in included', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'first')
    await user.click(screen.getByRole('textbox', { name: 'Name' }))
    await user.keyboard('{End}x{Meta>}k{/Meta}')
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search commands' }))
    await screen.findByRole('main', { name: 'Macro firstx' })
    await user.keyboard('{Escape}')
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' })))
  })

  it('calls a combo without a name Unnamed, with its keys, as the rail does', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: '+ New combo' }))
    await user.click(key('Key 5: T'))
    await user.click(key('Key 6: Y'))
    await user.click(screen.getByRole('button', { name: 'Add combo' }))
    const rail = within(screen.getByRole('navigation', { name: 'Combos' }))
    expect(await rail.findByRole('button', { name: /^Unnamed/ })).toBeDefined()
    await search(user, 'unnamed')
    expect(commands()).toEqual(['UnnamedCombo · T + Y'])
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { name: 'Unnamed' })).toBeDefined()
  })

  it('lists a combo added or deleted on the Combos screen in the commands at once', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: '+ New combo' }))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'fresh{Enter}')
    await user.click(key('Key 5: T'))
    await user.click(key('Key 6: Y'))
    await user.click(screen.getByRole('button', { name: 'Add combo' }))
    await screen.findByText('Combos · 6 of 8')
    await search(user, 'fresh')
    expect(commands()).toEqual(['freshCombo · T + Y'])
    await user.keyboard('{Escape}')

    await user.click(within(screen.getByRole('navigation', { name: 'Combos' })).getByRole('button', { name: /^fresh/ }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await screen.findByText('Combos · 5 of 8')
    await search(user, 'fresh')
    expect(commands()).toEqual([])
  })

  it('lists a combo renamed on the way out of the Combos screen by its new name', async () => {
    const user = await connect('Combos')
    const name = await screen.findByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed')
    // The rename is written as the field is left, after the screen it belongs to is gone.
    await user.keyboard('{Meta>}]{/Meta}')
    expect(screen.getByRole('tab', { name: 'Macros' }).getAttribute('aria-selected')).toBe('true')
    await search(user, 'renamed')
    await vi.waitFor(() => expect(commands()).toEqual(['renamedCombo · Tab + B']))
  })

  it('keeps text a number field cannot read with its reason after the field is left', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const within50 = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    expect(within50.getAttribute('type')).toBe('text')
    expect(within50.getAttribute('inputmode')).toBe('numeric')
    for (const text of ['1e', '-']) {
      await user.clear(within50)
      await user.type(within50, text)
      await user.tab()
      expect(within50).toHaveProperty('value', text)
      expect(within50.getAttribute('aria-invalid')).toBe('true')
      expect(screen.getByText('A whole number between 1 and 65535')).toBeDefined()
    }
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })

  it('steps a number field by one with Up and Down, and by ten with Shift', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const within50 = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.click(within50)
    await user.keyboard('{ArrowUp}')
    expect(within50).toHaveProperty('value', '51')
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
    expect(within50).toHaveProperty('value', '41')
    await user.keyboard('{Enter}')
    await screen.findByText('Unsaved changes')
    expect(within50.getAttribute('aria-valuenow')).toBe('41')
  })
})
