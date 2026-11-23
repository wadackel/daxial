import { screen, within } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'
import { expect, vi } from 'vitest'

/**
 * Creates a macro from the open New macro field and waits until its row has the focus. The row takes it a
 * frame after the macro appears, so typing before that would lose the focus halfway through the text.
 */
export async function createMacro(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.type(await screen.findByRole('textbox', { name: 'New macro' }), `${name}{Enter}`)
  const editor = await screen.findByRole('main', { name: `Macro ${name}` })
  const row = () => within(screen.getByRole('navigation', { name: 'Macros' })).getByRole('button', { name: new RegExp(`^${name}\\s*\\d+ steps?`) })
  await vi.waitFor(() => expect(document.activeElement).toBe(row()))
  return editor
}
