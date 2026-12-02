// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeyboardStore } from '../app/keyboard-store'
import { App } from './App'
import { fake, keys } from './regressions-helpers'
import { SHORTCUT_GROUPS } from './shortcuts'

/*
 * The shortcuts list says what each key does and where. Each of its lines is pressed here with the
 * keys the line shows, and a line under Everywhere on every screen, so the list cannot claim a key,
 * or a place, that no handler takes. A line added to the list needs a check below that shows its claim.
 */

type User = ReturnType<typeof userEvent.setup>
interface Line {
  user: User
  store: KeyboardStore
  /** The keys the line shows, a range such as 0–9 spelled out. */
  keys: string[]
  press: (key: string) => Promise<void>
}
type Check = (line: Line) => Promise<void>

const NAMED: Record<string, string> = {
  Esc: '{Escape}',
  Enter: '{Enter}',
  F2: '{F2}',
  '⌫': '{Backspace}',
  '←': '{ArrowLeft}',
  '→': '{ArrowRight}',
  '↑': '{ArrowUp}',
  '↓': '{ArrowDown}',
  // user-event reads a lone `[` as the start of a key code.
  '[': '[[',
}
const MODIFIERS: Record<string, string> = { '⌘': 'Meta', '⇧': 'Shift' }

/** The list's spelling of a key, as user-event types it: `⌘⇧Z` holds Meta and Shift around z. */
const typed = (shown: string) => {
  const held: string[] = []
  let rest = shown
  while (MODIFIERS[rest[0]] && rest.length > 1) {
    held.push(MODIFIERS[rest[0]])
    rest = rest.slice(1)
  }
  const key = NAMED[rest] ?? rest.toLowerCase()
  return `${held.map((name) => `{${name}>}`).join('')}${key}${held.toReversed().map((name) => `{/${name}}`).join('')}`
}

const spelledOut = (shown: string[]) =>
  shown.flatMap((key, index) => {
    if (key !== '–') return shown[index - 1] === '–' ? [] : [key]
    const [from, to] = [Number(shown[index - 1]), Number(shown[index + 1])]
    return Array.from({ length: to - from }, (_, step) => String(from + step + 1))
  })

async function connect() {
  const user = userEvent.setup()
  const store = new KeyboardStore()
  render(<App store={store} connectors={[fake]} />)
  await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
  await screen.findByRole('heading', { name: 'dax6' })
  return { user, store }
}

const tabs = () => screen.getAllByRole('tab').map((tab) => tab.getAttribute('title') ?? '')
const shownTab = () => screen.getAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true')?.getAttribute('title')
const idle = () => waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false))

const keyAt = (position: number) => keys().getAllByRole('button').find((key) => key.dataset.key === String(position))!
const selected = () => keys().queryAllByRole('button', { pressed: true }).map((key) => Number(key.dataset.key))
/** A key with a neighbor on every side on the dax6: the third of the second row. */
const MIDDLE = 14
const waitingText = 'Press the key you want here'
/** A key selected with the wait for a key that its click starts already over. */
const selectKey = async (user: User, position = MIDDLE) => {
  await user.click(keyAt(position))
  await user.keyboard('{Escape}')
}

const turn = (name: string) => screen.getByRole('button', { name: new RegExp(`^Left encoder, ${name}`) })
const turnPressed = () => screen.getAllByRole('button').find((button) => button.getAttribute('aria-pressed') === 'true' && /encoder,/.test(button.getAttribute('aria-label') ?? ''))

const numberField = async (user: User) => {
  await user.click(screen.getByRole('tab', { name: 'Combos' }))
  await user.click(await screen.findByRole('button', { name: 'Timing' }))
  const field = screen.getByRole('spinbutton', { name: 'Keys must land within' })
  await user.click(field)
  return field
}

