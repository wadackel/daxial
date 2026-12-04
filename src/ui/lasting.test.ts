import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

/*
 * Two sentences say when a change lasts, word for word wherever a screen says it: one for an edit
 * that waits for Save, one for an edit the keyboard stores itself. A screen that starts either
 * sentence says the whole of it.
 */

const SENTENCES = ['Applies at once. Save keeps it after a restart.', 'Stored for good as soon as it is written. Discard does not undo it.']
const OPENINGS = SENTENCES.map((sentence) => sentence.split(' ').slice(0, 3).join(' '))

/** Every text a screen file shows or builds, with its runs of white space made one space. */
const textsOf = (name: string, source: string) => {
  const texts: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      texts.push(node.text.replace(/\s+/g, ' '))
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX))
  return texts
}

const screens = readdirSync(import.meta.dirname)
  .filter((name) => name.endsWith('.tsx') && !name.includes('.test.'))
  .map((name) => ({ name, texts: textsOf(name, readFileSync(resolve(import.meta.dirname, name), 'utf8')) }))

it('finds the sentence on the screens', () => {
  expect(screens.some(({ texts }) => texts.some((text) => text.includes(SENTENCES[0])))).toBe(true)
})

it('says when a change lasts only in the two sentences', () => {
  const reworded = screens.flatMap(({ name, texts }) =>
    texts.flatMap((text) =>
      OPENINGS.flatMap((opening, index) => {
        const found: string[] = []
        for (let at = text.indexOf(opening); at !== -1; at = text.indexOf(opening, at + 1)) {
          if (!text.startsWith(SENTENCES[index], at)) found.push(`${name}: "${text.slice(at, at + SENTENCES[index].length + 10)}"`)
        }
        return found
      }),
    ),
  )
  expect(reworded, `say it as one of: ${SENTENCES.join(' / ')}`).toEqual([])
})
