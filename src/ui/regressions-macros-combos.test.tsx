// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { withoutMacros } from '../../test/seeds'
import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { type Request as ComboRequest, RequestSchema as ComboRequestSchema, ResponseSchema as ComboResponseSchema } from '../gen/dax/combo/combo_pb.js'
import { RequestSchema as MacroRequestSchema, ResponseSchema as MacroResponseSchema } from '../gen/dax/macro/macro_pb.js'
import { DAX_MACRO_IDENTIFIER } from '../subsystems/dax-macro'
import { defaultFakeSubsystems, type FakeSubsystem } from '../subsystems/fakes'
import { RUNTIME_COMBO_IDENTIFIER } from '../subsystems/runtime-combo'
import { createFakeRuntimeCombo } from '../subsystems/runtime-combo-fake'
import { openDemoKeyboard } from '../transport/demo'
import { createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { createMacro } from './macro-test-helpers'
import { fake, connect, keys, key } from './regressions-helpers'

afterEach(cleanup)

describe('macros by name', () => {
  it('lets a key choose a macro by its name and shows that name on the key', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'greeting{Enter}')
    await screen.findByRole('main', { name: 'Macro greeting' })
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await keys().findByRole('button', { name: 'Key 1: greeting, Macro' })
    expect((screen.getByRole('combobox', { name: 'Macro' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('greeting')
  })

  it('names a key by the macro the keyboard has again after a rename is discarded from the keymap', async () => {
    const user = await connect('Macros')
    await createMacro(user, 'foo')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Macro' }), 'foo')
    await keys().findByRole('button', { name: 'Key 1: foo, Macro' })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await user.click(await screen.findByRole('button', { name: /^foo\s*\d+ steps?/ }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'bar{Enter}')
    await screen.findByRole('main', { name: 'Macro bar' })
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(await keys().findByRole('button', { name: 'Key 1: bar, Macro' }))

    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await keys().findByRole('button', { name: 'Key 1: foo, Macro' })
    expect((screen.getByRole('combobox', { name: 'Macro' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('foo')
  })

  it('offers no macro that a discard from the keymap took back, and still offers one it brought back', async () => {
    const user = await connect('Macros')
    // The first new macro takes slot 0, which the fixture's thumb key plays, so it could not be deleted.
    await createMacro(user, 'played')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'kept')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, 'zed')
    await user.click(screen.getByRole('button', { name: /^kept\s*\d+ steps?/ }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /^kept\s*\d+ steps?/ })).toBeNull())
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await screen.findByText('All changes saved')

    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    const offered = () => within(screen.getByRole('combobox', { name: 'Macro' })).getAllByRole('option').map((option) => option.textContent)
    await vi.waitFor(() => expect(offered()).toContain('kept'))
    expect(offered()).not.toContain('zed')

    await user.keyboard('{Escape}{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'kept')
    const commands = () => screen.queryAllByRole('option').map((option) => option.textContent)
    expect(commands()).toContain('keptMacro')
    await user.clear(screen.getByRole('searchbox', { name: 'Search commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'zed')
    expect(commands()).not.toContain('zedMacro')
  })

  it('says so when a key plays a macro that does not exist', async () => {
    const user = await connect()
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await keys().findByRole('button', { name: 'Key 1: No macro, Macro' })
    expect(screen.getByText(/Nothing plays here yet/)).toBeDefined()
  })

  it('shows a macro by its number, and says why, when the keyboard will not list its macros', async () => {
    const refusal = toBinary(MacroResponseSchema, create(MacroResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    const refusingList = (subsystem: FakeSubsystem): FakeSubsystem =>
      subsystem.identifier !== DAX_MACRO_IDENTIFIER
        ? subsystem
        : { ...subsystem, handle: (payload, notify) => (fromBinary(MacroRequestSchema, payload).requestType.case === 'listMacros' ? refusal : subsystem.handle(payload, notify)) }
    const seed = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(seed, defaultFakeSubsystems(seed).map(refusingList)) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    expect(screen.getByText(/The keyboard would not list its macros, so a key that plays one shows its number\. Macro request failed: Busy/)).toBeDefined()

    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await keys().findByRole('button', { name: 'Key 1: 0, Macro' })
    expect(screen.queryByText(/Nothing plays here yet/)).toBeNull()
  })

  it('leaves after Save and disconnect when the save went through and only reading back failed', async () => {
    const refusal = toBinary(MacroResponseSchema, create(MacroResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    let refusing = false
    const refusingList = (subsystem: FakeSubsystem): FakeSubsystem =>
      subsystem.identifier !== DAX_MACRO_IDENTIFIER
        ? subsystem
        : { ...subsystem, handle: (payload, notify) => (refusing && fromBinary(MacroRequestSchema, payload).requestType.case === 'listMacros' ? refusal : subsystem.handle(payload, notify)) }
    const seed = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(seed, defaultFakeSubsystems(seed).map(refusingList)) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(key('Key 1: Q'))
    await user.keyboard('z')
    await screen.findByText('Unsaved changes')

    refusing = true
    await user.keyboard('{Meta>}k{/Meta}')
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'disconn{Enter}')
    await user.click(screen.getByRole('button', { name: 'Save and disconnect' }))
    expect(await screen.findByRole('button', { name: /Fake keyboard/ })).toBeDefined()
  })

  it('does not say nothing plays a macro when the keyboard will not list its combos', async () => {
    const refusal = toBinary(ComboResponseSchema, create(ComboResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    const refusingList = (subsystem: FakeSubsystem): FakeSubsystem =>
      subsystem.identifier !== RUNTIME_COMBO_IDENTIFIER
        ? subsystem
        : { ...subsystem, handle: (payload, notify) => (fromBinary(ComboRequestSchema, payload).requestType.case === 'listCombos' ? refusal : subsystem.handle(payload, notify)) }
    const seed = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(seed, defaultFakeSubsystems(seed).map(refusingList)) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'lonely{Enter}')
    await screen.findByRole('main', { name: 'Macro lonely' })
    expect(await screen.findByText(/The keyboard would not list its combos, so what else plays it is not known\./)).toBeDefined()
    expect(screen.queryByText('Nothing plays it yet.')).toBeNull()
  })
})

describe('a macro that keys play', () => {
  it('names the combo and the encoder turn that play it too, and stays until they let go', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'first{Enter}')
    await screen.findByRole('main', { name: 'Macro first' })

    await user.click(screen.getByRole('tab', { name: 'Combos' }))
    await user.click(await screen.findByRole('button', { name: /^to_device\s*Tab \+ B/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await screen.findByText('Unsaved changes')

    await user.click(screen.getByRole('tab', { name: 'Encoders' }))
    await user.click(screen.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise: .*first/ })

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    const editor = await screen.findByRole('main', { name: 'Macro first' })
    await within(editor).findByText(
      'Keys that play it: 1 on Layer 0. Also played by the combo to_device, the left encoder turned clockwise on Layer 3.',
    )
    expect(within(editor).getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    expect(
      within(editor).getByText(
        'Keys still play it (1 on Layer 0). Still played by the combo to_device, the left encoder turned clockwise on Layer 3. Give them something else first.',
      ),
    ).toBeDefined()
  })

  it('names the set of a gesture that plays it as the Gestures screen does', async () => {
    const user = await connect('Macros')
    await user.type(await screen.findByRole('textbox', { name: 'New macro' }), 'foo{Enter}')
    await screen.findByRole('main', { name: 'Macro foo' })

    await user.click(screen.getByRole('tab', { name: 'Gestures' }))
    await user.click(within(await screen.findByRole('navigation', { name: 'Gesture sets' })).getByRole('button', { name: /^Android/ }))
    await user.click(screen.getByRole('button', { name: /^Gesture ←: / }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Runtime Macro')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Macro' }), 'foo')
    await screen.findByRole('button', { name: /^Gesture ←: .*foo/ })

    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await user.click(await screen.findByRole('button', { name: /^foo/ }))
    const editor = await screen.findByRole('main', { name: 'Macro foo' })
    expect(await within(editor).findByText('Keys that play it: 1 on Layer 0. Also played by the gesture ← in Android.')).toBeDefined()
    expect(
      within(editor).getByText('Keys still play it (1 on Layer 0). Still played by the gesture ← in Android. Give them something else first.'),
    ).toBeDefined()
  })

  it('takes its keys along when renamed, and cannot be deleted from under them', async () => {
    const user = await connect('Macros')
    const editor = await createMacro(user, 'first')
    expect(within(editor).getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    expect(within(editor).getByText('Keys still play it (1 on Layer 0). Give them something else first.')).toBeDefined()

    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed{Enter}')
    const renamed = await screen.findByRole('main', { name: 'Macro renamed' })
    await within(renamed).findByText('Keys that play it: 1 on Layer 0.')
    await screen.findByText('Unsaved changes')
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    expect(keys().getByRole('button', { name: /^Key 41: renamed/ })).toBeDefined()
  })
})

describe('the key picture of a combo', () => {
  it('moves the focus with the arrows as the keymap does, without changing the combo', async () => {
    const user = await connect('Combos')
    const q = await keys().findByRole('button', { name: /^Key 1:/ })
    q.focus()
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement?.getAttribute('data-key')).toBe('2')
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement?.getAttribute('data-key')).toBe('14')
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })
})

describe('duplicating a combo', () => {
  /** The Combos screen, with every request that would change a combo noted. */
  async function combos(maxCombos?: number, refuseNames = false) {
    const writes: ComboRequest['requestType'][] = []
    const model = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
    const subsystems = defaultFakeSubsystems(model).map((each): FakeSubsystem => {
      if (each.identifier !== RUNTIME_COMBO_IDENTIFIER) return each
      const behaviorIds = model.behaviors.map((behavior) => behavior.id)
      const combo = maxCombos === undefined ? each : createFakeRuntimeCombo({ behaviorIds, ...model.combos!, maxCombos })
      return {
        identifier: each.identifier,
        handle: (payload, notify) => {
          const { requestType } = fromBinary(ComboRequestSchema, payload)
          if (!/^(get|list)/.test(requestType.case ?? '')) writes.push(requestType)
          if (refuseNames && requestType.case === 'setComboName') {
            return toBinary(ComboResponseSchema, create(ComboResponseSchema, { responseType: { case: 'error', value: { message: 'no room for a name' } } }))
          }
          return combo.handle(payload, notify)
        },
      }
    })
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(model, subsystems) }]} />)
    await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
    await user.click(await screen.findByRole('tab', { name: 'Combos' }))
    await screen.findByRole('heading', { name: 'to_device' })
    return { user, writes }
  }

  const editor = () => within(screen.getByRole('region', { name: 'Combo' }))
  const behavior = () => (editor().getByRole('combobox', { name: 'Behavior' }) as HTMLSelectElement).selectedOptions[0].textContent

  it('opens a draft filled from the combo and sends nothing to the keyboard', async () => {
    const { user, writes } = await combos()
    const copied = behavior()
    await user.click(editor().getByRole('button', { name: 'Duplicate' }))

    await screen.findByRole('heading', { name: 'New combo' })
    expect(editor().getByRole('heading', { name: 'Tab + B' })).toBeDefined()
    expect(editor().getByText('New combo · not added yet')).toBeDefined()
    expect(key('Key 29: B').getAttribute('aria-pressed')).toBe('true')
    expect(editor().getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'to_device copy')
    expect(behavior()).toBe(copied)
    expect(editor().getByRole('checkbox', { name: 'Layer 1' }).getAttribute('aria-checked')).toBe('true')
    expect(editor().getByRole('checkbox', { name: 'Layer 2' }).getAttribute('aria-checked')).toBe('false')
    // Until a key is changed the copy sits on the keys of its source, and the screen says so as for any draft.
    expect(screen.getByText(/to_device uses the same keys/)).toBeDefined()
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ New combo' })))

    expect(writes).toEqual([])
    expect(screen.getByText('Combos · 5 of 8')).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()

    await user.click(editor().getByRole('button', { name: 'Start over' }))
    expect(editor().getByRole('heading', { name: 'No keys yet' })).toBeDefined()
    expect(editor().getByRole('textbox', { name: 'Name' })).toHaveProperty('value', '')
    expect(editor().getByRole('checkbox', { name: 'Layer 1' }).getAttribute('aria-checked')).toBe('false')
    expect(writes).toEqual([])
  })

  it('adds the copy as a second combo once a key is changed', async () => {
    const { user, writes } = await combos()
    const timeout = () => editor().getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(timeout())
    await user.type(timeout(), '70{Enter}')
    await screen.findByText('Only this combo')
    const copied = behavior()
    const source = writes.findLast((each) => each.case === 'setCombo')?.value
    writes.length = 0

    await user.click(editor().getByRole('button', { name: 'Duplicate' }))
    await screen.findByRole('heading', { name: 'New combo' })
    expect(timeout()).toHaveProperty('value', '70')
    await user.click(key('Key 29: B'))
    await user.click(keys().getByRole('button', { name: /^Key 28:/ }))
    expect(screen.queryByText(/uses the same keys/)).toBeNull()
    expect(writes).toEqual([])
    await user.click(editor().getByRole('button', { name: 'Add combo' }))

    await screen.findByRole('button', { name: /^to_device copy\s*Tab \+ V · Hold Layer 7$/ })
    expect(screen.getByRole('button', { name: /^to_device\s*Tab \+ B · Hold Layer 7$/ })).toBeDefined()
    expect(screen.getByText('Combos · 6 of 8')).toBeDefined()
    await screen.findByText('Added by you')
    expect(editor().getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'to_device copy')
    expect(behavior()).toBe(copied)
    expect(editor().getByRole('checkbox', { name: 'Layer 1' }).getAttribute('aria-checked')).toBe('true')
    expect(timeout()).toHaveProperty('value', '70')
    expect(screen.getByText('Unsaved changes')).toBeDefined()

    expect(writes.map((each) => each.case)).toEqual(['setCombo', 'setComboName'])
    expect(writes[0].value).toMatchObject({
      index: 5,
      keyPositions: [0, 28],
      behavior: source?.behavior,
      layerMask: 3,
      enabled: true,
      timeoutMs: 70,
      requirePriorIdleMs: 0,
      slowReleaseOverride: source?.slowReleaseOverride,
    })
    expect(writes[1].value).toMatchObject({ index: 5, name: 'to_device copy' })
  })

  it('cannot duplicate when every combo exists, and says why', async () => {
    const { user, writes } = await combos(4)
    expect(screen.getByText('Combos · 4 of 4')).toBeDefined()
    expect(editor().getByRole('button', { name: 'Duplicate' })).toHaveProperty('disabled', true)
    expect(editor().getByText('All 4 combos exist. Delete one to make room for a copy.')).toBeDefined()
    await user.click(editor().getByRole('button', { name: 'Duplicate' }))
    expect(screen.getByRole('heading', { name: 'to_device' })).toBeDefined()
    expect(writes).toEqual([])
  })

  it('counts the copy as unsaved and ends the draft when the keyboard takes the combo but not its name', async () => {
    const { user } = await combos(undefined, true)
    await user.click(editor().getByRole('button', { name: 'Duplicate' }))
    await screen.findByRole('heading', { name: 'New combo' })
    await user.click(key('Key 29: B'))
    await user.click(key('Key 28: V'))
    await user.click(editor().getByRole('button', { name: 'Add combo' }))
    expect((await screen.findByRole('alert')).textContent).toContain('no room for a name')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    expect(screen.getByRole('heading', { name: 'Combos · 6 of 8' })).toBeDefined()
    await user.click(screen.getByRole('button', { name: '+ New combo' }))
    expect(editor().getByText('No keys yet')).toBeDefined()
  })
})

describe('a combo timing that follows the shared setting', () => {
  const editor = () => within(screen.getByRole('region', { name: 'Combo' }))
  const timeout = () => editor().getByRole('spinbutton', { name: 'Keys must land within' })

  it('keeps the shared number as the combo’s own once it is typed', async () => {
    const user = await connect('Combos')
    await screen.findByRole('heading', { name: 'to_device' })
    expect(timeout()).toHaveProperty('value', '50')
    expect(editor().getByText('Shared setting')).toBeDefined()

    await user.clear(timeout())
    await user.type(timeout(), '50{Enter}')
    await editor().findByText('Only this combo')
    expect(screen.getByText('Unsaved changes')).toBeDefined()

    // The combo keeps its 50 when the shared timing moves.
    await user.click(screen.getByRole('button', { name: 'Timing' }))
    const shared = screen.getByRole('spinbutton', { name: 'Keys must land within' })
    await user.clear(shared)
    await user.type(shared, '80{Enter}')
    await vi.waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Keys must land within' })).toHaveProperty('value', '80'))
    await user.click(screen.getByRole('button', { name: /^to_device\s*Tab \+ B/ }))
    expect(timeout()).toHaveProperty('value', '50')
    expect(editor().getByText('Only this combo')).toBeDefined()
  })

  it('keeps the shared number when the field is left, as the save shortcut does', async () => {
    const user = await connect('Combos')
    await screen.findByRole('heading', { name: 'to_device' })
    await user.clear(timeout())
    await user.type(timeout(), '50')
    await user.tab()
    await editor().findByText('Only this combo')
  })

  it('writes nothing when the field is only passed through, or a following quiet time is set to 0', async () => {
    const user = await connect('Combos')
    await screen.findByRole('heading', { name: 'to_device' })
    await user.click(timeout())
    await user.keyboard('{Enter}')
    await user.tab()
    // 0 is how the record says "follow the shared setting", so it cannot be this combo's own.
    const quiet = editor().getByRole('spinbutton', { name: 'Quiet time before' })
    await user.clear(quiet)
    await user.type(quiet, '0{Enter}')
    await user.tab()
    expect(editor().getByText('Shared setting')).toBeDefined()
    expect(editor().getByText('Shared setting · off')).toBeDefined()
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })
})

describe('a macro from the firmware defaults', () => {
  afterEach(cleanup)

  async function demoMacros() {
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'demo', label: 'Demo', description: 'In memory', open: openDemoKeyboard }]} />)
    await user.click(screen.getByRole('button', { name: /Demo/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('heading', { name: 'Macros · 1 of 8' })
    return user
  }
  const row = (name: string) => within(screen.getByRole('navigation', { name: 'Macros' })).getByRole('button', { name: new RegExp(`^${name}\\s*\\d+ steps?`) })
  const create = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(screen.getByRole('button', { name: '+ New macro' }))
    await createMacro(user, name)
  }

  it('is not marked while nobody edited it, and a save with nothing edited leaves nothing unsaved on screen', async () => {
    const user = await demoMacros()
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')
  })

  it('marks only the macro that was edited, until it is saved', async () => {
    const user = await demoMacros()
    await create(user, 'mine')
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await screen.findByText('Unsaved changes')
    await vi.waitFor(() => expect(row('mine').textContent).toContain('not saved yet'))
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')

    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(screen.getByRole('tab', { name: 'Macros' }))
    await screen.findByRole('heading', { name: 'Macros · 2 of 8' })
    expect(row('mine').textContent).toContain('not saved yet')

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await vi.waitFor(() => expect(row('mine').textContent).not.toContain('not saved yet'))
  })

  it('cannot be deleted, and is brought back by a reset once it was edited and saved', async () => {
    const user = await demoMacros()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.getByText('A macro that comes with the firmware cannot be deleted. Edit its steps instead.')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    await user.click(await screen.findByRole('button', { name: 'Reset' }))
    await screen.findByText('Unsaved changes')
    await vi.waitFor(() => expect(row('esc_lang2').textContent).toContain('2 steps'))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('All changes saved')
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
  })

  it('says why a reset is refused while another macro has the name it comes with', async () => {
    const user = await demoMacros()
    const name = screen.getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'renamed{Enter}')
    await screen.findByRole('main', { name: 'Macro renamed' })
    await create(user, 'esc_lang2')
    await user.click(row('renamed'))
    await user.click(await screen.findByRole('button', { name: 'Reset' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Another macro has the name this one comes with.')
    expect(row('renamed')).toBeDefined()
    expect(row('esc_lang2').textContent).toContain('0 steps')
  })

  it('walks the rail with Up and Down past the row that makes a macro', async () => {
    const user = await demoMacros()
    const timing = () => within(screen.getByRole('navigation', { name: 'Macros' })).getByRole('button', { name: /Timing/ })
    row('esc_lang2').focus()
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(timing())
    expect(timing().getAttribute('aria-current')).toBe('true')
    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(row('esc_lang2'))
    expect(row('esc_lang2').getAttribute('aria-current')).toBe('true')
  })

  it('moves the kind of step with the arrow keys, as a radio group', async () => {
    const user = await demoMacros()
    await user.click(await screen.findByRole('button', { name: /^Step 2:/ }))
    const group = screen.getByRole('radiogroup', { name: 'Kind of step' })
    within(group).getByRole('radio', { name: 'Tap' }).focus()
    await user.keyboard('{ArrowRight}')
    await vi.waitFor(() => expect(within(screen.getByRole('radiogroup', { name: 'Kind of step' })).getByRole('radio', { name: 'Press' }).getAttribute('aria-checked')).toBe('true'))
  })

  it('is marked once it is edited, until the edit is discarded', async () => {
    const user = await demoMacros()
    expect(row('esc_lang2').textContent).not.toContain('not saved yet')
    await user.click(screen.getByRole('button', { name: 'Wait' }))
    await vi.waitFor(() => expect(row('esc_lang2').textContent).toContain('not saved yet'))
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    await vi.waitFor(() => expect(row('esc_lang2').textContent).not.toContain('not saved yet'))
  })
})
