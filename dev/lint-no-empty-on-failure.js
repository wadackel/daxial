// The rule `daxial/no-empty-on-failure`, registered in dev/lint-plugin.ts.

const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])
const WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'ParenthesizedExpression'])

/** How a value that stands for "nothing there" reads in the source, or null for any other value. */
function emptyStandIn(node) {
  if (!node) return 'nothing'
  while (WRAPPERS.has(node.type)) node = node.expression
  switch (node.type) {
    case 'ArrayExpression':
      return node.elements.length === 0 ? '[]' : null
    case 'ObjectExpression':
      return node.properties.length === 0 ? '{}' : null
    case 'Literal':
      return node.value === null || node.value === 0 || node.value === false || node.value === '' ? String(node.raw) : null
    case 'Identifier':
      return node.name === 'undefined' ? 'undefined' : null
    case 'UnaryExpression':
      return node.operator === 'void' ? 'undefined' : null
    case 'NewExpression':
      return node.callee.type === 'Identifier' && ['Map', 'Set', 'Array'].includes(node.callee.name) && node.arguments.length === 0
        ? `new ${node.callee.name}()`
        : null
    default:
      return null
  }
}

/**
 * The test holds for a refusal with a given code (`error.code === X`, `error.condition === X`), the one way
 * to tell "nothing there" from a failure. A negated test (`!==`, `!=`, `!`) holds for every other failure.
 */
function readsCode(test) {
  let found = false
  let negated = false
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return
    if (node.type === 'MemberExpression' && !node.computed && ['code', 'condition'].includes(node.property.name)) found = true
    if ((node.type === 'BinaryExpression' && ['!==', '!='].includes(node.operator)) || (node.type === 'UnaryExpression' && node.operator === '!')) negated = true
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') continue
      if (Array.isArray(child)) child.forEach(visit)
      else if (child && typeof child === 'object') visit(child)
    }
  }
  visit(test)
  return found && !negated
}

/**
 * A return between `node` and `root` sits in the branch taken when a check of the refusal's code holds.
 * The else branch does not count: it is every other failure.
 */
function underCodeCheck(node, root) {
  for (let child = node, parent = node.parent; parent && child !== root; child = parent, parent = parent.parent) {
    if ((parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') && child === parent.consequent && readsCode(parent.test)) return true
  }
  return false
}

/**
 * The values a catch clause gives a local variable, not those of functions nested in it. A property
 * (`this.busy = false`) is state being put back, not a value standing in for an answer.
 */
function assignmentsOf(body) {
  const found = []
  const visit = (node) => {
    if (!node || typeof node.type !== 'string' || FUNCTIONS.has(node.type)) return
    if (node.type === 'AssignmentExpression' && node.operator === '=' && node.left.type === 'Identifier') found.push(node)
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') continue
      if (Array.isArray(child)) child.forEach(visit)
      else if (child && typeof child === 'object') visit(child)
    }
  }
  body.body.forEach(visit)
  return found
}

/** The return statements of a body, not those of functions nested in it. */
function returnsOf(body) {
  const found = []
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return
    if (node.type === 'ReturnStatement') found.push(node)
    if (FUNCTIONS.has(node.type)) return
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') continue
      if (Array.isArray(child)) child.forEach(visit)
      else if (child && typeof child === 'object') visit(child)
    }
  }
  body.body.forEach(visit)
  return found
}

/** The promise `.catch()` gives is read: assigned, returned, passed on, or awaited for its value. */
function isUsed(call) {
  let node = call
  while (node.parent.type === 'AwaitExpression' || node.parent.type === 'ChainExpression') node = node.parent
  const { parent } = node
  if (parent.type === 'ExpressionStatement') return false
  if (parent.type === 'UnaryExpression' && parent.operator === 'void') return false
  return true
}

export const noEmptyOnFailure = {
  meta: {
    type: 'problem',
    docs: { description: 'A failure must not be turned into a value that reads as the keyboard answering "nothing".' },
    messages: {
      empty:
        'A failure becomes {{value}} here, which reads as an answer: an empty list, nothing set, no reply. Let it throw; ' +
        'where a failed read must not stop the rest, take `settle()` from src/app/settle.ts and show the failure; or ' +
        'return it only under a check of the refusal\'s code (`error.code`, `error.condition`) that means nothing is there.',
      dropped:
        'This catch drops the failure without a word, so what follows takes it for another state (no reply, no change). ' +
        'Let it throw, keep it with `settle()` from src/app/settle.ts, or say in a comment here why nothing can be lost.',
    },
  },
  create(context) {
    const checkHandler = (handler) => {
      if (!handler || !FUNCTIONS.has(handler.type)) return
      if (handler.body.type !== 'BlockStatement') {
        const value = emptyStandIn(handler.body)
        if (value) context.report({ node: handler.body, messageId: 'empty', data: { value } })
        return
      }
      const returns = returnsOf(handler.body)
      for (const statement of returns) {
        const value = emptyStandIn(statement.argument)
        if (value && !underCodeCheck(statement, handler)) context.report({ node: statement, messageId: 'empty', data: { value } })
      }
      const last = handler.body.body.at(-1)
      if (last?.type !== 'ThrowStatement' && last?.type !== 'ReturnStatement') {
        context.report({ node: handler, messageId: 'empty', data: { value: 'undefined' } })
      }
    }

    return {
      CallExpression(node) {
        const { callee } = node
        if (callee.type !== 'MemberExpression' || callee.computed || !isUsed(node)) return
        if (callee.property.name === 'catch') checkHandler(node.arguments[0])
        if (callee.property.name === 'then') checkHandler(node.arguments[1])
      },
      CatchClause(node) {
        const { body } = node.body
        if (body.length === 0) {
          if (context.sourceCode.getCommentsInside(node.body).length === 0) context.report({ node, messageId: 'dropped' })
          return
        }
        if (body[0].type === 'ReturnStatement' && !body[0].argument) {
          context.report({ node: body[0], messageId: 'dropped' })
          return
        }
        for (const statement of returnsOf(node.body)) {
          if (!statement.argument) continue
          const value = emptyStandIn(statement.argument)
          if (value && !underCodeCheck(statement, node)) context.report({ node: statement, messageId: 'empty', data: { value } })
        }
        for (const assignment of assignmentsOf(node.body)) {
          const value = emptyStandIn(assignment.right)
          if (value && !underCodeCheck(assignment, node)) context.report({ node: assignment, messageId: 'empty', data: { value } })
        }
      },
    }
  },
}
