// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

/*
 * Motion only shows a state change: it is over in about 150 ms, nothing animates in a loop, and
 * `prefers-reduced-motion: reduce` turns it off. Tailwind's motion utilities would slip past this
 * stylesheet, so a screen gets motion only from a class in index.css.
 */

const css = readFileSync(resolve(import.meta.dirname, '../index.css'), 'utf8')
const LIMIT_MS = 150
const MOTION = ['transition', 'transition-duration', 'transition-delay', 'animation', 'animation-duration', 'animation-delay', 'animation-iteration-count']

interface Moving {
  selectors: string[]
  property: string
  value: string
}

const sheet = () => {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  return style.sheet!
}

const rulesOf = function* (rules: CSSRuleList, reduced: boolean): Generator<{ rule: CSSRule; reduced: boolean }> {
  for (const rule of rules) {
    yield { rule, reduced }
    const inside = rule instanceof CSSMediaRule && /prefers-reduced-motion:\s*reduce/.test(rule.conditionText)
    if ('cssRules' in rule) yield* rulesOf(rule.cssRules as CSSRuleList, reduced || inside)
  }
}

const motion = () => {
  const moving: Moving[] = []
  const stilled = new Set<string>()
  const loops: string[] = []
  for (const { rule, reduced } of rulesOf(sheet().cssRules, false)) {
    if (rule instanceof CSSKeyframesRule) loops.push(`@keyframes ${rule.name}`)
    if (!(rule instanceof CSSStyleRule)) continue
    const selectors = rule.selectorText.split(',').map((each) => each.trim())
    for (const property of MOTION) {
      const value = rule.style.getPropertyValue(property).trim()
      if (!value) continue
      if (reduced && value === 'none') selectors.forEach((each) => stilled.add(each))
      else if (!reduced && value !== 'none') moving.push({ selectors, property, value })
    }
  }
  return { moving, stilled, loops }
}

const UTILITY = /^(?:[\w-]+:)*(?:transition(?:-[a-z]+)?|animate-[\w-]+|duration-\d+|delay-\d+)$/

/** The words in every string of every `className`. */
const classTokens = (name: string, text: string) => {
  const tokens: string[] = []
  const strings = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) tokens.push(...node.text.split(/\s+/))
    ts.forEachChild(node, strings)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'className' && node.initializer) strings(node.initializer)
    else ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX))
  return tokens.filter(Boolean)
}

const millis = (value: string) => [...value.matchAll(/(?<![\w.-])(\d*\.?\d+)(ms|s)\b/g)].map(([, n, unit]) => Number(n) * (unit === 's' ? 1000 : 1))

it('finds the motion the stylesheet has', () => {
  expect(motion().moving.length).toBeGreaterThan(0)
})

it('ends every transition within about 150 ms', () => {
  const slow = motion().moving.filter(({ value }) => millis(value).some((ms) => ms > LIMIT_MS))
  expect(slow, `motion over ${LIMIT_MS} ms`).toEqual([])
})

it('animates nothing in a loop', () => {
  const { moving, loops } = motion()
  expect([...loops, ...moving.filter(({ value }) => /\binfinite\b/.test(value)).map(({ selectors }) => selectors.join(','))], 'a keyframe animation or a loop').toEqual([])
})

it('turns every transition off under prefers-reduced-motion: reduce', () => {
  const { moving, stilled } = motion()
  const left = moving.flatMap(({ selectors }) => selectors).filter((selector) => !stilled.has(selector))
  expect(left, 'add these selectors to the prefers-reduced-motion block of index.css').toEqual([])
})

it('leaves Tailwind motion utilities out of the screens', () => {
  const utilities = readdirSync(import.meta.dirname)
    .filter((name) => name.endsWith('.tsx') && !name.includes('.test.'))
    .flatMap((name) => classTokens(name, readFileSync(resolve(import.meta.dirname, name), 'utf8')).filter((token) => UTILITY.test(token)).map((token) => `${name}: ${token}`))
  expect(utilities, 'motion belongs in a class in index.css').toEqual([])
})
