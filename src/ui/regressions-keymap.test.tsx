// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { openDemoKeyboard } from '../transport/demo'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { fake, connect, keys, key } from './regressions-helpers'

afterEach(cleanup)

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

describe('layers that share a name', () => {
  const options = (name: string) => within(screen.getByRole('combobox', { name })).getAllByRole('option').map((option) => option.textContent)
  const told = ['Layer 0', 'Dup (1)', 'Dup (2)', 'Layer 3']

  it('takes a name another layer has, and tells the two apart by position wherever a layer is chosen', async () => {
    const user = await connect()
    const rail = () => within(screen.getByRole('navigation', { name: 'Layers' }))
    // While only one layer has the name, it shows as it is.
    for (const [position, heading] of [[1, 'Dup'], [2, 'Dup (2)']] as const) {
      await user.click(rail().getByRole('button', { name: `Layer ${position}` }))
      await user.click(screen.getByRole('button', { name: 'Rename this layer' }))
      const field = screen.getByRole('textbox', { name: 'Layer name' })
      await user.clear(field)
      await user.type(field, 'Dup{Enter}')
      await screen.findByRole('heading', { level: 1, name: heading })
    }
    // The rows, not their menu buttons.
    const rows = rail().getAllByRole('button').filter((button) => !button.hasAttribute('aria-haspopup'))
    expect(rows.map((button) => button.textContent?.replace(/\s*\d$/, '')).slice(0, 4)).toEqual(told)

    await user.click(rail().getByRole('button', { name: 'Layer 0' }))
    await user.click(key('Key 22: ;, Layer 5'))
    expect(options('When held').slice(0, 4)).toEqual(told)

    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await screen.findByRole('button', { name: /^Mouse layer/ }))
    await user.click(screen.getByRole('checkbox', { name: 'Switch to a layer while the ball moves' }))
    await vi.waitFor(() => expect(options('Layer').slice(0, 4)).toEqual(told))

    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    const chips = within(await screen.findByRole('group', { name: 'Works on layers' }))
    expect(chips.getAllByRole('checkbox').map((chip) => chip.textContent).slice(0, 4)).toEqual(told)
  })
})
