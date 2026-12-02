// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { withoutMacros, withReservedLayers } from '../../test/seeds'
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { keys } from './regressions-helpers'

afterEach(cleanup)

const roomy: Connector = {
  id: 'fake',
  label: 'Fake keyboard',
  description: 'In memory',
  open: async () => createFakeKeyboard(withReservedLayers(withoutMacros(fromSnapshot(snapshot as DeviceSnapshot)), 6)),
}

async function connect() {
  const user = userEvent.setup()
  const store = new KeyboardStore()
  render(<App store={store} connectors={[roomy]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  return { user, store }
}

const rail = () => within(screen.getByRole('navigation', { name: 'Layers' }))
/** The rows' names in keymap order, without their menu buttons or shortcut digits. */
const rows = () =>
  rail()
    .getAllByRole('button')
    .filter((button) => button.hasAttribute('aria-current'))
    .map((button) => button.textContent?.replace(/\s*\d$/, ''))
const menuFor = async (user: ReturnType<typeof userEvent.setup>, label: string) => {
  await user.click(rail().getByRole('button', { name: `Actions for ${label}` }))
  return within(screen.getByRole('menu', { name: `Actions for ${label}` }))
}

async function newLayer(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(rail().getByRole('button', { name: '+ New layer' }))
  await user.type(screen.getByRole('textbox', { name: 'New layer' }), `${name}{Enter}`)
  await screen.findByRole('heading', { level: 1, name })
}

describe('layers on the keymap screen', () => {
  it('makes a named layer at the end, says no key leads there, and puts one there from the keyboard picture', async () => {
    const { user, store } = await connect()
    await newLayer(user, 'Arrows')
    expect(rows().at(-1)).toBe('Arrows')
    expect(screen.getByText(/No key leads here/)).toBeTruthy()
    // Added since the last save: the whole layer is unsaved.
    expect(rail().getByRole('button', { name: /^Arrows/ }).title).toBe('Has changes that are not saved yet')

    await user.click(screen.getByRole('button', { name: 'Choose a key that leads here' }))
    const banner = screen.getByRole('group', { name: 'Choosing a key' })
    expect(within(banner).getByRole('combobox', { name: 'Layer to put the key on' })).toHaveProperty('value', '0')
    // The first key of the first layer is a plain key press, which can keep its tap.
    await user.click(keys().getAllByRole('button')[0]!)
    await screen.findByRole('heading', { name: 'Lead to Arrows' })
    await user.click(screen.getByRole('radio', { name: 'Held, keeps its tap' }))
    await user.click(screen.getByRole('button', { name: 'Put it on this key' }))

    const reached = await screen.findByRole('button', { name: /on Layer 0$/ })
    expect(reached.closest('p')?.textContent).toMatch(/^Reached from:/)
    const layerTap = store.getState().keyboard!.behaviors.find((behavior) => behavior.displayName === 'Layer-Tap')!.id
    expect(store.getState().keyboard!.keymap.layers[0]!.bindings[0]).toMatchObject({ behaviorId: layerTap, param1: 10 })
  })

  it('chooses the key by keyboard alone, and Esc stops choosing', async () => {
    const { user } = await connect()
    await newLayer(user, 'Nav')
    await user.click(screen.getByRole('button', { name: 'Choose a key that leads here' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Choosing a key' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Choose a key that leads here' }))
    await user.keyboard('{ArrowRight}')
    await screen.findByRole('heading', { name: 'Lead to Nav' })
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Put it on this key' }))
    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: /on Layer 0$/ })
  })

  it('holds a delete back while something leads to the layer, goes there, and comes back', async () => {
    const { user } = await connect()
    await user.click(rail().getByRole('button', { name: /^Layer 5/ }))
    await user.click((await menuFor(user, 'Layer 5')).getByRole('menuitem', { name: 'Delete' }))
    const panel = await screen.findByRole('group', { name: 'Deleting Layer 5' })
    expect(within(panel).getByText(/can't be deleted yet/)).toBeTruthy()
    expect(rows()).toContain('Layer 5')

    await user.click(within(panel).getByRole('button', { name: /on Layer 0$/ }))
    await screen.findByRole('heading', { level: 1, name: 'Layer 0' })
    const back = screen.getByRole('button', { name: 'Back to Layer 5' })
    expect(back.closest('p')?.textContent).toMatch(/^Deleting Layer 5 waits on \d+ uses?\./)
    await user.click(back)
    await screen.findByRole('group', { name: 'Deleting Layer 5' })
    await user.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(screen.queryByRole('group', { name: 'Deleting Layer 5' })).toBeNull()
  })

  it('deletes a layer nothing uses and selects the row that takes its place', async () => {
    const { user } = await connect()
    await newLayer(user, 'Spare')
    await newLayer(user, 'Other')
    await user.click(rail().getByRole('button', { name: /^Spare/ }))
    await user.click((await menuFor(user, 'Spare')).getByRole('menuitem', { name: 'Delete' }))
    await vi.waitFor(() => expect(rows()).not.toContain('Spare'))
    await screen.findByRole('heading', { level: 1, name: 'Other' })
    await vi.waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Other/))
  })

  it('moves a layer with its menu, keeps the first where it is, and says why an item cannot be used', async () => {
    const { user, store } = await connect()
    const ids = () => store.getState().keyboard!.keymap.layers.map((layer) => layer.id)
    await user.click((await menuFor(user, 'Layer 3')).getByRole('menuitem', { name: 'Move up' }))
    await vi.waitFor(() => expect(ids().slice(0, 4)).toEqual([0, 1, 3, 2]))

    const first = await menuFor(user, rows()[0]!)
    expect(first.getByRole('menuitem', { name: /Move up/ }).getAttribute('aria-disabled')).toBe('true')
    expect(first.getByRole('menuitem', { name: /Delete/ }).textContent).toMatch(/Always kept/)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('renames a layer from its menu while another is shown', async () => {
    const { user } = await connect()
    await user.click((await menuFor(user, 'Layer 4')).getByRole('menuitem', { name: /Rename/ }))
    const field = await screen.findByRole('textbox', { name: 'Layer name' })
    await user.clear(field)
    await user.type(field, 'Nav{Enter}')
    await screen.findByRole('heading', { level: 1, name: 'Nav' })
    expect(rows()[4]).toBe('Nav')
  })

  it('keeps the focus on the moved row\'s menu button, so it can be moved again', async () => {
    const { user, store } = await connect()
    await user.click((await menuFor(user, 'Layer 2')).getByRole('menuitem', { name: 'Move down' }))
    await vi.waitFor(() => expect(store.getState().keyboard!.keymap.layers.map((layer) => layer.id).slice(0, 4)).toEqual([0, 1, 3, 2]))
    await vi.waitFor(() => expect(document.activeElement?.closest('[data-layer]')?.getAttribute('data-layer')).toBe('2'))
    expect(document.activeElement?.getAttribute('aria-haspopup')).toBe('menu')
  })

  it('duplicates a layer right below it, named "<source> copy"', async () => {
    const { user } = await connect()
    await user.click((await menuFor(user, 'Layer 2')).getByRole('menuitem', { name: 'Duplicate' }))
    const field = screen.getByRole('textbox', { name: 'Duplicate Layer 2' })
    expect(field).toHaveProperty('value', 'Layer 2 copy')
    await user.keyboard('{Enter}')
    await screen.findByRole('heading', { level: 1, name: 'Layer 2 copy' })
    expect(rows()[3]).toBe('Layer 2 copy')
  })
})
