// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { type Request as ComboRequest, RequestSchema as ComboRequestSchema, ResponseSchema as ComboResponseSchema } from '../gen/dax/combo/combo_pb.js'
import { ResponseSchema as MacroResponseSchema } from '../gen/dax/macro/macro_pb.js'
import { DAX_GESTURE_IDENTIFIER, packPattern } from '../subsystems/dax-gesture'
import { DAX_MACRO_IDENTIFIER } from '../subsystems/dax-macro'
import { defaultFakeSubsystems, type FakeSubsystem } from '../subsystems/fakes'
import { RUNTIME_COMBO_IDENTIFIER } from '../subsystems/runtime-combo'
import { createFakeRuntimeCombo, dax6ComboDefaults } from '../subsystems/runtime-combo-fake'
import { openDemoKeyboard } from '../transport/demo'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { createMacro } from './macro-test-helpers'

const fake: Connector = {
  id: 'fake',
  label: 'Fake keyboard',
  description: 'In memory',
  open: async () => createFakeKeyboard(fromSnapshot(snapshot as DeviceSnapshot)),
}

async function connect(tab?: string) {
  const user = userEvent.setup()
  render(<App store={new KeyboardStore()} connectors={[fake]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  if (tab) await user.click(screen.getByRole('tab', { name: tab }))
  return user
}

const keys = () => within(screen.getByRole('group', { name: 'Keys' }))
const key = (name: string) => keys().getByRole('button', { name })

afterEach(cleanup)

/** Adds `count` text steps of 64 keys each to the open macro: 66 bytes apiece of the 256 a macro holds. */
async function addLongTexts(user: ReturnType<typeof userEvent.setup>, count: number) {
  for (let step = 1; step <= count; step++) {
    await user.click(await screen.findByRole('button', { name: 'Type text' }))
    const text = await screen.findByRole('textbox', { name: 'Text to type' })
    await user.click(text)
    await user.paste('a'.repeat(64))
    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: new RegExp(`^Step ${step}: Type “a{64}”`) })
  }
}

describe('found by exploratory testing', () => {
  it('leaves the behaviors that only an encoder turn can run out of the choices for a key', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    const choices = within(screen.getByRole('combobox', { name: 'Behavior' })).getAllByRole('option').map((option) => option.textContent)
    expect(choices).toContain('Layer-Tap')
    expect(choices.filter((choice) => choice?.startsWith('Rsr'))).toEqual([])
  })

  it('starts an undescribed behavior from zero rather than reading the old key as its numbers', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Mouse move')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Sideways' })).toHaveProperty('value', '0'))
    expect(screen.getByRole('spinbutton', { name: 'Up and down' })).toHaveProperty('value', '0')
  })

  it('stops waiting for a key when the layer is being renamed, so typing goes to the name', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.click(screen.getByRole('button', { name: 'Rename this layer' }))
    await user.keyboard('m')
    expect(screen.getByRole('textbox', { name: 'Layer name' })).toHaveProperty('value', 'm')
    expect(key('Key 1: Q')).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })

  it('shows the category of a key that was assigned by pressing it', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.keyboard('1')
    await keys().findByRole('button', { name: 'Key 1: 1' })
    expect(screen.getByRole('tab', { name: 'Numbers' }).getAttribute('aria-selected')).toBe('true')
    expect(within(screen.getByRole('group', { name: 'Key choices' })).getByRole('button', { name: '1' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps a shifted symbol as itself when a modifier is added', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.click(screen.getByRole('tab', { name: 'Symbols' }))
    await user.click(within(screen.getByRole('group', { name: 'Key choices' })).getByRole('button', { name: '!' }))
    await keys().findByRole('button', { name: 'Key 1: !' })
    await user.click(within(screen.getByRole('group', { name: 'Modifiers' })).getByRole('button', { name: 'Left GUI' }))
    await keys().findByRole('button', { name: 'Key 1: ⌘!' })
    expect(within(screen.getByRole('group', { name: 'Key choices' })).getByRole('button', { name: '!' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('pastes one copied key onto the selected key, also after a visit to another screen', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.keyboard('{Meta>}c{/Meta}')
    await user.click(screen.getByRole('tab', { name: 'Encoders' }))
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 2: W'))
    await user.keyboard('{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 2: Q' })
    expect(key('Key 1: Q')).toBeDefined()
  })

  it('takes the first search result on Enter and leaves the search on Escape', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.keyboard('{Escape}/')
    const search = screen.getByRole('searchbox', { name: 'Search keys' })
    expect(document.activeElement).toBe(search)
    await user.keyboard('f12{Enter}')
    await keys().findByRole('button', { name: 'Key 1: F12' })
    await user.keyboard('/')
    await user.keyboard('zz{Escape}')
    await vi.waitFor(() => expect(document.activeElement).not.toBe(search))
    expect(search).toHaveProperty('value', '')
    await user.keyboard('{ArrowRight}')
    expect(key('Key 2: W').getAttribute('aria-pressed')).toBe('true')
  })

  it('puts a name back on Escape and keeps a refused one in the field with its reason', async () => {
    const user = await connect('Combos')
    const name = await screen.findByRole('textbox', { name: 'Name' })
    await user.click(name)
    await user.keyboard('oops{Escape}')
    await user.click(screen.getByRole('heading', { name: 'to_device' }))
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'to_device')
    expect(screen.queryByText('Unsaved changes')).toBeNull()

    await user.click(name)
    await user.keyboard('x'.repeat(70))
    await user.keyboard('{Enter}')
    expect(screen.getByText(/Too long/)).toBeDefined()
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toContain('x'.repeat(70))
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })

  it('lets a key leave a two-key combo and holds the change until there are two again', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: /^kl_scroll/ }))
    await user.click(key('Key 20: K'))
    expect(screen.getByText(/Pick 1 more key/)).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    await user.click(key('Key 19: J'))
    await screen.findByRole('button', { name: /^kl_scroll\s*L \+ J ·/ })
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })

  it('deletes a saved combo in RAM, so Discard brings it back', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: '+ New combo' }))
    await user.click(key('Key 5: T'))
    await user.click(key('Key 6: Y'))
    await user.click(screen.getByRole('button', { name: 'Add combo' }))
    await screen.findByText('Combos · 6 of 8')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await screen.findByText('Combos · 5 of 8')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('Combos · 6 of 8')
  })

  it('drops a new-combo draft on Discard, so it does not come back once its slot is empty again', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: '+ New combo' }))
    await user.click(key('Key 5: T'))
    await user.click(key('Key 6: Y'))
    await user.click(screen.getByRole('button', { name: 'Add combo' }))
    await screen.findByText('Combos · 6 of 8')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await screen.findByText('Combos · 5 of 8')
    await user.click(key('Key 30: Bksp'))
    await user.click(key('Key 31: Bksp'))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'ghost{Enter}')
    await screen.findByRole('heading', { name: 'Bksp + Bksp' })
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('Combos · 6 of 8')
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await screen.findByText('Combos · 5 of 8')
    expect(screen.getByRole('heading', { name: 'No keys yet' })).toBeDefined()
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', '')
    expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull()
  })

  it('drops a new-combo draft on Save', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: /^er_tab/ }))
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: '+ New combo' }))
    await user.click(key('Key 30: Bksp'))
    await user.click(key('Key 31: Bksp'))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'ghost{Enter}')
    await screen.findByRole('heading', { name: 'Bksp + Bksp' })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await screen.findByRole('heading', { name: 'No keys yet' })
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', '')
    expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull()
  })

  it('keeps new steps unsaved through a rename, and saves both together', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'first')
    await user.click(await screen.findByRole('button', { name: 'Wait' }))
    await screen.findByText('Unsaved changes')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed{Enter}')
    await screen.findByRole('main', { name: 'Macro renamed' })
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(screen.getByRole('button', { name: /^renamed\s*1 step$/ })).toBeDefined()
  })

  it('keeps the focus in the macro name after a rename with Enter, and shows the next macro its own name', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'first')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed{Enter}')
    await screen.findByRole('main', { name: 'Macro renamed' })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }))
    await user.keyboard('2{Enter}')
    await screen.findByRole('main', { name: 'Macro renamed2' })

    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'second')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'second')
    await user.click(screen.getByRole('button', { name: /^renamed2\s*0 steps/ }))
    await screen.findByRole('main', { name: 'Macro renamed2' })
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'renamed2')
  })

  it('keeps a moved macro step selected', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'm{Enter}')
    await user.click(await screen.findByRole('button', { name: 'Wait' }))
    await user.click(await screen.findByRole('button', { name: 'Tap a key' }))
    await screen.findByRole('button', { name: 'Step 2: Tap A' })
    await user.click(screen.getByRole('button', { name: 'Move step 2 up' }))
    const moved = await screen.findByRole('button', { name: 'Step 1: Tap A' })
    expect(moved.getAttribute('aria-current')).toBe('true')
  })

  it('resets a trackball card to the firmware values without asking, keeps that for Save, and shows small ratios', async () => {
    const user = await connect('Trackball')
    const pointer = () => within(screen.getByRole('region', { name: 'Pointer' }))
    expect(pointer().queryByRole('button', { name: 'Reset' })).toBeNull()
    const divisor = (await screen.findAllByRole('spinbutton', { name: 'Divide by' }))[0]
    await user.clear(divisor)
    await user.type(divisor, '3000{Enter}')
    await screen.findByText('Unsaved changes')
    expect(pointer().getByText(/×0\.000333/)).toBeDefined()
    await user.click(pointer().getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(pointer().getByText('= ×1')).toBeDefined())
    expect(pointer().queryByRole('button', { name: 'Reset' })).toBeNull()
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })

  it('gives a new gesture a shape the set does not have yet, and flags two with the same shape', async () => {
    const user = await connect('Gestures')
    await user.click(await screen.findByRole('button', { name: /^Browse/ }))
    await user.click(screen.getByRole('button', { name: 'Add gesture' }))
    await screen.findByRole('button', { name: /^Gesture ↑ ↓:/ })
    await user.click(screen.getByRole('button', { name: 'Remove the last stroke' }))
    await screen.findByText(/Another gesture in this set has the same shape/)
    expect(screen.getAllByRole('button', { name: /same shape as another gesture/ })).toHaveLength(2)
  })
})

