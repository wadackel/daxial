// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { fc, it } from '@fast-check/vitest'
import { afterEach, describe, expect, vi } from 'vitest'
import { generatedKeyboard } from '../../test/generated-keyboard'
import { KeyboardStore } from '../app/keyboard-store'
import type { KeyboardSeed } from '../device/snapshot'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'

afterEach(cleanup)

/** The dialogs the commands open: the words that find the command, and the dialog's name. */
const DIALOGS = [
  ['Export keymap image', 'Keymap image'],
  ['Export settings', 'Export settings'],
  ['Import settings', 'Import settings'],
  ['Export debug text', 'Debug text'],
  ['Keyboard shortcuts', 'Keyboard shortcuts'],
]

describe('the screens on a keyboard of any shape', () => {
  it.prop([generatedKeyboard], { numRuns: 20 })('open, every one and every dialog, without an error', async (seed: KeyboardSeed) => {
    const errors: unknown[] = []
    const onError = (event: ErrorEvent) => errors.push(event.error)
    window.addEventListener('error', onError)
    const logged = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args))
    try {
      const store = new KeyboardStore()
      const user = userEvent.setup({ delay: null })
      render(<App store={store} connectors={[{ id: 'generated', label: 'Generated keyboard', description: 'In memory', open: async () => createFakeKeyboard(seed) }]} />)
      await user.click(screen.getByRole('button', { name: /Generated keyboard/ }))
      within(await screen.findByRole('banner')).getByRole('heading', { name: seed.identity.name })
      const settle = () => act(() => store.settled())
      const shown = async (where: string) => {
        await settle()
        await settle()
        expect(within(screen.getByRole('banner')).getByRole('heading', { name: seed.identity.name }), where).toBeDefined()
      }
      // What a rail lists, leaving out the buttons that open a form to add something.
      const rows = () => screen.queryAllByRole('navigation').flatMap((rail) => [...rail.querySelectorAll<HTMLButtonElement>('button.row:not([aria-expanded])')])
      // Each opens an editor: a key at either end of the keymap, and the first turns of the encoders.
      const editors = () => [
        ...(screen.queryByRole('group', { name: 'Keys' }) ? within(screen.getByRole('group', { name: 'Keys' })).getAllByRole('button').filter((_, index, all) => index === 0 || index === all.length - 1) : []),
        ...screen.queryAllByRole('button', { name: /, (Clockwise|Counterclockwise)/ }).slice(0, 4),
      ]
      const openEditors = async (where: string) => {
        for (let each = 0; each < editors().length; each++) {
          await user.click(editors()[each])
          await shown(`${where}, editor ${each}`)
        }
      }
      for (const tab of screen.getAllByRole('tab').map((each) => each.textContent ?? '')) {
        await user.click(screen.getByRole('tab', { name: tab }))
        await shown(tab)
        if (rows().length === 0) await openEditors(tab)
        for (let index = 0; index < rows().length; index++) {
          const row = rows()[index]
          const name = `${tab}, ${row.textContent}`
          await user.click(row)
          await shown(name)
          // The editors draw what an item holds: open them on the first item and the last.
          if (index === 0 || index === rows().length - 1) await openEditors(name)
        }
      }
      for (const [command, dialog] of DIALOGS) {
        await user.click(screen.getByRole('button', { name: 'Commands' }))
        await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), `${command}{Enter}`)
        await screen.findByRole('dialog', { name: dialog })
        await settle()
        await user.keyboard('{Escape}')
        expect(within(screen.getByRole('banner')).getByRole('heading', { name: seed.identity.name }), dialog).toBeDefined()
      }
      expect(errors).toEqual([])
    } finally {
      window.removeEventListener('error', onError)
      logged.mockRestore()
      cleanup()
    }
  }, 120_000)
})
