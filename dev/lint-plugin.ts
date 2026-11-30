/**
 * The repository's own lint rules, loaded by oxlint through `.oxlintrc.json`. Each rule stops a
 * mistake that shipped before, and its message names what to use instead.
 */

import { noEmptyOnFailure } from './lint-no-empty-on-failure.js'

interface AstNode {
  type: string
  parent?: AstNode | null
  [key: string]: unknown
}

interface RuleContext {
  filename: string
  report: (problem: { node: AstNode; message: string }) => void
}

const child = (node: AstNode, key: string) => node[key] as AstNode | null | undefined

/**
 * The names of the functions a node sits in, nearest first: `function save()`, `const save = () =>`,
 * and `const save = useCallback(() =>` (a function passed straight into a call that is assigned).
 */
const enclosingFunctions = function* (node: AstNode) {
  for (let at = node.parent; at; at = at.parent) {
    if (at.type !== 'FunctionDeclaration' && at.type !== 'FunctionExpression' && at.type !== 'ArrowFunctionExpression') continue
    const holder = at.parent?.type === 'CallExpression' ? at.parent.parent : at.parent
    const id = child(at, 'id') ?? (holder?.type === 'VariableDeclarator' ? child(holder, 'id') : null)
    yield id?.type === 'Identifier' ? (id.name as string) : null
  }
}

const insideFunction = (node: AstNode, name: string) => [...enclosingFunctions(node)].includes(name)

const attribute = (element: AstNode, name: string) =>
  (element.attributes as AstNode[]).find((each) => each.type === 'JSXAttribute' && child(each, 'name')?.name === name)

/** The browser reports these as typed, so a field sees what it shows. */
const TYPES_KEPT_AS_TYPED = new Set(['text', 'search', 'checkbox', 'radio', 'range'])

const inputTypeKeptAsTyped = {
  create: (context: RuleContext) => ({
    JSXOpeningElement(node: AstNode) {
      const name = child(node, 'name')
      if (name?.type !== 'JSXIdentifier' || name.name !== 'input') return
      const type = attribute(node, 'type')
      if (!type) return
      const written = child(type, 'value')
      const value = written?.type === 'JSXExpressionContainer' ? child(written, 'expression') : written
      const literal = value?.type === 'Literal' ? value.value : undefined
      if (typeof literal === 'string' && TYPES_KEPT_AS_TYPED.has(literal.toLowerCase())) return
      context.report({
        node: type,
        message:
          `An <input> of type ${typeof literal === 'string' ? `"${literal}"` : 'set at run time'} lets the browser report what it cannot read as empty, ` +
          'so a field takes text such as "1e" for a cleared field and drops it without its reason. ' +
          'Use NumberField or TextField from src/ui/kit.tsx (type="text", with inputMode for digits).',
      })
    },
  }),
}

const resetIsResetButton = {
  create: (context: RuleContext) => ({
    JSXText(node: AstNode) {
      if ((node.value as string).trim() !== 'Reset' || insideFunction(node, 'ResetButton')) return
      context.report({
        node,
        message:
          'A Reset is ResetButton from src/ui/kit.tsx: once the reset is over it tells the fields, so one left holding a value it refused shows the real value again.',
      })
    },
  }),
}

const OWNERS = new Map([
  ['saveChanges', 'save'],
  ['discardChanges', 'discard'],
])

const saveAndDiscardThroughWorkspace = {
  create: (context: RuleContext) => {
    const file = context.filename.replaceAll('\\', '/')
    if (!file.includes('/src/ui/') || /\.test\.tsx?$/.test(file)) return {}
    const inWorkspace = file.endsWith('/src/ui/Workspace.tsx')
    // Any reach for the store's own operation counts, not only a call: `.bind`, passing it on, or `const { saveChanges } = store`.
    const check = (node: AstNode, key: AstNode | null | undefined) => {
      const owner = key?.type === 'Identifier' ? OWNERS.get(key.name as string) : undefined
      if (!owner || (inWorkspace && insideFunction(node, owner))) return
      context.report({
        node,
        message:
          'Save and Discard go through save() and discard() in src/ui/Workspace.tsx: save() holds back while a field shows a value it refused, ' +
          'and discard() first drops what is being typed, so leaving the field does not write it.',
      })
    }
    return {
      MemberExpression: (node: AstNode) => check(node, child(node, 'property')),
      Property: (node: AstNode) => {
        if (node.parent?.type === 'ObjectPattern') check(node, child(node, 'key'))
      },
    }
  },
}

const keyName = (property: AstNode) => {
  if (property.computed) return null
  const key = child(property, 'key')
  return key?.type === 'Identifier' ? (key.name as string) : key?.type === 'Literal' ? key.value : null
}

const behaviorSwitchedBySwitchBinding = {
  create: (context: RuleContext) => {
    const file = context.filename.replaceAll('\\', '/')
    // A test builds such a binding on purpose, to see the keyboard refuse it.
    if (!file.includes('/src/') || /\.test\.tsx?$/.test(file)) return {}
    return {
      ObjectExpression(node: AstNode) {
        const properties = node.properties as AstNode[]
        if (!properties.some((each) => each.type === 'SpreadElement')) return
        const behavior = properties.find((each) => each.type === 'Property' && keyName(each) === 'behaviorId')
        if (!behavior) return
        context.report({
          node: behavior,
          message:
            'A binding spread under another behaviorId keeps numbers that mean something else to the new behavior ' +
            '(a mouse button becomes a Bluetooth action). Switch it with switchBinding from src/keymap/params.ts, ' +
            'or build the binding without the spread, writing behaviorId, param1 and param2 out.',
        })
      },
    }
  },
}

export default {
  meta: { name: 'daxial' },
  rules: {
    'input-type-kept-as-typed': inputTypeKeptAsTyped,
    'reset-is-reset-button': resetIsResetButton,
    'save-and-discard-through-workspace': saveAndDiscardThroughWorkspace,
    'behavior-switched-by-switch-binding': behaviorSwitchedBySwitchBinding,
    'no-empty-on-failure': noEmptyOnFailure,
  },
}
