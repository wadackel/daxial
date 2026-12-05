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

/** The browser reports these as typed, so a field sees what it shows. A file input holds no text, only the files chosen. */
const TYPES_KEPT_AS_TYPED = new Set(['text', 'search', 'checkbox', 'radio', 'range', 'file'])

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

/** Inputs that hold nothing to apply: a search narrows a list, a file is read once chosen. */
const RAW_INPUT_TYPES = new Set(['search', 'file'])

const fieldFromKit = {
  create: (context: RuleContext) => {
    const file = context.filename.replaceAll('\\', '/')
    if (!file.includes('/src/ui/') || file.endsWith('/src/ui/kit.tsx') || /\.test\.tsx?$/.test(file)) return {}
    return {
      JSXOpeningElement(node: AstNode) {
        const name = child(node, 'name')
        if (name?.type !== 'JSXIdentifier' || name.name !== 'input') return
        const type = attribute(node, 'type')
        const written = type && child(type, 'value')
        const value = written?.type === 'JSXExpressionContainer' ? child(written, 'expression') : written
        if (value?.type === 'Literal' && typeof value.value === 'string' && RAW_INPUT_TYPES.has(value.value.toLowerCase())) return
        context.report({
          node,
          message:
            'A field is TextField, NumberField or NameForm from src/ui/kit.tsx: Workspace holds Save back by the aria-invalid they set, ' +
            'so a raw <input> that forgets it lets Save through while it shows a value it refused. A raw <input> is only for type="search" or type="file".',
        })
      },
    }
  },
}

const mainFromKit = {
  create: (context: RuleContext) => {
    const file = context.filename.replaceAll('\\', '/')
    if (!file.includes('/src/ui/') || file.endsWith('/src/ui/kit.tsx') || /\.test\.tsx?$/.test(file)) return {}
    return {
      JSXOpeningElement(node: AstNode) {
        const name = child(node, 'name')
        if (name?.type !== 'JSXIdentifier' || name.name !== 'main') return
        context.report({
          node,
          message:
            "A screen's main area is Main from src/ui/kit.tsx: it holds the buttons that bring back the list and the inspector a narrow window " +
            'lays over the page, so a raw <main> that forgets them, as the Sensor view did while it read, leaves no way back to the list.',
        })
      },
    }
  },
}

/** A field labelled as a name, in the words the screens use: "Name", "Layer name". */
const NAMES_A_NAME = /\bname\b/i