describe('arrow keys outside the keymap', () => {
  it('walks the list on the left and selects as it goes', async () => {
    const user = await connect('Combos')
    const first = await screen.findByRole('button', { name: /^to_device\s*Tab \+ B/ })
    first.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: /^kl_scroll/ }).getAttribute('aria-current')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^kl_scroll/ }))
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('heading', { name: 'to_device' })).toBeDefined()
  })

  it('walks the layers without moving across the keys', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.keyboard('{Escape}')
    screen.getByRole('button', { name: 'Layer 0' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: 'Layer 1' }).getAttribute('aria-current')).toBe('true')
    expect(keys().getAllByRole('button', { pressed: true })).toHaveLength(1)
    expect(keys().getByRole('button', { pressed: true }).getAttribute('data-key')).toBe('1')
  })

  it('moves across the turns of an encoder', async () => {
    const user = await connect('Encoders')
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 0, Clockwise/ }))
    await user.keyboard('{ArrowDown}{ArrowRight}')
    expect(screen.getByRole('button', { name: /^Left encoder, Layer 1, Counterclockwise/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('passes over a turn the keymap sets when moving up and down', async () => {
    // Layer 2 binds the left encoder to a behavior the app cannot edit.
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    model.encoders![0].layers[2] = { layer: 2 }
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(model) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Encoders' }))
    expect(screen.getAllByText('Set in the keymap')).toHaveLength(2)
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 1, Clockwise/ }))
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('drops a refused hold time when the turn is reset, though its value did not change', async () => {
    const user = await connect('Encoders')
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    // Something written that leaves the hold time as it was, so the turn offers a reset.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await screen.findByRole('button', { name: 'Reset' })
    const hold = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(hold)
    await user.type(hold, '5000')
    await user.tab()
    expect(hold).toHaveProperty('value', '5000')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Hold time' })).toHaveProperty('value', '20'))
    expect(screen.getByRole('spinbutton', { name: 'Hold time' }).getAttribute('aria-invalid')).toBe('false')
  })

  it('walks along a row of keys before leaving it', async () => {
    const user = await connect()
    await user.click(key('Key 5: T'))
    await user.keyboard('{Escape}{ArrowRight}')
    expect(key('Key 6: Y').getAttribute('aria-pressed')).toBe('true')
  })
})

describe('what is still unsaved survives a visit to another screen', () => {
  it('keeps one trackball card unsaved when the other is reset after coming back', async () => {
    const user = await connect('Trackball')
    const [pointerDivisor, scrollDivisor] = await screen.findAllByRole('spinbutton', { name: 'Divide by' })
    await user.clear(pointerDivisor)
    await user.type(pointerDivisor, '3{Enter}')
    await screen.findByText('Unsaved changes')
    await user.clear(scrollDivisor)
    await user.type(scrollDivisor, '32{Enter}')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    const scroll = within(await screen.findByRole('region', { name: 'Scroll' }))
    await user.click(await scroll.findByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(scroll.queryByRole('button', { name: 'Reset' })).toBeNull())
    expect(within(screen.getByRole('region', { name: 'Pointer' })).getByRole('spinbutton', { name: 'Divide by' })).toHaveProperty('value', '3')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })

  it('keeps an edited macro tap time unsaved when a macro is created after coming back', async () => {
    const user = await connect('Macros')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const tap = screen.getByRole('spinbutton', { name: 'Tap time' })
    await user.clear(tap)
    await user.type(tap, '45{Enter}')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'm')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })
})

describe('macros by name', () => {
  it('lets a key choose a macro by its name and shows that name on the key', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'greeting{Enter}')
    await screen.findByRole('main', { name: 'Macro greeting' })
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await keys().findByRole('button', { name: 'Key 1: greeting, Macro' })
    expect((screen.getByRole('combobox', { name: 'Macro' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('greeting')
  })

  it('names a key by the macro the keyboard has again after a rename is discarded from the keymap', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'foo')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Macro' }), 'foo')
    await keys().findByRole('button', { name: 'Key 1: foo, Macro' })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await user.click(await screen.findByRole('button', { name: /^foo\s*\d+ steps?/ }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'bar{Enter}')
    await screen.findByRole('main', { name: 'Macro bar' })
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(await keys().findByRole('button', { name: 'Key 1: bar, Macro' }))

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await keys().findByRole('button', { name: 'Key 1: foo, Macro' })
    expect((screen.getByRole('combobox', { name: 'Macro' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('foo')
  })

  it('offers no macro that a discard from the keymap took back, and still offers one it brought back', async () => {
    const user = await connect('Macros')
    // The first new macro takes slot 0, which the fixture's thumb key plays, so it could not be deleted.
    await createMacro(user, 'played')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'kept')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'zed')
    await user.click(screen.getByRole('button', { name: /^kept\s*\d+ steps?/ }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /^kept\s*\d+ steps?/ })).toBeNull())
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')

    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    const offered = () => within(screen.getByRole('combobox', { name: 'Macro' })).getAllByRole('option').map((option) => option.textContent)
    await vi.waitFor(() => expect(offered()).toContain('kept'))
    expect(offered()).not.toContain('zed')

    await user.keyboard('{Escape}{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'kept')
    const commands = () => screen.queryAllByRole('option').map((option) => option.textContent)
    expect(commands()).toContain('keptMacro')
    await user.clear(screen.getByRole('searchbox', { name: 'Search commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'zed')
    expect(commands()).not.toContain('zedMacro')
  })

  it('says so when a key plays a macro that does not exist', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await keys().findByRole('button', { name: 'Key 1: No macro, Macro' })
    expect(screen.getByText(/Nothing plays here yet/)).toBeDefined()
  })
})

describe('found by the second exploratory pass', () => {
  it('saves a name that is still being typed when the save shortcut is pressed', async () => {
    const user = await connect('Combos')
    const name = await screen.findByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'typed_name')
    await user.keyboard('{Meta>}s{/Meta}')
    await screen.findByRole('button', { name: /^typed_name\s*Tab \+ B/ })
    await screen.findByText('All changes saved')
    await user.click(screen.getByRole('button', { name: 'Discard' })).catch(() => undefined)
    expect(screen.getByRole('button', { name: /^typed_name\s*Tab \+ B/ })).toBeDefined()
  })

  it('drops the keys held off a combo once the changes are saved', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: /^kl_scroll/ }))
    await user.click(key('Key 20: K'))
    expect(screen.getByText(/Pick 1 more key/)).toBeDefined()
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.queryByText(/Pick 1 more key/)).toBeNull())
    expect(screen.getByRole('heading', { name: 'K + L' })).toBeDefined()
  })

  it('pastes a copied block onto as many other keys', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{/Shift}{Meta>}c{/Meta}')
    await user.click(key('Key 7: U'))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{/Shift}{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 7: Q' })
    await keys().findByRole('button', { name: 'Key 8: W' })
  })

  it('moves the focus with the arrows, and leaves the arrows to a row of tabs', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.keyboard('{Escape}{ArrowRight}')
    expect(document.activeElement).toBe(key('Key 2: W'))
    screen.getByRole('tab', { name: 'Letters' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(key('Key 2: W').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Numbers' }).getAttribute('aria-selected')).toBe('true')
  })

  it('stops at the end of the thumb row', async () => {
    const user = await connect()
    await user.click(key('Key 43: Lang1, Layer 2'))
    await user.keyboard('{Escape}{ArrowRight}')
    expect(key('Key 43: Lang1, Layer 2').getAttribute('aria-pressed')).toBe('true')
  })

  it('ends the wait for a key when the commands open', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.keyboard('{Escape}')
    await user.keyboard('z')
    expect(key('Key 1: Q')).toBeDefined()
  })

  it('does not call a quiet time of zero wrong, before or after a reset', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('spinbutton', { name: 'Quiet time before' }))
    expect(screen.getByRole('spinbutton', { name: 'Quiet time before' }).getAttribute('aria-invalid')).toBe('false')

    await user.click(key('Key 1: Q'))
    await user.click(await screen.findByRole('button', { name: 'Reset' }))
    await screen.findByText('Comes with the firmware · unchanged')
    expect(screen.getByRole('spinbutton', { name: 'Quiet time before' }).getAttribute('aria-invalid')).toBe('false')
  })
})

