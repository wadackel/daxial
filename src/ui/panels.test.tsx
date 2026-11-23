// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'

// The width rules live in index.css, which jsdom never loads: these tests watch the open and closed
// state the CSS reads, not whether a panel is laid over the page.

const fake: Connector = {
  id: 'fake',
  label: 'Fake keyboard',
  description: 'In memory',
  open: async () => createFakeKeyboard(fromSnapshot(snapshot as DeviceSnapshot)),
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
const showInspector = () => screen.getByRole('button', { name: 'Show the inspector' })
const showList = () => screen.getByRole('button', { name: 'Show the list' })

afterEach(cleanup)

describe('the panels laid over a narrow window', () => {
  it('hides the inspector on close and keeps what was selected, until the toggle or another selection opens it', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Close the inspector' }))
    expect(inspectorOpen()).toBe(false)
    expect(rail().getByRole('button', { name: /^to_device\s*Tab \+ B/ }).getAttribute('aria-current')).toBe('true')
    expect(document.activeElement).toBe(showInspector())
    expect(showInspector().getAttribute('aria-expanded')).toBe('false')

    // Changing the combo's keys redraws the inspector without choosing anything new.
    await user.click(within(screen.getByRole('group', { name: 'Keys' })).getByRole('button', { name: 'Key 3: E' }))
    await screen.findByText('Unsaved changes')
    expect(inspectorOpen()).toBe(false)

    await user.click(showInspector())
    expect(inspectorOpen()).toBe(true)
    expect(showInspector().getAttribute('aria-expanded')).toBe('true')
    await user.click(showInspector())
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
    await user.click(showList())
    expect(railOpen()).toBe(true)
    expect(showList().getAttribute('aria-expanded')).toBe('true')
    await user.click(rail().getByRole('button', { name: /^kl_scroll/ }))
    expect(railOpen()).toBe(false)

    await user.click(showList())
    rail().getByRole('button', { name: /^kl_scroll/ }).focus()
    await user.keyboard('{ArrowDown}')
    expect(rail().getByRole('button', { name: /^to_device_left/ }).getAttribute('aria-current')).toBe('true')
    expect(railOpen()).toBe(true)

    await user.keyboard('{Enter}')
    expect(railOpen()).toBe(false)
  })

  it('shows one panel at a time: the open list hides the inspector until it closes', async () => {
    const user = await connect('Combos')
    expect(showInspector().getAttribute('aria-expanded')).toBe('true')
    await user.click(showList())
    expect(railOpen()).toBe(true)
    expect(showInspector().getAttribute('aria-expanded')).toBe('false')

    await user.click(showInspector())
    expect(railOpen()).toBe(false)
    expect(inspectorOpen()).toBe(true)
    expect(showInspector().getAttribute('aria-expanded')).toBe('true')

    // Choosing in the list closes it, and the inspector of what was chosen comes back.
    await user.click(showList())
    await user.click(rail().getByRole('button', { name: /^kl_scroll/ }))
    expect(railOpen()).toBe(false)
    expect(showInspector().getAttribute('aria-expanded')).toBe('true')
  })

  it('closes the list once a wider window stops laying it over the page and hides its button', async () => {
    const user = await connect('Combos')
    await user.click(showList())
    act(() => window.dispatchEvent(new Event('resize')))
    expect(railOpen()).toBe(true)

    // jsdom has no stylesheet: this rule stands in for the width at which index.css hides the button.
    const wide = document.createElement('style')
    wide.textContent = '.rail-toggle{display:none}'
    document.head.append(wide)
    try {
      act(() => window.dispatchEvent(new Event('resize')))
      expect(railOpen()).toBe(false)
      expect(showInspector().getAttribute('aria-expanded')).toBe('true')
    } finally {
      wide.remove()
    }
  })

  it('keeps both buttons in the keymap heading while a layer is renamed', async () => {
    const user = await connect('Keymap')
    await user.click(screen.getByRole('button', { name: /^Rename this layer/ }))
    await screen.findByRole('textbox', { name: 'Layer name' })
    expect(showInspector()).toBeTruthy()
    await user.click(showList())
    expect(railOpen()).toBe(true)
  })

  it('offers the list on the macros screen while it has no macro and so no heading', async () => {
    const user = await connect('Macros')
    await screen.findByText('No macros yet')
    expect(within(screen.getByRole('main')).queryByRole('heading', { level: 1 })).toBeNull()
    await user.click(showList())
    expect(railOpen()).toBe(true)
  })
})