const nameFieldForNames = {
  create: (context: RuleContext) => ({
    JSXOpeningElement(node: AstNode) {
      const name = child(node, 'name')
      if (name?.type !== 'JSXIdentifier' || name.name !== 'TextField') return
      const label = attribute(node, 'label')
      const written = label && child(label, 'value')
      const value = written?.type === 'JSXExpressionContainer' ? child(written, 'expression') : written
      if (value?.type !== 'Literal' || typeof value.value !== 'string' || !NAMES_A_NAME.test(value.value)) return
      context.report({
        node,
        message:
          'A name is typed into NameField from src/ui/kit.tsx: its check and onCommit get the name as cleanName writes it, as names read from the keyboard come, ' +
          'so a check compares them with ===. A TextField hands them what was typed, and a look-alike name passes the check and is refused when it is written.',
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

/** Every node under a node, the node included. */
const descendants = function* (node: AstNode): Generator<AstNode> {
  yield node
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue
    for (const each of Array.isArray(value) ? value : [value]) {
      if (each !== null && typeof each === 'object' && typeof (each as AstNode).type === 'string') yield* descendants(each as AstNode)
    }
  }
}

const callsPreventDefault = (node: AstNode) =>
  [...descendants(node)].some((each) => each.type === 'CallExpression' && child(child(each, 'callee') ?? each, 'property')?.name === 'preventDefault')

const isFunction = (node: AstNode) => node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression'

const enclosingFunction = (node: AstNode) => {
  for (let up = node.parent; up; up = up.parent) if (isFunction(up)) return up
  return null
}

/** The `if` or `?:` whose test holds the comparison, through `&&`, `||` and `!`, and the last `&&` it is the left of. */
const testedIn = (comparison: AstNode) => {
  let afterAnd: AstNode | null = null
  let at = comparison
  for (let parent = at.parent; parent; at = parent, parent = parent.parent) {
    if (parent.type === 'LogicalExpression' || parent.type === 'UnaryExpression') {
      if (parent.operator === '&&' && child(parent, 'left') === at) afterAnd = child(parent, 'right') ?? null
      continue
    }
    const tested = (parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') && child(parent, 'test') === at
    return { test: tested ? parent : null, afterAnd }
  }
  return { test: null, afterAnd }
}

/** The statements after `statement` in its block: what `if (event.key !== 'Enter') return` leads to. */
const followingStatements = (statement: AstNode): AstNode[] => {
  const block = statement.parent
  const body = block && (block.type === 'BlockStatement' || block.type === 'Program') ? (block.body as AstNode[]) : null
  return body ? body.slice(body.indexOf(statement) + 1) : []
}

/**
 * What runs when the key is the one compared with: the branch of the `if` or `?:` it is tested in,
 * what follows `&&`, or, for a comparison that is negated, the statements after its `if`. A comparison
 * kept in a variable gives the whole function.
 */
const actsOn = (comparison: AstNode, negated: boolean): AstNode[] => {
  const { test, afterAnd } = testedIn(comparison)
  if (negated && test?.type === 'IfStatement') return followingStatements(test)
  if (!negated && test) return [child(test, 'consequent')!]
  if (!negated && afterAnd) return [afterAnd]
  const whole = enclosingFunction(comparison)
  return whole ? [whole] : []
}

/** The keys whose press goes on to click the focused button once its keydown is over, by `key` and by `code`. */
const ACTIVATING = new Set(['Enter', ' '])
const ACTIVATING_CODES = new Set(['Enter', 'NumpadEnter', 'Space'])

const enterTakesTheKeyPress = {
  create: (context: RuleContext) => {
    const file = context.filename.replaceAll('\\', '/')
    if (!file.includes('/src/') || /\.test\.tsx?$/.test(file)) return {}
    // `event.key`, or the `key` the window handlers make of it, lowercased when it is one character; or `event.code`.
    const keysOf = (node: AstNode | null | undefined) => {
      if (node?.type === 'MemberExpression' && child(node, 'property')?.name === 'code') return ACTIVATING_CODES
      if ((node?.type === 'MemberExpression' && child(node, 'property')?.name === 'key') || (node?.type === 'Identifier' && node.name === 'key')) return ACTIVATING
      return null
    }
    const activates = (keys: Set<string> | null, node: AstNode | null | undefined) => keys !== null && node?.type === 'Literal' && keys.has(node.value as string)
    const check = (node: AstNode, acts: AstNode[]) => {
      if (acts.some(callsPreventDefault)) return
      context.report({
        node,
        message:
          'A key handler that acts on Enter or Space calls event.preventDefault() where it acts. Otherwise the rest of the key press goes on to ' +
          'whatever the action focused: a dialog that focuses its button as it opens is clicked shut, as a command chosen with Enter in the commands once was.',
      })
    }
    return {
      BinaryExpression(node: AstNode) {
        if (!['===', '==', '!==', '!='].includes(node.operator as string)) return
        const [left, right] = [child(node, 'left'), child(node, 'right')]
        if (!activates(keysOf(left), right) && !activates(keysOf(right), left)) return
        check(node, actsOn(node, (node.operator as string).startsWith('!')))
      },
      // `['Enter', ' '].includes(event.key)`
      CallExpression(node: AstNode) {
        const callee = child(node, 'callee')
        const list = callee?.type === 'MemberExpression' ? child(callee, 'object') : null
        if (child(callee ?? node, 'property')?.name !== 'includes' || list?.type !== 'ArrayExpression') return
        const keys = keysOf((node.arguments as AstNode[])[0])
        if (!(list.elements as AstNode[]).some((each) => activates(keys, each))) return
        const parent = node.parent
        check(node, actsOn(node, parent?.type === 'UnaryExpression' && parent.operator === '!'))
      },
      SwitchCase(node: AstNode) {
        if (!activates(keysOf(child(node.parent!, 'discriminant')), child(node, 'test'))) return
        // A case falls through to the ones below it until one leaves the switch.
        const cases = (node.parent!.cases as AstNode[]).slice((node.parent!.cases as AstNode[]).indexOf(node))
        const leaves = (each: AstNode) => ['BreakStatement', 'ReturnStatement', 'ThrowStatement'].includes((each.consequent as AstNode[]).at(-1)?.type ?? '')
        const end = cases.findIndex(leaves)
        check(node, end === -1 ? cases : cases.slice(0, end + 1))
      },
    }
  },
}

export default {
  meta: { name: 'daxial' },
  rules: {
    'enter-takes-the-key-press': enterTakesTheKeyPress,
    'input-type-kept-as-typed': inputTypeKeptAsTyped,
    'field-from-kit': fieldFromKit,
    'main-from-kit': mainFromKit,
    'name-field-for-names': nameFieldForNames,
    'reset-is-reset-button': resetIsResetButton,
    'save-and-discard-through-workspace': saveAndDiscardThroughWorkspace,
    'behavior-switched-by-switch-binding': behaviorSwitchedBySwitchBinding,
    'no-empty-on-failure': noEmptyOnFailure,
  },
}