describe('number fields that wait for Enter', () => {
  it('keeps a number out of range with its reason, and lets a discard replace it', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const within50 = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(within50)
    await user.type(within50, '70{Enter}')
    await screen.findByText('Unsaved changes')
    await user.clear(within50)
    await user.type(within50, '99999')
    await user.tab()
    expect(within50).toHaveProperty('value', '99999')
    expect(screen.getByText('A whole number between 1 and 65535')).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Keys must land within' })).toHaveProperty('value', '50'))
    await user.click(screen.getByRole('spinbutton', { name: 'Keys must land within' }))
    await user.keyboard('{Escape}')
    await user.tab()
    expect(screen.getByText('All changes saved')).toBeDefined()
  })

  it('does not report saved after the keyboard refused what was being typed', async () => {
    // The keyboard lists more room than it takes, so the field lets through a text the keyboard refuses.
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    const subsystems = defaultFakeSubsystems(model).map((each): FakeSubsystem => {
      if (each.identifier !== DAX_MACRO_IDENTIFIER) return each
      return {
        identifier: each.identifier,
        handle: (payload, notify) => {
          const response = fromBinary(MacroResponseSchema, each.handle(payload, notify))
          if (response.responseType.case === 'listMacros') response.responseType.value.maxMacroBytes = 1024
          return toBinary(MacroResponseSchema, response)
        },
      }
    })
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(model, subsystems) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'one')
    await addLongTexts(user, 3)
    await screen.findByText('Unsaved changes')
    // A fourth text this long takes the macro past its 256 bytes.
    await user.click(await screen.findByRole('button', { name: 'Type text' }))
    await user.type(await screen.findByRole('textbox', { name: 'Text to type' }), 'a'.repeat(64))
    await user.keyboard('{Meta>}s{/Meta}')
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })
})

describe('found by the third exploratory pass', () => {
  it('never writes part of a number the field refused', async () => {
    const user = await connect('Encoders')
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    const hold = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(hold)
    await user.type(hold, '99999{Enter}')
    expect(hold.getAttribute('aria-invalid')).toBe('true')
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    expect(screen.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }).getAttribute('aria-label')).toContain('held 20 ms')
  })

  it('drops a refused number when the card is reset, though its value did not change', async () => {
    const user = await connect('Trackball')
    const pointer = () => within(screen.getByRole('region', { name: 'Pointer' }))
    // Something written, so the card offers a reset.
    const multiplier = pointer().getByRole('spinbutton', { name: 'Multiply by' })
    await user.clear(multiplier)
    await user.type(multiplier, '2{Enter}')
    await pointer().findByRole('button', { name: 'Reset' })
    const divisor = pointer().getByRole('spinbutton', { name: 'Divide by' })
    await user.clear(divisor)
    await user.type(divisor, '0{Enter}')
    await user.tab()
    expect(divisor).toHaveProperty('value', '0')
    await user.click(pointer().getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(pointer().getByRole('spinbutton', { name: 'Divide by' })).toHaveProperty('value', '1'))
    expect(pointer().getByRole('spinbutton', { name: 'Divide by' }).getAttribute('aria-invalid')).toBe('false')
  })

  it('starts a macro behavior on a macro that exists, not on a number carried over', async () => {
    const user = await connect()
    // The thumb key of the fixture plays macro 0, and a macro keys play cannot be deleted.
    await user.click(keys().getByRole('button', { name: /^Key 41:/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Key Press')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'first')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'second')
    await user.click(screen.getByRole('button', { name: /^first/ }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await screen.findByRole('main', { name: 'Macro second' })

    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 22: ;, Layer 5'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await keys().findByRole('button', { name: 'Key 22: second, Macro' })
  })

  it('drops what is being typed when the discard shortcut is pressed', async () => {
    const user = await connect('Combos')
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByText('Unsaved changes')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'typing_then_discard')
    await user.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}')
    await screen.findByText('All changes saved')
    await user.tab()
    expect(screen.getByRole('heading', { name: 'to_device' })).toBeDefined()
    expect(screen.getByText('All changes saved')).toBeDefined()
  })

  it('pastes a copied block starting at the one selected key', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{ArrowRight}{/Shift}{Meta>}c{/Meta}')
    await user.click(key('Key 7: U'))
    await user.keyboard('{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 9: E' })
    expect(key('Key 7: Q')).toBeDefined()
    expect(key('Key 8: W')).toBeDefined()
    expect(key('Key 1: Q')).toBeDefined()
  })

  it('says when two combos use the same keys', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: '+ New combo' }))
    await user.click(key('Key 0: Tab'))
    await user.click(key('Key 29: B'))
    expect(screen.getByText(/to_device uses the same keys/)).toBeDefined()
  })

  it('keeps the focus in a field after Enter, and tells which keys play a macro', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'greeting{Enter}')
    await screen.findByRole('main', { name: 'Macro greeting' })
    // The thumb key that taps a macro already points at the first macro's place.
    expect(screen.getByText(/Keys that play it: 1 on Layer 0/)).toBeDefined()
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await keys().findByRole('button', { name: 'Key 1: greeting, Macro' })
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    expect(await screen.findByText(/Keys that play it: 2 on Layer 0/)).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Timing' }))
    const tap = screen.getByRole('spinbutton', { name: 'Tap time' })
    await user.clear(tap)
    await user.type(tap, '45{Enter}')
    await screen.findByText('Unsaved changes')
    expect(document.activeElement).toBe(tap)
  })
})

describe('a number applied with Enter', () => {
  it('follows a discard while the field still has the focus, and writes nothing on leaving', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const field = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(field)
    await user.type(field, '80{Enter}')
    await screen.findByText('Unsaved changes')
    expect(document.activeElement).toBe(field)
    await user.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}')
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(field).toHaveProperty('value', '50'))
    await user.tab()
    expect(screen.getByText('All changes saved')).toBeDefined()
  })
})

describe('the Discard button while a field is being typed', () => {
  it('drops a layer name not applied yet, which the keyboard could not clear once written', async () => {
    const user = await connect()
    const before = screen.getByRole('heading', { level: 1, name: /Layer/ }).textContent
    await user.click(screen.getByRole('button', { name: 'Rename this layer' }))
    await user.type(screen.getByRole('textbox', { name: 'Layer name' }), 'yy')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    expect(screen.queryByRole('textbox', { name: 'Layer name' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: before ?? '' })).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drops a combo name not applied yet, and writes nothing when the field is left', async () => {
    const user = await connect('Combos')
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByText('Unsaved changes')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'typing_then_discard')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await user.tab()
    expect(screen.getByRole('heading', { name: 'to_device' })).toBeDefined()
    expect(screen.getByText('All changes saved')).toBeDefined()
  })
})

