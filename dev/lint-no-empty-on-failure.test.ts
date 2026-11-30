import { RuleTester } from 'oxlint/plugins-dev'
import { describe, it } from 'vitest'
import plugin from './lint-plugin.ts'

RuleTester.describe = describe
RuleTester.it = it

const tester = new RuleTester({ languageOptions: { sourceType: 'module', parserOptions: { lang: 'ts' } } })

tester.run('no-empty-on-failure', plugin.rules['no-empty-on-failure'] as never, {
  valid: [
    // The value of the catch is thrown away: a clean-up that may fail.
    'async function f(api) { await api.save().catch(() => undefined) }',
    'function f(p) { void p.catch(() => undefined) }',
    // Kept apart from an answer, for the caller to show.
    'async function f(session) { const read = await settle(session.getKeymap()); if (read.ok) patch(read.value) }',
    'async function f(p) { const error = await p.catch((error) => error) }',
    // A refusal whose code means "nothing there" is an answer.
    `async function f(studio) {
      return studio.list().catch((error) => {
        if (error instanceof MetaError && error.condition === ErrorConditions.RPC_NOT_FOUND) return []
        throw error
      })
    }`,
    'function f() { try { g() } catch { /* the port is closed next either way */ } }',
    'function f(frame) { try { decode(frame) } catch { return this.unreadable(frame) } }',
    'async function f(session) { try { await g() } catch (error) { if (this.session !== session) return; show(error) } }',
    // State put back on failure is no answer.
    'async function f() { try { await g() } catch (error) { this.busy = false; throw error } }',
  ],
  invalid: [
    // A failed read of the combos counted as "nothing plays this macro".
    {
      code: 'async function f(session) { const combos = await comboApi(session).listSlots().catch(() => null) }',
      errors: [{ messageId: 'empty', data: { value: 'null' } }],
    },
    // A refused settings read taken for a setting the keyboard does not have.
    {
      code: `async function read(key) {
        try { return await get(key) } catch (error) {
          if (error instanceof CustomSettingsError) return null
          throw error
        }
      }`,
      errors: [{ messageId: 'empty', data: { value: 'null' } }],
    },
    // A refusal of any kind taken for an empty combo slot.
    {
      code: 'const refusedAsNull = (answer) => answer.catch((error) => { if (error instanceof SubsystemError) return null; throw error })',
      errors: [{ messageId: 'empty', data: { value: 'null' } }],
    },
    // A frame that could not be read dropped, so the request later timed out as "no response".
    {
      code: 'function dispatch(frame) { let type; try { type = decode(frame) } catch { return } deliver(type) }',
      errors: [{ messageId: 'dropped' }],
    },
    // A macro list the keyboard would not give taken for no macros at all.
    {
      code: 'async function f(session) { const macros = await loadMacroNames(session).catch(() => []) }',
      errors: [{ messageId: 'empty', data: { value: '[]' } }],
    },
    { code: 'const f = (p) => p.then((value) => value, () => new Map())', errors: [{ messageId: 'empty', data: { value: 'new Map()' } }] },
    { code: 'const f = (p) => p.catch(() => undefined as never)', errors: [{ messageId: 'empty', data: { value: 'undefined' } }] },
    { code: 'async function f(p) { return p.catch((error) => { console.warn(error) }) }', errors: [{ messageId: 'empty', data: { value: 'undefined' } }] },
    { code: 'function f() { try { g() } catch {} }', errors: [{ messageId: 'dropped' }] },
    { code: 'function f() { try { return g() } catch { return 0 } }', errors: [{ messageId: 'empty', data: { value: '0' } }] },
    // The else branch of a code check is every other failure.
    {
      code: 'const f = (p) => p.catch((error) => { if (error.code === NOT_FOUND) { log(error) } else { return [] } throw error })',
      errors: [{ messageId: 'empty', data: { value: '[]' } }],
    },
    {
      code: 'const f = (p) => p.catch((error) => { if (error.code !== NOT_FOUND) return []; throw error })',
      errors: [{ messageId: 'empty', data: { value: '[]' } }],
    },
    {
      code: 'async function f() { let list; try { list = await read() } catch { list = [] } return list }',
      errors: [{ messageId: 'empty', data: { value: '[]' } }],
    },
  ],
})
