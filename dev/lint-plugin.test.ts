import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import plugin from './lint-plugin.ts'

// The rules run in oxlint's JS plugin support, which is not bound by semver: a change there could
// leave them reporting nothing while `pnpm lint` still passes. Each case is a mistake that shipped.
const root = mkdtempSync(join(tmpdir(), 'daxial-lint-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

// no-empty-on-failure has a RuleTester suite of its own (lint-no-empty-on-failure.test.ts), with the cases a file here could not hold.
const TESTED_ELSEWHERE = new Set(['no-empty-on-failure'])
/** Every rule the plugin has, so a rule added there is run here without a list to keep in step. */
const RULES = Object.keys(plugin.rules).filter((rule) => !TESTED_ELSEWHERE.has(rule))
const reported = new Set<string>()

const lint = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(root, 'case-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const config = join(dir, 'oxlintrc.json')
  writeFileSync(
    config,
    JSON.stringify({
      plugins: [],
      jsPlugins: [resolve(import.meta.dirname, 'lint-plugin.ts')],
      rules: Object.fromEntries(RULES.map((rule) => [`daxial/${rule}`, 'error'])),
    }),
  )
  const run = spawnSync(resolve(import.meta.dirname, '../node_modules/.bin/oxlint'), ['-c', config, '--format', 'unix', dir], { encoding: 'utf8' })
  const rules = [...run.stdout.matchAll(/daxial\(([a-z-]+)\)/g)].map((match) => match[1]!)
  for (const rule of rules) reported.add(rule)
  return rules
}

// Each case starts oxlint, which loads the plugin anew.
const SLOW = 30_000

describe('daxial lint rules', () => {
  it('refuses an input type the browser rewrites, as the number field that dropped "1e"', { timeout: SLOW }, () => {
    expect(lint({ 'src/ui/kit.tsx': 'export const F = () => <input type="number" />\n' })).toEqual(['input-type-kept-as-typed'])
    expect(lint({ 'src/ui/kit.tsx': 'export const F = (t: string) => <input type={t} />\n' })).toEqual(['input-type-kept-as-typed'])
    const kept = '<><input type="text" inputMode="numeric" /><input /><input type="search" /><input type="range" /><input type="file" /><input type={"text"} /><input type="TEXT" /></>'
    expect(lint({ 'src/ui/kit.tsx': `export const F = () => ${kept}\n` })).toEqual([])
  })

  it('asks a handler that acts on Enter or Space to take the key press, as the command that clicked its dialog shut', { timeout: SLOW }, () => {
    const handler = (test: string, act = 'run()') => `export const h = (event: KeyboardEvent, run: () => void) => {\n  if (${test}) ${act}\n}\n`
    for (const test of ["event.key === 'Enter'", "['Enter', ' '].includes(event.key)", "event.code === 'Space'", "[' ', 'x'].includes(event.key)", "['NumpadEnter'].includes(event.code)"]) {
      expect(lint({ 'src/ui/Handler.tsx': handler(test) }), test).toEqual(['enter-takes-the-key-press'])
      expect(lint({ 'src/ui/Handler.tsx': handler(test, '{\n    event.preventDefault()\n    run()\n  }') }), test).toEqual([])
    }
    expect(lint({ 'src/ui/Handler.tsx': handler("['Escape', 'q'].includes(event.key)") })).toEqual([])
    expect(lint({ 'src/ui/Handler.tsx': handler("event.code === 'KeyA'") })).toEqual([])
  })

  it('refuses a field of its own outside the kit, as the number input that kept a value the keyboard never took', { timeout: SLOW }, () => {
    expect(lint({ 'src/ui/EncodersTab.tsx': 'export const F = () => <input value="" onChange={() => {}} />\n' })).toEqual(['field-from-kit'])
    expect(lint({ 'src/ui/EncodersTab.tsx': 'export const F = () => <input type="text" aria-invalid={false} />\n' })).toEqual(['field-from-kit'])
    const kept = '<><input type="search" /><input type="file" hidden /></>'
    expect(lint({ 'src/ui/CommandPalette.tsx': `export const F = () => ${kept}\n` })).toEqual([])
    expect(lint({ 'src/ui/kit.tsx': 'export const F = () => <input type="text" />\n' })).toEqual([])
    expect(lint({ 'src/ui/Field.test.tsx': 'export const F = () => <input type="text" />\n' })).toEqual([])
  })

  it("refuses a screen's main area of its own, as the Sensor view that read with no way back to the list", { timeout: SLOW }, () => {
    const reading = 'export const S = () => (\n  <main className="panel main center">\n    <p className="help">Reading sensor settings…</p>\n  </main>\n)\n'
    expect(lint({ 'src/ui/SensorSettings.tsx': reading })).toEqual(['main-from-kit'])
    expect(lint({ 'src/ui/kit.tsx': 'export const Main = () => <main className="panel main" />\n' })).toEqual([])
    expect(lint({ 'src/ui/Main.test.tsx': 'export const M = () => <main />\n' })).toEqual([])
  })

  it('refuses a name typed into a plain text field, as the checks that passed a look-alike name the keyboard then refused', { timeout: SLOW }, () => {
    const field = (label: string) => `export const F = () => <TextField label=${label} value="" disabled={false} onCommit={() => {}} />\n`
    expect(lint({ 'src/ui/MacrosTab.tsx': field('"Name"') })).toEqual(['name-field-for-names'])
    expect(lint({ 'src/ui/KeymapTab.tsx': field('{"Layer name"}') })).toEqual(['name-field-for-names'])
    expect(lint({ 'src/ui/MacrosTab.tsx': field('"Text to type"') })).toEqual([])
    expect(lint({ 'src/ui/MacrosTab.tsx': field('"Renamed at"') })).toEqual([])
  })

  it('refuses a Reset of its own, as the screens that left a refused value in their fields', { timeout: SLOW }, () => {
    expect(lint({ 'src/ui/SensorSettings.tsx': 'export const S = () => <button type="button">\n  Reset\n</button>\n' })).toEqual(['reset-is-reset-button'])
    expect(lint({ 'src/ui/kit.tsx': 'export function ResetButton() {\n  return <button type="button">Reset</button>\n}\n' })).toEqual([])
  })

  it('refuses a Save or Discard that goes around save() and discard() in Workspace', { timeout: SLOW }, () => {
    const around = [
      'export const W = (store: any) => <button onClick={() => void store.discardChanges()} />',
      'export const B = (store: any) => store.saveChanges.bind(store)',
      'export const D = ({ discardChanges }: any) => discardChanges',
    ].join('\n')
    expect(lint({ 'src/ui/Workspace.tsx': `${around}\n` })).toEqual(Array(3).fill('save-and-discard-through-workspace'))
    expect(lint({ 'src/ui/CombosTab.tsx': 'export const save = (store: any) => store.saveChanges()\n' })).toEqual(['save-and-discard-through-workspace'])
    const through = [
      "import { useCallback } from 'react'",
      'export function W(store: any, n: number) {',
      '  const save = () => store.saveChanges()',
      '  const discard = useCallback(() => store.discardChanges(), [store])',
      '  return [save, discard, n.toString(), n.toLocaleString(), store.hasOwnProperty("x")]',
      '}',
    ].join('\n')
    expect(lint({ 'src/ui/Workspace.tsx': `${through}\n`, 'src/ui/Workspace.test.tsx': 'export const t = (store: any) => store.saveChanges()\n' })).toEqual([])
  })

  it('refuses a binding spread under another behaviorId, as the switch that turned a mouse button into a Bluetooth action', { timeout: SLOW }, () => {
    const spread = 'export const next = (value: { behaviorId: number; param1: number; param2: number }, behaviorId: number) => ({ ...value, behaviorId })\n'
    expect(lint({ 'src/ui/BindingEditor.tsx': spread })).toEqual(['behavior-switched-by-switch-binding'])
    expect(lint({ 'src/ui/BindingEditor.test.tsx': spread })).toEqual([])
    expect(lint({ 'src/ui/BindingEditor.tsx': 'export const next = (behaviorId: number) => ({ behaviorId, param1: 0, param2: 0 })\n' })).toEqual([])
  })

  // Runs after the cases above, in file order: a rule none of them made report could go silent unnoticed.
  it('made every rule of the plugin report in a case above', () => {
    expect(RULES.filter((rule) => !reported.has(rule))).toEqual([])
  })
})

describe('the lint rules as a whole', () => {
  it('turns every rule of the plugin on in .oxlintrc.json, so none is written and never run', () => {
    const config = JSON.parse(readFileSync(resolve(import.meta.dirname, '../.oxlintrc.json'), 'utf8')) as { rules: Record<string, unknown>; overrides?: { rules: Record<string, unknown> }[] }
    const on = new Set([config.rules, ...(config.overrides ?? []).map(({ rules }) => rules)].flatMap((rules) => Object.keys(rules)))
    expect(Object.keys(plugin.rules).filter((rule) => !on.has(`daxial/${rule}`))).toEqual([])
  })
})