describe('found on the real keyboard', () => {
  it('offers Save and Discard for edits left by an earlier visit, and does not call them saved', async () => {
    // The features hold what was applied; a second connection to them is the same keyboard, still powered.
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    const features = defaultFakeSubsystems(model)
    const same: Connector = { ...fake, open: async () => createFakeKeyboard(model, features) }
    const user = userEvent.setup()
    const first = render(<App store={new KeyboardStore()} connectors={[same]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
    const speed = () => within(screen.getByRole('region', { name: 'Pointer' })).getByRole('spinbutton', { name: 'Multiply by' })
    await user.clear(speed())
    await user.type(speed(), '3{Enter}')
    await screen.findByText('Unsaved changes')
    first.unmount()

    render(<App store={new KeyboardStore()} connectors={[same]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '3'))
    expect(screen.queryByText('All changes saved')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1'))
    expect(screen.getByText('All changes saved')).toBeDefined()
  })
})

describe('an encoder turn that was changed', () => {
  it('applies at once, so another turn can be chosen, and the choice is still there after another screen', async () => {
    const user = await connect('Encoders')
    const first = () => screen.getByRole('button', { name: /^Left encoder, Layer 2, Clockwise/ })
    const other = () => screen.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ })
    await user.click(first())
    const tap = () => screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(tap())
    await user.type(tap(), '40{Enter}')
    await vi.waitFor(() => expect(first().getAttribute('aria-label')).toMatch(/held 40 ms.*not saved yet/))

    await user.click(other())
    expect(other().getAttribute('aria-pressed')).toBe('true')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('tab', { name: 'Encoders' }))
    expect(other().getAttribute('aria-pressed')).toBe('true')
    expect(first().getAttribute('aria-label')).toMatch(/held 40 ms.*not saved yet/)

    await user.click(first())
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(first().getAttribute('aria-label')).toContain('held 20 ms'))
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await vi.waitFor(() => expect(first().getAttribute('aria-label')).not.toContain('not saved yet'))
  }, 15_000)
})

describe('a macro that keys play', () => {
  it('names the combo and the encoder turn that play it too, and stays until they let go', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'first{Enter}')
    await screen.findByRole('main', { name: 'Macro first' })

    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    await user.click(await screen.findByRole('button', { name: /^to_device\s*Tab \+ B/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await screen.findByText('Unsaved changes')

    await user.click(screen.getByRole('tab', { name: 'Encoders' }))
    await user.click(screen.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise: .*first/ })

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    const editor = await screen.findByRole('main', { name: 'Macro first' })
    await within(editor).findByText(
      'Keys that play it: 1 on Layer 0. Also played by the combo to_device, the left encoder turned clockwise on Layer 3.',
    )
    expect(within(editor).getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    expect(
      within(editor).getByText(
        'Keys still play it (1 on Layer 0). Still played by the combo to_device, the left encoder turned clockwise on Layer 3. Give them something else first.',
      ),
    ).toBeDefined()
  })

  it('names the set of a gesture that plays it as the Gestures screen does', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'foo{Enter}')
    await screen.findByRole('main', { name: 'Macro foo' })

    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    await user.click(within(await screen.findByRole('navigation', { name: 'Gesture sets' })).getByRole('button', { name: /^Android/ }))
    await user.click(screen.getByRole('button', { name: /^Gesture ←: / }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Macro' }), 'foo')
    await screen.findByRole('button', { name: /^Gesture ←: .*foo/ })

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await user.click(await screen.findByRole('button', { name: /^foo/ }))
    const editor = await screen.findByRole('main', { name: 'Macro foo' })
    expect(await within(editor).findByText('Keys that play it: 1 on Layer 0. Also played by the gesture ← in Android.')).toBeDefined()
    expect(
      within(editor).getByText('Keys still play it (1 on Layer 0). Still played by the gesture ← in Android. Give them something else first.'),
    ).toBeDefined()
  })

  it('takes its keys along when renamed, and cannot be deleted from under them', async () => {
    const user = await connect('Macros')
    const editor = await createMacro(user, 'first')
    expect(within(editor).getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    expect(within(editor).getByText('Keys still play it (1 on Layer 0). Give them something else first.')).toBeDefined()

    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed{Enter}')
    const renamed = await screen.findByRole('main', { name: 'Macro renamed' })
    await within(renamed).findByText('Keys that play it: 1 on Layer 0.')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    expect(keys().getByRole('button', { name: /^Key 41: renamed/ })).toBeDefined()
  })
})

describe('a copied block pasted at one key', () => {
  it('keeps its shape where rows differ in length, and says what had no place', async () => {
    const user = await connect()
    // Tab, Q over Ctrl, A: two keys on each of two rows.
    await user.click(key('Key 0: Tab'))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{ArrowDown}{ArrowLeft}{/Shift}{Meta>}c{/Meta}')
    await user.click(key('Key 14: S'))
    await user.keyboard('{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 14: Tab' })
    expect(key('Key 15: Q')).toBeDefined()
    expect(key('Key 26: Ctrl')).toBeDefined()
    expect(key('Key 27: A')).toBeDefined()

    // From the right edge only the left column of the block has anywhere to go.
    await user.click(key('Key 11: -'))
    await user.keyboard('{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 11: Tab' })
    expect(key('Key 23: Ctrl')).toBeDefined()
    const leftOut = '2 copied keys have no key in that place from here, and were left out.'
    expect(screen.getByText(leftOut, { selector: '[role=status] > p' })).toBeDefined()
    // A narrow window lays the inspector over the keys, so it says the same beside Paste.
    expect(within(screen.getByRole('region', { name: 'Key binding' })).getByText(leftOut)).toBeDefined()
  })

  it('says what had no place in the inspector of the one key that was placed', async () => {
    const user = await connect()
    await user.click(key('Key 0: Tab'))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{/Shift}{Meta>}c{/Meta}')
    await user.click(key('Key 11: -'))
    await user.keyboard('{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 11: Tab' })
    const leftOut = '1 copied key has no key in that place from here, and was left out.'
    expect(screen.getByText(leftOut, { selector: '[role=status] > p' })).toBeDefined()
    expect(within(screen.getByRole('region', { name: 'Key binding' })).getByText(leftOut)).toBeDefined()
  })
})

