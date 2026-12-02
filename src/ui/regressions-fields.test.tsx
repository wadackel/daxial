// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { withoutMacros } from '../../test/seeds'
import { fromBinary, toBinary } from '@bufbuild/protobuf'
import { ResponseSchema as MacroResponseSchema } from '../gen/dax/macro/macro_pb.js'
import { DAX_MACRO_IDENTIFIER } from '../subsystems/dax-macro'
import { defaultFakeSubsystems, type FakeSubsystem } from '../subsystems/fakes'
import { openDemoKeyboard } from '../transport/demo'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { createMacro } from './macro-test-helpers'
import { fake, connect, key, addLongTexts } from './regressions-helpers'

afterEach(cleanup)

describe('what is still unsaved survives a visit to another screen', () => {
  it('keeps one trackball mode unsaved when the other is reset after coming back', async () => {
    const user = await connect('Trackball')
    const rotation = async (name: string) => within(await screen.findByRole('region', { name })).getByRole('spinbutton', { name: 'Rotate by' })
    await user.clear(await rotation('Pointer'))
    await user.type(await rotation('Pointer'), '3{Enter}')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: /^Scroll/ }))
    await user.clear(await rotation('Scroll'))
    await user.type(await rotation('Scroll'), '32{Enter}')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await screen.findByRole('button', { name: /^Scroll/ }))
    const scroll = within(screen.getByRole('main', { name: 'Mode Scroll' }))
    await user.click(await scroll.findByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(scroll.queryByRole('button', { name: 'Reset' })).toBeNull())
    await user.click(screen.getByRole('button', { name: /^Pointer/ }))
    expect(await rotation('Pointer')).toHaveProperty('value', '3')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })

  it('keeps an edited macro tap time unsaved when a macro is created after coming back', async () => {
    const user = await connect('Macros')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const tap = screen.getByRole('spinbutton', { name: 'Tap time' })
    await user.clear(tap)
    await user.type(tap, '45{Enter}')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'm')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })
})

describe('number fields that wait for Enter', () => {
  it('keeps a number out of range with its reason, and lets a discard replace it', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const within50 = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(within50)
    await user.type(within50, '70{Enter}')
    await screen.findByText('Unsaved changes')
    await user.clear(within50)
    await user.type(within50, '99999')
    await user.tab()
    expect(within50).toHaveProperty('value', '99999')
    expect(screen.getByText('A whole number between 1 and 65535')).toBeDefined()

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Keys must land within' })).toHaveProperty('value', '50'))
    await user.click(screen.getByRole('spinbutton', { name: 'Keys must land within' }))
    await user.keyboard('{Escape}')
    await user.tab()
    expect(screen.getByText('All changes saved')).toBeDefined()
  })

  it('does not report saved after the keyboard refused what was being typed', async () => {
    // The keyboard lists more room than it takes, so the field lets through a text the keyboard refuses.
    const model = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const subsystems = defaultFakeSubsystems(model).map((each): FakeSubsystem => {
      if (each.identifier !== DAX_MACRO_IDENTIFIER) return each
      return {
        identifier: each.identifier,
        handle: (payload, notify) => {
          const response = fromBinary(MacroResponseSchema, each.handle(payload, notify))
          if (response.responseType.case === 'listMacros') response.responseType.value.maxMacroBytes = 1024
          return toBinary(MacroResponseSchema, response)
        },
      }
    })
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(model, subsystems) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'one')
    await addLongTexts(user, 3)
    await screen.findByText('Unsaved changes')
    // A fourth text this long takes the macro past its 256 bytes.
    await user.click(await screen.findByRole('button', { name: 'Type text' }))
    await user.type(await screen.findByRole('textbox', { name: 'Text to type' }), 'a'.repeat(64))
    await user.keyboard('{Meta>}s{/Meta}')
    expect(await screen.findByRole('alert')).toBeDefined()
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })
})

describe('a number applied with Enter', () => {
  it('follows a discard while the field still has the focus, and writes nothing on leaving', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const field = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(field)
    await user.type(field, '80{Enter}')
    await screen.findByText('Unsaved changes')
    expect(document.activeElement).toBe(field)
    await user.keyboard('{Meta>}{Shift>}z{/Shift}{/Meta}')
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(field).toHaveProperty('value', '50'))
    await user.tab()
    expect(screen.getByText('All changes saved')).toBeDefined()
  })
})

