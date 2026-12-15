import { StringUtils, UIDLUtils } from '@teleporthq/teleport-shared'
import {
  ASTUtils,
  StyleBuilders,
  StyleUtils,
  ASTBuilders,
  ParsedASTNode,
  createClassConditionExpression,
  ConditionReferenceRegistry,
  createConditionOperandResolver,
  createGlobalStateClassConditionIdentifier,
  isGlobalStateReference,
} from '@teleporthq/teleport-plugin-common'
import {
  ComponentPluginFactory,
  ComponentPlugin,
  UIDLConditionExpressionEntry,
  UIDLStyleValue,
  PluginStyledJSX,
  UIDLElement,
  UIDLElementNode,
} from '@teleporthq/teleport-types'
import { generateStyledJSXTag } from './utils'
import * as types from '@babel/types'

interface StyledJSXConfig {
  componentChunkName: string
}

/**
 * Components the generator ships itself and that hand the className they are
 * given to their own root element: the `Tq…` widgets and the rich text editor.
 */
const SHIPPED_COMPONENT_TYPE = /^(Tq[A-Z]|RichTextEditor$)/

/* A static value the plain CSS exports leave out (an unclosed function, a
   second declaration run into the value) is left out here too, and `content`
   is repaired the same way: one page, one result in every export. A `{{ … }}`
   template is code, not CSS text, and is kept as written. */
const withoutInvalidValues = (style: Record<string, UIDLStyleValue>) =>
  Object.keys(style).reduce((valid: Record<string, UIDLStyleValue>, key) => {
    const value = style[key]
    const isTemplate = typeof value.content === 'string' && value.content.includes('{{')
    if (value.type !== 'static' || isTemplate) {
      valid[key] = value
      return valid
    }
    const checked = StyleUtils.getContentOfStyleObject({ [key]: value })
    if (key in checked) {
      valid[key] = { ...value, content: checked[key] as typeof value.content }
    }
    return valid
  }, {})

const transformStyle = (style: Record<string, UIDLStyleValue>, propsPrefix: string) =>
  UIDLUtils.transformDynamicStyles(withoutInvalidValues(style), (styleValue) => {
    switch (styleValue.content.referenceType) {
      case 'token':
        return `var(${StringUtils.generateCSSVariableName(styleValue.content.id)})`
      case 'prop':
        return `\$\{${propsPrefix}.${styleValue.content.id}\}`
      default:
        throw new PluginStyledJSX(
          `Error running transformDynamicStyles in reactStyledJSXChunkPlugin.\n
          Unsupported styleValue.content.referenceType value ${styleValue.content.referenceType}`
        )
    }
  })