describe('a copied block pasted where it came from', () => {
  const refused = '2 keys copied: select 1 key or 2 keys.'
  const status = () => screen.queryByText(refused, { selector: '[role=status] > p' })
  const inspector = () => within(screen.getByRole('region', { name: 'Key binding' }))
  const copyTabAndQ = async (user: Awaited<ReturnType<typeof connect>>) => {
    await user.click(key('Key 0: Tab'))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{/Shift}{Meta>}c{/Meta}')
    await user.click(screen.getByRole('button', { name: 'Layer 2' }))
    await screen.findByRole('heading', { name: 'Layer 2', level: 1 })
  }

  it('writes nothing onto a selection of another size, and says what to select', async () => {
    const writes = vi.spyOn(KeyboardStore.prototype, 'setKeyBindings')
    try {
      const user = await connect()
      await copyTabAndQ(user)
      await user.click(key('Key 14: @'))
      await user.keyboard('{Escape}{Shift>}{ArrowRight}{ArrowRight}{/Shift}{Meta>}v{/Meta}')
      const said = status()
      expect(said).not.toBeNull()
      // Refused again, it is said again rather than left as it was.
      await user.click(inspector().getByRole('button', { name: 'Paste' }))
      expect(status()).not.toBe(said)
      expect(screen.getAllByRole('status').filter((each) => each.textContent === refused)).toHaveLength(1)
      // A narrow window lays the inspector over the keys, so it says the same beside Paste.
      expect(inspector().getByText(refused)).toBeDefined()
      expect(writes).not.toHaveBeenCalled()
      expect(key('Key 0: ▽')).toBeDefined()
      expect(key('Key 1: ~')).toBeDefined()
      expect(['14', '15', '16'].map((at) => document.querySelector(`[data-key="${at}"]`)?.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true'])
      // The note is about that selection: a key added by the arrows lets go of it, and so does Esc.
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
      expect(screen.queryAllByText(/keys copied: select/)).toHaveLength(0)
      await user.click(key('Key 14: @'))
      await user.keyboard('{Escape}{Shift>}{ArrowRight}{ArrowRight}{/Shift}{Meta>}v{/Meta}')
      expect(status()).not.toBeNull()
      await user.keyboard('{Escape}')
      expect(screen.queryAllByText(/keys copied: select/)).toHaveLength(0)
    } finally {
      writes.mockRestore()
    }
  })

  it('carries a block to another layer with nothing selected', async () => {
    const user = await connect()
    await copyTabAndQ(user)
    await user.keyboard('{Escape}{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 0: Tab' })
    expect(key('Key 1: Q').getAttribute('aria-pressed')).toBe('true')
    expect(key('Key 2: `')).toBeDefined()
  })

  it('carries a block to another layer onto the keys it was copied from', async () => {
    const user = await connect()
    await copyTabAndQ(user)
    await user.click(key('Key 0: ▽'))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{/Shift}{Meta>}v{/Meta}')
    await keys().findByRole('button', { name: 'Key 0: Tab' })
    expect(key('Key 1: Q')).toBeDefined()
    expect(screen.queryAllByText(/keys copied: select/)).toHaveLength(0)
  })
})

describe('left open after the exploratory rounds', () => {
  const pressedKey = () => keys().getByRole('button', { pressed: true }).getAttribute('data-key')
  const walk = async (user: Awaited<ReturnType<typeof connect>>, arrow: string, steps: number) => {
    const visited: (string | null)[] = []
    for (let step = 0; step < steps; step++) {
      await user.keyboard(arrow)
      visited.push(pressedKey())
    }
    return visited
  }

  it('keeps Left and Right in the row at the two inner keys, and stops at the row end', async () => {
    const user = await connect()
    await user.click(document.querySelector<HTMLElement>('[data-key="29"]')!)
    await user.keyboard('{Escape}')
    expect(await walk(user, '{ArrowRight}', 3)).toEqual(['30', '31', '32'])
    expect(await walk(user, '{ArrowLeft}', 3)).toEqual(['31', '30', '29'])
    // The row above passes the inner keys by: they are half a key lower and belong to the row below.
    await user.click(document.querySelector<HTMLElement>('[data-key="17"]')!)
    await user.keyboard('{Escape}')
    expect(await walk(user, '{ArrowRight}', 1)).toEqual(['18'])
    await user.click(document.querySelector<HTMLElement>('[data-key="37"]')!)
    await user.keyboard('{Escape}')
    expect(await walk(user, '{ArrowRight}', 1)).toEqual(['37'])
    await user.click(document.querySelector<HTMLElement>('[data-key="24"]')!)
    await user.keyboard('{Escape}')
    expect(await walk(user, '{ArrowLeft}', 1)).toEqual(['24'])
  })

  it('keeps a text too long for the macro in its field, with the reason, and takes one that fits', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'long')
    await addLongTexts(user, 3)
    await user.click(screen.getByRole('button', { name: 'Type text' }))
    const text = await screen.findByRole('textbox', { name: 'Text to type' })
    await screen.findByText('201 / 256 bytes')
    await user.click(text)
    await user.paste('a'.repeat(64))
    await user.keyboard('{Enter}')
    // The empty step left 55 of the 256 bytes, one byte a key.
    const reason = 'That would make the macro too long: a macro takes at most 256 bytes, which leaves 55 keys for this step. Shorten it, or split the macro into two.'
    expect(screen.getByText(reason)).toBeDefined()
    expect(text).toHaveProperty('value', 'a'.repeat(64))
    expect(text.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('button', { name: /^Step 4: Type nothing yet/ })).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()

    await user.keyboard('{Backspace>9/}{Enter}')
    await screen.findByRole('button', { name: /^Step 4: Type “a{55}”/ })
    await screen.findByText('256 / 256 bytes')
    expect(screen.queryByText(reason)).toBeNull()
  })
})

describe('the key picture of a combo', () => {
  it('moves the focus with the arrows as the keymap does, without changing the combo', async () => {
    const user = await connect('Combos')
    const q = await keys().findByRole('button', { name: /^Key 1:/ })
    q.focus()
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement?.getAttribute('data-key')).toBe('2')
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement?.getAttribute('data-key')).toBe('14')
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })
})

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

  it('keeps the sensor beside the pointer and scroll settings, not among them', async () => {
    await connect('Trackball')
    const sensor = await screen.findByRole('region', { name: 'Sensor' })
    expect(screen.getByRole('main').contains(sensor)).toBe(false)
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
    const model = fromSnapshot(snapshot as DeviceSnapshot)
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

describe('what an error banner outlives', () => {
  it('still says why a layer name stayed after Discard', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Rename this layer' }))
    await user.type(screen.getByRole('textbox', { name: 'Layer name' }), 'Base{Enter}')
    await screen.findByRole('heading', { name: 'Base' })
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect((await screen.findByRole('alert')).textContent).toContain('cannot clear a layer name')
    // Every screen reads its data again after a discard; none of those reads may take the reason down.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByRole('alert').textContent).toContain('cannot clear a layer name')
    expect(screen.getByRole('heading', { name: 'Base' })).toBeDefined()
  })

  it('saves with the shortcut while an earlier refusal is still on show', async () => {
    const store = new KeyboardStore()
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(key('Key 1: Q'))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')
    await store.use(async () => {
      throw new Error('The keyboard is locked.')
    })
    await screen.findByRole('alert')
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    expect(await screen.findByText('All changes saved')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not save over the refusal of a write that was still on its way when the shortcut was pressed', async () => {
    const store = new KeyboardStore()
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(key('Key 1: Q'))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')
    await store.settled()
    let refuse = () => {}
    void store.use(() => new Promise<void>((_, reject) => (refuse = () => reject(new Error('refused')))))
    await vi.waitFor(() => expect(store.getState().busy).toBe(true))
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    refuse()
    expect((await screen.findByRole('alert')).textContent).toContain('refused')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByRole('alert').textContent).toContain('refused')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })

  it('saves with the shortcut while an earlier refusal is on show and something is being read', async () => {
    const store = new KeyboardStore()
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(key('Key 1: Q'))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')
    await store.use(async () => {
      throw new Error('The keyboard is locked.')
    })
    let finish = () => {}
    void store.read(() => new Promise<void>((resolve) => (finish = resolve)))
    await vi.waitFor(() => expect(store.getState().busy).toBe(true))
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    finish()
    expect(await screen.findByText('All changes saved')).toBeDefined()
  })
})

describe('saving while a field shows a value it refused', () => {
  /** The Combos screen with one change waiting for Save, and its "Keys must land within" field left holding 0. */
  async function refusedTiming() {
    const store = new KeyboardStore()
    const saves = vi.spyOn(store, 'saveChanges')
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Combos' }))
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const within50 = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(within50)
    await user.type(within50, '70{Enter}')
    await screen.findByText('Unsaved changes')
    await user.clear(within50)
    await user.type(within50, '0')
    return { user, saves, within50 }
  }

  const keepsTheRefusal = async (field: HTMLElement, value: string, reason: string, saves: { mock: { calls: unknown[] } }) => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(saves.mock.calls).toHaveLength(0)
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    expect(field).toHaveProperty('value', value)
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(reason)).toBeDefined()
    // The focus goes to the field, so its reason is what the user sees next.
    expect(document.activeElement).toBe(field)
  }

  it('does not save with the shortcut while a number is refused in the field being typed', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.keyboard('{Meta>}s{/Meta}')
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
  })

  it('does not save with the Save button while a field left behind holds a refused number', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
  })

  it('does not save from the commands while a field holds a refused number', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.tab()
    await user.keyboard('{Meta>}k{/Meta}')
    await user.keyboard('Save{Enter}')
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
  })

  it('neither saves nor disconnects from the leaving dialog while a field holds a refused number', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    await user.click(screen.getByRole('button', { name: 'Save and disconnect' }))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
    expect(screen.getByRole('heading', { name: 'dax6' })).toBeDefined()
  })

  it('saves once the refused number is put back with Escape', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    expect(await screen.findByText('All changes saved')).toBeDefined()
    expect(saves).toHaveBeenCalledOnce()
    expect(within50).toHaveProperty('value', '70')
  })

  it('does not save with the shortcut while the text being typed is too long for the macro', async () => {
    const store = new KeyboardStore()
    const saves = vi.spyOn(store, 'saveChanges')
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'long')
    await addLongTexts(user, 3)
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Type text' }))
    const text = await screen.findByRole('textbox', { name: 'Text to type' })
    await user.click(text)
    await user.paste('a'.repeat(64))
    await user.keyboard('{Meta>}s{/Meta}')
    const reason = 'That would make the macro too long: a macro takes at most 256 bytes, which leaves 55 keys for this step. Shorten it, or split the macro into two.'
    await keepsTheRefusal(text, 'a'.repeat(64), reason, saves)
  })

  it('does not save with the Save button while a macro name is refused as taken', async () => {
    const store = new KeyboardStore()
    const saves = vi.spyOn(store, 'saveChanges')
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'one')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'two')
    await screen.findByText('Unsaved changes')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'one')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await keepsTheRefusal(name, 'one', 'A macro has that name already.', saves)
  })
})