describe('the Discard button while a field is being typed', () => {
  it('drops a layer name not applied yet, which the keyboard could not clear once written', async () => {
    const user = await connect()
    const before = screen.getByRole('heading', { level: 1, name: /Layer/ }).textContent
    await user.click(screen.getByRole('button', { name: 'Rename this layer' }))
    await user.type(screen.getByRole('textbox', { name: 'Layer name' }), 'yy')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    expect(screen.queryByRole('textbox', { name: 'Layer name' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: before ?? '' })).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drops a combo name not applied yet, and writes nothing when the field is left', async () => {
    const user = await connect('Combos')
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByText('Unsaved changes')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'typing_then_discard')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')
    await user.tab()
    expect(screen.getByRole('heading', { name: 'to_device' })).toBeDefined()
    expect(screen.getByText('All changes saved')).toBeDefined()
  })
})

describe('what an error banner outlives', () => {
  it('still says why a layer name stayed after Discard', async () => {
    const user = await connect()
    await user.click(screen.getByRole('button', { name: 'Rename this layer' }))
    await user.type(screen.getByRole('textbox', { name: 'Layer name' }), 'Base{Enter}')
    await screen.findByRole('heading', { name: 'Base' })
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect((await screen.findByRole('alert')).textContent).toContain('cannot clear a layer name')
    // Every screen reads its data again after a discard; none of those reads may take the reason down.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByRole('alert').textContent).toContain('cannot clear a layer name')
    expect(screen.getByRole('heading', { name: 'Base' })).toBeDefined()
  })

  it('saves with the shortcut while an earlier refusal is still on show', async () => {
    const store = new KeyboardStore()
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(key('Key 1: Q'))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')
    await store.use(async () => {
      throw new Error('The keyboard is locked.')
    })
    await screen.findByRole('alert')
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    expect(await screen.findByText('All changes saved')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not save over the refusal of a write that was still on its way when the shortcut was pressed', async () => {
    const store = new KeyboardStore()
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(key('Key 1: Q'))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')
    await store.settled()
    let refuse = () => {}
    void store.use(() => new Promise<void>((_, reject) => (refuse = () => reject(new Error('refused')))))
    await vi.waitFor(() => expect(store.getState().busy).toBe(true))
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    refuse()
    expect((await screen.findByRole('alert')).textContent).toContain('refused')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByRole('alert').textContent).toContain('refused')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
  })

  it('saves with the shortcut while an earlier refusal is on show and something is being read', async () => {
    const store = new KeyboardStore()
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(key('Key 1: Q'))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')
    await store.use(async () => {
      throw new Error('The keyboard is locked.')
    })
    let finish = () => {}
    void store.read(() => new Promise<void>((resolve) => (finish = resolve)))
    await vi.waitFor(() => expect(store.getState().busy).toBe(true))
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    finish()
    expect(await screen.findByText('All changes saved')).toBeDefined()
  })
})

describe('saving while a field shows a value it refused', () => {
  /** The Combos screen with one change waiting for Save, and its "Keys must land within" field left holding 0. */
  async function refusedTiming() {
    const store = new KeyboardStore()
    const saves = vi.spyOn(store, 'saveChanges')
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Combos' }))
    await user.click(await screen.findByRole('button', { name: 'Timing' }))
    const within50 = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(within50)
    await user.type(within50, '70{Enter}')
    await screen.findByText('Unsaved changes')
    await user.clear(within50)
    await user.type(within50, '0')
    return { user, saves, within50 }
  }

  const keepsTheRefusal = async (field: HTMLElement, value: string, reason: string, saves: { mock: { calls: unknown[] } }) => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(saves.mock.calls).toHaveLength(0)
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    expect(field).toHaveProperty('value', value)
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(reason)).toBeDefined()
    // The focus goes to the field, so its reason is what the user sees next.
    expect(document.activeElement).toBe(field)
  }

  it('does not save with the shortcut while a number is refused in the field being typed', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.keyboard('{Meta>}s{/Meta}')
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
  })

  it('does not save with the Save button while a field left behind holds a refused number', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
  })

  it('does not save from the commands while a field holds a refused number', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.tab()
    await user.keyboard('{Meta>}k{/Meta}')
    await user.keyboard('Save{Enter}')
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
  })

  it('neither saves nor disconnects from the leaving dialog while a field holds a refused number', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.tab()
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    await user.click(screen.getByRole('button', { name: 'Save and disconnect' }))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await keepsTheRefusal(within50, '0', 'A whole number between 1 and 65535', saves)
    expect(screen.getByRole('heading', { name: 'dax6' })).toBeDefined()
  })

  it('saves once the refused number is put back with Escape', async () => {
    const { user, saves, within50 } = await refusedTiming()
    await user.keyboard('{Escape}{Meta>}s{/Meta}')
    expect(await screen.findByText('All changes saved')).toBeDefined()
    expect(saves).toHaveBeenCalledOnce()
    expect(within50).toHaveProperty('value', '70')
  })

  it('does not save with the shortcut while the text being typed is too long for the macro', async () => {
    const store = new KeyboardStore()
    const saves = vi.spyOn(store, 'saveChanges')
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'long')
    await addLongTexts(user, 3)
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('button', { name: 'Type text' }))
    const text = await screen.findByRole('textbox', { name: 'Text to type' })
    await user.click(text)
    await user.paste('a'.repeat(64))
    await user.keyboard('{Meta>}s{/Meta}')
    const reason = 'That would make the macro too long: a macro takes at most 256 bytes, which leaves 55 keys for this step. Shorten it, or split the macro into two.'
    await keepsTheRefusal(text, 'a'.repeat(64), reason, saves)
  })

  it('does not save with the Save button while a macro name is refused as taken', async () => {
    const store = new KeyboardStore()
    const saves = vi.spyOn(store, 'saveChanges')
    const user = userEvent.setup()
    render(<App store={store} connectors={[fake]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Macros' }))
    await createMacro(user, 'one')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'two')
    await screen.findByText('Unsaved changes')
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'one')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await keepsTheRefusal(name, 'one', 'A macro has that name already.', saves)
  })
})