const CHECKS: Record<string, Record<string, Check>> = {
  Everywhere: {
    Commands: async ({ keys: [open], press }) => {
      await press(open)
      expect(screen.getByRole('dialog', { name: 'Commands' })).toBeDefined()
      await press(open)
      expect(screen.queryByRole('dialog')).toBeNull()
    },
    Save: async ({ store, keys: [save], press }) => {
      const saved = vi.spyOn(store, 'saveChanges')
      await press(save)
      await waitFor(() => expect(saved).toHaveBeenCalledOnce())
      saved.mockRestore()
    },
    'Discard changes': async ({ store, keys: [discard], press }) => {
      const discarded = vi.spyOn(store, 'discardChanges')
      await press(discard)
      await waitFor(() => expect(discarded).toHaveBeenCalledOnce())
      discarded.mockRestore()
    },
    'Next screen, previous screen': async ({ keys: [next, previous], press }) => {
      const all = tabs()
      const from = all.indexOf(shownTab()!)
      await press(next)
      expect(shownTab()).toBe(all[(from + 1) % all.length])
      await press(previous)
      expect(shownTab()).toBe(all[from])
    },
    'This list': async ({ user, keys: [open], press }) => {
      await press(open)
      expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeDefined()
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Close/ }))
    },
    'Close, cancel': async ({ user, keys: [close], press }) => {
      await user.click(screen.getByRole('button', { name: 'Commands' }))
      await press(close)
      expect(screen.queryByRole('dialog')).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }))
      await press(close)
      expect(screen.queryByRole('dialog')).toBeNull()
    },
  },
  Keymap: {
    'Move across keys': async ({ user, keys: arrows, press }) => {
      for (const arrow of arrows) {
        await selectKey(user)
        await press(arrow)
        expect(selected()).toHaveLength(1)
        expect(selected()).not.toEqual([MIDDLE])
      }
    },
    'Add the next key to the selection': async ({ user, keys: arrows, press }) => {
      for (const arrow of arrows) {
        await selectKey(user)
        await press(arrow)
        expect(selected()).toHaveLength(2)
        expect(selected()).toContain(MIDDLE)
      }
    },
    'Stop waiting for a key after a click, so the shortcuts below work': async ({ user, keys: [stop], press }) => {
      await user.click(keyAt(MIDDLE))
      expect(screen.getByText(waitingText)).toBeDefined()
      await press(stop)
      expect(screen.queryByText(waitingText)).toBeNull()
      expect(selected()).toEqual([MIDDLE])
    },
    'Wait for a key again': async ({ user, keys: [wait], press }) => {
      await selectKey(user)
      await press(wait)
      expect(screen.getByText(waitingText)).toBeDefined()
    },
    'Clear the selection': async ({ user, keys: [clear], press }) => {
      await selectKey(user)
      await press(clear)
      expect(selected()).toEqual([])
    },
    'Search for a key by name': async ({ user, keys: [search], press }) => {
      await selectKey(user)
      await press(search)
      expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search keys' }))
    },
    'Make the keys fall through': async ({ user, keys: [fallThrough], press }) => {
      await selectKey(user)
      await press(fallThrough)
      await waitFor(() => expect(keyAt(MIDDLE).getAttribute('aria-label')).toBe(`Key ${MIDDLE}: ▽`))
    },
    'Make the keys do nothing': async ({ user, keys: [nothing], press }) => {
      await selectKey(user)
      await press(nothing)
      await waitFor(() => expect(keyAt(MIDDLE).getAttribute('aria-label')).toBe(`Key ${MIDDLE}: no action`))
    },
    'Select the whole layer': async ({ keys: [all], press }) => {
      await press(all)
      expect(selected()).toHaveLength(keys().getAllByRole('button').length)
    },
    'Copy, paste the selected keys': async ({ user, keys: [copy, paste], press }) => {
      await selectKey(user, 1)
      await press(copy)
      await selectKey(user, 2)
      await press(paste)
      expect(await keys().findByRole('button', { name: 'Key 2: Q' })).toBeDefined()
    },
    'Go to a layer': async ({ keys: digits, press }) => {
      for (const digit of digits) {
        await press(digit)
        expect(screen.getByRole('button', { name: `Layer ${digit}` }).getAttribute('aria-current')).toBe('true')
      }
    },
    'Rename the layer': async ({ keys: [rename], press }) => {
      await press(rename)
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Layer name' }))
    },
  },
  'Lists and tables': {
    'Previous, next item in a list': async ({ user, keys: [up, down], press }) => {
      const walked: string[] = []
      for (const name of tabs()) {
        await user.click(screen.getByRole('tab', { name }))
        await idle()
        const rows = [...document.querySelectorAll<HTMLButtonElement>('.rail button.row:not(:disabled):not([aria-expanded])')]
        if (rows.length < 2) continue
        rows[0].focus()
        await press(down)
        expect(document.activeElement, name).toBe(rows[1])
        await press(up)
        expect(document.activeElement, name).toBe(rows[0])
        walked.push(name)
      }
      // A selector that no longer finds the rows would otherwise pass with nothing checked.
      expect(walked).toEqual(expect.arrayContaining(['Keymap', 'Gestures', 'Combos']))
    },
    'Move across the turns of an encoder': async ({ user, keys: arrows, press }) => {
      await user.click(screen.getByRole('tab', { name: 'Encoders' }))
      // A row holds two turns, and the arrows stay in it: one of them has a neighbor on each side.
      for (const arrow of arrows) {
        let moved = false
        for (const from of ['Layer 1, Clockwise', 'Layer 1, Counterclockwise']) {
          await user.click(await screen.findByRole('button', { name: new RegExp(`^Left encoder, ${from}`) }))
          await press(arrow)
          const now = turnPressed()
          moved ||= now !== undefined && now !== turn(from)
        }
        expect(moved, arrow).toBe(true)
      }
    },
    'Move a point of a speed curve': async ({ user, keys: [left, up, down, right], press }) => {
      await movesBasePoint({ user, press, moves: [[right, '0.5 cm/s'], [left, '0.0 cm/s'], [up, '1410 CPI'], [down, '1400 CPI']] })
    },
    'Move a point ten steps': async ({ user, keys: [left, up, down, right], press }) => {
      await movesBasePoint({ user, press, moves: [[right, '5.0 cm/s'], [left, '0.0 cm/s'], [up, '1500 CPI'], [down, '1400 CPI']] })
    },
    'Previous, next option in a row of choices': async ({ user, keys: [previous, next], press }) => {
      await user.click(screen.getByRole('tab', { name: 'Trackball' }))
      await user.click(await screen.findByRole('button', { name: /^Scroll/ }))
      const radio = (name: string) => within(screen.getByRole('radiogroup', { name: 'By itself' })).getByRole('radio', { name })
      const checked = () => within(screen.getByRole('radiogroup', { name: 'By itself' })).getAllByRole('radio').find((each) => each.getAttribute('aria-checked') === 'true')?.textContent
      radio('On layers').focus()
      await press(next)
      await waitFor(() => expect(checked()).toBe('When called'))
      await idle()
      await waitFor(() => expect(document.activeElement).toBe(radio('When called')))
      await press(previous)
      await waitFor(() => expect(checked()).toBe('On layers'))
    },
    'Leave a search or a text field as it was': async ({ user, keys: [leave], press }) => {
      await selectKey(user)
      const search = screen.getByRole('searchbox', { name: 'Search keys' })
      await user.type(search, 'enter')
      await press(leave)
      expect(search).toHaveProperty('value', '')

      await user.keyboard('{F2}abc')
      await press(leave)
      expect(screen.queryByRole('textbox', { name: 'Layer name' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Layer 0' })).toBeDefined()

      const field = await numberField(user)
      await user.clear(field)
      await user.type(field, '41')
      await press(leave)
      expect(field).toHaveProperty('value', '50')
    },
  },
  Numbers: {
    'One step up or down': async ({ user, keys: [up, down], press }) => {
      const field = await numberField(user)
      await press(up)
      expect(field).toHaveProperty('value', '51')
      await press(down)
      expect(field).toHaveProperty('value', '50')
    },
    'Ten steps': async ({ user, keys: [up, down], press }) => {
      const field = await numberField(user)
      await press(up)
      expect(field).toHaveProperty('value', '60')
      await press(down)
      expect(field).toHaveProperty('value', '50')
    },
    Apply: async ({ user, keys: [apply], press }) => {
      const field = await numberField(user)
      await user.clear(field)
      await user.type(field, '41')
      await press(apply)
      expect(await screen.findByText('Unsaved changes')).toBeDefined()
      expect(field.getAttribute('aria-valuenow')).toBe('41')
    },
  },
}

/** Presses each key on the first point of the base pointer curve, and waits for the place it names. */
async function movesBasePoint({ user, press, moves }: { user: ReturnType<typeof userEvent.setup>; press: (key: string) => Promise<void>; moves: [string, string][] }) {
  await user.click(screen.getByRole('tab', { name: 'Trackball' }))
  await user.click(await screen.findByRole('button', { name: /^Base speed/ }))
  const point = () => within(screen.getByRole('main', { name: 'Base speed' })).getByRole('slider', { name: 'Point 1' })
  ;(await within(screen.getByRole('main', { name: 'Base speed' })).findByRole('slider', { name: 'Point 1' })).focus()
  for (const [key, place] of moves) {
    await press(key)
    await waitFor(() => expect(point().getAttribute('aria-valuetext')).toContain(place))
    point().focus()
  }
}

/** Lines whose claim holds on every screen. */
const EVERYWHERE = 'Everywhere'

afterEach(cleanup)

describe('the shortcuts list', () => {
  it('has a check for each of its lines, under the same heading', () => {
    const listed = SHORTCUT_GROUPS.flatMap((group) => group.lines.map(([label]) => `${group.title}: ${label}`))
    const checked = Object.entries(CHECKS).flatMap(([title, lines]) => Object.keys(lines).map((label) => `${title}: ${label}`))
    expect(listed, 'Each line of the shortcuts list has a check in CHECKS here that presses its keys').toEqual(checked)
  })

  for (const group of SHORTCUT_GROUPS) {
    for (const [label, shown] of group.lines) {
      const check = CHECKS[group.title]?.[label]
      if (!check) continue
      it(`${group.title}: ${label} (${shown.join(' ')})`, async () => {
        const { user, store } = await connect()
        const line = { user, store, keys: spelledOut(shown), press: (key: string) => user.keyboard(typed(key)) }
        if (group.title !== EVERYWHERE) return check(line)
        for (const name of tabs()) {
          await user.click(screen.getByRole('tab', { name }))
          await idle()
          await check(line)
        }
      })
    }
  }
})