describe('duplicating a combo', () => {
  /** The Combos screen, with every request that would change a combo noted. */
  async function combos(maxCombos?: number, refuseNames = false) {
    const writes: ComboRequest['requestType'][] = []
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    const subsystems = defaultFakeSubsystems(model).map((each): FakeSubsystem => {
      if (each.identifier !== RUNTIME_COMBO_IDENTIFIER) return each
      const behaviorIds = model.behaviors.map((behavior) => behavior.id)
      const combo = maxCombos === undefined ? each : createFakeRuntimeCombo({ behaviorIds, defaults: dax6ComboDefaults(model.behaviors), maxCombos })
      return {
        identifier: each.identifier,
        handle: (payload, notify) => {
          const { requestType } = fromBinary(ComboRequestSchema, payload)
          if (!/^(get|list)/.test(requestType.case ?? '')) writes.push(requestType)
          if (refuseNames && requestType.case === 'setComboName') {
            return toBinary(ComboResponseSchema, create(ComboResponseSchema, { responseType: { case: 'error', value: { message: 'no room for a name' } } }))
          }
          return combo.handle(payload, notify)
        },
      }
    })
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(model, subsystems) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Combos' }))
    await screen.findByRole('heading', { name: 'to_device' })
    return { user, writes }
  }

  const editor = () => within(screen.getByRole('region', { name: 'Combo' }))
  const behavior = () => (editor().getByRole('combobox', { name: 'Behavior' }) as HTMLSelectElement).selectedOptions[0].textContent

  it('opens a draft filled from the combo and sends nothing to the keyboard', async () => {
    const { user, writes } = await combos()
    const copied = behavior()
    await user.click(editor().getByRole('button', { name: 'Duplicate' }))

    await screen.findByRole('heading', { name: 'New combo' })
    expect(editor().getByRole('heading', { name: 'Tab + B' })).toBeDefined()
    expect(editor().getByText('New combo · not added yet')).toBeDefined()
    expect(key('Key 29: B').getAttribute('aria-pressed')).toBe('true')
    expect(editor().getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'to_device copy')
    expect(behavior()).toBe(copied)
    expect(editor().getByRole('checkbox', { name: 'Layer 1' }).getAttribute('aria-checked')).toBe('true')
    expect(editor().getByRole('checkbox', { name: 'Layer 2' }).getAttribute('aria-checked')).toBe('false')
    // Until a key is changed the copy sits on the keys of its source, and the screen says so as for any draft.
    expect(screen.getByText(/to_device uses the same keys/)).toBeDefined()
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ New combo' })))

    expect(writes).toEqual([])
    expect(screen.getByText('Combos · 5 of 8')).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()

    await user.click(editor().getByRole('button', { name: 'Start over' }))
    expect(editor().getByRole('heading', { name: 'No keys yet' })).toBeDefined()
    expect(editor().getByRole('textbox', { name: 'Name' })).toHaveProperty('value', '')
    expect(editor().getByRole('checkbox', { name: 'Layer 1' }).getAttribute('aria-checked')).toBe('false')
    expect(writes).toEqual([])
  })

  it('adds the copy as a second combo once a key is changed', async () => {
    const { user, writes } = await combos()
    const timeout = () => editor().getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(timeout())
    await user.type(timeout(), '70{Enter}')
    await screen.findByText('Only this combo')
    const copied = behavior()
    const source = writes.findLast((each) => each.case === 'setCombo')?.value
    writes.length = 0

    await user.click(editor().getByRole('button', { name: 'Duplicate' }))
    await screen.findByRole('heading', { name: 'New combo' })
    expect(timeout()).toHaveProperty('value', '70')
    await user.click(key('Key 29: B'))
    await user.click(keys().getByRole('button', { name: /^Key 28:/ }))
    expect(screen.queryByText(/uses the same keys/)).toBeNull()
    expect(writes).toEqual([])
    await user.click(editor().getByRole('button', { name: 'Add combo' }))

    await screen.findByRole('button', { name: /^to_device copy\s*Tab \+ V · Hold Layer 7$/ })
    expect(screen.getByRole('button', { name: /^to_device\s*Tab \+ B · Hold Layer 7$/ })).toBeDefined()
    expect(screen.getByText('Combos · 6 of 8')).toBeDefined()
    await screen.findByText('Added by you')
    expect(editor().getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'to_device copy')
    expect(behavior()).toBe(copied)
    expect(editor().getByRole('checkbox', { name: 'Layer 1' }).getAttribute('aria-checked')).toBe('true')
    expect(timeout()).toHaveProperty('value', '70')
    expect(screen.getByText('Unsaved changes')).toBeDefined()

    expect(writes.map((each) => each.case)).toEqual(['setCombo', 'setComboName'])
    expect(writes[0].value).toMatchObject({
      index: 5,
      keyPositions: [0, 28],
      behavior: source?.behavior,
      layerMask: 3,
      enabled: true,
      timeoutMs: 70,
      requirePriorIdleMs: 0,
      slowReleaseOverride: source?.slowReleaseOverride,
    })
    expect(writes[1].value).toMatchObject({ index: 5, name: 'to_device copy' })
  })

  it('cannot duplicate when every combo exists, and says why', async () => {
    const { user, writes } = await combos(4)
    expect(screen.getByText('Combos · 4 of 4')).toBeDefined()
    expect(editor().getByRole('button', { name: 'Duplicate' })).toHaveProperty('disabled', true)
    expect(editor().getByText('All 4 combos exist. Delete one to make room for a copy.')).toBeDefined()
    await user.click(editor().getByRole('button', { name: 'Duplicate' }))
    expect(screen.getByRole('heading', { name: 'to_device' })).toBeDefined()
    expect(writes).toEqual([])
  })

  it('counts the copy as unsaved and ends the draft when the keyboard takes the combo but not its name', async () => {
    const { user } = await combos(undefined, true)
    await user.click(editor().getByRole('button', { name: 'Duplicate' }))
    await screen.findByRole('heading', { name: 'New combo' })
    await user.click(key('Key 29: B'))
    await user.click(key('Key 28: V'))
    await user.click(editor().getByRole('button', { name: 'Add combo' }))
    expect((await screen.findByRole('alert')).textContent).toContain('no room for a name')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    expect(screen.getByRole('heading', { name: 'Combos · 6 of 8' })).toBeDefined()
    await user.click(screen.getByRole('button', { name: '+ New combo' }))
    expect(editor().getByText('No keys yet')).toBeDefined()
  })
})

