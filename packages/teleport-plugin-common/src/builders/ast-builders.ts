import * as types from '@babel/types'
import {
  convertValueToLiteral,
  objectToObjectExpression,
  addAttributeToJSXTag,
  addChildJSXTag,
  addDynamicExpressionAttributeToJSXTag,
} from '../utils/ast-utils'
import {
  ImportIdentifier,
  EntryFileOptions,
  UIDLGlobalAsset,
  UIDLStateModifierEvent,
  UIDLStaticValue,
} from '@teleporthq/teleport-types'
import { FontPreconnect, UIDLUtils } from '@teleporthq/teleport-shared'

// tslint:disable-next-line no-any
export const createConstAssignment = (constName: string, asignment: any = null, t = types) => {
  const declarator = t.variableDeclarator(t.identifier(constName), asignment)
  const constAssignment = t.variableDeclaration('const', [declarator])
  return constAssignment
}

export const createDefaultExport = (exportReference: string, t = types) => {
  return t.exportDefaultDeclaration(t.identifier(exportReference))
}

export const createReactJSSDefaultExport = (
  componentName: string,
  stylesName: string,
  t = types
) => {
  return t.exportDefaultDeclaration(
    t.callExpression(t.callExpression(t.identifier('injectSheet'), [t.identifier(stylesName)]), [
      t.identifier(componentName),
    ])
  )
}

/**
 * You can pass the path of the package which is added at the top of the file and
 * an array of imports that we extract from that package.
 */
export const createGenericImportStatement = (
  path: string,
  imports: ImportIdentifier[],
  t = types
) => {
  // Only one of the imports can be the default one so this is a fail safe for invalid UIDL data
  const defaultImport = imports.find((imp) => !imp.namedImport) // only one import can be default
  const importJustPath = imports.some((imp) => imp.importJustPath)
  // tslint:disable-next-line no-any
  let importASTs: any[] = []
  if (importJustPath) {
    // Just the import path will be present, eg: import './styles.css'
    importASTs = []
  } else if (defaultImport) {
    const namedImports = imports.filter(
      (imp) => imp.identifierName !== defaultImport.identifierName
    )
    // Default import needs to be the first in the array
    importASTs = [
      t.importDefaultSpecifier(t.identifier(defaultImport.identifierName)),
      ...namedImports.map((imp) =>
        t.importSpecifier(
          t.identifier(imp.identifierName),
          t.identifier(imp.originalName || imp.identifierName)
        )
      ),
    ]
  } else {
    // No default import, so array order doesn't matter
    importASTs = imports.map((imp) =>
      t.importSpecifier(
        t.identifier(imp.identifierName),
        t.identifier(imp.originalName || imp.identifierName)
      )
    )
  }
  return t.importDeclaration(importASTs, t.stringLiteral(path))
}

type JSXChild =
  | types.JSXText
  | types.JSXExpressionContainer
  | types.JSXSpreadChild
  | types.JSXElement
  | types.JSXFragment

export const createJSXTag = (
  tagName: string,
  children: JSXChild[] = [],
  selfClosing = false,
  t = types
) => {
  const jsxIdentifier = t.jsxIdentifier(tagName)
  const openingTag = t.jsxOpeningElement(jsxIdentifier, [], selfClosing)
  const closingTag = t.jsxClosingElement(jsxIdentifier)

  const tag = t.jsxElement(openingTag, closingTag, children, selfClosing)

  return tag
}

export const createSelfClosingJSXTag = (tagName: string) => {
  return createJSXTag(tagName, [], true)
}

export const createJSXExpresionContainer = (expression: types.Expression, t = types) => {
  return t.jsxExpressionContainer(expression)
}

// tslint:disable-next-line no-any
export const createFunctionCall = (functionName: string, args: any[] = [], t = types) => {
  const convertedArgs = args.map((value) => {
    // skip objects which are already in AST format
    if (objectIsASTType(value)) {
      return value
    }

    return convertValueToLiteral(value)
  })
  return t.callExpression(t.identifier(functionName), convertedArgs)
}

// tslint:disable-next-line no-any
const objectIsASTType = (obj: any) => {
  if (typeof obj !== 'object') {
    return false
  }

  // TODO: extensive list
  return obj.type === 'JSXElement' || obj.type === 'CallExpression' || obj.type === 'Identifier'
}

// equivalent to (props) => props.title
export const createArrowFunctionWithMemberExpression = (
  argument: string,
  returnIdentifier: string,
  t = types
) => {
  return t.arrowFunctionExpression(
    [t.identifier(argument)],
    t.memberExpression(t.identifier(argument), t.identifier(returnIdentifier))
  )
}

