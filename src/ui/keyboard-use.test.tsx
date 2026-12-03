// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import type { Connector } from '../app/connectors'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { CommandPalette } from './CommandPalette'

const fake: Connector = {
  id: 'fake',
  label: 'Fake keyboard',
  description: 'In memory',
  open: async () => createFakeKeyboard(fromSnapshot(snapshot as DeviceSnapshot)),
}

async function connect() {
  const user = userEvent.setup()
  render(<App store={new KeyboardStore()} connectors={[fake]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  return user
}

const keys = () => within(screen.getByRole('group', { name: 'Keys' }))
const pressed = () =>
  keys()
    .getAllByRole('button', { pressed: true })
    .map((key) => key.getAttribute('aria-label'))

afterEach(cleanup)

describe('the commands', () => {
  it('runs the command shown as chosen when more commands arrive while it is open', async () => {
    const user = userEvent.setup()
    const ran: string[] = []
    const command = (id: string, label: string) => ({ id, group: 'Do', label, run: () => void ran.push(id) })
    const { rerender } = render(<CommandPalette commands={[command('disconnect', 'Disconnect')]} onClose={() => undefined} />)
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'dis')
    rerender(<CommandPalette commands={[command('discard', 'Discard changes'), command('disconnect', 'Disconnect')]} onClose={() => undefined} />)
    await user.keyboard('{Enter}')
    expect(ran).toEqual(['disconnect'])
  })

  // The dialog takes the focus while that Enter is still being handled; the rest of the key press
  // must not reach the button it focused, or the dialog closes as it opens.
  it('opens the dialog a command opens with Enter and leaves it open', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('z')
    expect(await screen.findByText('Unsaved changes')).toBeDefined()

    await user.keyboard('{Escape}{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'disconn{Enter}')
    const leaving = screen.getByRole('alertdialog', { name: 'Unsaved changes' })
    expect(document.activeElement).toBe(within(leaving).getByRole('button', { name: 'Stay' }))
    await user.keyboard('{Escape}')

    await user.keyboard('{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'keyboard shortcuts{Enter}')
    const shortcuts = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(document.activeElement).toBe(within(shortcuts).getByRole('button', { name: /^Close/ }))
  })
})

describe('finding a key through the commands', () => {
  const search = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    await user.keyboard('{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), text)
  }
  const options = () => screen.queryAllByRole('option').map((option) => option.textContent)

  it('lists no key until something is typed', async () => {
    const user = await connect()
    await user.keyboard('{Meta>}k{/Meta}')
    expect(options().length).toBeGreaterThan(0)
    expect(options().filter((text) => text?.includes('Key on '))).toEqual([])
  })

  it('lists a key by its legend, with its layer, after the commands', async () => {
    const user = await connect()
    await search(user, 'shift')
    // Both halves of a hold-tap, as the keymap shows them.
    expect(options()).toContain('Space, ShiftKey on Layer 0')
    await user.clear(screen.getByRole('searchbox', { name: 'Search commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'layer')
    const listed = options()
    const firstKey = listed.findIndex((text) => text?.includes('Key on '))
    expect(firstKey).toBeGreaterThan(0)
    expect(listed.slice(firstKey).every((text) => text?.includes('Key on '))).toBe(true)
    // Layer by layer, and by key position within one.
    expect(listed[firstKey]).toBe('TabKey on Layer 0')
    expect(listed.indexOf('QKey on Layer 0')).toBeLessThan(listed.indexOf('~Key on Layer 2'))
  })

  it('finds a key by its full name where the legend is short', async () => {
    const user = await connect()
    await search(user, 'backspace')
    expect(options()).toContain('BkspKey on Layer 0')
    // The words that are searched are not shown.
    expect(screen.getByRole('listbox').textContent?.toLowerCase()).not.toContain('backspace')
  })

  it('leaves out a key that falls through', async () => {
    const user = await connect()
    await search(user, '▽')
    expect(options()).toEqual([])
    expect(screen.getByText('Nothing matches “▽”.')).toBeDefined()
  })

  it('goes to the layer of the key with the key selected, and does not wait for a key', async () => {
    const user = await connect()
    await search(user, 'f7{Enter}')
    expect(screen.queryByRole('dialog', { name: 'Commands' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Layer 4' }).getAttribute('aria-current')).toBe('true')
    expect(pressed()).toEqual(['Key 2: F7'])
    expect(document.activeElement).toBe(keys().getByRole('button', { name: 'Key 2: F7' }))
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    // The Enter that chose it, held long enough to repeat, does not ask for a key either.
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', code: 'Enter', repeat: true })
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    expect(pressed()).toEqual(['Key 2: F7'])
    await user.keyboard('z')
    expect(keys().getByRole('button', { name: 'Key 2: F7' })).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()

    // From another screen, and to another key of the layer already on show.
    await user.keyboard('{Meta>}]{/Meta}')
    await search(user, 'f8{Enter}')
    expect(screen.getByRole('tab', { name: 'Keymap' }).getAttribute('aria-selected')).toBe('true')
    expect(pressed()).toEqual(['Key 3: F8'])
    await search(user, 'f9{Enter}')
    expect(pressed()).toEqual(['Key 4: F9'])
    expect(screen.queryByText('Press the key you want here')).toBeNull()
  })

  it('selects the key again after the screen on show was chosen by its tab in between', async () => {
    const user = await connect()
    await search(user, 'boot')
    await user.keyboard('{Enter}')
    await screen.findByRole('heading', { name: 'Layer 7' })
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await search(user, 'space shift')
    await user.keyboard('{Enter}')
    await screen.findByRole('heading', { name: 'Layer 0' })
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Key binding' })).getByRole('heading', { level: 2 }).textContent).toContain('Space'))
  })
})

describe('driving the keymap from the keyboard', () => {
  it('assigns the next key pressed after a click on a key', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    expect(screen.getByText('Press the key you want here')).toBeDefined()
    // The picker stays within reach while the app waits.
    expect(screen.getByRole('searchbox', { name: 'Search keys' })).toBeDefined()
    await user.keyboard('z')
    expect(await keys().findByRole('button', { name: 'Key 1: Z' })).toBeDefined()
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    // The wait is over: the next key is a shortcut again.
    await user.keyboard('{ArrowRight}')
    expect(pressed()).toEqual(['Key 2: W'])
  })

  it('shows no shortcut that the wait for a key would take as the key', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    expect(screen.getByRole('button', { name: /Fall through/ }).textContent).not.toContain('⌫')
    expect(screen.queryByText('Move')).toBeNull()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: /Fall through/ }).textContent).toContain('⌫')
    expect(screen.getByText('Move')).toBeDefined()
  })

  it('keeps the screen still under the pointer until a click during the wait is complete', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    const fallThrough = screen.getByRole('button', { name: /Fall through/ })
    // Ending the wait as the button goes down would move the button from under the pointer before it comes up.
    await user.pointer({ keys: '[MouseLeft>]', target: fallThrough })
    expect(screen.getByText('Press the key you want here')).toBeDefined()
    await user.pointer({ keys: '[/MouseLeft]', target: fallThrough })
    expect(await keys().findByRole('button', { name: 'Key 1: ▽' })).toBeDefined()
    expect(screen.queryByText('Press the key you want here')).toBeNull()
  })

  it('waits for the key clicked last when another is clicked during the wait', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.click(keys().getByRole('button', { name: 'Key 2: W' }))
    expect(screen.getByText('Press the key you want here')).toBeDefined()
    await user.keyboard('z')
    expect(await keys().findByRole('button', { name: 'Key 2: Z' })).toBeDefined()
    expect(keys().getByRole('button', { name: 'Key 1: Q' })).toBeDefined()
  })

  it('leaves the app\'s own shortcuts alone while it waits after a click', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Meta>}c{/Meta}')
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    await user.click(keys().getByRole('button', { name: 'Key 2: W' }))
    await user.keyboard('{Meta>}v{/Meta}')
    expect(await keys().findByRole('button', { name: 'Key 2: Q' })).toBeDefined()
    expect(keys().getByRole('button', { name: 'Key 1: Q' })).toBeDefined()
  })

  it('assigns a combination with ⌘ once the wait was asked for with Enter', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}{Enter}{Meta>}c{/Meta}')
    expect(await keys().findByRole('button', { name: /^Key 1: .*C/ })).toBeDefined()
    expect(await screen.findByText('Unsaved changes')).toBeDefined()
  })

  it('moves across keys with the arrows and assigns the key that is pressed next', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}{ArrowRight}')
    expect(pressed()).toEqual(['Key 2: W'])

    await user.keyboard('{Enter}')
    expect(screen.getByText('Press the key you want here')).toBeDefined()
    await user.keyboard('z')
    expect(await keys().findByRole('button', { name: 'Key 2: Z' })).toBeDefined()
    expect(await screen.findByText('Unsaved changes')).toBeDefined()
  })

  it('marks the keys and the layer that hold changes not saved yet, until they are saved or discarded', async () => {
    const user = await connect()
    const marked = () => keys().queryAllByTitle('Not saved yet').map((key) => key.getAttribute('aria-label'))
    expect(marked()).toEqual([])
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('z')
    await keys().findByRole('button', { name: 'Key 1: Z' })
    expect(marked()).toEqual(['Key 1: Z'])
    expect(screen.getByRole('button', { name: 'Layer 0' }).title).toBe('Has changes that are not saved yet')
    expect(screen.getByRole('button', { name: 'Layer 1' }).title).toBe('')

    // Back to what is saved by hand: nothing differs any more.
    await user.keyboard('{Enter}q')
    await keys().findByRole('button', { name: 'Key 1: Q' })
    expect(marked()).toEqual([])

    await user.click(keys().getByRole('button', { name: 'Key 2: W' }))
    await user.keyboard('z')
    await keys().findByRole('button', { name: 'Key 2: Z' })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(marked()).toEqual([])
    expect(screen.getByRole('button', { name: 'Layer 0' }).title).toBe('')

    await user.click(keys().getByRole('button', { name: 'Key 3: E' }))
    await user.keyboard('z')
    await keys().findByRole('button', { name: 'Key 3: Z' })
    expect(marked()).toEqual(['Key 3: Z'])
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await keys().findByRole('button', { name: 'Key 3: E' })
    expect(marked()).toEqual([])
  })

  it('leaves the key alone when the wait for a key is cancelled', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    await user.keyboard('z')
    expect(keys().getByRole('button', { name: 'Key 1: Q' })).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })

  it('keeps the hold half of a hold-tap when a key is assigned by pressing it', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 40: Space, Shift' }))
    await user.keyboard('b')
    expect(await keys().findByRole('button', { name: 'Key 40: B, Shift' })).toBeDefined()
  })

  it('gives several selected keys the same thing in one step', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Shift>}')
    await user.click(keys().getByRole('button', { name: 'Key 2: W' }))
    await user.click(keys().getByRole('button', { name: 'Key 3: E' }))
    await user.keyboard('{/Shift}')
    expect(screen.getByRole('heading', { name: '3 keys selected' })).toBeDefined()

    await user.click(screen.getByRole('button', { name: /Fall through/ }))
    expect(await keys().findByRole('button', { name: 'Key 3: ▽' })).toBeDefined()
    expect(keys().getByRole('button', { name: 'Key 1: ▽' })).toBeDefined()
    expect(keys().getByRole('button', { name: 'Key 2: ▽' })).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(await keys().findByRole('button', { name: 'Key 1: Q' })).toBeDefined()
  })

  it('copies a block of keys to another layer', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}{Shift>}{ArrowRight}{/Shift}')
    expect(pressed()).toEqual(['Key 1: Q', 'Key 2: W'])
    await user.keyboard('{Meta>}c{/Meta}3{Meta>}v{/Meta}')
    expect(await keys().findByRole('button', { name: 'Key 2: W' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Layer 3' }).getAttribute('aria-current')).toBe('true')
  })

  it('lets go of the selection with Escape and with a second click on the only selected key', async () => {
    const user = await connect()
    const q = keys().getByRole('button', { name: 'Key 1: Q' })
    await user.click(q)
    await user.keyboard('{Escape}{Escape}')
    expect(keys().queryAllByRole('button', { pressed: true })).toHaveLength(0)
    await user.click(q)
    await user.click(q)
    expect(keys().queryAllByRole('button', { pressed: true })).toHaveLength(0)
  })

  it('jumps to a layer by its number, and by name through the commands', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}3')
    expect(screen.getByRole('button', { name: 'Layer 3' }).getAttribute('aria-current')).toBe('true')

    await user.keyboard('{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'layer 5{Enter}')
    expect(screen.queryByRole('dialog', { name: 'Commands' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Layer 5' }).getAttribute('aria-current')).toBe('true')
  })

  it('lists what the selected key does on every other layer, and nothing of the kind for several keys', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    const rows = within(screen.getByRole('region', { name: 'On other layers' })).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Layer 1Falls through',
      'Layer 2~',
      'Layer 3/',
      'Layer 4⌘$',
      'Layer 5Falls through',
      'Layer 6Falls through',
      'Layer 7Falls through',
      'Layer 8Falls through',
      'Layer 9Falls through',
    ])

    await user.keyboard('{Shift>}')
    await user.click(keys().getByRole('button', { name: 'Key 2: W' }))
    await user.keyboard('{/Shift}')
    expect(screen.getByRole('heading', { name: '2 keys selected' })).toBeDefined()
    expect(screen.queryByRole('region', { name: 'On other layers' })).toBeNull()
  })

  it('goes to another layer from that list with the key still selected, and does not wait for a key there', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    const others = () => within(screen.getByRole('region', { name: 'On other layers' }))
    await user.click(others().getByRole('button', { name: /^Layer 3/ }))
    expect(screen.getByRole('button', { name: 'Layer 3' }).getAttribute('aria-current')).toBe('true')
    expect(pressed()).toEqual(['Key 1: /'])
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    expect(others().getByRole('button', { name: /^Layer 0/ }).textContent).toBe('Layer 0Q')
    expect(others().queryByRole('button', { name: /^Layer 3/ })).toBeNull()

    // The row that was chosen is gone; the focus is on the key, where the arrows and Enter act.
    await waitFor(() => expect(document.activeElement).toBe(keys().getByRole('button', { name: 'Key 1: /' })))
    await user.keyboard('z')
    expect(keys().getByRole('button', { name: 'Key 1: /' })).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
    await user.keyboard('{ArrowRight}')
    expect(pressed()).toHaveLength(1)
    expect(pressed()[0]).toMatch(/^Key 2: /)
  })

  it('offers to go to the layer a key holds, and shows that layer with no key selected', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 42: Enter, Layer 3' }))
    await user.click(screen.getByRole('button', { name: /^Go to Layer 3/ }))
    expect(screen.getByRole('button', { name: 'Layer 3' }).getAttribute('aria-current')).toBe('true')
    expect(keys().queryAllByRole('button', { pressed: true })).toHaveLength(0)
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Go to / })).toBeNull()

    // The button is gone with the selection; the focus is on the layer it named, not nowhere.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Layer 3' })))
  })

  it('offers no layer to go to for a key that uses none', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    expect(screen.getByRole('region', { name: 'Or choose' })).toBeDefined()
    expect(screen.queryByRole('button', { name: /^Go to / })).toBeNull()
    await user.click(keys().getByRole('button', { name: 'Key 40: Space, Shift' }))
    expect(screen.queryByRole('button', { name: /^Go to / })).toBeNull()
  })

  it('lists under a layer\'s heading the keys that lead to it, and goes to one with that key selected and no wait for a key', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}{Escape}3')
    expect(screen.getByText(/^Reached from:/).textContent).toBe('Reached from: Enter on Layer 0')
    await user.click(screen.getByRole('button', { name: 'Enter on Layer 0' }))
    expect(screen.getByRole('button', { name: 'Layer 0' }).getAttribute('aria-current')).toBe('true')
    expect(pressed()).toEqual(['Key 42: Enter, Layer 3'])
    expect(screen.queryByText('Press the key you want here')).toBeNull()
    expect(screen.getByRole('button', { name: /^Go to Layer 3/ })).toBeDefined()

    // The focus is on the key, where the arrows and Enter act; a key pressed now is not assigned.
    await waitFor(() => expect(document.activeElement).toBe(keys().getByRole('button', { name: 'Key 42: Enter, Layer 3' })))
    await user.keyboard('z')
    expect(keys().getByRole('button', { name: 'Key 42: Enter, Layer 3' })).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()

    // A key that only holds a layer is called by what it does, not by the layer it leads to.
    await user.keyboard('{Escape}7')
    expect(screen.getByText(/^Reached from:/).textContent).toBe('Reached from: Hold on Layer 4')
  })

  it('says nothing of the kind on the base layer, and says so on a layer no key leads to', async () => {
    const user = await connect()
    expect(screen.queryByText(/^Reached from:/)).toBeNull()
    expect(screen.queryByText('No key leads here.')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Layer 1' }))
    expect(screen.getByText('No key leads here.')).toBeDefined()
    expect(screen.queryByText(/^Reached from:/)).toBeNull()
  })

  it('opens the keymap image from the commands and from the keymap, and closes it on Escape', async () => {
    // jsdom has no canvas to draw on; the picture itself is checked where it is laid out.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'export{Enter}')
    const dialog = screen.getByRole('dialog', { name: 'Keymap image' })
    expect(within(dialog).getByRole('img', { name: 'All layers of dax6' })).toBeDefined()
    expect(within(dialog).getByRole('button', { name: 'Download PNG' })).toBeDefined()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Export image' }))
    expect(screen.getByRole('dialog', { name: 'Keymap image' })).toBeDefined()
  })

  it('shows as debug text what the keyboard holds, an edited key and a written setting marked, and no serial number', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await screen.findByRole('button', { name: /^Scroll/ }))
    const speed = within(await screen.findByRole('region', { name: 'Scroll' })).getByRole('spinbutton', { name: 'Speed' })
    await user.clear(speed)
    await user.type(speed, '17.2{Enter}')
    await vi.waitFor(() => expect(screen.getByRole('navigation', { name: 'Trackball' }).textContent).toContain('17.2 steps/cm'))

    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'debug text{Enter}')
    const dialog = screen.getByRole('dialog', { name: 'Debug text' })
    const text = () => dialog.querySelector('pre')?.textContent ?? ''
    await vi.waitFor(() => expect(text()).toMatch(/^daxial debug text\n/))
    expect(text()).toContain('pending             dax_pointer\n')
    expect(text()).toContain('scale_div[1]  int32  = 32  default 64  range 1..32767  [written unsaved]')
    expect(text()).toMatch(/^\* {3}1 {2}Key Press#1 0x0007001d 0x00000000 \(Z\)$/m)
    expect(text()).toContain('## Settings: dax_trackball\ncpi[0]')
    // An owner without typed settings answers NOT_FOUND, which is no failure and no section.
    expect(text()).not.toContain('## Settings: dax_combo')
    expect(text()).not.toContain('failed:')
    expect(text()).not.toContain((snapshot as DeviceSnapshot).identity.serialNumber)
    expect(within(dialog).getByRole('button', { name: 'Download .txt' })).toHaveProperty('disabled', false)
  })

  it('shows the settings file with every binding by its behavior name, says it holds unsaved changes, and leaves the serial number out', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')

    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'export settings{Enter}')
    const dialog = screen.getByRole('dialog', { name: 'Export settings' })
    const text = () => dialog.querySelector('pre')?.textContent ?? ''
    await vi.waitFor(() => expect(text()).toMatch(/^\{\n {2}"format": "daxial-settings",\n/))
    const file = JSON.parse(text()) as { keyboard: string; layers: { id: number; bindings: { behavior: string; param1: number }[] }[] }
    expect(file.keyboard).toBe('dax6')
    expect(file.layers[0].bindings[1]).toEqual({ behavior: 'Key Press', param1: 0x0007001d, param2: 0 })
    expect(text()).toContain('"key": "scale_div"')
    expect(text()).not.toContain((snapshot as DeviceSnapshot).identity.serialNumber)
    expect(within(dialog).getByText(/The keyboard has unsaved changes/)).toBeDefined()
    expect(within(dialog).getByRole('button', { name: 'Download .json' })).toHaveProperty('disabled', false)
  })

  it('loads an exported file back after asking, since it replaces unsaved changes, and refuses one for another keyboard', async () => {
    const user = await connect()
    const command = async (name: string) => {
      await user.click(screen.getByRole('button', { name: 'Commands' }))
      await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), `${name}{Enter}`)
    }
    await command('export settings')
    const exported = screen.getByRole('dialog', { name: 'Export settings' })
    await vi.waitFor(() => expect(exported.querySelector('pre')?.textContent).toMatch(/^\{/))
    const text = exported.querySelector('pre')!.textContent
    await user.keyboard('{Escape}')

    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('z{Escape}')
    await screen.findByText('Unsaved changes')
    expect(keys().getByRole('button', { name: 'Key 1: Z' })).toBeDefined()

    await command('import settings')
    const dialog = screen.getByRole('dialog', { name: 'Import settings' })
    await user.upload(within(dialog).getByLabelText('Settings file'), new File([text.replace('"keyboard": "dax6"', '"keyboard": "daxs"')], 'other.json', { type: 'application/json' }))
    expect(await within(dialog).findByText('The file is for a daxs, and this keyboard is a dax6.')).toBeDefined()
    expect(keys().getByRole('button', { name: 'Key 1: Z' })).toBeDefined()

    await user.upload(within(dialog).getByLabelText('Settings file'), new File([text], 'dax6.json', { type: 'application/json' }))
    expect(await within(dialog).findByText(/The keyboard has unsaved changes\. Loading dax6\.json replaces them/)).toBeDefined()
    expect(keys().getByRole('button', { name: 'Key 1: Z' })).toBeDefined()
    await user.click(within(dialog).getByRole('button', { name: 'Replace and load' }))
    expect(await within(dialog).findByText('Loaded dax6.json.')).toBeDefined()
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(keys().getByRole('button', { name: 'Key 1: Q' })).toBeDefined()
  })

  it('loads nothing once the import dialog is closed while the file is being checked', async () => {
    let release = () => {}
    const store = new KeyboardStore()
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'export settings{Enter}')
    const exported = screen.getByRole('dialog', { name: 'Export settings' })
    await vi.waitFor(() => expect(exported.querySelector('pre')?.textContent).toMatch(/^\{/))
    const text = exported.querySelector('pre')!.textContent.replace(/"param1": 458772/, '"param1": 458781')
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'import settings{Enter}')
    // The keyboard is kept busy, so the check waits until the dialog is gone.
    void store.use(() => new Promise<void>((resolve) => (release = resolve)))
    await user.upload(within(screen.getByRole('dialog', { name: 'Import settings' })).getByLabelText('Settings file'), new File([text], 'dax6.json', { type: 'application/json' }))
    await screen.findByText('Checking the file against the keyboard…')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    release()
    await store.settled()
    // A load the dialog started would be queued only once the check answered.
    await new Promise((resolve) => setTimeout(resolve, 50))
    await store.settled()
    expect(keys().getByRole('button', { name: 'Key 1: Q' })).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })

  it('opens another screen from the commands and lists the shortcuts on ?', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'encoders{Enter}')
    expect(screen.getByRole('tab', { name: 'Encoders' }).getAttribute('aria-selected')).toBe('true')

    await user.keyboard('?')
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeDefined()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
  })

  it('lets Enter press a focused button elsewhere while a key is selected', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('z')
    expect(await screen.findByText('Unsaved changes')).toBeDefined()

    screen.getByRole('button', { name: 'Save' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('All changes saved')).toBeDefined()
    expect(screen.queryByText('Press the key you want here')).toBeNull()
  })

  it('keeps the screen shortcuts off while a dialog is open, wherever the focus is', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('{Escape}?')
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    await user.click(within(dialog).getByText('Everywhere'))
    await user.keyboard('x')
    expect(keys().getByRole('button', { name: 'Key 1: Q' })).toBeDefined()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })

  it('saves with the shortcut, and asks before disconnecting with unsaved changes', async () => {
    const user = await connect()
    await user.click(keys().getByRole('button', { name: 'Key 1: Q' }))
    await user.keyboard('z')
    expect(await screen.findByText('Unsaved changes')).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    const leaving = screen.getByRole('alertdialog', { name: 'Unsaved changes' })
    await user.click(within(leaving).getByRole('button', { name: 'Stay' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()

    await user.keyboard('{Meta>}s{/Meta}')
    expect(await screen.findByText('All changes saved')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('button', { name: /Fake keyboard/ })).toBeDefined()
  })
})