describe('a combo timing that follows the shared setting', () => {
  const editor = () => within(screen.getByRole('region', { name: 'Combo' }))
  const timeout = () => editor().getByRole('spinbutton', { name: 'Keys must land within' })

  it('keeps the shared number as the combo’s own once it is typed', async () => {
    const user = await connect('Combos')
    await screen.findByRole('heading', { name: 'to_device' })
    expect(timeout()).toHaveProperty('value', '50')
    expect(editor().getByText('Shared setting')).toBeDefined()

    await user.clear(timeout())
    await user.type(timeout(), '50{Enter}')
    await editor().findByText('Only this combo')
    expect(screen.getByText('Unsaved changes')).toBeDefined()

    // The combo keeps its 50 when the shared timing moves.
    await user.click(screen.getByRole('button', { name: 'Timing' }))
    const shared = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(shared)
    await user.type(shared, '80{Enter}')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Keys must land within' })).toHaveProperty('value', '80'))
    await user.click(screen.getByRole('button', { name: /^to_device\s*Tab \+ B/ }))
    expect(timeout()).toHaveProperty('value', '50')
    expect(editor().getByText('Only this combo')).toBeDefined()
  })

  it('keeps the shared number when the field is left, as the save shortcut does', async () => {
    const user = await connect('Combos')
    await screen.findByRole('heading', { name: 'to_device' })
    await user.clear(timeout())
    await user.type(timeout(), '50')
    await user.tab()
    await editor().findByText('Only this combo')
  })

  it('writes nothing when the field is only passed through, or a following quiet time is set to 0', async () => {
    const user = await connect('Combos')
    await screen.findByRole('heading', { name: 'to_device' })
    await user.click(timeout())
    await user.keyboard('{Enter}')
    await user.tab()
    // 0 is how the record says "follow the shared setting", so it cannot be this combo's own.
    const quiet = editor().getByRole('spinbutton', { name: 'Quiet time before' })
    await user.clear(quiet)
    await user.type(quiet, '0{Enter}')
    await user.tab()
    expect(editor().getByText('Shared setting')).toBeDefined()
    expect(editor().getByText('Shared setting · off')).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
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

describe('a macro from the firmware defaults', () => {
  afterEach(cleanup)

  async function demoMacros() {
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'demo', label: 'Demo', description: 'In memory', open: openDemoKeyboard }]} />)
    await user.click(screen.getByRole('button', { name: /Demo/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('heading', { name: 'Macros · 1 of 8' })
    return user
  }
  const row = (name: string) => within(screen.getByRole('navigation', { name: 'Macros' })).getByRole('button', { name: new RegExp(`^${name}\\s*\\d+ steps?`) })
  const create = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, name)
  }

  it('is not marked while nobody edited it, and a save with nothing edited leaves nothing unsaved on screen', async () => {
    const user = await demoMacros()
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')
  })

  it('marks only the macro that was edited, until it is saved', async () => {
    const user = await demoMacros()
    await create(user, 'mine')
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await screen.findByText('Unsaved changes')
    await vi.waitFor(() => expect(row('mine').textContent).toContain('not saved yet'))
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')

    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('heading', { name: 'Macros · 2 of 8' })
    expect(row('mine').textContent).toContain('not saved yet')

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(row('mine').textContent).not.toContain('not saved yet'))
  })

  it('cannot be deleted, and is brought back by a reset once it was edited and saved', async () => {
    const user = await demoMacros()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.getByText('A macro that comes with the firmware cannot be deleted. Edit its steps instead.')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await user.click(await screen.findByRole('button', { name: 'Reset' }))
    await screen.findByText('Unsaved changes')
    await vi.waitFor(() => expect(row('esc_lang2').textContent).toContain('2 steps'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
  })

  it('says why a reset is refused while another macro has the name it comes with', async () => {
    const user = await demoMacros()
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed{Enter}')
    await screen.findByRole('main', { name: 'Macro renamed' })
    await create(user, 'esc_lang2')
    await user.click(row('renamed'))
    await user.click(await screen.findByRole('button', { name: 'Reset' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Another macro has the name this one comes with.')
    expect(row('renamed')).toBeDefined()
    expect(row('esc_lang2').textContent).toContain('0 steps')
  })

  it('is marked once it is edited, until the edit is discarded', async () => {
    const user = await demoMacros()
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await vi.waitFor(() => expect(row('esc_lang2').textContent).toContain('not saved yet'))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await vi.waitFor(() => expect(row('esc_lang2').textContent).not.toContain('not saved yet'))
  })
})

describe('switching behavior in every binding editor', () => {
  afterEach(cleanup)

  type User = ReturnType<typeof userEvent.setup>
  // Each opens its screen on the demo keyboard with one binding in the editor.
  const editors: Record<string, (user: User) => Promise<void>> = {
    Keymap: async (user) => user.click(key('Key 1: Q')),
    Encoders: async (user) => {
      await user.click(screen.getByRole('tab', { name: 'Encoders' }))
      await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    },
    Combos: async (user) => {
      await user.click(screen.getByRole('tab', { name: 'Combos' }))
      await screen.findByRole('textbox', { name: 'Name' })
    },
    Gestures: async (user) => {
      await user.click(screen.getByRole('tab', { name: 'Gestures' }))
      await user.click(await screen.findByRole('button', { name: /^Browse/ }))
      await user.click(screen.getByRole('button', { name: 'Add gesture' }))
    },
  }

  async function open(editor: string) {
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'demo', label: 'Demo', description: 'In memory', open: openDemoKeyboard }]} />)
    await user.click(screen.getByRole('button', { name: /Demo/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await editors[editor](user)
    await screen.findByRole('combobox', { name: 'Behavior' })
    return user
  }
  const shown = (name: string) => (screen.getByRole('combobox', { name }) as HTMLSelectElement).selectedOptions[0]?.textContent
  // Every choice is written to the keyboard at once, so each waits for the editor to show it back.
  const choose = async (user: User, name: string, option: string) => {
    await user.selectOptions(screen.getByRole('combobox', { name }), option)
    await vi.waitFor(() => expect(shown(name)).toBe(option))
  }
  const pressed = (group: string, area: string) =>
    within(within(screen.getByRole('group', { name: group })).getByRole('group', { name: area }))
      .queryAllByRole('button', { pressed: true })
      .map((button) => button.getAttribute('aria-label') ?? button.textContent)

  for (const editor of Object.keys(editors)) {
    describe(editor, () => {
      it('starts Bluetooth on Next Profile from a layer, a mouse button or an empty binding', async () => {
        const user = await open(editor)
        for (const layer of ['Layer 4', 'Layer 0']) {
          await choose(user, 'Behavior', 'To Layer')
          await choose(user, 'Layer', layer)
          await choose(user, 'Behavior', 'Bluetooth')
          expect(shown('Action')).toBe('Next Profile')
        }
        await choose(user, 'Behavior', 'Mouse Key Press')
        await choose(user, 'Action', 'MB3')
        await choose(user, 'Behavior', 'Bluetooth')
        expect(shown('Action')).toBe('Next Profile')
        await choose(user, 'Behavior', 'None')
        await choose(user, 'Behavior', 'Bluetooth')
        expect(shown('Action')).toBe('Next Profile')
      })

      it('starts a named choice from its first rather than from the old number', async () => {
        const user = await open(editor)
        for (const layer of ['Layer 1', 'Layer 2', 'Layer 3']) {
          await choose(user, 'Behavior', 'To Layer')
          await choose(user, 'Layer', layer)
          await choose(user, 'Behavior', 'Output Selection')
          expect(shown('Action')).toBe('Toggle Outputs')
        }
        await choose(user, 'Behavior', 'Mouse Key Press')
        await choose(user, 'Action', 'MB1')
        await choose(user, 'Behavior', 'To Layer')
        expect(shown('Layer')).toBe('Layer 0')
      })

      it('keeps a key as what a Mod-Tap types when tapped', async () => {
        const user = await open(editor)
        await choose(user, 'Behavior', 'Key Press')
        await user.click(screen.getByRole('tab', { name: 'Letters' }))
        await user.click(within(screen.getByRole('group', { name: 'Key choices' })).getByRole('button', { name: 'T' }))
        await user.click(within(screen.getByRole('group', { name: 'Modifiers' })).getByRole('button', { name: 'Left GUI' }))
        await vi.waitFor(() => expect(pressed('Key', 'Modifiers')).toEqual(['Left GUI']))
        await choose(user, 'Behavior', 'Mod-Tap')
        expect(pressed('When tapped', 'Key choices')).toEqual(['T'])
        expect(pressed('When tapped', 'Modifiers')).toEqual(['Left GUI'])
        expect(pressed('When held', 'Key choices')).toEqual(['A'])
        expect(pressed('When held', 'Modifiers')).toEqual([])
      })

      it('offers Bootloader, Reset and Studio Unlock', async () => {
        await open(editor)
        const choices = within(screen.getByRole('combobox', { name: 'Behavior' })).getAllByRole('option').map((option) => option.textContent)
        expect(choices).toEqual(expect.arrayContaining(['Bootloader', 'Reset', 'Studio Unlock']))
      })
    })
  }
})

describe('editing several selected keys together', () => {
  const selectKeys = async (user: ReturnType<typeof userEvent.setup>, ...names: string[]) => {
    await user.click(key(names[0]))
    await user.keyboard('{Shift>}')
    for (const name of names.slice(1)) await user.click(key(name))
    await user.keyboard('{/Shift}')
    await screen.findByRole('heading', { name: `${names.length} keys selected` })
  }
  const shown = (name: string) => (screen.getByRole('combobox', { name }) as HTMLSelectElement).selectedOptions[0]?.textContent
  const pressed = (group: string, area: string) =>
    within(within(screen.getByRole('group', { name: group })).getByRole('group', { name: area }))
      .queryAllByRole('button', { pressed: true })
      .map((button) => button.getAttribute('aria-label') ?? button.textContent)

  it('writes only the field that changed, so each key keeps its other one', async () => {
    const user = await connect()
    await selectKeys(user, 'Key 22: ;, Layer 5', "Key 23: ', Layer 6")
    expect(shown('When held')).toBe('Mixed')
    expect(pressed('When tapped', 'Key choices')).toEqual([])
    await user.selectOptions(screen.getByRole('combobox', { name: 'When held' }), 'Layer 7')
    expect(await keys().findByRole('button', { name: "Key 23: ', Layer 7" })).toBeDefined()
    expect(key('Key 22: ;, Layer 7')).toBeDefined()
    expect(shown('When held')).toBe('Layer 7')
  })

  it('adds a modifier to the key each one has', async () => {
    const user = await connect()
    const leftGui = () => within(screen.getByRole('group', { name: 'Modifiers' })).getByRole('button', { name: 'Left GUI' })
    await user.click(key('Key 1: Q'))
    await user.click(leftGui())
    await keys().findByRole('button', { name: 'Key 1: ⌘Q' })
    await user.keyboard('{Escape}')
    await selectKeys(user, 'Key 1: ⌘Q', 'Key 2: W')
    expect(leftGui().getAttribute('aria-pressed')).toBe('mixed')
    await user.click(leftGui())
    expect(await keys().findByRole('button', { name: 'Key 2: ⌘W' })).toBeDefined()
    expect(key('Key 1: ⌘Q')).toBeDefined()
    expect(pressed('Key', 'Modifiers')).toEqual(['Left GUI'])
  })

  it('switches each key from its own behavior, keeping what it means', async () => {
    const user = await connect()
    await selectKeys(user, 'Key 21: L', 'Key 22: ;, Layer 5')
    expect(shown('Behavior')).toBe('Mixed')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Key Press')
    expect(await keys().findByRole('button', { name: 'Key 22: ;' })).toBeDefined()
    expect(key('Key 21: L')).toBeDefined()
  })
})

describe('a Reset that leaves a field as it was', () => {
  it('drops a refused resolution when the sensor is reset, though its value did not change', async () => {
    const user = await connect('Trackball')
    const sensor = () => within(screen.getByRole('region', { name: 'Sensor' }))
    const cpi = () => sensor().getByRole('spinbutton', { name: 'Resolution' })
    await screen.findByRole('region', { name: 'Sensor' })
    // Written back to the default, so the sensor offers a reset that changes nothing.
    await user.clear(cpi())
    await user.type(cpi(), '800{Enter}')
    await sensor().findByRole('button', { name: 'Reset' })
    await user.clear(cpi())
    await user.type(cpi(), '1400{Enter}')
    await vi.waitFor(() => expect(cpi()).toHaveProperty('value', '1400'))
    await user.clear(cpi())
    await user.type(cpi(), '607')
    await user.tab()
    expect(cpi().getAttribute('aria-invalid')).toBe('true')
    await user.click(sensor().getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(sensor().queryByRole('button', { name: 'Reset' })).toBeNull())
    expect(cpi()).toHaveProperty('value', '1400')
    expect(cpi().getAttribute('aria-invalid')).toBe('false')
  })

  it('drops a refused name when a combo is reset, though its name did not change', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: /^er_tab/ }))
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByRole('button', { name: 'Reset' })
    const name = () => screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name())
    await user.click(name())
    await user.paste('n'.repeat(64))
    await user.tab()
    expect(name().getAttribute('aria-invalid')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(screen.getByRole('checkbox', { name: 'Enabled' })).toHaveProperty('checked', true))
    // The reset moves the focus to the combo's row a frame later; it must not land in the next test.
    await vi.waitFor(() => expect(document.activeElement?.textContent).toMatch(/^er_tab/))
    expect(name()).toHaveProperty('value', 'er_tab')
    expect(name().getAttribute('aria-invalid')).toBe('false')
  })

  it('drops a refused name when a macro is reset, though its name did not change', async () => {
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'demo', label: 'Demo', description: 'In memory', open: openDemoKeyboard }]} />)
    await user.click(screen.getByRole('button', { name: /Demo/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('main', { name: 'Macro esc_lang2' })
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await screen.findByRole('button', { name: 'Reset' })
    const name = () => screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name())
    await user.click(name())
    await user.paste('m'.repeat(25))
    await user.tab()
    expect(name().getAttribute('aria-invalid')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull())
    // The reset moves the focus to the macro's row a frame later; it must not land in the next test.
    await vi.waitFor(() => expect(document.activeElement?.textContent).toMatch(/^esc_lang2/))
    expect(name()).toHaveProperty('value', 'esc_lang2')
    expect(name().getAttribute('aria-invalid')).toBe('false')
  })
})