export const createFunctionalComponent = (
  componentName: string,
  jsxRoot: types.JSXElement,
  t = types
) => {
  const returnStatement = t.returnStatement(jsxRoot)
  const arrowFunction = t.arrowFunctionExpression([], t.blockStatement([returnStatement]))

  const declarator = t.variableDeclarator(t.identifier(componentName), arrowFunction)
  const component = t.variableDeclaration('const', [declarator])

  return component
}

export const createComponentDecorator = (params: Record<string, unknown>, t = types) => {
  return t.decorator(
    t.callExpression(t.identifier('Component'), [objectToObjectExpression(params)])
  )
}

export const createStateChangeStatement = (statement: UIDLStateModifierEvent, t = types) => {
  const { modifies, newState } = statement

  const rightOperand =
    newState === '$toggle'
      ? t.unaryExpression('!', t.memberExpression(t.identifier('this'), t.identifier(modifies)))
      : convertValueToLiteral(newState)

  return t.expressionStatement(
    t.assignmentExpression(
      '=',
      t.memberExpression(t.identifier('this'), t.identifier(modifies)),
      rightOperand
    )
  )
}

export const appendAssetsAST = (
  assets: UIDLGlobalAsset[],
  options: EntryFileOptions,
  headNode: types.JSXElement,
  bodyNode: types.JSXElement
) => {
  // Preconnect hints first: they only help if the browser sees them BEFORE the
  // stylesheet link that triggers the two-hop font fetch. See
  // `resolveFontPreconnectHints` for why the second one carries `crossorigin`.
  FontPreconnect.resolveFontPreconnectHints(
    assets.map((asset) =>
      'path' in asset ? UIDLUtils.prefixAssetsPath(asset.path, options?.assets) : undefined
    )
  ).forEach((hint) => {
    const preconnectTag = createJSXTag('link')
    addAttributeToJSXTag(preconnectTag, 'rel', 'preconnect')
    addAttributeToJSXTag(preconnectTag, 'href', hint.href)
    if (hint.crossorigin) {
      addAttributeToJSXTag(preconnectTag, 'crossOrigin', 'anonymous')
    }
    addChildJSXTag(headNode, preconnectTag)
  })

  assets.forEach((asset) => {
    let assetPath
    if ('path' in asset) {
      assetPath = UIDLUtils.prefixAssetsPath(asset.path, options?.assets)
    }

    // link canonical for SEO
    if (asset.type === 'canonical' && assetPath) {
      const linkTag = createJSXTag('link')
      addAttributeToJSXTag(linkTag, 'rel', 'canonical')
      addAttributeToJSXTag(linkTag, 'href', assetPath)
      addChildJSXTag(headNode, linkTag)
    }

    // link stylesheet (external css, font)
    if ((asset.type === 'style' || asset.type === 'font') && assetPath) {
      const linkTag = createJSXTag('link')
      addAttributeToJSXTag(linkTag, 'rel', 'stylesheet')
      addAttributeToJSXTag(linkTag, 'href', assetPath)

      if ('attrs' in asset) {
        Object.keys((asset.attrs || {}) as Record<string, UIDLStaticValue>).forEach(
          (assetId: string) => {
            const value = (asset.attrs as unknown as Record<string, UIDLStaticValue>)[assetId]
              .content
            addAttributeToJSXTag(linkTag, assetId, value)
          }
        )
      }

      addChildJSXTag(headNode, linkTag)
    }

    // inline style
    if (asset.type === 'style' && 'content' in asset) {
      const styleTag = createJSXTag('style')
      addAttributeToJSXTag(styleTag, 'dangerouslySetInnerHTML', { __html: asset.content })

      if ('attrs' in asset) {
        Object.keys((asset.attrs || {}) as Record<string, UIDLStaticValue>).forEach(
          (assetId: string) => {
            const value = (asset.attrs as unknown as Record<string, UIDLStaticValue>)[assetId]
              .content
            addAttributeToJSXTag(styleTag, assetId, value)
          }
        )
      }

      addChildJSXTag(headNode, styleTag)
    }

    // script (external or inline)
    if (asset.type === 'script') {
      const scriptTag = createJSXTag('script')
      addAttributeToJSXTag(scriptTag, 'type', 'text/javascript')

      if (assetPath) {
        // If the path contains a template expression (e.g., ${process.env.KEY}),
        // set it as a dynamic expression so it renders with backticks instead of a plain string.
        if (assetPath.includes('${')) {
          // Wrap in backticks so it's parsed as a template literal expression
          addDynamicExpressionAttributeToJSXTag(
            scriptTag,
            { type: 'expr', content: `\`${assetPath}\`` },
            'src'
          )
        } else {
          addAttributeToJSXTag(scriptTag, 'src', assetPath)
        }
        if (asset.options && asset.options.defer) {
          addAttributeToJSXTag(scriptTag, 'defer', true)
        }
        if (asset.options && asset.options.async) {
          addAttributeToJSXTag(scriptTag, 'async', true)
        }
      } else if ('content' in asset) {
        addAttributeToJSXTag(scriptTag, 'dangerouslySetInnerHTML', {
          __html: asset.content,
        })
      }

      if (asset.options && asset.options.target === 'body') {
        addChildJSXTag(bodyNode, scriptTag)
      } else {
        addChildJSXTag(headNode, scriptTag)
      }
    }

    // icon
    if (asset.type === 'icon' && assetPath) {
      const iconTag = createJSXTag('link')
      addAttributeToJSXTag(iconTag, 'rel', 'shortcut icon')
      addAttributeToJSXTag(iconTag, 'href', assetPath)

      if (asset.options && asset.options.iconType) {
        addAttributeToJSXTag(iconTag, 'type', asset.options.iconType)
      }
      if (asset.options && asset.options.iconSizes) {
        addAttributeToJSXTag(iconTag, 'sizes', asset.options.iconSizes)
      }

      addChildJSXTag(headNode, iconTag)
    }
  })
}

