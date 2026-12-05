// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import daxs from '../../fixtures/daxs.snapshot.json' with { type: 'json' }
import snapshot from '../../fixtures/dax6.snapshot.json' with { type: 'json' }
import { create, fromBinary, toBinary } from '@bufbuild/protobuf'
import { withoutMacros } from '../../test/seeds'
import { KeyboardStore } from '../app/keyboard-store'
import { type DeviceSnapshot, fromSnapshot } from '../device/snapshot'
import { ErrorCode, RequestSchema as SettingsRequestSchema, ResponseSchema as SettingsResponseSchema } from '../gen/dax/settings/settings_pb.js'
import { ACCELERATION_KEYS, DAX_POINTER_IDENTIFIER, POINTER_KEYS } from '../subsystems/dax-pointer'
import { DAX_SETTINGS_IDENTIFIER } from '../subsystems/dax-settings'
import { defaultFakeSubsystems, type FakeSubsystem } from '../subsystems/fakes'
import { createFakeDevice, createFakeKeyboard } from '../transport/fake-keyboard'
import { App } from './App'
import { connect, fake, key, keys } from './regressions-helpers'

afterEach(cleanup)

/** What a field says under it, as a screen reader reads it with the field. */
const describing = (field: HTMLElement) => document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent

const rail = () => within(screen.getByRole('navigation', { name: 'Trackball' }))

async function createMode(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(rail().getByRole('button', { name: '+ New mode' }))
  await user.type(screen.getByRole('textbox', { name: 'New mode' }), `${name}{Enter}`)
  return screen.findByRole('main', { name: `Mode ${name}` })
}

