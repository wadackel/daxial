// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMacro } from './macro-test-helpers'
import { connect, key } from './regressions-helpers'

afterEach(cleanup)

type User = ReturnType<typeof userEvent.setup>

const rail = (label: string) => within(screen.getByRole('navigation', { name: label }))
const row = (label: string, name: string) => rail(label).getByRole('button', { name: new RegExp(`^${name}`) })
/** Deletes from the keyboard, as someone clearing several rows in a row would. */
async function pressDelete(user: User) {
  ;(await screen.findByRole('button', { name: 'Delete' })).focus()
  await user.keyboard('{Enter}')
}
async function expectFocusedRow(label: string, name: string) {
  await vi.waitFor(() => expect(document.activeElement).toBe(row(label, name)))
  expect(row(label, name).getAttribute('aria-current')).toBe('true')
}

describe('after a Delete the rail selects the next row, or the previous one after the last', () => {
  async function createMode(user: User, name: string) {
    await user.click(rail('Trackball').getByRole('button', { name: '+ New mode' }))
    await user.type(screen.getByRole('textbox', { name: 'New mode' }), `${name}{Enter}`)
    await screen.findByRole('main', { name: `Mode ${name}` })
  }

  it('on the Trackball screen, and a mode just made has the focus on its row', async () => {
    const user = await connect('Trackball')
    await rail('Trackball').findByRole('button', { name: /^Pointer/ })
    for (const name of ['Alpha', 'Bravo', 'Charlie']) {
      await createMode(user, name)
      await expectFocusedRow('Trackball', name)
    }
    await user.click(row('Trackball', 'Bravo'))
    await pressDelete(user)
    await screen.findByRole('main', { name: 'Mode Charlie' })
    await expectFocusedRow('Trackball', 'Charlie')
    await pressDelete(user)
    await screen.findByRole('main', { name: 'Mode Alpha' })
    await expectFocusedRow('Trackball', 'Alpha')
  })

  it('on the Trackball screen, the mode that fills the last slot has the focus once New mode is gone', async () => {
    const user = await connect('Trackball')
    await rail('Trackball').findByRole('button', { name: /^Pointer/ })
    const names = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6']
    for (const name of names) await createMode(user, name)
    expect(rail('Trackball').queryByRole('button', { name: '+ New mode' })).toBeNull()
    await expectFocusedRow('Trackball', 'M6')
    await user.click(row('Trackball', 'M3'))
    await pressDelete(user)
    await expectFocusedRow('Trackball', 'M4')
  })

  it('on the Macros screen', async () => {
    const user = await connect('Macros')
    // The first macro takes the slot the fixture's thumb key plays, so it cannot be deleted.
    for (const name of ['played', 'alpha', 'bravo', 'charlie']) {
      if (name !== 'played') await user.click(screen.getByRole('button', { name: '+ New macro' }))
      await createMacro(user, name)
    }
    await user.click(row('Macros', 'bravo'))
    await pressDelete(user)
    await screen.findByRole('main', { name: 'Macro charlie' })
    await expectFocusedRow('Macros', 'charlie')
    await pressDelete(user)
    await screen.findByRole('main', { name: 'Macro alpha' })
    await expectFocusedRow('Macros', 'alpha')
  })

  it('on the Combos screen', async () => {
    const user = await connect('Combos')
    const add = async (name: string, keys: [string, string]) => {
      await user.click(await screen.findByRole('button', { name: '+ New combo' }))
      await user.type(screen.getByRole('textbox', { name: 'Name' }), `${name}{Enter}`)
      for (const each of keys) await user.click(key(each))
      await user.click(screen.getByRole('button', { name: 'Add combo' }))
      await rail('Combos').findByRole('button', { name: new RegExp(`^${name}`) })
    }
    await add('alpha', ['Key 5: T', 'Key 6: Y'])
    await add('bravo', ['Key 7: U', 'Key 8: I'])
    await add('charlie', ['Key 9: O', 'Key 10: P'])
    await screen.findByText('Combos · 8 of 8')
    await user.click(row('Combos', 'bravo'))
    await pressDelete(user)
    await screen.findByText('Combos · 7 of 8')
    await expectFocusedRow('Combos', 'charlie')
    await pressDelete(user)
    await screen.findByText('Combos · 6 of 8')
    await expectFocusedRow('Combos', 'alpha')
  })
})