export const createReactStyledJSXPlugin: ComponentPluginFactory<StyledJSXConfig> = (config) => {
  const { componentChunkName = 'jsx-component' } = config || {}

  const reactStyledJSXPlugin: ComponentPlugin = async (structure) => {
    const { uidl, chunks, options } = structure
    const { projectStyleSet } = options
    const {
      node,
      styleSetDefinitions: componentStyleSheet = {},
      propDefinitions = {},
      stateDefinitions = {},
    } = uidl
    const componentChunk = chunks.find((chunk) => chunk.name === componentChunkName)
    if (!componentChunk) {
      return structure
    }

    const jsxNodesLookup = componentChunk.meta.nodesLookup as Record<string, types.JSXElement>
    const propsPrefix = componentChunk.meta.dynamicRefPrefix.prop as string
    const conditionReferences: ConditionReferenceRegistry = {
      globalStateDefinitions: options.globalStateDefinitions || {},
      globalStateReferences: (componentChunk.meta.globalStateReferences ||
        []) as ConditionReferenceRegistry['globalStateReferences'],
      globalReferences: (componentChunk.meta.globalReferences ||
        []) as ConditionReferenceRegistry['globalReferences'],
    }
    const classConditionOptions = {
      resolveOperandReference: createConditionOperandResolver(conditionReferences),
    }
    const mediaStylesMap: Record<
      string,
      Array<{ [x: string]: Record<string, string | number> }>
    > = {}
    const classMap: string[] = []
    // styled-jsx stamps its scope hash only on host DOM elements, never on
    // React components — a shipped component's className reaches its internal
    // root DOM untouched, so scoped rules like `.page-widget.jsx-123` can never
    // match. Classes on those elements are collected here and emitted as
    // `:global(...)` (names are already page-prefixed, so global is safe).
    const globalScopedClassNames: Set<string> = new Set()

    const generateStylesForElementNode = (element: UIDLElement) => {
      const classNamesToAppend: Set<string> = new Set()
      const dynamicVariantsToAppend: Set<
        types.Identifier | types.MemberExpression | types.ConditionalExpression
      > = new Set()
      const {
        style = {},
        key,
        referencedStyles = {},
        attrs = {},
        dependency,
        elementType,
        dynamicStyleBindings,
      } = element
      const hasDynamicBindings =
        dynamicStyleBindings && Object.keys(dynamicStyleBindings).length > 0

      if (key === undefined) {
        throw new Error(`Key is missing for element \n ${JSON.stringify(element, null, 2)}`)
      }

      const className = StringUtils.camelCaseToDashCase(key)
      const rendersAsShippedComponent =
        dependency?.type === 'local' && SHIPPED_COMPONENT_TYPE.test(elementType)
      if (rendersAsShippedComponent) {
        globalScopedClassNames.add(className)
      }
      const root = jsxNodesLookup[key]
      if (!root) {
        throw new PluginStyledJSX(
          `Element \n ${JSON.stringify(
            element,
            null,
            2
          )} \n with key ${key} is missing from the template chunk of component ${uidl.name}`
        )
      }

      if (dependency?.type === 'local') {
        StyleBuilders.setPropValueForCompStyle({
          root,
          attrs,
          getClassName: (str: string) => StringUtils.camelCaseToDashCase(elementType + str),
        })
      }

      if (
        Object.keys(style).length === 0 &&
        Object.keys(referencedStyles).length === 0 &&
        !hasDynamicBindings
      ) {
        return
      }

      // Collect all inline styles from various sources
      const allInlineStyles: Record<string, unknown> = {}

      if (hasDynamicBindings) {
        for (const [cssProperty, binding] of Object.entries(dynamicStyleBindings)) {
          const camelCaseProperty = StringUtils.cssPropertyToInlineStyleKey(cssProperty)
          const staticValue = style[cssProperty]
          const staticTemplate =
            staticValue && staticValue.type === 'static' && typeof staticValue.content === 'string'
              ? staticValue.content
              : null
          allInlineStyles[camelCaseProperty] = StyleBuilders.createDynamicBindingExpression(
            binding,
            undefined,
            cssProperty,
            staticTemplate
          )
        }
      }

      // Separate styles containing template expressions ({{ expr }}) from static CSS.
      // Templates with non-state variables (e.g. {{ enemy.x }}) must be inline styles
      // since those variables are scoped to Repeater render callbacks.
      // Templates with state variables (e.g. {{ state.cameraX }}) are also made inline
      // because they need to be interpolated as JS expressions, not raw CSS text.
      const hasTemplate = (str: string) => /\{\{/.test(str)
      const cssStyles: Record<string, UIDLStyleValue> = {}

      for (const [prop, value] of Object.entries(style)) {
        // Skip properties that have dynamic bindings — they're already handled as inline styles
        if (hasDynamicBindings && dynamicStyleBindings[prop]) {
          continue
        }
        if (
          value.type === 'static' &&
          typeof value.content === 'string' &&
          hasTemplate(value.content)
        ) {
          const camelCaseProperty = StringUtils.cssPropertyToInlineStyleKey(prop)
          allInlineStyles[camelCaseProperty] = new ParsedASTNode(
            ASTUtils.parseStringWithTemplateExpressions(String(value.content))
          )
        } else {
          cssStyles[prop] = value
        }
      }

      if (Object.keys(allInlineStyles).length > 0) {
        ASTUtils.addAttributeToJSXTag(root as types.JSXElement, 'style', allInlineStyles)
      }

      // Generating the string templates for the dynamic styles
      if (Object.keys(cssStyles).length > 0) {
        const styleRules = transformStyle(cssStyles, propsPrefix)
        classMap.push(StyleBuilders.createCSSClass(className, styleRules))
        classNamesToAppend.add(className)
      }

      Object.values(referencedStyles).forEach((styleRef) => {
        switch (styleRef.content.mapType) {
          case 'inlined': {
            const condition = styleRef.content.conditions[0]
            if (condition.conditionType === 'screen-size') {
              const { maxWidth } = condition
              if (!mediaStylesMap[String(maxWidth)]) {
                mediaStylesMap[String(maxWidth)] = []
              }
              mediaStylesMap[String(maxWidth)].push({
                [className]: transformStyle(styleRef.content.styles, propsPrefix),
              })
            }

            if (condition.conditionType === 'element-state') {
              classMap.push(
                StyleBuilders.createCSSClassWithSelector(
                  className,
                  `&:${condition.content}`,
                  transformStyle(styleRef.content.styles, propsPrefix)
                )
              )
            }

            classNamesToAppend.add(className)
            return
          }

          case 'component-referenced': {
            if (styleRef.content.content.type === 'static') {
              classNamesToAppend.add(String(styleRef.content.content.content))
            }

            if (
              styleRef.content.content.type === 'dynamic' &&
              styleRef.content.content.content.referenceType === 'prop'
            ) {
              dynamicVariantsToAppend.add(
                types.memberExpression(
                  types.identifier(propsPrefix),
                  types.identifier(styleRef.content.content.content.id)
                )
              )
              const defaultPropValue =
                propDefinitions[styleRef.content.content.content.id]?.defaultValue

              if (!defaultPropValue) {
                return
              }

              propDefinitions[styleRef.content.content.content.id].defaultValue =
                StringUtils.camelCaseToDashCase(String(defaultPropValue))
            }

            if (
              styleRef.content.content.type === 'dynamic' &&
              styleRef.content.content.content.referenceType === 'comp'
            ) {
              classNamesToAppend.add(
                StringUtils.camelCaseToDashCase(styleRef.content.content.content.id)
              )
            }

            return
          }

          case 'project-referenced': {
            const { content } = styleRef
            const referedStyle = projectStyleSet.styleSetDefinitions[content.referenceId]
            if (!referedStyle) {
              return
            }

            // Validate that the referenceId is a valid CSS class name.
            // Skip entries that contain dots, quotes, braces, pipes, or other
            // characters that indicate a JavaScript expression fragment was
            // incorrectly used as a class name (e.g. "item.type", "'coin'", "{{", "||")
            const refId = content.referenceId as string
            if (/[.'"{}|()!@#$%^&*+=<>?/\\]/.test(refId) || /^\d/.test(refId)) {
              return
            }

            if (styleRef.content.condition) {
              const { condition } = styleRef.content
              const referenceContent = condition.reference.content
              const referenceType = referenceContent.referenceType
              const nameToAppend =
                referenceType === 'local' && referenceContent.refPath?.length
                  ? referenceContent.refPath.join('.')
                  : referenceContent.id

              // A prop or state deleted after the class was bound leaves a
              // condition that can never hold: the class stays off.
              let binaryExpressionType = ''
              switch (referenceType) {
                case 'prop': {
                  if (!propDefinitions[nameToAppend]) {
                    return
                  }
                  binaryExpressionType = propDefinitions[nameToAppend].type
                  break
                }
                case 'state': {
                  if (!stateDefinitions[nameToAppend]) {
                    return
                  }
                  binaryExpressionType = stateDefinitions[nameToAppend].type
                  break
                }
                case 'local': {
                  // Class conditions are single-reference flat chains: no writer
                  // emits per-entry references or nested groups here.
                  const [firstCondition] = (condition.expression?.conditions ??
                    []) as UIDLConditionExpressionEntry[]
                  binaryExpressionType = typeof (firstCondition
                    ? firstCondition.operand
                    : condition.value)
                  break
                }
                default: {
                  if (isGlobalStateReference(condition.reference)) {
                    break
                  }
                  throw new PluginStyledJSX(
                    `Un-supported reference type ${referenceType} for style reference ${JSON.stringify(
                      styleRef.content,
                      null,
                      2
                    )}`
                  )
                }
              }
              const classCondition = createClassConditionExpression(
                condition,
                isGlobalStateReference(condition.reference)
                  ? createGlobalStateClassConditionIdentifier(
                      condition.reference,
                      conditionReferences
                    )
                  : {
                      key: (referenceType === 'prop' ? 'props?.' : '') + nameToAppend,
                      type: binaryExpressionType,
                    },
                classConditionOptions
              )
              if (!classCondition) {
                return
              }

              dynamicVariantsToAppend.add(
                types.conditionalExpression(
                  classCondition,
                  types.stringLiteral(content.referenceId),
                  types.stringLiteral('')
                )
              )
            } else {
              classNamesToAppend.add(content.referenceId)
            }
            return
          }

          default: {
            throw new PluginStyledJSX(
              `Un-supported style reference ${JSON.stringify(styleRef.content, null, 2)}`
            )
          }
        }
      })

      // Handle {{ xxx }} template expressions in class names by converting to dynamic values
      let joinedClasses = Array.from(classNamesToAppend).join(' ')
      const dynamicVals: Array<
        types.Identifier | types.MemberExpression | types.ConditionalExpression
      > = Array.from(dynamicVariantsToAppend)

      const templateClassMatches = joinedClasses.match(/\{\{\s*(.+?)\s*\}\}/g)
      if (templateClassMatches) {
        for (const match of templateClassMatches) {
          const expr = match.replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '')
          dynamicVals.push(
            ASTUtils.parseJSExpressionAsAST(expr) as types.Identifier | types.MemberExpression
          )
        }
        joinedClasses = joinedClasses
          .replace(/\{\{\s*(.+?)\s*\}\}/g, '')
          .replace(/\s+/g, ' ')
          .trim()
      }

      ASTUtils.addClassStringOnJSXTag(
        root as types.JSXElement,
        joinedClasses,
        'className',
        dynamicVals
      )
    }

    UIDLUtils.traverseElements(node, generateStylesForElementNode)
    for (const prop of Object.values(propDefinitions)) {
      if (prop.type === 'element' && prop.defaultValue) {
        UIDLUtils.traverseElements(
          prop.defaultValue as UIDLElementNode,
          generateStylesForElementNode
        )
      }
    }

    /* Generating component scoped styles */
    if (Object.keys(componentStyleSheet).length > 0) {
      StyleBuilders.generateStylesFromStyleSetDefinitions(
        componentStyleSheet,
        classMap,
        mediaStylesMap,
        (styleName: string) => StringUtils.camelCaseToDashCase(uidl.name + styleName)
      )
    }

    if (Object.keys(mediaStylesMap).length > 0) {
      classMap.push(...StyleBuilders.generateMediaStyle(mediaStylesMap))
    }

    if (classMap.length === 0) {
      return structure
    }

    // Convert {{ state.xxx }} template expressions to ${xxx} styled-jsx interpolations
    // Handles both well-formed {{ state.xxx }} and malformed/unclosed {{ state.xxx patterns
    const convertStateTemplates = (css: string): string => {
      return css.replace(
        /\{\{\s*(.*?state\..+?)(\s*\}\}|(?=["`;])|\s*$)/gm,
        (_match, expr, closing) => {
          let cleanExpr = expr.trim()
          // Replace all state.xxx references with just xxx
          cleanExpr = cleanExpr.replace(/state\.(\w+)/g, '$1')
          // Remove trailing semicolons or whitespace
          cleanExpr = cleanExpr.replace(/[;\s]+$/, '')
          const isClosed = closing && closing.includes('}}')
          return '${' + cleanExpr + '}' + (isClosed ? '' : 'px)')
        }
      )
    }
    let cssString = convertStateTemplates(classMap.join('\n'))
    // Rewrites every selector occurrence of a widget class — base rule,
    // pseudo-selector variants and inside @media blocks — as :global(...).
    // The negative lookahead keeps `.foo` from also matching `.foo2`.
    globalScopedClassNames.forEach((cls) => {
      cssString = cssString.replace(
        new RegExp(`\\.${cls}(?![\\w-])([^\\s,{]*)`, 'g'),
        `:global(.${cls}$1)`
      )
    })

    const styleJSXAST = generateStyledJSXTag(cssString)
    // We have the ability to insert the tag into the existig JSX structure, or do something else with it.
    // Here we take the JSX <style> tag and we insert it as the last child of the JSX structure
    // inside the React Component
    let rootJSXNode = jsxNodesLookup[uidl.node.content.key]

    const originalRootNode = rootJSXNode
    rootJSXNode = ASTBuilders.createJSXTag('')
    rootJSXNode.children.push(originalRootNode)

    // fetching the AST parent of the root JSXNode
    // We need to replace the root node with a fragment <>
    // The fragment will be the parent of both the old root JSXNode and the style tag
    const componentAST = componentChunk.content as types.VariableDeclaration
    const arrowFnExpr = componentAST.declarations?.[0]?.init as types.ArrowFunctionExpression
    const bodyStatement = arrowFnExpr.body as types.BlockStatement
    const returnStatement = bodyStatement.body.find(
      (statement) => statement.type === 'ReturnStatement'
    )

    if (!returnStatement) {
      throw new PluginStyledJSX(`Return Statement is missing from the component AST`)
    }
    ;(returnStatement as types.ReturnStatement).argument = rootJSXNode

    rootJSXNode.children.push(styleJSXAST)
    return structure
  }

  return reactStyledJSXPlugin
}

export default createReactStyledJSXPlugin()
