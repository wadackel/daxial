import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

/*
 * Everything in this repository is written in English: code, comments, documents and fixtures.
 * Japanese key legends are the one exception, as the keys print them.
 */

const root = resolve(import.meta.dirname, '..')
const LEGENDS = 'src/keys/keycodes.ts'
const NOT_ENGLISH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

it('writes every tracked file in English', () => {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  expect(listed.status).toBe(0)
  const files = listed.stdout.split('\0').filter((file) => file && file !== LEGENDS)
  expect(files.length).toBeGreaterThan(0)
  const found = files.flatMap((file) => {
    const text = readFileSync(resolve(root, file), 'utf8')
    if (text.includes('\0')) return []
    return text.split('\n').flatMap((line, index) => (NOT_ENGLISH.test(line) ? [`${file}:${index + 1}: ${line.trim().slice(0, 80)}`] : []))
  })
  expect(found, 'write these lines in English').toEqual([])
})
