// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { withoutMacros } from '../../test/seeds'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { Body, Main, Rail, RailItem } from './kit'

// The width rules live in index.css, which jsdom never loads: these tests watch the open and closed
// state the CSS reads, not whether a panel is laid over the page.

const fake: Connector = {
  id: 'fake',
  label: 'Fake keyboard',
  description: 'In memory',
  open: async () => createFakeKeyboard(withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))),
}

async function connect(tab: string) {
  const user = userEvent.setup()
  render(<App store={new KeyboardStore()} connectors={[fake]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  await user.click(screen.getByRole('tab', { name: tab }))
  return user
}

const body = () => document.querySelector<HTMLElement>('.body')!
const inspectorOpen = () => body().dataset.inspector === 'open'
const railOpen = () => body().dataset.rail === 'open'
const rail = () => within(screen.getByRole('navigation', { name: 'Combos' }))
const inspectorButton = () => screen.getByRole('button', { name: /^(Show|Hide) the inspector$/ })
const listButton = () => screen.getByRole('button', { name: /^(Show|Hide) the list$/ })

afterEach(cleanup)

describe('the panels laid over a narrow window', () => {
  it('hides the inspector on close and keeps what was selected, until the toggle or another selection opens it', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Close the inspector' }))
    expect(inspectorOpen()).toBe(false)
    expect(rail().getByRole('button', { name: /^to_device\s*Tab \+ B/ }).getAttribute('aria-current')).toBe('true')
    expect(inspectorButton().getAttribute('aria-expanded')).toBe('false')

    // Changing the combo's keys redraws the inspector without choosing anything new.
    await user.click(within(screen.getByRole('group', { name: 'Keys' })).getByRole('button', { name: 'Key 3: E' }))
    await screen.findByText('Unsaved changes')
    expect(inspectorOpen()).toBe(false)

    await user.click(inspectorButton())
    expect(inspectorOpen()).toBe(true)
    expect(inspectorButton().getAttribute('aria-expanded')).toBe('true')
    await user.click(inspectorButton())
    expect(inspectorOpen()).toBe(false)

    await user.click(rail().getByRole('button', { name: /^kl_scroll/ }))
    expect(inspectorOpen()).toBe(true)
  })

  it('keeps a closed inspector closed while the selected encoder turn is edited', async () => {
    const user = await connect('Encoders')
    await user.click(screen.getByRole('button', { name: /^Left encoder, Layer 2, Clockwise/ }))
    await user.click(screen.getByRole('button', { name: 'Close the inspector' }))
    expect(inspectorOpen()).toBe(false)

    // A narrow window hides the field once the inspector is closed; jsdom has no stylesheet, so the
    // test can still edit it and make the inspector draw again.
    const hold = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(hold)
    await user.type(hold, '10{Enter}')
    await screen.findByRole('button', { name: /^Left encoder, Layer 2, Clockwise.*held 10 ms/ })
    expect(inspectorOpen()).toBe(false)

    await user.click(screen.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    expect(inspectorOpen()).toBe(true)
  })

  it('closes the list once a row is chosen, but not while the arrows walk it', async () => {
    const user = await connect('Combos')
    expect(railOpen()).toBe(false)
    await user.click(listButton())
    expect(railOpen()).toBe(true)
    expect(listButton().getAttribute('aria-expanded')).toBe('true')
    await user.click(rail().getByRole('button', { name: /^kl_scroll/ }))
    expect(railOpen()).toBe(false)

    await user.click(listButton())
    rail().getByRole('button', { name: /^kl_scroll/ }).focus()
    await user.keyboard('{ArrowDown}')
    expect(rail().getByRole('button', { name: /^to_device_left/ }).getAttribute('aria-current')).toBe('true')
    expect(railOpen()).toBe(true)

    await user.keyboard('{Enter}')
    expect(railOpen()).toBe(false)
  })

  it('shows one panel at a time: the open list hides the inspector until it closes', async () => {
    const user = await connect('Combos')
    expect(inspectorButton().getAttribute('aria-expanded')).toBe('true')
    await user.click(listButton())
    expect(railOpen()).toBe(true)
    expect(inspectorButton().getAttribute('aria-expanded')).toBe('false')

    await user.click(inspectorButton())
    expect(railOpen()).toBe(false)
    expect(inspectorOpen()).toBe(true)
    expect(inspectorButton().getAttribute('aria-expanded')).toBe('true')

    // Choosing in the list closes it, and the inspector of what was chosen comes back.
    await user.click(listButton())
    await user.click(rail().getByRole('button', { name: /^kl_scroll/ }))
    expect(railOpen()).toBe(false)
    expect(inspectorButton().getAttribute('aria-expanded')).toBe('true')
  })

  it('closes the list once a wider window stops laying it over the page and hides its button', async () => {
    const user = await connect('Combos')
    await user.click(listButton())
    await act(() => window.dispatchEvent(new Event('resize')))
    expect(railOpen()).toBe(true)

    // jsdom has no stylesheet: this rule stands in for the width at which index.css hides the button.
    const wide = document.createElement('style')
    wide.textContent = '.rail-toggle{display:none}'
    document.head.append(wide)
    try {
      await act(() => window.dispatchEvent(new Event('resize')))
      expect(railOpen()).toBe(false)
      expect(inspectorButton().getAttribute('aria-expanded')).toBe('true')
    } finally {
      wide.remove()
    }
  })

  it('keeps both buttons in the keymap heading while a layer is renamed', async () => {
    const user = await connect('Keymap')
    // A key selected, so the inspector has something to show and its button is there.
    await user.click(await screen.findByRole('button', { name: 'Key 1: Q' }))
    await user.click(screen.getByRole('button', { name: /^Rename this layer/ }))
    await screen.findByRole('textbox', { name: 'Layer name' })
    expect(inspectorButton()).toBeTruthy()
    await user.click(listButton())
    expect(railOpen()).toBe(true)
  })

  it("offers a panel's button only while the panel is there", async () => {
    const user = await connect('Encoders')
    // The encoders have no list, and their inspector shows nothing until a turn is selected.
    expect(screen.queryByRole('button', { name: /^(Show|Hide) the list$/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^(Show|Hide) the inspector$/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: /^Left encoder, Layer 2, Clockwise/ }))
    expect(inspectorButton().getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByRole('button', { name: /^(Show|Hide) the list$/ })).toBeNull()
  })

  it('offers the list on the macros screen while it has no macro and so no heading', async () => {
    const user = await connect('Macros')
    await screen.findByText('No macros yet')
    expect(within(screen.getByRole('main')).queryByRole('heading', { level: 1 })).toBeNull()
    await user.click(listButton())
    expect(railOpen()).toBe(true)
  })
})

// Stands in for index.css at 375 px, where both panels are laid over the page: jsdom applies no
// media queries. It also ignores `inert`, so a click on what lies under a drawer still reaches it here.
const NARROW = `
  .rail, .insp { position: absolute }
  .body:not([data-rail=open]) > .rail, .body:not([data-inspector=open]) > .insp, .body[data-rail=open] > .insp { display: none }
  .insp:has(> .empty) { display: none }
`

describe('a panel laid over a narrow window is a drawer', () => {
  let narrow: HTMLStyleElement
  beforeEach(() => {
    narrow = document.createElement('style')
    narrow.textContent = NARROW
    document.head.append(narrow)
  })
  afterEach(() => narrow.remove())

  const drawer = () => body().dataset.drawer
  const closeInspector = () => screen.getByRole('button', { name: 'Close the inspector' })

  it('moves the focus into the list, takes the main area out of the Tab order, and gives the focus back on Escape', async () => {
    const user = await connect('Combos')
    // Shown with the screen, the inspector leaves the focus on the tab just chosen.
    expect(drawer()).toBe('inspector')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Combos' }))
    await user.keyboard('{Escape}')
    expect(drawer()).toBeUndefined()

    await user.click(listButton())
    expect(drawer()).toBe('rail')
    expect(listButton().getAttribute('aria-label')).toBe('Hide the list')
    expect(document.activeElement).toBe(rail().getByRole('button', { name: /^to_device\s*Tab \+ B/ }))
    // Out of the Tab order: everything in the main area but the button that closes the list.
    const main = screen.getByRole('main')
    expect(screen.getByRole('group', { name: 'Keys' }).closest('[inert]')).not.toBeNull()
    expect(within(main).getByRole('heading', { level: 1 }).closest('[inert]')).not.toBeNull()
    expect(listButton().closest('[inert]')).toBeNull()

    await user.keyboard('{Escape}')
    expect(railOpen()).toBe(false)
    expect(document.activeElement).toBe(listButton())
    expect(listButton().getAttribute('aria-label')).toBe('Show the list')
    expect(main.querySelector('[inert]')).toBeNull()
  })

  it('stays open on Discard while a switch in it has the focus', async () => {
    const user = await connect('Combos')
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByText('Unsaved changes')
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Enabled' }))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    expect(drawer()).toBe('inspector')
  })

  it('closes the list on a click outside it, and that click does nothing else', async () => {
    const user = await connect('Combos')
    await user.click(closeInspector())
    expect(document.activeElement).toBe(inspectorButton())
    await user.click(listButton())
    await user.click(within(screen.getByRole('group', { name: 'Keys' })).getByRole('button', { name: 'Key 3: E' }))
    expect(railOpen()).toBe(false)
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    expect(document.activeElement).toBe(listButton())
  })

  it('gives the focus to the inspector that comes back once a row is chosen, and back to the list button after', async () => {
    const user = await connect('Combos')
    await user.keyboard('{Escape}')
    await user.click(listButton())
    await user.click(rail().getByRole('button', { name: /^kl_scroll/ }))
    expect(railOpen()).toBe(false)
    expect(drawer()).toBe('inspector')
    expect(inspectorButton().getAttribute('aria-label')).toBe('Hide the inspector')
    expect(document.activeElement).toBe(closeInspector())

    await user.keyboard('{Escape}')
    expect(drawer()).toBeUndefined()
    expect(document.activeElement).toBe(listButton())
  })

  it('gives the focus back to the list button of a main area with no title, as a view still reading what it shows', async () => {
    // No screen has such a view behind its list now; this one stands in for the Sensor view that had.
    function Screen() {
      const [view, setView] = useState<'titled' | 'reading'>('titled')
      return (
        <Body>
          <Rail label="Views">
            <RailItem selected={view === 'titled'} onSelect={() => setView('titled')}>
              Titled
            </RailItem>
            <RailItem selected={view === 'reading'} onSelect={() => setView('reading')}>
              Reading
            </RailItem>
          </Rail>
          {view === 'titled' && <Main title="Titled" />}
          {view === 'reading' && (
            <Main center>
              <p className="help">Reading…</p>
            </Main>
          )}
        </Body>
      )
    }
    const user = userEvent.setup()
    render(<Screen />)
    await user.click(listButton())
    expect(drawer()).toBe('rail')
    within(screen.getByRole('navigation', { name: 'Views' }))
      .getByRole('button', { name: 'Reading' })
      .focus()
    await user.keyboard('{Enter}')
    expect(railOpen()).toBe(false)
    expect(within(screen.getByRole('main')).queryByRole('heading', { level: 1 })).toBeNull()
    expect(document.activeElement).toBe(listButton())
  })

  it('closes the inspector with Escape before Escape clears the keymap selection', async () => {
    const user = await connect('Keymap')
    const key = await screen.findByRole('button', { name: 'Key 1: Q' })
    await user.click(key)
    expect(drawer()).toBe('inspector')
    expect(document.activeElement).toBe(closeInspector())
    // The click on the key also started the wait for a key to assign; Escape ends that first.
    expect(screen.getByText('Press the key you want here')).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    expect(drawer()).toBe('inspector')

    await user.keyboard('{Escape}')
    expect(drawer()).toBeUndefined()
    expect(document.activeElement).toBe(key)
    expect(key.getAttribute('aria-pressed')).toBe('true')

    await user.keyboard('{Escape}')
    expect(key.getAttribute('aria-pressed')).toBe('false')
  })

  it('closes the inspector for a rename, so the name field in the heading under it takes the focus', async () => {
    const user = await connect('Keymap')
    await user.click(await screen.findByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}')
    expect(drawer()).toBe('inspector')
    await user.keyboard('{F2}')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Layer name' })))
    expect(drawer()).toBeUndefined()
  })

  it('puts the focus in the inspector when a command goes to a key it covers', async () => {
    const user = await connect('Keymap')
    await user.keyboard('{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'f7{Enter}')
    expect(drawer()).toBe('inspector')
    await waitFor(() => expect(document.activeElement).toBe(closeInspector()))
  })

  it('leaves Escape to a dialog over the screen, wherever the focus is', async () => {
    const user = await connect('Combos')
    expect(drawer()).toBe('inspector')
    await user.keyboard('?')
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    ;(document.activeElement as HTMLElement).blur()
    await user.keyboard('{Escape}')
    expect(dialog.isConnected).toBe(false)
    expect(drawer()).toBe('inspector')
  })

  it('leaves Escape in a text box to the box, and the inspector stays open', async () => {
    const user = await connect('Combos')
    const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' })
    await user.click(name)
    await user.keyboard('x{Escape}')
    expect(name.value).toBe('to_device')
    expect(drawer()).toBe('inspector')
    expect(document.activeElement).toBe(name)
  })
})