describe('a button pressed with the keyboard that removes or switches off itself', () => {
  /** Presses `button` with Enter, as from the keyboard would. */
  async function press(user: ReturnType<typeof userEvent.setup>, button: HTMLElement) {
    button.focus()
    await user.keyboard('{Enter}')
  }

  it('leaves the focus on the sensor slider after its Reset goes', async () => {
    const user = await connect('Trackball')
    const sensor = () => within(screen.getByRole('region', { name: 'Sensor' }))
    const cpi = await within(await screen.findByRole('region', { name: 'Sensor' })).findByRole('spinbutton', { name: 'Resolution' })
    await user.clear(cpi)
    await user.type(cpi, '900{Enter}')
    await press(user, await sensor().findByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(sensor().queryByRole('button', { name: 'Reset' })).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(sensor().getByRole('slider', { name: 'Resolution' })))
  })

  it('leaves the focus on the hold time after an encoder turn is reset', async () => {
    const user = await connect('Encoders')
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    const hold = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(hold)
    await user.type(hold, '40{Enter}')
    // The key picker has a Reset key too; that one is a toggle.
    const reset = () => within(screen.getByRole('region', { name: 'Encoder binding' })).queryAllByRole('button', { name: 'Reset' }).find((button) => !button.hasAttribute('aria-pressed'))
    await vi.waitFor(() => expect(reset()).toBeDefined())
    await press(user, reset()!)
    await vi.waitFor(() => expect(reset()).toBeUndefined())
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('spinbutton', { name: 'Hold time' })))
  })

  it('leaves the focus on a combo timing after it goes back to the shared setting', async () => {
    const user = await connect('Combos')
    const editor = within(await screen.findByRole('region', { name: 'Combo' }))
    const timeout = editor.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(timeout)
    await user.type(timeout, '70{Enter}')
    await press(user, await editor.findByRole('button', { name: 'Use the shared 50 ms' }))
    await editor.findByText('Shared setting')
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.getByRole('spinbutton', { name: 'Keys must land within' })))
  })

  it('moves the focus to the next stroke button when the stroke just added cannot follow itself', async () => {
    const user = await connect('Gestures')
    await user.click(within(await screen.findByRole('navigation', { name: 'Gesture sets' })).getByRole('button', { name: /^Android/ }))
    await user.click(screen.getByRole('button', { name: 'Add gesture' }))
    const editor = within(await screen.findByRole('region', { name: 'Gesture' }))
    await vi.waitFor(() => expect(editor.getByRole('heading', { level: 2 }).textContent).toBe('Up'))
    const down = editor.getByRole('button', { name: 'Add a stroke down' })
    await press(user, down)
    await vi.waitFor(() => expect(down).toHaveProperty('disabled', true))
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.getByRole('button', { name: 'Add a stroke left' })))
  })

  it('moves the focus to the set after a gesture is removed, and to the gesture again after Undo', async () => {
    const user = await connect('Gestures')
    const sets = within(await screen.findByRole('navigation', { name: 'Gesture sets' }))
    await user.click(sets.getByRole('button', { name: /^Browse/ }))
    const gesture = screen.getAllByRole('button', { name: /^Gesture / })[0]
    const name = gesture.getAttribute('aria-label')!
    await user.click(gesture)
    await press(user, within(screen.getByRole('region', { name: 'Gesture' })).getByRole('button', { name: 'Remove gesture' }))
    await vi.waitFor(() => expect(document.activeElement).toBe(sets.getByRole('button', { name: /^Browse/ })))
    await press(user, await screen.findByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name })))
  })

  it('moves the focus to the macro after a step is removed, and to the step again after Undo', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'steps')
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    // A step just added is the one selected.
    await screen.findByRole('button', { name: 'Step 1: Wait 100 ms' })
    await press(user, await within(screen.getByRole('region', { name: 'Step' })).findByRole('button', { name: 'Remove step' }))
    const row = () => within(screen.getByRole('navigation', { name: 'Macros' })).getByRole('button', { name: /^steps\s*0 steps/ })
    await vi.waitFor(() => expect(document.activeElement).toBe(row()))
    await press(user, await screen.findByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Step 1: Wait 100 ms' })))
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
