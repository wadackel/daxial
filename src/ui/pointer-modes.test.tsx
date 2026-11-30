// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { POINTER_KEYS } from '../subsystems/dax-pointer'
import { defaultFakeSubsystems } from '../subsystems/fakes'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { connect, key, keys } from './regressions-helpers'

afterEach(cleanup)

const rail = () => within(screen.getByRole('navigation', { name: 'Trackball' }))

async function createMode(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(rail().getByRole('button', { name: '+ New mode' }))
  await user.type(screen.getByRole('textbox', { name: 'New mode' }), `${name}{Enter}`)
  return screen.findByRole('main', { name: `Mode ${name}` })
}

describe('pointer modes', () => {
  it('makes a mode off unless called, at ×1, which a key then calls by name', async () => {
    const user = await connect('Trackball')
    await rail().findByRole('button', { name: /^Pointer/ })
    const precision = within(await createMode(user, 'Precision'))
    expect(rail().getByRole('button', { name: /^Precision/ }).textContent).toBe('Precision×1 · when called')
    expect(precision.getByText('Nothing turns it on yet: no key calls it.')).toBeDefined()
    const divisor = within(screen.getByRole('region', { name: 'Precision' })).getByRole('spinbutton', { name: 'Divide by' })
    await user.clear(divisor)
    await user.type(divisor, '3{Enter}')
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Precision/ }).textContent).toBe('Precision×0.333 · when called'))

    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Hold Pointer Mode')
    // It starts on the first mode there is, as a macro behavior starts on a macro.
    await keys().findByRole('button', { name: 'Key 1: Pointer, Hold mode' })
    expect((screen.getByRole('combobox', { name: 'Mode' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('Pointer')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mode' }), 'Precision')
    await keys().findByRole('button', { name: 'Key 1: Precision, Hold mode' })

    // A mode a key calls shows that key, and cannot be deleted: its number would go to the next mode made.
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await rail().findByRole('button', { name: /^Precision/ }))
    const shown = within(await screen.findByRole('main', { name: 'Mode Precision' }))
    await shown.findByText(/Keys that call it: 1 on /)
    expect(shown.getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    expect(shown.getByText(/Keys still call it/)).toBeDefined()
  })

  it('deletes a mode nothing calls, and Discard brings it back', async () => {
    const user = await connect('Trackball')
    await rail().findByRole('button', { name: /^Pointer/ })
    const precision = within(await createMode(user, 'Precision'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await user.click(await precision.findByRole('button', { name: 'Delete' }))
    await vi.waitFor(() => expect(rail().queryByRole('button', { name: /^Precision/ })).toBeNull())
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(await rail().findByRole('button', { name: /^Precision/ })).toBeDefined()
  })

  it('refuses a name another mode has, or one the firmware gives a mode, before writing it', async () => {
    const user = await connect('Trackball')
    await rail().findByRole('button', { name: /^Pointer/ })
    await user.click(rail().getByRole('button', { name: '+ New mode' }))
    const name = screen.getByRole('textbox', { name: 'New mode' })
    await user.type(name, 'Scroll')
    expect(name.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true)
  })

  it('lets an encoder turn toggle a mode, never hold one', async () => {
    const user = await connect('Encoders')
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    const behaviors = [...(screen.getByRole('combobox', { name: 'Behavior' }) as HTMLSelectElement).options].map((option) => option.textContent)
    expect(behaviors).toContain('Toggle Pointer Mode')
    expect(behaviors).not.toContain('Hold Pointer Mode')
  })

  it('turns the mouse layer on for the whole trackball', async () => {
    const user = await connect('Trackball')
    await user.click(await rail().findByRole('button', { name: /^Mouse layer/ }))
    await user.click(within(screen.getByRole('main', { name: 'Mouse layer' })).getByRole('checkbox', { name: 'Switch to a layer while the ball moves' }))
    await screen.findByText('Unsaved changes')
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Mouse layer/ }).textContent).toMatch(/while the ball moves$/))
  })

  it('says the firmware does not match when the keyboard lacks a mode setting', async () => {
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    // A firmware from before modes lists no called_only.
    const settings = (model.settings ?? []).map((owner) => (owner.owner === 'dax_pointer' ? { ...owner, settings: owner.settings.filter((setting) => setting.key !== POINTER_KEYS.calledOnly) } : owner))
    const subsystems = defaultFakeSubsystems({ ...model, settings })
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'old', label: 'Old keyboard', description: 'In memory', open: async () => createFakeKeyboard(model, subsystems) }]} />)
    await user.click(screen.getByRole('button', { name: /Old keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
    expect(await screen.findByText(/lists no called_only for pointer mode 0\. Its firmware does not match/)).toBeDefined()
  })
})