describe('a Reset that leaves a field as it was', () => {
  it('drops a refused speed when the base speed is reset, though its value did not change', async () => {
    const user = await connect('Trackball')
    await user.click(await screen.findByRole('button', { name: /^Base speed/ }))
    const sensor = () => within(screen.getByRole('main', { name: 'Base speed' }))
    const cpi = () => within(screen.getByRole('region', { name: 'Base speed' })).getByRole('spinbutton', { name: 'Speed' })
    await user.click(await within(await screen.findByRole('main', { name: 'Base speed' })).findByRole('slider', { name: 'Point 1' }))
    // Written back to the default, so the base speed offers a reset that changes nothing.
    await user.clear(cpi())
    await user.type(cpi(), '800{Enter}')
    await sensor().findByRole('button', { name: 'Reset' })
    await user.clear(cpi())
    await user.type(cpi(), '1400{Enter}')
    await vi.waitFor(() => expect(cpi()).toHaveProperty('value', '1400'))
    await user.clear(cpi())
    await user.type(cpi(), '99')
    await user.tab()
    expect(cpi().getAttribute('aria-invalid')).toBe('true')
    await user.click(sensor().getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(sensor().queryByRole('button', { name: 'Reset' })).toBeNull())
    expect(cpi()).toHaveProperty('value', '1400')
    expect(cpi().getAttribute('aria-invalid')).toBe('false')
  })

  it('drops a refused name when a combo is reset, though its name did not change', async () => {
    const user = await connect('Combos')
    await user.click(await screen.findByRole('button', { name: /^er_tab/ }))
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    await screen.findByRole('button', { name: 'Reset' })
    const name = () => screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name())
    await user.click(name())
    await user.paste('n'.repeat(64))
    await user.tab()
    expect(name().getAttribute('aria-invalid')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(screen.getByRole('checkbox', { name: 'Enabled' })).toHaveProperty('checked', true))
    // The reset moves the focus to the combo's row a frame later; it must not land in the next test.
    await vi.waitFor(() => expect(document.activeElement?.textContent).toMatch(/^er_tab/))
    expect(name()).toHaveProperty('value', 'er_tab')
    expect(name().getAttribute('aria-invalid')).toBe('false')
  })

  it('drops a refused name when a macro is reset, though its name did not change', async () => {
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'demo', label: 'Demo', description: 'In memory', open: openDemoKeyboard }]} />)
    await user.click(screen.getByRole('button', { name: /Demo/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('main', { name: 'Macro esc_lang2' })
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await screen.findByRole('button', { name: 'Reset' })
    const name = () => screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name())
    await user.click(name())
    await user.paste('m'.repeat(25))
    await user.tab()
    expect(name().getAttribute('aria-invalid')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull())
    // The reset moves the focus to the macro's row a frame later; it must not land in the next test.
    await vi.waitFor(() => expect(document.activeElement?.textContent).toMatch(/^esc_lang2/))
    expect(name()).toHaveProperty('value', 'esc_lang2')
    expect(name().getAttribute('aria-invalid')).toBe('false')
  })
})