describe('pointer modes', () => {
  it('makes a mode off unless called, at Pointer’s speed, which a key then calls by name', async () => {
    const user = await connect('Trackball')
    await rail().findByRole('button', { name: /^Pointer/ })
    const precision = within(await createMode(user, 'Precision'))
    expect(rail().getByRole('button', { name: /^Precision/ }).textContent).toBe('Precision1400 CPI · when called')
    expect(precision.getByText('Nothing calls it yet, so it stays off.')).toBeDefined()
    const speed = within(screen.getByRole('region', { name: 'Precision' })).getByRole('spinbutton', { name: 'Speed' })
    await user.clear(speed)
    await user.type(speed, '700{Enter}')
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Precision/ }).textContent).toBe('Precision700 CPI · when called'))

    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Hold Pointer Mode')
    // It starts on the first mode that is not always on: Pointer is, so calling it would change nothing.
    await keys().findByRole('button', { name: 'Key 1: Scroll, Hold mode' })
    expect((screen.getByRole('combobox', { name: 'Mode' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('Scroll')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mode' }), 'Precision')
    await keys().findByRole('button', { name: 'Key 1: Precision, Hold mode' })
    // Another mode behavior keeps the mode the key calls.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Toggle Pointer Mode')
    await keys().findByRole('button', { name: 'Key 1: Precision, Toggle mode' })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Hold Pointer Mode')
    await keys().findByRole('button', { name: 'Key 1: Precision, Hold mode' })

    // A mode a key calls shows that key, and cannot be deleted: its number would go to the next mode made.
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await rail().findByRole('button', { name: /^Precision/ }))
    const shown = within(await screen.findByRole('main', { name: 'Mode Precision' }))
    await shown.findByText('Called by 1 key on Layer 0.')
    expect(shown.getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true)
    expect(shown.getByText('A key still calls it (1 on Layer 0). Give it something else first.')).toBeDefined()

    // With a second key, the reason speaks of both.
    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 2: W'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Hold Pointer Mode')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mode' }), 'Precision')
    await keys().findByRole('button', { name: 'Key 2: Precision, Hold mode' })
    await user.click(screen.getByRole('tab', { name: 'Trackball' }))
    await user.click(await rail().findByRole('button', { name: /^Precision/ }))
    expect(await within(await screen.findByRole('main', { name: 'Mode Precision' })).findByText('Keys still call it (2 on Layer 0). Give them something else first.')).toBeDefined()
  })

  it('starts a mode call on the first mode when every mode is always on', async () => {
    const user = await connect('Trackball')
    await user.click(await rail().findByRole('button', { name: /^Scroll/ }))
    await user.click(within(screen.getByRole('region', { name: 'Scroll' })).getByRole('radio', { name: 'Always' }))
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Scroll/ }).textContent).toMatch(/always on$/))

    await user.click(screen.getByRole('tab', { name: 'Keymap' }))
    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Toggle Pointer Mode')
    expect(await keys().findByRole('button', { name: 'Key 1: Pointer, Toggle mode' })).toBeDefined()
  })

  it('lists the modes in the commands and goes to one, by the name it has now', async () => {
    const user = await connect('Keymap')
    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'pointer mode')
    const options = within(screen.getByRole('listbox', { name: 'Matching commands' })).getAllByRole('option').map((option) => option.textContent)
    expect(options).toEqual(['PointerPointer mode', 'ScrollPointer mode'])
    await user.keyboard('{ArrowDown}{Enter}')
    expect(screen.getByRole('tab', { name: 'Trackball' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('main', { name: 'Mode Scroll' })).toBeDefined()
    expect(rail().getByRole('button', { name: /^Scroll/ }).getAttribute('aria-current')).toBe('true')
  })

  it('names the mode a gesture is read after by the name it has now', async () => {
    const user = await connect('Trackball')
    const inspector = await screen.findByRole('region', { name: 'Pointer' })
    expect(within(inspector).getByText(/A gesture is read before any mode but Pointer, so it keeps its size\./)).toBeDefined()
    const field = within(inspector).getByRole('textbox', { name: 'Name' })
    await user.clear(field)
    await user.type(field, 'Temp{Enter}')
    const renamed = await screen.findByRole('region', { name: 'Temp' })
    expect(within(renamed).getByText(/A gesture is read before any mode but Temp, so it keeps its size\./)).toBeDefined()
    await user.click(rail().getByRole('button', { name: /^Scroll/ }))
    expect(within(await screen.findByRole('region', { name: 'Scroll' })).getByText(/before any mode but Temp,/)).toBeDefined()
  })

  it('walks the rail with Up and Down past the row that makes a mode', async () => {
    const user = await connect('Trackball')
    await user.click(await rail().findByRole('button', { name: /^Scroll/ }))
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(rail().getByRole('button', { name: /^Mouse layer/ }))
    expect(rail().getByRole('button', { name: /^Mouse layer/ }).getAttribute('aria-current')).toBe('true')
    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(rail().getByRole('button', { name: /^Scroll/ }))
    expect(rail().getByRole('button', { name: /^Scroll/ }).getAttribute('aria-current')).toBe('true')
    // Tab still reaches it, and Down from it goes on to the next row that selects.
    await user.tab()
    expect(document.activeElement).toBe(rail().getByRole('button', { name: '+ New mode' }))
    await user.keyboard('{ArrowDown}')
    expect(rail().getByRole('button', { name: /^Mouse layer/ }).getAttribute('aria-current')).toBe('true')
  })

  it('moves the choice of When it is on with the arrow keys, as a radio group', async () => {
    const user = await connect('Trackball')
    await user.click(await rail().findByRole('button', { name: /^Scroll/ }))
    const group = within(screen.getByRole('region', { name: 'Scroll' })).getByRole('radiogroup', { name: 'By itself' })
    const radio = (name: string) => within(group).getByRole('radio', { name })
    // One Tab stop: the choice.
    expect(['Always', 'On layers', 'When called'].map((name) => radio(name).tabIndex)).toEqual([-1, 0, -1])
    radio('On layers').focus()
    await user.keyboard('{ArrowRight}')
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Scroll/ }).textContent).toMatch(/when called$/))
    expect(radio('When called').getAttribute('aria-checked')).toBe('true')
    await vi.waitFor(() => expect(document.activeElement).toBe(radio('When called')))
    // It wraps around, Left goes back.
    await user.keyboard('{ArrowRight}')
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Scroll/ }).textContent).toMatch(/always on$/))
    await vi.waitFor(() => expect(document.activeElement).toBe(radio('Always')))
    await user.keyboard('{ArrowLeft}')
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Scroll/ }).textContent).toMatch(/when called$/))
  })

  it('says the first layer switches nothing while the mouse layer is on it', async () => {
    const user = await connect('Trackball')
    await user.click(await rail().findByRole('button', { name: /^Mouse layer/ }))
    const main = within(screen.getByRole('main', { name: 'Mouse layer' }))
    await user.click(main.getByRole('checkbox', { name: 'Switch to a layer while the ball moves' }))
    const layer = await main.findByRole('combobox', { name: 'Layer' })
    const hint = 'The first layer is always active, so switching to it changes nothing. Choose the layer for the mouse.'
    expect(layer.getAttribute('aria-describedby') && document.getElementById(layer.getAttribute('aria-describedby')!)?.textContent).toBe(hint)
    await user.selectOptions(layer, 'Layer 1')
    await vi.waitFor(() => expect(main.queryByText(hint)).toBeNull())
    expect(layer.hasAttribute('aria-describedby')).toBe(false)
  })

  it('shows a mode call in the encoder table with an icon, as the other turns', async () => {
    const user = await connect('Encoders')
    const cell = () => screen.getByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ })
    await user.click(await screen.findByRole('button', { name: /^Left encoder, Layer 3, Clockwise/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Toggle Pointer Mode')
    await vi.waitFor(() => expect(cell().getAttribute('aria-label')).toMatch(/Toggle mode/))
    expect(cell().querySelector('svg')).not.toBeNull()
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

  it('checks and writes a name as every name field does: cleaned, and too long in its words', async () => {
    const user = await connect('Trackball')
    await rail().findByRole('button', { name: /^Pointer/ })
    await createMode(user, 'Dup')
    await user.click(rail().getByRole('button', { name: '+ New mode' }))
    const name = screen.getByRole('textbox', { name: 'New mode' })
    const hint = () => describing(screen.getByRole('textbox', { name: 'New mode' }))
    const tries: [string, string | undefined][] = [
      ['Dup ', 'Another mode has that name, or the firmware gives it to another mode.'],
      ['\u200B', 'Give the mode a name.'],
      ['x'.repeat(25), 'Too long: at most 24 characters.'],
    ]
    for (const [typed, problem] of tries) {
      await user.clear(name)
      await user.type(name, typed)
      expect([typed, name.getAttribute('aria-invalid'), hint()]).toEqual([typed, 'true', problem])
      expect(screen.getByRole('button', { name: 'Create' })).toHaveProperty('disabled', true)
    }

    // Typed with a combining accent and a control character, the name is written as one letter without it.
    await user.clear(name)
    await user.type(name, ' Cafe\u0301\u0001 {Enter}')
    await screen.findByRole('main', { name: 'Mode Café' })
    await user.click(rail().getByRole('button', { name: '+ New mode' }))
    await user.type(screen.getByRole('textbox', { name: 'New mode' }), 'Caf\u00E9')
    expect(describing(screen.getByRole('textbox', { name: 'New mode' }))).toBe('Another mode has that name, or the firmware gives it to another mode.')
    await user.keyboard('{Escape}')

    // A rename writes the cleaned name too, and refuses one that is another mode's once cleaned.
    const field = within(screen.getByRole('region', { name: 'Café' })).getByRole('textbox', { name: 'Name' })
    await user.clear(field)
    await user.type(field, '\u200BDup\u200B')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    await user.clear(field)
    await user.type(field, ' Fine{Enter}')
    await screen.findByRole('main', { name: 'Mode Fine' })
    expect(rail().getByRole('button', { name: /^Fine/ }).textContent).toBe('Fine1400 CPI · when called')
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

  describe('when it is on', () => {
    const inspector = (name: string) => within(screen.getByRole('region', { name }))
    const byItself = (name: string) => within(inspector(name).getByRole('radiogroup', { name: 'By itself' }))
    const shown = (name: string) => byItself(name).getAllByRole('radio').find((radio) => radio.getAttribute('aria-checked') === 'true')?.textContent
    const railText = (name: string) => rail().getByRole('button', { name: new RegExp(`^${name}`) }).textContent

    async function savedMode(user: ReturnType<typeof userEvent.setup>, name: string) {
      await rail().findByRole('button', { name: /^Pointer/ })
      await createMode(user, name)
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await screen.findByText('All changes saved')
    }

    it('writes nothing when On layers is chosen for a mode without a layer, and Discard shows what the keyboard holds', async () => {
      const user = await connect('Trackball')
      await savedMode(user, 'Fine')
      await user.click(byItself('Fine').getByRole('radio', { name: 'On layers' }))
      expect(shown('Fine')).toBe('On layers')
      expect(inspector('Fine').getByRole('group', { name: 'Layers' })).toBeDefined()
      expect(inspector('Fine').queryByText(/Until then it is on everywhere/)).toBeNull()
      // The keyboard still holds When called: nothing was written, so nothing waits for Save.
      expect(railText('Fine')).toBe('Fine1400 CPI · when called')
      expect(screen.getByText('All changes saved')).toBeDefined()

      await user.click(screen.getByRole('button', { name: 'Discard' }))
      await vi.waitFor(() => expect(shown('Fine')).toBe('When called'))
      expect(inspector('Fine').queryByRole('group', { name: 'Layers' })).toBeNull()
      expect(within(screen.getByRole('main', { name: 'Mode Fine' })).getByText('Nothing calls it yet, so it stays off.')).toBeDefined()
    })

    it('drops the half-chosen layers on Save and on selecting another mode', async () => {
      const user = await connect('Trackball')
      await savedMode(user, 'Fine')
      await user.click(byItself('Fine').getByRole('radio', { name: 'On layers' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await vi.waitFor(() => expect(shown('Fine')).toBe('When called'))

      await user.click(byItself('Fine').getByRole('radio', { name: 'On layers' }))
      await user.click(rail().getByRole('button', { name: /^Scroll/ }))
      await user.click(rail().getByRole('button', { name: /^Fine/ }))
      expect(shown('Fine')).toBe('When called')
    })

    it('writes the layer and the condition with the first layer ticked, and unticking the last shows Always however it was reached', async () => {
      const user = await connect('Trackball')
      await savedMode(user, 'Fine')
      await user.click(byItself('Fine').getByRole('radio', { name: 'On layers' }))
      await user.click(inspector('Fine').getByRole('checkbox', { name: 'Layer 1' }))
      await vi.waitFor(() => expect(railText('Fine')).toBe('Fine1400 CPI · on Layer 1'))
      expect(shown('Fine')).toBe('On layers')
      await screen.findByText('Unsaved changes')
      await user.click(inspector('Fine').getByRole('checkbox', { name: 'Layer 1' }))
      await vi.waitFor(() => expect(railText('Fine')).toBe('Fine1400 CPI · always on'))
      expect(shown('Fine')).toBe('Always')
      expect(inspector('Fine').queryByRole('group', { name: 'Layers' })).toBeNull()
    })

    it('marks the pointer part unsaved when the second of two writes is refused, so Save keeps the first', async () => {
      const ownerRequests: string[] = []
      let refusing = false
      const refusal = toBinary(SettingsResponseSchema, create(SettingsResponseSchema, { responseType: { case: 'error', value: { code: ErrorCode.INVALID, message: 'Busy' } } }))
      const refusingCalledOnly = (subsystem: FakeSubsystem): FakeSubsystem =>
        subsystem.identifier !== DAX_SETTINGS_IDENTIFIER
          ? subsystem
          : {
              ...subsystem,
              handle: (payload, notify) => {
                const request = fromBinary(SettingsRequestSchema, payload).requestType
                if (request.case === 'save') ownerRequests.push(`save ${request.value.owner}`)
                if (refusing && request.case === 'write' && request.value.key === POINTER_KEYS.calledOnly) return refusal
                return subsystem.handle(payload, notify)
              },
            }
      const seed = withoutMacros(fromSnapshot(snapshot as DeviceSnapshot))
      const user = userEvent.setup()
      render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => createFakeKeyboard(seed, defaultFakeSubsystems(seed).map(refusingCalledOnly)) }]} />)
      await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
      await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
      await savedMode(user, 'Fine')

      refusing = true
      ownerRequests.length = 0
      await user.click(byItself('Fine').getByRole('radio', { name: 'On layers' }))
      // Ticking a layer of a mode that is When called writes its layers, then turns When called off.
      await user.click(inspector('Fine').getByRole('checkbox', { name: 'Layer 1' }))
      await screen.findByText(/The keyboard refused that value/)
      await screen.findByText('Unsaved changes')

      refusing = false
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await screen.findByText('All changes saved')
      expect(ownerRequests).toContain(`save ${DAX_POINTER_IDENTIFIER}`)
    })
  })

  it('says the firmware does not match when the keyboard lacks a mode setting', async () => {
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    // A firmware from before modes lists no called_only.
    const settings = (model.settings ?? []).map((owner) => (owner.owner === 'dax_pointer' ? { ...owner, settings: owner.settings.filter((setting) => setting.key !== POINTER_KEYS.calledOnly) } : owner))
    const subsystems = defaultFakeSubsystems({ ...model, settings })
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'old', label: 'Old keyboard', description: 'In memory', open: async () => createFakeKeyboard(model, subsystems) }]} />)
    await user.click(screen.getByRole('button', { name: /Old keyboard/ }))
    // The banner says why every key that calls a mode shows its number, and the screen why it shows no mode.
    expect(await screen.findByText(/^The keyboard would not list its pointer modes, so a key that calls one shows its number\. The keyboard lists no called_only/)).toBeDefined()
    await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
    expect(await within(screen.getByRole('main')).findByText(/^The keyboard lists no called_only for pointer mode 0\. Its firmware does not match/)).toBeDefined()
  })

  it('shows a mode by its number, and says why, when the keyboard will not list its modes', async () => {
    const refusal = toBinary(SettingsResponseSchema, create(SettingsResponseSchema, { responseType: { case: 'error', value: { message: 'Busy' } } }))
    const refusingList = (subsystem: FakeSubsystem): FakeSubsystem =>
      subsystem.identifier !== DAX_SETTINGS_IDENTIFIER
        ? subsystem
        : {
            ...subsystem,
            handle: (payload, notify) => {
              const { requestType } = fromBinary(SettingsRequestSchema, payload)
              return requestType.case === 'list' && requestType.value.owner === DAX_POINTER_IDENTIFIER ? refusal : subsystem.handle(payload, notify)
            },
          }
    const model = fromSnapshot(snapshot as DeviceSnapshot)
    const user = userEvent.setup()
    render(<App store={new KeyboardStore()} connectors={[{ id: 'refusing', label: 'Refusing keyboard', description: 'In memory', open: async () => createFakeKeyboard(model, defaultFakeSubsystems(model).map(refusingList)) }]} />)
    await user.click(screen.getByRole('button', { name: /Refusing keyboard/ }))
    await screen.findByRole('heading', { name: 'dax6' })
    expect(screen.getByText('The keyboard would not list its pointer modes, so a key that calls one shows its number. Settings request failed: Busy.')).toBeDefined()

    await user.click(key('Key 1: Q'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Behavior' }), 'Hold Pointer Mode')
    await keys().findByRole('button', { name: 'Key 1: 0, Hold mode' })
    expect(screen.queryByRole('combobox', { name: 'Mode' })).toBeNull()
    expect((screen.getByRole('spinbutton', { name: /^Mode/ }) as HTMLInputElement).value).toBe('0')
    expect(screen.queryByText(/Nothing is called here yet/)).toBeNull()

    // The commands list no mode while their names are not known, and still go to the screen.
    await user.click(screen.getByRole('button', { name: 'Commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'trackball')
    const options = within(screen.getByRole('listbox', { name: 'Matching commands' })).getAllByRole('option').map((option) => option.textContent)
    expect(options).toEqual(['TrackballScreen'])
    await user.clear(screen.getByRole('searchbox', { name: 'Search commands' }))
    await user.type(screen.getByRole('searchbox', { name: 'Search commands' }), 'pointer mode')
    // Only the key set above matches, by its behavior.
    expect(within(screen.getByRole('listbox', { name: 'Matching commands' })).queryAllByRole('option').map((option) => option.textContent)).toEqual(['0, Hold modeKey on Layer 0'])
  })

  it('sets one speed on a firmware without acceleration, with the sensor, and keeps Scroll’s', async () => {
    const user = await connect('Trackball')
    const region = within(await screen.findByRole('region', { name: 'Pointer' }))
    expect(region.queryByRole('spinbutton', { name: 'Fast' })).toBeNull()
    expect(screen.getByRole('slider', { name: 'Speed' }).getAttribute('aria-valuetext')).toBe('1400 CPI')
    const speed = region.getByRole('spinbutton', { name: 'Speed' })
    await user.clear(speed)
    await user.type(speed, '1600{Enter}')
    await vi.waitFor(() => expect(rail().getByRole('button', { name: /^Pointer/ }).textContent).toBe('Pointer1600 CPI · always on'))
    expect(region.getByText(/The sensor runs at 1600 CPI for it\./)).toBeDefined()
    // Scroll takes the sensor's counts: it was written down to stay as fast as it was.
    expect(rail().getByRole('button', { name: /^Scroll/ }).textContent).toBe('Scroll8.6 steps/cm · on Layer 6')
    await screen.findByText('Unsaved changes')
  })

  describe('on a firmware with acceleration', () => {
    async function open(wrap: (subsystem: FakeSubsystem) => FakeSubsystem = (subsystem) => subsystem) {
      const seed = withoutMacros(fromSnapshot(daxs as DeviceSnapshot))
      // One keyboard behind every connection, so a reconnect finds what was written, as a reload does.
      const device = createFakeDevice(seed, defaultFakeSubsystems(seed).map(wrap))
      const user = userEvent.setup()
      render(<App store={new KeyboardStore()} connectors={[{ ...fake, open: async () => device.connect() }]} />)
      await user.click(screen.getByRole('button', { name: /Fake keyboard/ }))
      await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
      const inspector = (name = 'Pointer') => within(screen.getByRole('region', { name }))
      await screen.findByRole('region', { name: 'Pointer' })
      const field = (name: string, mode?: string) => inspector(mode).getByRole('spinbutton', { name }) as HTMLInputElement
      const enter = async (name: string, value: string) => {
        await user.clear(field(name))
        await user.type(field(name), `${value}{Enter}`)
      }
      const railText = (name: string) => rail().getByRole('button', { name: new RegExp(`^${name}`) }).textContent
      const choice = (mode?: string) => inspector(mode).getAllByRole('radio', { checked: true }).find((radio) => radio.closest('[aria-label="Acceleration"]'))?.textContent
      const choose = (name: string, mode?: string) => user.click(within(inspector(mode).getByRole('radiogroup', { name: 'Acceleration' })).getByRole('radio', { name }))
      const reload = async () => {
        await user.click(screen.getByRole('button', { name: 'Disconnect' }))
        // What was written stays in the keyboard's RAM, as it does when a page is reloaded.
        await user.click(within(await screen.findByRole('alertdialog', { name: 'Unsaved changes' })).getByRole('button', { name: 'Disconnect anyway' }))
        await user.click(await screen.findByRole('button', { name: /Fake keyboard/ }))
        await user.click(await screen.findByRole('tab', { name: 'Trackball' }))
        await screen.findByRole('region', { name: 'Pointer' })
      }
      return { user, inspector, field, enter, railText, choice, choose, reload }
    }

    it('opens a mode that never accelerated with Acceleration Off and one speed', async () => {
      const { user, inspector, field, choice } = await open()
      expect(choice()).toBe('Off')
      expect(field('Speed').value).toBe('1800')
      expect(inspector().queryByRole('spinbutton', { name: 'Fast' })).toBeNull()
      expect(screen.getAllByRole('slider').map((point) => point.getAttribute('aria-label'))).toEqual(['Speed'])
      await user.click(rail().getByRole('button', { name: /^Scroll/ }))
      await screen.findByRole('region', { name: 'Scroll' })
      expect(choice('Scroll')).toBe('Off')
      expect(field('Speed', 'Scroll').value).toBe('11.1')
    })

    it('changes the speed of a mode with Off in one edit, field or point, and it does not accelerate', async () => {
      const { user, enter, railText, choice } = await open()
      await enter('Speed', '1200')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1200 CPI · always on'))
      expect(choice()).toBe('Off')
      expect(railText('Scroll')).toBe('Scroll11.1 steps/cm · on Scroll')
      screen.getByRole('slider', { name: 'Speed' }).focus()
      await user.keyboard('{ArrowUp}')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1210 CPI · always on'))
      expect(choice()).toBe('Off')
    })

    it('switches acceleration on at twice Slow, brings back the Fast it had, and keeps Slow when switched off', async () => {
      const { user, field, enter, railText, choice, choose } = await open()
      await choose('Smooth')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–3600 CPI · always on'))
      expect(field('Slow').value).toBe('1800')
      expect(field('Fast').value).toBe('3600')
      // Fast from stays where it was: accel_speed 5000 counts/s at 1800 CPI.
      expect(field('Fast from').value).toBe('7.1')
      await enter('Fast', '2800')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–2800 CPI · always on'))
      await enter('Fast from', '12.5')
      await vi.waitFor(() => expect(field('Fast from').value).toBe('12.5'))

      await choose('Off')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
      expect(field('Speed').value).toBe('1800')
      expect(railText('Scroll')).toBe('Scroll11.1 steps/cm · on Scroll')
      // Leaving the screen keeps the Fast to bring back.
      await user.click(screen.getByRole('tab', { name: 'Keymap' }))
      await user.click(screen.getByRole('tab', { name: 'Trackball' }))
      await screen.findByRole('region', { name: 'Pointer' })
      await choose('Linear')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–2800 CPI · always on'))
      expect(choice()).toBe('Linear')
      expect(field('Fast from').value).toBe('12.5')

      // A Discard forgets it.
      await choose('Off')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
      await user.click(screen.getByRole('button', { name: 'Discard' }))
      await vi.waitFor(() => expect(choice()).toBe('Off'))
      await choose('Smooth')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–3600 CPI · always on'))
    })

    it('switches on to a flat curve when the Fast to bring back equals Slow', async () => {
      const { field, enter, railText, choice, choose } = await open()
      await choose('Smooth')
      await enter('Fast', '2800')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–2800 CPI · always on'))
      await choose('Off')
      await enter('Speed', '2800')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer2800 CPI · always on'))
      await choose('Smooth')
      await vi.waitFor(() => expect(choice()).toBe('Smooth'))
      expect(field('Slow').value).toBe('2800')
      expect(field('Fast').value).toBe('2800')
      // Nor when it is too close to Slow to feel, which the keyboard's factors read as Off.
      await choose('Off')
      await enter('Speed', '2790')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer2790 CPI · always on'))
      await choose('Linear')
      await vi.waitFor(() => expect(choice()).toBe('Linear'))
      expect(field('Slow').value).toBe('2790')
    })

    it('forgets the Fast to bring back on a Reset', async () => {
      const { user, enter, railText, choose } = await open()
      await choose('Smooth')
      await enter('Fast', '2800')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–2800 CPI · always on'))
      await choose('Off')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
      await enter('Speed', '1500')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1500 CPI · always on'))
      await user.click(within(screen.getByRole('main', { name: 'Mode Pointer' })).getByRole('button', { name: 'Reset' }))
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
      await choose('Smooth')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–3600 CPI · always on'))
    })

    it('keeps Smooth and a flat curve when Fast is set equal to Slow, and reads Off after a reload', async () => {
      const { field, enter, railText, choice, choose, reload } = await open()
      await choose('Smooth')
      await enter('Fast', '1800')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
      expect(choice()).toBe('Smooth')
      expect(field('Slow').value).toBe('1800')
      expect(field('Fast').value).toBe('1800')
      expect(screen.getAllByRole('slider').map((point) => point.getAttribute('aria-label'))).toEqual(['Slow speed', 'Fast speed'])
      // The next edit of Fast accelerates again rather than switching it off.
      await enter('Fast', '2400')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–2400 CPI · always on'))
      expect(choice()).toBe('Smooth')
      await enter('Fast', '1800')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
      await reload()
      expect(choice()).toBe('Off')
      expect(field('Speed').value).toBe('1800')
    })

    it('stays Off when the keyboard refuses switching acceleration on', async () => {
      const refusal = toBinary(SettingsResponseSchema, create(SettingsResponseSchema, { responseType: { case: 'error', value: { code: ErrorCode.INVALID, message: 'Busy' } } }))
      const refusingFactors = (subsystem: FakeSubsystem): FakeSubsystem =>
        subsystem.identifier !== DAX_SETTINGS_IDENTIFIER
          ? subsystem
          : {
              ...subsystem,
              handle: (payload, notify) => {
                const request = fromBinary(SettingsRequestSchema, payload).requestType
                return request.case === 'write' && request.value.key === ACCELERATION_KEYS.slowPercent ? refusal : subsystem.handle(payload, notify)
              },
            }
      const { field, choice, choose } = await open(refusingFactors)
      await choose('Smooth')
      await screen.findByText(/The keyboard refused that value/)
      // The writes before the refused one stay in RAM, as for any change of several writes; the choice
      // shows what the keyboard holds, with no fields of a curve it never took.
      await vi.waitFor(() => expect(choice()).toBe('Off'))
      expect(field('Speed')).toBeDefined()
    })

    it('shows equal Slow and Fast as typed and leaves no acceleration', async () => {
      const { field, enter, railText, choose, reload, choice } = await open()
      await choose('Smooth')
      await enter('Slow', '1137')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1137–3600 CPI · always on'))
      await enter('Fast', '1137')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1137 CPI · always on'))
      expect(field('Slow').value).toBe('1137')
      expect(field('Fast').value).toBe('1137')
      await reload()
      expect(choice()).toBe('Off')
      expect(railText('Pointer')).toBe('Pointer1137 CPI · always on')
    })

    it('sets slow, fast, where it gets fast and the curve, and keeps Scroll’s speed', async () => {
      const { user, inspector, field, enter, railText, choose } = await open()
      await choose('Smooth')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–3600 CPI · always on'))
      await enter('Fast', '2800')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–2800 CPI · always on'))
      expect(inspector().getByText(/The sensor runs at 2800 CPI for it\./)).toBeDefined()
      expect(railText('Scroll')).toBe('Scroll11.1 steps/cm · on Scroll')
      await enter('Fast from', '12.5')
      await vi.waitFor(() => expect(screen.getByRole('slider', { name: 'Fast speed' }).getAttribute('aria-valuetext')).toBe('2800 CPI from 12.5 cm/s'))
      await choose('Linear')
      await vi.waitFor(() => expect(within(inspector().getByRole('radiogroup', { name: 'Acceleration' })).getByRole('radio', { name: 'Linear' }).getAttribute('aria-checked')).toBe('true'))
      expect(field('Fast').value).toBe('2800')

      // A speed past what the field takes stays with its reason.
      await enter('Fast', '20001')
      expect(field('Fast').getAttribute('aria-invalid')).toBe('true')
      await user.keyboard('{Escape}')
    })

    it('writes a point moved with the arrow keys once the key is up, and Discard puts it back', async () => {
      const { user, railText, choose } = await open()
      await choose('Smooth')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–3600 CPI · always on'))
      const fast = screen.getByRole('slider', { name: 'Fast speed' })
      fast.focus()
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800–3500 CPI · always on'))
      await user.keyboard('{ArrowRight}')
      await vi.waitFor(() => expect(screen.getByRole('slider', { name: 'Fast speed' }).getAttribute('aria-valuetext')).toBe('3500 CPI from 7.6 cm/s'))
      await user.click(screen.getByRole('button', { name: 'Discard' }))
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
    })

    it('resets Pointer with the sensor, and keeps Scroll’s speed', async () => {
      const { user, enter, railText, choose } = await open()
      await choose('Smooth')
      await enter('Slow', '900')
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer900–3600 CPI · always on'))
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await screen.findByText('All changes saved')
      await user.click(within(screen.getByRole('main', { name: 'Mode Pointer' })).getByRole('button', { name: 'Reset' }))
      await vi.waitFor(() => expect(railText('Pointer')).toBe('Pointer1800 CPI · always on'))
      expect(railText('Scroll')).toBe('Scroll11.1 steps/cm · on Scroll')
      await screen.findByText('Unsaved changes')
    })
  })
})
