import * as types from '@babel/types'
import { ASTScope } from '@teleporthq/teleport-shared'

/** The hooks this plugin writes inline on a DataProvider's attributes. */
const INLINE_HOOKS: ReadonlySet<string> = new Set(['useMemo', 'useCallback'])

interface GatedHookCall {
  readonly holder: Record<string, unknown> | unknown[]
  readonly key: string | number
  readonly call: types.CallExpression
  readonly attribute?: string
}

const isInlineHookCall = (node: types.Node): node is types.CallExpression =>
  node.type === 'CallExpression' &&
  node.callee.type === 'Identifier' &&
  INLINE_HOOKS.has(node.callee.name)

/**
 * The inline hook calls in `statement` that run on some renders and not on
 * others: below the right side of a `&&` / `||` / `??`, or in a ternary's
 * branch, without a function boundary in between.
 */
const findGatedHookCalls = (statement: types.Statement): GatedHookCall[] => {
  const found: GatedHookCall[] = []

  const visit = (
    // tslint:disable-next-line:no-any
    node: any,
    holder: Record<string, unknown> | unknown[],
    key: string | number,
    gated: boolean,
    attribute?: string
  ): void => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (Array.isArray(node)) {
      node.forEach((entry, index) => visit(entry, node, index, gated))
      return
    }
    if (typeof node.type !== 'string' || ASTScope.FUNCTION_NODE_TYPES.has(node.type)) {
      return
    }

    if (gated && isInlineHookCall(node)) {
      found.push({ holder, key, call: node, attribute })
      return
    }

    if (node.type === 'LogicalExpression') {
      visit(node.left, node, 'left', gated)
      visit(node.right, node, 'right', true)
      return
    }
    if (node.type === 'ConditionalExpression') {
      visit(node.test, node, 'test', gated)
      visit(node.consequent, node, 'consequent', true)
      visit(node.alternate, node, 'alternate', true)
      return
    }
    if (node.type === 'JSXAttribute' && node.value?.type === 'JSXExpressionContainer') {
      const name = node.name.type === 'JSXIdentifier' ? node.name.name : undefined
      visit(node.value.expression, node.value, 'expression', gated, name)
      return
    }

    Object.keys(node).forEach((childKey) => {
      if (!ASTScope.AST_METADATA_KEYS.has(childKey) && childKey.charAt(0) !== '_') {
        visit(node[childKey], node, childKey, gated)
      }
    })
  }

  visit(statement, {}, 'statement', false)
  return found
}

const collectIdentifierNames = (root: types.Node): Set<string> => {
  const names = new Set<string>()
  // tslint:disable-next-line:no-any
  const visit = (node: any): void => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (node.type === 'Identifier') {
      names.add(node.name)
    }
    Object.keys(node).forEach((key) => {
      if (!ASTScope.AST_METADATA_KEYS.has(key)) {
        visit(node[key])
      }
    })
  }
  visit(root)
  return names
}

/**
 * React tells a component's hooks apart only by the order it calls them in,
 * so every render has to call the same ones. A hook written inside the
 * returned JSX is called only when that part of the tree is: a list under a
 * tab panel or a show-when (`activeTabIndex === 1 && (…)`, a ternary branch)
 * calls its `params` memo and its `fetchData` callback while it shows and not
 * otherwise. The first render that calls fewer hooks than the one before
 * throws "Rendered fewer hooks than expected" (minified React error #300) and
 * the page goes blank: a shop with one list per tab broke the moment a visitor
 * picked another tab whose list had a different number of hooks.
 *
 * Each such call moves into a `const` just before the statement it was in,
 * where it runs on every render, and the attribute reads the const. What these
 * hooks read is the component's own state, props, router and refs, all
 * declared above that statement, so building them while the list is hidden
 * reads nothing new. A hook reached on every render stays inline, byte for
 * byte, and one inside a nested function (a render prop, a `.map` callback)
 * runs in that function's own calls and is left where it is.
 */
export const hoistGatedInlineHooks = (body: types.BlockStatement): void => {
  const takenNames = collectIdentifierNames(body)
  let counter = 0
  const freshName = (attribute: string | undefined, hook: string): string => {
    const stem = attribute || hook.replace(/^use/, '').toLowerCase()
    const base = `hoisted${stem.charAt(0).toUpperCase()}${stem.slice(1)}`
    let name = `${base}${counter++}`
    while (takenNames.has(name)) {
      name = `${base}${counter++}`
    }
    takenNames.add(name)
    return name
  }

  const statements: types.Statement[] = []
  body.body.forEach((statement) => {
    const declaredHere = new Set(ASTScope.collectBlockScopedBindings(statement))
    findGatedHookCalls(statement).forEach(({ holder, key, call, attribute }) => {
      if (
        declaredHere.size > 0 &&
        ASTScope.collectReferencedIdentifiers(call, { only: declaredHere, includeDeferred: true })
          .size > 0
      ) {
        return
      }
      const name = freshName(attribute, (call.callee as types.Identifier).name)
      statements.push(
        types.variableDeclaration('const', [types.variableDeclarator(types.identifier(name), call)])
      )
      ;(holder as Record<string | number, unknown>)[key] = types.identifier(name)
    })
    statements.push(statement)
  })
  body.body = statements
}