describe('a button pressed with the keyboard that removes or switches off itself', () => {
  /** Presses `button` with Enter, as from the keyboard would. */
  async function press(user: ReturnType<typeof userEvent.setup>, button: HTMLElement) {
    button.focus()
    await user.keyboard('{Enter}')
  }

  it('leaves the focus in the base speed after its Reset goes', async () => {
    const user = await connect('Trackball')
    await user.click(await screen.findByRole('button', { name: /^Base speed/ }))
    const sensor = () => within(screen.getByRole('main', { name: 'Base speed' }))
    await user.click(await within(await screen.findByRole('main', { name: 'Base speed' })).findByRole('slider', { name: 'Point 1' }))
    const cpi = within(screen.getByRole('region', { name: 'Base speed' })).getByRole('spinbutton', { name: 'Speed' })
    await user.clear(cpi)
    await user.type(cpi, '900{Enter}')
    await press(user, await sensor().findByRole('button', { name: 'Reset' }))
    await vi.waitFor(() => expect(sensor().queryByRole('button', { name: 'Reset' })).toBeNull())
    // The nearest control left in the main area: in this window without layout, the first.
    await vi.waitFor(() => expect(document.activeElement).toBe(sensor().getByRole('button', { name: 'Undo' })))
  })

  it('leaves the focus on the hold time after an encoder turn is reset', async () => {
    const user = await connect('Encoders')
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    const hold = screen.getByRole('spinbutton', { name: 'Hold time' })
    await user.clear(hold)
    await user.type(hold, '40{Enter}')
    // The key picker has a Reset key too; that one is a toggle.
    const reset = () => within(screen.getByRole('region', { name: 'Encoder binding' })).queryAllByRole('button', { name: 'Reset' }).find((button) => !button.hasAttribute('aria-pressed'))
    await vi.waitFor(() => expect(reset()).toBeDefined())
    await press(user, reset()!)
    await vi.waitFor(() => expect(reset()).toBeUndefined())
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('spinbutton', { name: 'Hold time' })))
  })

  it('leaves the focus on a combo timing after it goes back to the shared setting', async () => {
    const user = await connect('Combos')
    const editor = within(await screen.findByRole('region', { name: 'Combo' }))
    const timeout = editor.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(timeout)
    await user.type(timeout, '70{Enter}')
    await press(user, await editor.findByRole('button', { name: 'Use the shared 50 ms' }))
    await editor.findByText('Shared setting')
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.getByRole('spinbutton', { name: 'Keys must land within' })))
  })

  it('moves the focus to the next stroke button when the stroke just added cannot follow itself', async () => {
    const user = await connect('Gestures')
    await user.click(within(await screen.findByRole('navigation', { name: 'Gesture sets' })).getByRole('button', { name: /^Android/ }))
    await user.click(screen.getByRole('button', { name: 'Add gesture' }))
    const editor = within(await screen.findByRole('region', { name: 'Gesture' }))
    await vi.waitFor(() => expect(editor.getByRole('heading', { level: 2 }).textContent).toBe('Up'))
    const down = editor.getByRole('button', { name: 'Add a stroke down' })
    await press(user, down)
    await vi.waitFor(() => expect(down).toHaveProperty('disabled', true))
    await vi.waitFor(() => expect(document.activeElement).toBe(editor.getByRole('button', { name: 'Add a stroke left' })))
  })

  it('moves the focus to the set after a gesture is removed, and to the gesture again after Undo', async () => {
    const user = await connect('Gestures')
    const sets = within(await screen.findByRole('navigation', { name: 'Gesture sets' }))
    await user.click(sets.getByRole('button', { name: /^Browse/ }))
    const gesture = screen.getAllByRole('button', { name: /^Gesture / })[0]
    const name = gesture.getAttribute('aria-label')!
    await user.click(gesture)
    await press(user, within(screen.getByRole('region', { name: 'Gesture' })).getByRole('button', { name: 'Remove gesture' }))
    await vi.waitFor(() => expect(document.activeElement).toBe(sets.getByRole('button', { name: /^Browse/ })))
    await press(user, await screen.findByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name })))
  })

  it('moves the focus to the macro after a step is removed, and to the step again after Undo', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'steps')
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    // A step just added is the one selected.
    await screen.findByRole('button', { name: 'Step 1: Wait 100 ms' })
    await press(user, await within(screen.getByRole('region', { name: 'Step' })).findByRole('button', { name: 'Remove step' }))
    const row = () => within(screen.getByRole('navigation', { name: 'Macros' })).getByRole('button', { name: /^steps\s*0 steps/ })
    await vi.waitFor(() => expect(document.activeElement).toBe(row()))
    await press(user, await screen.findByRole('button', { name: 'Undo' }))
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Step 1: Wait 100 ms' })))
  })
})
