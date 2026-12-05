import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { withoutMacros } from '../../test/seeds'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'

export const fake: Connector = {
  id: 'fake',
  label: 'Fake keyboard',
  description: 'In memory',
  open: async () => createFakeKeyboard(withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))),
}

/** The dax6 with the macros its devicetree gives, which its keymap plays. */
export const withMacros: Connector = {
  id: 'fake-macros',
  label: 'Fake keyboard with macros',
  description: 'In memory',
  open: async () => createFakeKeyboard(fromSnapshot(snapshot as DeviceSnapshot)),
}

export async function connect(tab?: string) {
  const user = userEvent.setup()
  render(<App store={new KeyboardStore()} connectors={[fake]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  if (tab) await user.click(screen.getByRole('tab', { name: tab }))
  return user
}

export const keys = () => within(screen.getByRole('group', { name: 'Keys' }))
export const key = (name: string) => keys().getByRole('button', { name })


/** Adds `count` text steps of 64 keys each to the open macro: 66 bytes apiece of the 256 a macro holds. */
export async function addLongTexts(user: ReturnType<typeof userEvent.setup>, count: number) {
  for (let step = 1; step <= count; step++) {
    await user.click(await screen.findByRole('button', { name: 'Type text' }))
    const text = await screen.findByRole('textbox', { name: 'Text to type' })
    await user.click(text)
    await user.paste('a'.repeat(64))
    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: new RegExp(`^Step ${step}: Type “a{64}”`) })
  }
}
