// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { withoutMacros } from '../../test/seeds'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { createMacro } from './macro-test-helpers'
import { fake, connect, keys, key, addLongTexts } from './regressions-helpers'

afterEach(cleanup)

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
    await user.click(screen.getByRole('button', { name: '+ New combo' }))
    await user.click(key('Key 30: Bksp'))
    await user.click(key('Key 31: Bksp'))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'ghost{Enter}')
    await screen.findByRole('heading', { name: 'Bksp + Bksp' })
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('Combos · 6 of 8')
    await user.click(await screen.findByRole('button', { name: /^Unnamed\s*T \+ Y/ }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await screen.findByText('Combos · 5 of 8')
    await user.click(screen.getByRole('button', { name: '+ New combo' }))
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

  it('resets a trackball mode to the firmware values without asking, the sensor with Pointer, and keeps that for Save', async () => {
    const user = await connect('Trackball')
    const speed = () => within(screen.getByRole('region', { name: 'Pointer' })).getByRole('spinbutton', { name: 'Speed' })
    const mode = () => within(screen.getByRole('main', { name: 'Mode Pointer' }))
    await screen.findByRole('region', { name: 'Pointer' })
    expect(mode().queryByRole('button', { name: 'Reset' })).toBeNull()
    await user.clear(speed())
    await user.type(speed(), '700{Enter}')
    await screen.findByText('Unsaved changes')
    // Only the sensor was written, and it is Pointer's to reset.
    await user.click(await mode().findByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1400'))
    await vi.waitFor(() => expect(mode().queryByRole('button', { name: 'Reset' })).toBeNull())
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

  it('drops a refused number when the mode is reset, though its value did not change', async () => {
    const user = await connect('Trackball')
    const speed = () => within(screen.getByRole('region', { name: 'Pointer' })).getByRole('spinbutton', { name: 'Speed' })
    const mode = () => within(screen.getByRole('main', { name: 'Mode Pointer' }))
    await screen.findByRole('region', { name: 'Pointer' })
    // Written back to the default, so the mode offers a reset that changes nothing.
    await user.clear(speed())
    await user.type(speed(), '700{Enter}')
    await mode().findByRole('button', { name: 'Reset' })
    await user.clear(speed())
    await user.type(speed(), '1400{Enter}')
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1400'))
    await user.clear(speed())
    await user.type(speed(), '5')
    await user.tab()
    expect(speed().getAttribute('aria-invalid')).toBe('true')
    await user.click(mode().getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(mode().queryByRole('button', { name: 'Reset' })).toBeNull())
    expect(speed()).toHaveProperty('value', '1400')
    expect(speed().getAttribute('aria-invalid')).toBe('false')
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

describe('found on the real keyboard', () => {
  it('offers Save and Discard for edits left by an earlier visit, and does not call them saved', async () => {
    // The features hold what was applied; a second connection to them is the same keyboard, still powered.
    const model = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const features = defaultFakeSubsystems(model)
    const same: Connector = { ...fake, open: async () => createFakeKeyboard(model, features) }
    const user = userEvent.setup()
    const first = render(<App store={new KeyboardStore()} connectors={[same]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
    const speed = () => within(screen.getByRole('region', { name: 'Pointer' })).getByRole('spinbutton', { name: 'Speed' })
    await screen.findByRole('region', { name: 'Pointer' })
    await user.clear(speed())
    await user.type(speed(), '700{Enter}')
    await screen.findByText('Unsaved changes')
    first.unmount()

    render(<App store={new KeyboardStore()} connectors={[same]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
    await screen.findByRole('region', { name: 'Pointer' })
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '700'))
    expect(screen.queryByText('All changes saved')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await vi.waitFor(() => expect(speed()).toHaveProperty('value', '1400'))
    expect(screen.getByText('All changes saved')).toBeDefined()
  })
})