export const createDOMInjectionNode = (content: string) => {
  return types.jsxElement(
    types.jsxOpeningElement(
      types.jsxIdentifier('span'),
      [
        types.jsxAttribute(
          types.jsxIdentifier('dangerouslySetInnerHTML'),
          types.jsxExpressionContainer(
            types.objectExpression([
              types.objectProperty(types.identifier('__html'), types.stringLiteral(content)),
            ])
          )
        ),
      ],
      true
    ),
    null,
    [],
    true
  )
}

export const createDynamicDOMInjectionNode = (
  dynamicExpression: types.Expression,
  fallbackContent: string
) => {
  const fallbackExpr = types.stringLiteral(fallbackContent)
  const valueExpr = types.logicalExpression('||', dynamicExpression, fallbackExpr)

  return types.jsxElement(
    types.jsxOpeningElement(
      types.jsxIdentifier('span'),
      [
        types.jsxAttribute(
          types.jsxIdentifier('dangerouslySetInnerHTML'),
          types.jsxExpressionContainer(
            types.objectExpression([types.objectProperty(types.identifier('__html'), valueExpr)])
          )
        ),
      ],
      true
    ),
    null,
    [],
    true
  )
}

/**
 * `if (<not in next build> && <the source did not answer about the row>) throw <error>`,
 * placed before the fallback return in the catch of a generated getStaticProps.
 *
 * What getStaticProps returns while a live page is rebuilt (ISR) is cached in place of
 * the page. A read that FAILED (timeout, rate limit, no free database connection) must
 * not replace it: thrown, Next.js keeps serving the last good version and retries on a
 * later visit. Answered, a burst of rebuilds that ran out of database connections cached
 * a 404 over hundreds of good pages.
 *
 * During `next build` there is no earlier version and a throw fails the whole build, so
 * the fallback answers there, with its revalidate window.
 *
 * A 4xx the source gave, other than 408 and 429, is an answer about the row itself (gone,
 * or refused to this reader), so the fallback answers it at runtime too. The status
 * travels on the error the data-source reader throws.
 */
export const createRethrowFailedReadOutsideBuild = (
  errorName: string,
  t = types
): types.IfStatement => {
  const outsideBuild = t.binaryExpression(
    '!==',
    t.memberExpression(
      t.memberExpression(t.identifier('process'), t.identifier('env')),
      t.identifier('NEXT_PHASE')
    ),
    t.stringLiteral('phase-production-build')
  )
  const status = () =>
    t.optionalMemberExpression(t.identifier(errorName), t.identifier('status'), false, true)
  const sourceAnswered = [
    t.binaryExpression('<', status(), t.numericLiteral(500)),
    t.binaryExpression('!==', status(), t.numericLiteral(408)),
    t.binaryExpression('!==', status(), t.numericLiteral(429)),
  ].reduce<types.Expression>(
    (all, condition) => t.logicalExpression('&&', all, condition),
    t.binaryExpression('>=', status(), t.numericLiteral(400))
  )

  return t.ifStatement(
    t.logicalExpression('&&', outsideBuild, t.unaryExpression('!', sourceAnswered)),
    t.blockStatement([t.throwStatement(t.identifier(errorName))])
  )
}
