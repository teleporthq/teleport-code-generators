import {
  UIDLNode,
  UIDLElementNode,
  HastNode,
  HTMLComponentGeneratorError,
  UIDLAttributeValue,
  UIDLConditionExpressionEntry,
  UIDLConditionExpressionGroup,
  UIDLConditionalExpression,
  UIDLExpressionValue,
  UIDLPropDefinition,
  UIDLStateDefinition,
  UIDLDynamicReference,
  UIDLStyleDefinitions,
  HastText,
  ComponentUIDL,
  ChunkType,
  FileType,
  ChunkDefinition,
  UIDLDependency,
  UIDLStyleValue,
  GeneratorOptions,
  UIDLRouteDefinitions,
  ComponentPlugin,
  ComponentStructure,
  UIDLComponentOutputOptions,
  UIDLElement,
  ElementsLookup,
  PropDefaultValueTypes,
  UIDLCMSListRepeaterNode,
  UIDLStaticValue,
  UIDLRawValue,
} from '@teleporthq/teleport-types'
import { join } from 'path'
import {
  HASTBuilders,
  HASTUtils,
  ASTUtils,
  isRichContentElement,
} from '@teleporthq/teleport-plugin-common'
import { GenericUtils, StateBindings, StringUtils, UIDLUtils } from '@teleporthq/teleport-shared'
import { staticNode } from '@teleporthq/teleport-uidl-builders'
import { createCSSPlugin } from '@teleporthq/teleport-plugin-css'
import { generateUniqueKeys, createNodesLookup } from '@teleporthq/teleport-uidl-resolver'
import { DEFAULT_COMPONENT_CHUNK_NAME } from './constants'
import {
  StateScope,
  bindConditionalContent,
  bindElement,
  compileCondition,
  createStateScope,
  lendToInstance,
  lenderOf,
  markStateScope,
} from './state-bindings'

const getTranslation = (
  id: string,
  options: GeneratorOptions
): UIDLElementNode | UIDLStaticValue | null => {
  const i18n = options.internationalization
  if (!i18n?.translations) {
    return null
  }
  const locale = i18n.targetLocale || i18n.main?.locale
  if (!locale) {
    return null
  }
  return i18n.translations[locale]?.[id] || null
}

const resolveTranslationText = (translation: UIDLElementNode | UIDLStaticValue): string => {
  if (translation.type === 'static') {
    return String(translation.content)
  }
  if (translation.type === 'element' && translation.content.children) {
    return translation.content.children
      .map((child) => {
        if (child.type === 'static') {
          return String(child.content)
        }
        if (child.type === 'element') {
          return resolveTranslationText(child)
        }
        return ''
      })
      .join('')
  }
  return ''
}

const isValidURL = (url: string) => {
  try {
    /* tslint:disable:no-unused-expression */
    new URL(url)
    return true
  } catch (error) {
    return false
  }
}

const addNodeToLookup = (
  key: string,
  tag: HastNode | HastText | Array<HastNode | HastText>,
  nodesLoookup: Record<string, HastNode | HastText | Array<HastNode | HastText>>
) => {
  // In html code-generation we combine the nodes of the component that is being consumed with the current component.
  // As html can't load the component at runtime like react or any other frameworks. So, we merge the component as a standalone
  // component in the current component.
  const currentLookup = nodesLoookup[key]
  if (currentLookup) {
    if (Array.isArray(currentLookup)) {
      Array.isArray(tag) ? currentLookup.push(...tag) : currentLookup.push(tag)
    } else {
      nodesLoookup[key] = Array.isArray(tag) ? [currentLookup, ...tag] : [currentLookup, tag]
    }

    return
  }

  nodesLoookup[key] = tag
}

type NodeToHTML<NodeType, ReturnType> = (
  node: NodeType,
  componentName: string,
  nodesLookup: Record<string, HastNode | HastText | Array<HastNode | HastText>>,
  propDefinitions: Record<string, UIDLPropDefinition>,
  stateDefinitions: Record<string, UIDLStateDefinition>,
  subComponentOptions: {
    externals: Record<string, ComponentUIDL>
    plugins: ComponentPlugin[]
    standaloneHtmlComponents?: boolean
  },
  structure: {
    chunks: ChunkDefinition[]
    dependencies: Record<string, UIDLDependency>
    options: GeneratorOptions
    outputOptions: UIDLComponentOutputOptions
    stateScope?: StateScope
  },
  /**
   * This param is just to be able to handle CMS array mappers/Repeater nodes. A bit hacky, better support should be implemented
   */
  resolvedExpressions?: {
    expressions: Record<string, UIDLPropDefinition>
    currentIndex: number
  }
) => ReturnType

export const generateHtmlSyntax: NodeToHTML<
  UIDLNode,
  Promise<HastNode | HastText | Array<HastNode | HastText>>
> = async (
  node,
  compName,
  nodesLookup,
  propDefinitions,
  stateDefinitions,
  subComponentOptions,
  structure,
  resolvedExpressions
) => {
  switch (node.type) {
    case 'inject':
      return HASTBuilders.createTextNode(node.content.toString())

    case 'raw': {
      const rawNode = node as UIDLRawValue
      return HASTBuilders.createTextNode((rawNode.fallback || rawNode.content).toString())
    }

    case 'static':
      return HASTBuilders.createTextNode(StringUtils.encode(node.content.toString()))

    case 'slot':
      return HASTBuilders.createHTMLNode(node.type)

    case 'element':
      const elementNode = await generateElementNode(
        node,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        structure,
        resolvedExpressions
      )
      return elementNode

    case 'dynamic':
      const dynamicNode = await generateDynamicNode(
        node,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        structure,
        resolvedExpressions
      )
      return dynamicNode

    case 'repeat':
      const repeatNode = await generateHtmlSyntax(
        node.content.node,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        structure,
        resolvedExpressions
      )
      return repeatNode

    case 'conditional':
      // A condition on the page's (or the instance's) own state keeps every
      // branch in the page and lets the state runtime switch between them.
      const { stateScope } = structure
      const stateCondition =
        stateScope &&
        compileCondition(node.content, {
          scope: stateScope,
          props: propDefinitions,
          repeater: resolvedExpressions,
        })
      if (stateCondition) {
        const branch = await generateHtmlSyntax(
          node.content.node,
          compName,
          nodesLookup,
          propDefinitions,
          stateDefinitions,
          subComponentOptions,
          structure,
          resolvedExpressions
        )
        return bindConditionalContent(branch, stateCondition, stateScope)
      }

      const conditionalNodeComment = HASTBuilders.createTextNode('')

      // Anything the state runtime cannot run is resolved here, once, against
      // the values its references START with: the page shows what a visitor
      // sees on first load of the Next.js export. (State conditions used to
      // render nothing at all, true or not — the burger of a closed menu, the
      // first tab — and a download lost that content.) A condition that reads
      // a value with no starting value renders nothing.
      const passing = answerAtStartingValues(node.content, {
        propDefinitions,
        stateDefinitions,
        resolvedExpressions,
      })
      if (!passing) {
        return conditionalNodeComment
      }
      return generateHtmlSyntax(
        node.content.node,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        structure,
        resolvedExpressions
      )

    case 'expr':
      const content = node.content.split('?.')

      if (resolvedExpressions && resolvedExpressions.expressions?.[content[0] || '']) {
        const uidlDynamicRef: UIDLDynamicReference = {
          type: 'dynamic',
          content: {
            referenceType: 'prop',
            refPath: [resolvedExpressions.currentIndex.toString(), ...content.slice(1)],
            id: content[0],
          },
        }
        const generatedNode = await generateDynamicNode(
          uidlDynamicRef,
          compName,
          nodesLookup,
          resolvedExpressions.expressions,
          stateDefinitions,
          subComponentOptions,
          structure
        )
        return generatedNode
      }

      // Fallback: support simple prop/state expressions outside of repeater context
      if (content[0] && (propDefinitions?.[content[0]] || stateDefinitions?.[content[0]])) {
        const isProp = Boolean(propDefinitions?.[content[0]])
        const uidlDynamicRef: UIDLDynamicReference = {
          type: 'dynamic',
          content: {
            referenceType: isProp ? 'prop' : 'state',
            refPath: content.slice(1),
            id: content[0],
          },
        }
        const generatedNode = await generateDynamicNode(
          uidlDynamicRef,
          compName,
          nodesLookup,
          isProp ? propDefinitions : stateDefinitions,
          stateDefinitions,
          subComponentOptions,
          structure
        )
        return generatedNode
      }

      return HASTBuilders.createComment('Expressions are not supported in HTML')
    case 'cms-list-repeater':
      return generateRepeaterNode(
        node,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        structure,
        resolvedExpressions
      )

    case 'cms-item':
    case 'cms-list':
    case 'data-source-item':
    case 'data-source-list':
      // For HTML generation, render the success node content
      // Since HTML doesn't support dynamic data fetching, we just render the static structure
      const successNode = (node.content as any).nodes?.success
      if (successNode) {
        return generateHtmlSyntax(
          successNode,
          compName,
          nodesLookup,
          propDefinitions,
          stateDefinitions,
          subComponentOptions,
          structure,
          resolvedExpressions
        )
      }
      // If no success node, return empty div
      return HASTBuilders.createHTMLNode('div')

    default:
      throw new HTMLComponentGeneratorError(
        `generateHtmlSyntax encountered a node of unsupported type: ${JSON.stringify(
          node,
          null,
          2
        )} `
      )
  }
}

/** Another value of the page, read while the page runs: not known here. */
const isReference = (operand: unknown): boolean =>
  typeof operand === 'object' && operand !== null && 'type' in operand

type ConditionReference = UIDLDynamicReference | UIDLExpressionValue

interface StartingValues {
  propDefinitions: Record<string, UIDLPropDefinition>
  stateDefinitions?: Record<string, UIDLStateDefinition>
  resolvedExpressions?: {
    expressions: Record<string, UIDLPropDefinition>
    currentIndex: number
  }
}

interface StartingValue {
  value: UIDLPropDefinition['defaultValue']
  type?: string
}

type DefaultValue = UIDLPropDefinition['defaultValue']

const valueAtPath = (value: DefaultValue, path: string[]): DefaultValue =>
  path.reduce(
    (current: DefaultValue, key) => (current as Record<string, DefaultValue>)?.[key],
    value
  )

const EXPRESSION_STEP = /\??\.(?:([\w$]+)|\[(?:"([^"]*)"|(\d+))\])/g
const EXPRESSION_READ = new RegExp(`^([A-Za-z_$][\\w$]*)((?:${EXPRESSION_STEP.source})*)$`)

/** `product?.price`, `product?.["sale-price"]`: the value a read is named by, and the path into it. */
const readOfExpression = (source: string): { head: string; path: string[] } | null => {
  const read = EXPRESSION_READ.exec(source.trim())
  if (!read) {
    return null
  }
  const path = Array.from(read[2].matchAll(EXPRESSION_STEP)).map(
    (step) => step[1] ?? step[2] ?? step[3]
  )
  return { head: read[1], path }
}

/** The list item the page is being written for, read by the name its list gives it. */
const startingValueOfExpression = (
  source: string,
  { propDefinitions, stateDefinitions, resolvedExpressions }: StartingValues
): StartingValue | null => {
  const read = readOfExpression(source)
  if (!read) {
    return null
  }
  const list = resolvedExpressions?.expressions?.[read.head]
  if (list && Array.isArray(list.defaultValue)) {
    const item = list.defaultValue[resolvedExpressions.currentIndex] as DefaultValue
    const itemValue = valueAtPath(item, read.path)
    return itemValue === undefined ? null : { value: itemValue }
  }
  const definition = propDefinitions?.[read.head] ?? stateDefinitions?.[read.head]
  if (!definition || definition.defaultValue === undefined) {
    return null
  }
  const value = valueAtPath(definition.defaultValue as DefaultValue, read.path)
  return value === undefined ? null : { value }
}

/** What a condition's reference holds as the page first loads, or null when nothing says. */
const startingValueOf = (
  reference: ConditionReference | undefined,
  values: StartingValues
): StartingValue | null => {
  if (!reference) {
    return null
  }
  if (reference.type === 'expr') {
    return startingValueOfExpression(reference.content, values)
  }
  if (reference.type !== 'dynamic') {
    return null
  }
  const { propDefinitions, stateDefinitions, resolvedExpressions } = values
  const { referenceType, id, refPath = [] } = reference.content

  switch (referenceType) {
    case 'prop': {
      const usedProp = propDefinitions[id]
      if (usedProp === undefined || usedProp.defaultValue === undefined) {
        return null
      }
      // A path that leads nowhere reads the prop's own default.
      const value = valueAtPath(usedProp.defaultValue, refPath) ?? usedProp.defaultValue
      // A field read from an object prop has the type of its value, as in
      // the JSX exports' `createConditionIdentifier`.
      return { value, type: refPath.length > 0 ? typeof value : usedProp.type }
    }

    case 'local': {
      if (!resolvedExpressions || resolvedExpressions.currentIndex === undefined) {
        return null
      }
      const item = Object.values(resolvedExpressions.expressions || {})
        .map((expression) =>
          expression && Array.isArray(expression.defaultValue)
            ? (expression.defaultValue[resolvedExpressions.currentIndex] as DefaultValue)
            : undefined
        )
        .find((candidate) => candidate !== undefined)
      const value = item === undefined ? undefined : valueAtPath(item, refPath)
      return value === undefined ? null : { value }
    }

    case 'state': {
      const usedState = stateDefinitions?.[id]
      if (usedState === undefined || usedState.defaultValue === undefined) {
        return null
      }
      return {
        value: valueAtPath(usedState.defaultValue as DefaultValue, refPath),
        type: refPath.length > 0 ? undefined : usedState.type,
      }
    }

    default:
      return null
  }
}

/** One rule, on its own reference when it names one. Null: it reads a value nothing starts. */
const answerRule = (
  rule: UIDLConditionExpressionEntry,
  chainReference: ConditionReference | undefined,
  values: StartingValues
): boolean | null => {
  const left = startingValueOf(
    (rule.reference as ConditionReference | undefined) ?? chainReference,
    values
  )
  if (!left) {
    return null
  }
  let operand = rule.operand
  if (isReference(operand)) {
    const right = startingValueOf(operand as unknown as ConditionReference, values)
    if (!right) {
      return null
    }
    operand = right.value as UIDLConditionExpressionEntry['operand']
  }
  try {
    // Inside the guard: a value this evaluator cannot write as code (a list
    // compared with `===`) is a condition it cannot answer. Thrown from here
    // it failed the export of the whole project.
    const [statement] = createConditionalStatement([{ ...rule, operand }], left.value, left.type)
    // tslint:disable-next-line function-constructor
    return Boolean(new Function(`return ${statement}`)())
  } catch (error) {
    return null
  }
}

const answerChain = (
  chain: UIDLConditionalExpression | UIDLConditionExpressionGroup,
  chainReference: ConditionReference | undefined,
  values: StartingValues
): boolean | null => {
  const answers = (chain.conditions || []).map((entry) =>
    UIDLUtils.isUIDLConditionGroup(entry)
      ? answerChain(entry, chainReference, values)
      : answerRule(entry, chainReference, values)
  )
  // One rule left unanswered leaves the whole condition unanswered.
  if (answers.length === 0 || answers.some((answer) => answer === null)) {
    return null
  }
  return chain.matchingCriteria === 'all' ? answers.every(Boolean) : answers.some(Boolean)
}

/**
 * Whether a conditional node shows as the page first loads. Every reference —
 * the condition's own, a rule's, the other side of a comparison — is read at
 * its starting value: a prop's or a state's default, or the list item the page
 * is being written for.
 */
const answerAtStartingValues = (
  content: {
    reference: ConditionReference
    value?: string | number | boolean
    condition?: UIDLConditionalExpression
  },
  values: StartingValues
): boolean => {
  const chain: UIDLConditionalExpression | undefined =
    content.value !== undefined
      ? { conditions: [{ operation: '===', operand: content.value }], matchingCriteria: 'all' }
      : content.condition
  return chain ? answerChain(chain, content.reference, values) === true : false
}

const createConditionalStatement = (
  conditions: UIDLConditionExpressionEntry[],
  leftOperand: UIDLPropDefinition['defaultValue'],
  leftOperandType?: string
) => {
  return conditions.map((condition) => {
    const { operation } = condition
    const operand = ASTUtils.coerceToDeclaredType(condition.operand, leftOperandType)

    // A list or an object cannot be written into the comparison built below,
    // and the unary fallback read "is not empty" as "is not".
    if (ASTUtils.isCollectionOperation(operation)) {
      return isReference(operand)
        ? 'false'
        : String(
            ASTUtils.passesCollectionTest(operation, leftOperand, operand, {
              containsField: condition.containsField,
              valueType: leftOperandType,
            })
          )
    }

    // No operand: the condition tests the value itself ("is open", "not
    // loading"), the way the JSX generators render it. It used to test the
    // missing operand, `!undefined`, which is true whatever the value.
    if (operand === undefined) {
      const value = `(${getValueType(leftOperand)})`
      return operation ? `${ASTUtils.convertToUnaryOperator(operation)}${value}` : value
    }

    return `${getValueType(leftOperand)} ${ASTUtils.convertToBinaryOperator(
      operation
    )} ${getValueType(operand)}`
  })
}

const getValueType = (value: UIDLPropDefinition['defaultValue']) => {
  const valueType = typeof value
  switch (valueType) {
    case 'string':
      return JSON.stringify(value)
    case 'number':
      return value
    case 'boolean':
      return value
    case 'object':
      // `typeof null === 'object'` — render as the null literal so comparisons
      // against a missing/null default evaluate sensibly.
      if (value === null) {
        return 'null'
      }
      // Handle dynamic references (local, prop, state)
      if (value && typeof value === 'object' && 'type' in value) {
        const dynamicValue = value as unknown as UIDLDynamicReference
        if (dynamicValue.type === 'dynamic' && dynamicValue.content) {
          const { referenceType, id, refPath } = dynamicValue.content
          if (referenceType === 'local' && id) {
            // Local reference from repeater context
            if (refPath && refPath.length > 0) {
              return `${id}.${refPath.join('.')}`
            }
            return id
          } else if (referenceType === 'prop' || referenceType === 'state') {
            // Prop or state reference
            const key = refPath && refPath.length > 0 ? refPath.join('.') : id
            return key
          }
        }
      }
      // Handle link-type prop default values ({ url, newTab }). Collapse to the
      // url string so comparisons like `mapUrl !== '--'` evaluate sensibly.
      if (
        value &&
        typeof value === 'object' &&
        'url' in (value as Record<string, unknown>) &&
        typeof (value as Record<string, unknown>).url === 'string'
      ) {
        return `"${(value as Record<string, unknown>).url}"`
      }
      throw new HTMLComponentGeneratorError(
        `Conditional node received an operand of type ${valueType} \n
          Received ${JSON.stringify(value)}`
      )
    default:
      throw new HTMLComponentGeneratorError(
        `Conditional node received an operand of type ${valueType} \n
          Received ${JSON.stringify(value)}`
      )
  }
}

const generateRepeaterNode: NodeToHTML<
  UIDLCMSListRepeaterNode,
  Promise<HastNode | HastText>
> = async (
  node,
  compName,
  nodesLookup,
  propDefinitions,
  stateDefinitions,
  subComponentOptions,
  structure,
  resolvedExpressions
) => {
  const { nodes } = node.content

  const contextId = node.content.renderPropIdentifier
  const sourceValue = node.content.source
  let propDef =
    sourceValue && typeof sourceValue === 'string'
      ? propDefinitions[
          Object.keys(propDefinitions).find((propKey) => sourceValue.includes(propKey)) || ''
        ]
      : undefined

  /*
   * When we have a nested repeater (e.g. source = "context_yu137?.list || []"),
   * `propDef` points to the parent context's full array. We need to resolve the
   * nested path (e.g. ".list") from each item in the parent iteration instead.
   */
  let nestedPath: string[] | null = null
  if (propDef && resolvedExpressions && sourceValue && typeof sourceValue === 'string') {
    const parentContextKey = Object.keys(resolvedExpressions.expressions || {}).find((key) =>
      sourceValue.includes(key)
    )
    if (parentContextKey) {
      const parentPropDef = resolvedExpressions.expressions[parentContextKey]
      // Extract the nested path from the source expression (e.g. "context_yu137?.list || []" → ["list"])
      const pathMatch = sourceValue.match(
        new RegExp(`${parentContextKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}((?:\\?\\.\\w+)+)`)
      )
      if (pathMatch && pathMatch[1]) {
        nestedPath = pathMatch[1].split('?.').filter(Boolean)
      }

      if (nestedPath && parentPropDef && Array.isArray(parentPropDef.defaultValue)) {
        const parentItem = parentPropDef.defaultValue[resolvedExpressions.currentIndex]
        if (parentItem && typeof parentItem === 'object' && !Array.isArray(parentItem)) {
          const nestedValue = nestedPath.reduce(
            (acc: unknown, key: string) =>
              acc && typeof acc === 'object' && !Array.isArray(acc)
                ? (acc as Record<string, unknown>)[key]
                : acc,
            parentItem
          )
          if (Array.isArray(nestedValue)) {
            propDef = {
              defaultValue: nestedValue,
              id: contextId,
              type: 'array',
            }
          }
        }
      }
    }
  }

  if (!propDef || !Array.isArray(propDef.defaultValue)) {
    // If no prop is found we might have a static source value
    try {
      const parsedSource = JSON.parse(sourceValue)
      propDef = {
        defaultValue: parsedSource,
        id: contextId,
        type: 'array',
      }
    } catch {
      // Silent fail
    }
  }

  // We do the check again to keep typescript happy, otherwise this could be in catch
  if (!propDef || !Array.isArray(propDef.defaultValue)) {
    return HASTBuilders.createComment(
      'CMS Array Mapper/Repeater not supported in HTML without a prop source'
    )
  }
  propDefinitions[contextId] = propDef

  const elementNode = HASTBuilders.createHTMLNode('div')
  node.content.nodes.list.content.style = { display: { type: 'static', content: 'contents' } }
  if (node.content.nodes.empty) {
    node.content.nodes.empty.content.style = { display: { type: 'static', content: 'contents' } }
  }
  if (node.content.nodes.loading) {
    node.content.nodes.loading.content.style = { display: { type: 'static', content: 'contents' } }
  }
  // Empty case
  if (propDef.defaultValue.length === 0) {
    const emptyChildren = nodes.empty?.content.children
    if (emptyChildren) {
      for (const child of emptyChildren) {
        const childTag = await generateHtmlSyntax(
          child,
          compName,
          nodesLookup,
          propDefinitions,
          stateDefinitions,
          subComponentOptions,
          structure
        )

        if (typeof childTag === 'string') {
          HASTUtils.addTextNode(elementNode, childTag)
        } else {
          HASTUtils.addChildNode(elementNode, childTag as HastNode)
        }
      }
    }

    if (nodes.empty) {
      addNodeToLookup(`${node.content.nodes.empty.content.key}`, elementNode, nodesLookup)
    }
    return elementNode
  }

  const listChildren = nodes.list.content.children
  if (listChildren) {
    for (let index = 0; index < propDef.defaultValue.length; index++) {
      for (const child of listChildren) {
        const childTag = await generateHtmlSyntax(
          child,
          compName,
          nodesLookup,
          propDefinitions,
          stateDefinitions,
          subComponentOptions,
          structure,
          { currentIndex: index, expressions: { [contextId]: propDef } }
        )

        if (typeof childTag === 'string') {
          HASTUtils.addTextNode(elementNode, childTag)
        } else {
          HASTUtils.addChildNode(elementNode, childTag as HastNode)
        }
      }
    }
  }

  addNodeToLookup(`${node.content.nodes.list.content.key}`, elementNode, nodesLookup)
  return elementNode
}

const generateElementNode: NodeToHTML<
  UIDLElementNode,
  Promise<HastNode | HastText | Array<HastNode | HastText>>
> = async (
  node,
  compName,
  nodesLookup,
  propDefinitions,
  stateDefinitions,
  subComponentOptions,
  structure,
  resolvedExpressions
) => {
  // Check if this is a wrapped data-source node
  if (
    node.content &&
    typeof node.content === 'object' &&
    'type' in node.content &&
    (node.content.type === 'data-source-item' || node.content.type === 'data-source-list')
  ) {
    // Handle as data-source node - just render the success content
    const successNode = (node.content as any).nodes?.success
    if (successNode) {
      return generateHtmlSyntax(
        successNode,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        structure,
        resolvedExpressions
      )
    }
    // If no success node, return empty div
    return HASTBuilders.createHTMLNode('div')
  }

  const {
    elementType,
    children,
    attrs = {},
    style = {},
    referencedStyles = {},
    dependency,
  } = node.content
  const { dependencies } = structure
  // Slot content and element props are written by the parent, so they read the parent's states.
  const lender = lenderOf(node.content)
  const elementStructure = lender ? { ...structure, stateScope: lender.owner } : structure
  if (dependency && (dependency as UIDLDependency)?.type === 'local') {
    const compTag = await generateComponentContent(
      node,
      nodesLookup,
      propDefinitions,
      stateDefinitions,
      subComponentOptions,
      elementStructure,
      resolvedExpressions
    )

    if ('tagName' in compTag) {
      compTag.children.unshift(HASTBuilders.createComment(`${node.content.semanticType} component`))
      if (lender) {
        lender.host.borrowed.push(compTag)
      }
    }

    return compTag
  }

  if (dependency && (dependency as UIDLDependency)?.type !== 'local') {
    dependencies[dependency.path] = dependency
  }

  const elementNode = HASTBuilders.createHTMLNode(elementType)

  if (children) {
    for (const child of children) {
      const childTag = await generateHtmlSyntax(
        child,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        elementStructure,
        resolvedExpressions
      )

      if (typeof childTag === 'string') {
        HASTUtils.addTextNode(elementNode, childTag)
      } else {
        HASTUtils.addChildNode(elementNode, childTag as HastNode)
      }
    }
  }

  // A rich text or markdown block shows its markup as its content, not as an
  // `html` attribute nothing reads. A bound one shows its fallback, as the
  // JSX export does before its value arrives; a static page has no value.
  const { html: richContent, ...elementAttrs } = attrs
  const showsRichContent = richContent?.type === 'raw' && isRichContentElement(node.content)
  if (showsRichContent) {
    const { fallback, content: markup } = richContent as UIDLRawValue
    HASTUtils.addTextNode(elementNode, String(fallback || markup || ''))
  }

  if (Object.keys(referencedStyles).length > 0) {
    Object.keys(referencedStyles).forEach((styleRef) => {
      const refStyle = referencedStyles[styleRef]
      if (refStyle.content.mapType === 'inlined') {
        handleStyles(
          node,
          refStyle.content.styles,
          propDefinitions,
          stateDefinitions,
          structure.options
        )
      }
    })
  }

  if (Object.keys(style).length > 0) {
    handleStyles(node, style, propDefinitions, stateDefinitions, structure.options)
  }

  handleAttributes(
    elementType,
    elementNode,
    showsRichContent ? elementAttrs : attrs,
    propDefinitions,
    stateDefinitions,
    structure.options.projectRouteDefinition,
    structure.outputOptions,
    structure.options,
    resolvedExpressions?.currentIndex
  )

  bindElement(
    node.content,
    elementNode,
    { scope: elementStructure.stateScope, props: propDefinitions, repeater: resolvedExpressions },
    structure.options
  )
  if (lender) {
    lender.host.borrowed.push(elementNode)
  }

  addNodeToLookup(node.content.key, elementNode, nodesLookup)
  return elementNode
}

const createLookupTable = (
  component: ComponentUIDL,
  nodesLookup: Record<string, HastNode | HastText | Array<HastNode | HastText>>
): ElementsLookup => {
  const lookup: ElementsLookup = {}
  for (const node of Object.keys(nodesLookup)) {
    lookup[node] = {
      count: 1,
      nextKey: '1',
    }
  }
  createNodesLookup(component, lookup)
  return lookup
}

const generateComponentContent = async (
  node: UIDLElementNode,
  nodesLookup: Record<string, HastNode | HastText | Array<HastNode | HastText>>,
  propDefinitions: Record<string, UIDLPropDefinition>,
  stateDefinitions: Record<string, UIDLStateDefinition>,
  subComponentOptions: {
    externals: Record<string, ComponentUIDL>
    plugins: ComponentPlugin[]
    standaloneHtmlComponents?: boolean
  },
  structure: {
    chunks: ChunkDefinition[]
    dependencies: Record<string, UIDLDependency>
    options: GeneratorOptions
    outputOptions: UIDLComponentOutputOptions
    stateScope?: StateScope
  },
  resolvedExpressions?: {
    expressions: Record<string, UIDLPropDefinition>
    currentIndex: number
  }
) => {
  const { externals, plugins, standaloneHtmlComponents = false } = subComponentOptions
  const { elementType, attrs = {}, children = [] } = node.content
  const { dependencies, chunks = [], options } = structure
  // "Component" will not exist when generating a component because the resolver checks for illegal class names
  const componentName = elementType === 'Component' ? 'AppComponent' : elementType
  const component = externals[componentName]
  if (component === undefined) {
    throw new HTMLComponentGeneratorError(`${componentName} is missing from externals object`)
  }

  const componentClone = UIDLUtils.cloneObject<ComponentUIDL>(component)
  const parentContent: UIDLElement[] = []

  if (children.length) {
    UIDLUtils.traverseNodes(componentClone.node, (childNode, parentNode) => {
      if (childNode.type === 'slot' && parentNode.type === 'element') {
        const nonSlotNodes = parentNode.content?.children?.filter((n) => n.type !== 'slot')
        const slotElement: UIDLElementNode = {
          type: 'element',
          content: {
            key: 'custom-slot',
            elementType: 'slot',
            name: componentClone.name + 'slot',
            style: {
              display: {
                type: 'static',
                content: 'contents',
              },
            },
            children,
          },
        }
        parentContent.push(slotElement.content)
        parentNode.content.children = [...nonSlotNodes, slotElement]
      }
    })
    /*
      Since we don't generate direct component children in HTML. We need to reset this,
      or else the plugins like css and others try to parse and process them.
    */
    node.content.children = []
  }

  // In UIDL, we define only the link between a component and a page.
  // We define this link using the UIDLLocalDependency approach.
  // So, during the page resolution step, where we ideally generate the unique keys for the components.
  // We can't generate the unique keys for the components because we don't have the full UIDL of the component.
  // When we are using components in a page, the `addExternalComponents` step of the
  // html-component-generator will add the full UIDL of the component to the externals object after resolving them.
  // But when a component is used multiple number of times, we are basically using the same nodes again and again.
  // Which indivates duplication. So, we create a lookup table of all the nodes present with us in the page
  // And then pass it to the component to avoid any coilissions.
  const lookupTableForCurrentPage = createLookupTable(componentClone, nodesLookup)
  generateUniqueKeys(componentClone, lookupTableForCurrentPage)

  // We are combining props of the current component
  // with props of the component that we need to generate.
  // Refer to line 309, for element props. We either pick from the attr of the current instance of component
  // or from the propDefinitions of the component that we are generating.
  // We NEED to keep passing the props of the current component to the child component and so on,
  // so that all props are forwarded.
  const combinedProps: Record<string, UIDLPropDefinition> = {
    ...Object.keys(propDefinitions).reduce<Record<string, UIDLPropDefinition>>(
      (acc: Record<string, UIDLPropDefinition>, propKey) => {
        acc[propKey] = propDefinitions[propKey]
        return acc
      },
      {}
    ),
    ...(componentClone?.propDefinitions || {}),
  }
  const combinedStates = { ...stateDefinitions, ...(componentClone?.stateDefinitions || {}) }
  const statesForInstance = Object.keys(combinedStates).reduce(
    (acc: Record<string, UIDLStateDefinition>, propKey) => {
      const attr = attrs[propKey]

      if (attr?.type === 'object') {
        throw new Error(`Object attributes are not supported in html exports`)
      }

      if (attr) {
        acc[propKey] = {
          ...combinedStates[propKey],
          defaultValue: attr?.content ?? combinedStates[propKey]?.defaultValue,
        }
      } else {
        acc[propKey] = combinedStates[propKey]
      }

      return acc
    },
    {}
  )

  // Every instance owns its states: two navigation bars open their menus one at a time. It
  // sits in the scope around it, so a click in a header can open a modal the page owns.
  const instanceScope = createStateScope(
    component.name,
    Object.keys(componentClone.stateDefinitions || {}).reduce(
      (acc: Record<string, UIDLStateDefinition>, stateKey) => {
        acc[stateKey] = statesForInstance[stateKey]
        return acc
      },
      {}
    ),
    undefined,
    structure.stateScope
  )
  parentContent.forEach((content) => lendToInstance(content, structure.stateScope, instanceScope))

  const propsForInstance: Record<string, UIDLPropDefinition> = {}
  // this is where we check if the component we are conusming is actually passing any props to the instance.
  // We check if we are passing any props and pick the value from the atrrs, if not we pick the value from the propDefinitions of
  // the component instance that we are using here.
  for (const propKey of Object.keys(combinedProps)) {
    const attribute = attrs[propKey]

    if (attribute?.type === 'element') {
      propsForInstance[propKey] = {
        ...combinedProps[propKey],
        defaultValue: attrs[propKey],
      }
      lendToInstance(attribute.content, structure.stateScope, instanceScope)
    }

    if (attribute?.type === 'dynamic') {
      // When we are using a component instance in a component and the attribute
      // that is passed to the component is of dynamic reference.
      // If means, the component is redirecting the prop that is received to the prop of the component that it is consuming.
      // In this case, we need to pass the value of the prop that is received to the prop of the component that it is consuming.
      // And similary we do the same for the states.
      switch (attribute.content.referenceType) {
        case 'prop':
          propsForInstance[propKey] = combinedProps[attribute.content.id]
          break
        case 'state':
          propsForInstance[propKey] = combinedStates[attribute.content.id]
          break
        case 'expr':
          // Ignore expr type attributes in html comp instances for the time being.
          break
        default:
          throw new Error(
            `ReferenceType ${attribute.content.referenceType} is not supported in HTML Export.`
          )
      }
    }

    if (attribute?.type === 'object') {
      propsForInstance[propKey] = {
        ...combinedProps[propKey],
        defaultValue: (attribute?.content as object) || combinedProps[propKey]?.defaultValue,
      }
    }

    if (attribute?.type === 'expr') {
      const [ctxId, ...refPath] = attribute.content.split('?.')
      const propKeyFromAttr = Object.keys(combinedProps).find((key) => key === ctxId)

      const resolvedValue = combinedProps[propKeyFromAttr]
      const hasRefPath = refPath.length > 0
      // Build the path using repeater index when available
      const fullRefPath =
        typeof resolvedExpressions?.currentIndex === 'number' && hasRefPath
          ? [resolvedExpressions.currentIndex.toString(), ...refPath]
          : refPath

      if (Array.isArray(resolvedValue)) {
        // If the resolved value itself is an array definition, pass it through
        propsForInstance[propKey] = resolvedValue
      } else {
        const defaultVal = resolvedValue?.defaultValue
        const extracted =
          hasRefPath && defaultVal !== undefined
            ? extractDefaultValueFromRefPath(defaultVal, fullRefPath)
            : defaultVal ?? null
        propsForInstance[propKey] = {
          ...resolvedValue,
          defaultValue: extracted,
        }
      }
    }

    if (
      attribute?.type !== 'dynamic' &&
      attribute?.type !== 'element' &&
      attribute?.type !== 'object' &&
      attribute?.type !== 'expr'
    ) {
      propsForInstance[propKey] = {
        ...combinedProps[propKey],
        defaultValue: attribute?.content ?? combinedProps[propKey]?.defaultValue,
      }
    }

    if (attribute === undefined) {
      const propFromCurrentComponent = combinedProps[propKey]
      propsForInstance[propKey] = propFromCurrentComponent
    }

    // A number or boolean prop arrives as text from writers that keep every
    // input as typed; the conditions and bindings of the instance read it as
    // its declared type, as the JSX exports' defaultProps do.
    const definition = propsForInstance[propKey]
    const typedValue = ASTUtils.coerceToDeclaredType(definition?.defaultValue, definition?.type)
    if (typedValue !== definition?.defaultValue) {
      propsForInstance[propKey] = { ...definition, defaultValue: typedValue }
    }
  }

  let componentWrapper = StringUtils.camelCaseToDashCase(`${componentName}-wrapper`)
  const isExistingNode = nodesLookup[componentWrapper]
  if (isExistingNode !== undefined) {
    componentWrapper = `${componentWrapper}-${StringUtils.generateRandomString()}`
  }

  // The wrapper is display:contents. data-node* keeps the instance selectable.
  // data-tq-exp* is the A/B marker: without it on the wrapper the published
  // hide rule never sees a component-instance variation.
  const wrapperAttrs: Record<string, UIDLAttributeValue> = {}
  Object.keys(attrs).forEach((attrKey) => {
    if (
      attrKey.startsWith('dataNode') ||
      attrKey.startsWith('data-node') ||
      attrKey === 'data-tq-exp' ||
      attrKey === 'data-tq-exp-variant'
    ) {
      wrapperAttrs[attrKey] = attrs[attrKey]
    }
  })

  const componentInstanceToGenerate: UIDLElementNode = {
    type: 'element',
    content: {
      elementType: componentWrapper,
      key: componentWrapper,
      children: [componentClone.node],
      attrs: wrapperAttrs,
      style: {
        display: {
          type: 'static',
          content: 'contents',
        },
      },
    },
  }

  const compTag = await generateHtmlSyntax(
    componentInstanceToGenerate,
    component.name,
    nodesLookup,
    propsForInstance,
    statesForInstance,
    subComponentOptions,
    { ...structure, stateScope: instanceScope },
    resolvedExpressions
  )
  if (!Array.isArray(compTag) && compTag.type === 'element') {
    markStateScope(compTag as HastNode, instanceScope)
  }

  const cssPlugin = createCSSPlugin({
    templateStyle: 'html',
    templateChunkName: DEFAULT_COMPONENT_CHUNK_NAME,
    declareDependency: standaloneHtmlComponents ? 'none' : 'import',
    chunkName: componentClone.name,
    staticPropReferences: true,
    standaloneHtmlComponents,
    // The page's own elements are weighed this way too (component-generator-html).
    doubleElementClass: true,
  })

  const initialStructure: ComponentStructure = {
    uidl: {
      ...componentClone,
      node: componentInstanceToGenerate,
      propDefinitions: propsForInstance,
      stateDefinitions: statesForInstance,
    },
    chunks: [
      {
        type: ChunkType.HAST,
        fileType: FileType.HTML,
        name: DEFAULT_COMPONENT_CHUNK_NAME,
        linkAfter: [],
        content: compTag,
        meta: {
          nodesLookup,
        },
      },
    ],
    dependencies,
    options,
  }

  const result = await [cssPlugin, ...plugins].reduce(
    async (previousPluginOperation: Promise<ComponentStructure>, plugin) => {
      const modifiedStructure = await previousPluginOperation
      return plugin(modifiedStructure)
    },
    Promise.resolve(initialStructure)
  )

  result.chunks.forEach((chunk) => {
    if (chunk.fileType === FileType.CSS) {
      chunks.push(chunk)
    }
  })

  addNodeToLookup(node.content.key, compTag, nodesLookup)
  return compTag
}

const generateDynamicNode: NodeToHTML<
  UIDLDynamicReference,
  Promise<HastNode | HastText | Array<HastNode | HastText>>
> = async (
  node,
  compName,
  nodesLookup,
  propDefinitions,
  stateDefinitions,
  subComponentOptions,
  structure,
  resolvedExpressions?
): Promise<HastNode | HastText | Array<HastNode | HastText>> => {
  if (node.content.referenceType === 'locale') {
    const translation = getTranslation(node.content.id, structure.options)
    if (translation) {
      if (translation.type === 'static') {
        return HASTBuilders.createTextNode(String(translation.content))
      }
      if (translation.type === 'element') {
        return generateHtmlSyntax(
          translation,
          compName,
          nodesLookup,
          propDefinitions,
          stateDefinitions,
          subComponentOptions,
          structure
        )
      }
    }
    const localeTag = HASTBuilders.createHTMLNode('span')
    const commentNode = HASTBuilders.createComment(`Content for locale ${node.content.id}`)
    HASTUtils.addChildNode(localeTag, commentNode)
    return localeTag
  }

  if (
    node.content.referenceType === 'global' ||
    (node.content.referenceType as string) === 'globalState'
  ) {
    const globalTag = HASTBuilders.createHTMLNode('span')
    const commentNode = HASTBuilders.createComment(`Global reference: ${node.content.id}`)
    HASTUtils.addChildNode(globalTag, commentNode)
    return globalTag
  }

  const usedReferenceValue = getValueFromReference(
    node.content.id,
    node.content.referenceType === 'prop' ? propDefinitions : stateDefinitions
  )

  if (
    (usedReferenceValue.type === 'object' || usedReferenceValue.type === 'array') &&
    usedReferenceValue.defaultValue
  ) {
    // Let's say users are biding the prop to a node using something like this "fields.Title"
    // But the fields in the object is the value where the object is defined either in propDefinitions
    // or on the attrs. So, we just need to parsed the rest of the object path and get the value from the object.
    const extracted = extractDefaultValueFromRefPath(
      usedReferenceValue.defaultValue as Record<string, UIDLPropDefinition>,
      node.content.refPath
    )
    if (extracted === undefined || extracted === null) {
      return HASTBuilders.createTextNode('')
    }
    return HASTBuilders.createTextNode(String(extracted))
  }

  if (usedReferenceValue.type === 'element') {
    const elementNode = usedReferenceValue.defaultValue as UIDLElementNode
    if (elementNode) {
      // In repeater context, avoid reusing cached nodes; uniquify key per iteration
      if (resolvedExpressions && typeof resolvedExpressions.currentIndex === 'number') {
        const elementClone = UIDLUtils.cloneObject<UIDLElementNode>(elementNode)
        if (elementClone?.content?.key) {
          elementClone.content.key = `${elementClone.content.key}-${resolvedExpressions.currentIndex}`
        }
        const iterElementTag = await generateHtmlSyntax(
          elementClone,
          compName,
          nodesLookup,
          propDefinitions,
          stateDefinitions,
          subComponentOptions,
          structure,
          resolvedExpressions
        )
        return iterElementTag
      }

      if (elementNode.content.key in nodesLookup) {
        return nodesLookup[elementNode.content.key]
      }

      const generatedElementTag = await generateHtmlSyntax(
        elementNode,
        compName,
        nodesLookup,
        propDefinitions,
        stateDefinitions,
        subComponentOptions,
        structure,
        resolvedExpressions
      )
      return generatedElementTag
    }

    const spanTagWrapper = HASTBuilders.createHTMLNode('span')
    const commentNode = HASTBuilders.createComment(`Content for slot ${node.content.id}`)
    HASTUtils.addChildNode(spanTagWrapper, commentNode)
    return spanTagWrapper
  }

  const spanTag = HASTBuilders.createHTMLNode('span')
  HASTUtils.addTextNode(spanTag, String(usedReferenceValue.defaultValue))
  return spanTag
}

const handleStyles = (
  node: UIDLElementNode,
  styles: UIDLStyleDefinitions,
  propDefinitions: Record<string, UIDLPropDefinition>,
  stateDefinitions: Record<string, UIDLStateDefinition>,
  options: GeneratorOptions
) => {
  Object.keys(styles).forEach((styleKey) => {
    let style: string | UIDLStyleValue = styles[styleKey]
    if (style.type === 'dynamic' && style.content?.referenceType !== 'token') {
      if (style.content?.referenceType === 'locale') {
        const translation = getTranslation(style.content.id, options)
        const resolvedText = translation
          ? resolveTranslationText(translation)
          : `[locale: ${style.content.id}]`
        node.content.style[styleKey] = staticNode(resolvedText)
        return
      }
      if (
        style.content?.referenceType === 'global' ||
        (style.content?.referenceType as string) === 'globalState'
      ) {
        node.content.style[styleKey] = staticNode(`[global: ${style.content.id}]`)
        return
      }
      const referencedValue = getValueFromReference(
        style.content.id,
        style.content.referenceType === 'prop' ? propDefinitions : stateDefinitions
      )
      if (referencedValue.type === 'string' || referencedValue.type === 'number') {
        style = String(
          extractDefaultValueFromRefPath(referencedValue.defaultValue, style?.content?.refPath)
        )
      }
      node.content.style[styleKey] = typeof style === 'string' ? staticNode(style) : style
    }
  })
}

const handleAttributes = (
  elementType: UIDLElement['elementType'],
  htmlNode: HastNode,
  attrs: Record<string, UIDLAttributeValue>,
  propDefinitions: Record<string, UIDLPropDefinition>,
  stateDefinitions: Record<string, UIDLStateDefinition>,
  routeDefinitions: UIDLRouteDefinitions,
  outputOptions: UIDLComponentOutputOptions,
  options: GeneratorOptions,
  currentIndex?: number
) => {
  /*
    The printer wraps an attribute value in double quotes and escapes nothing:
    a `"` inside it ends the attribute and the rest of the value is read as the
    tag's own text. Every value is escaped on the way in, except a static
    string, which `StringUtils.encode` has escaped already.
  */
  const addAttribute = (key: string, value: string) =>
    HASTUtils.addAttributeToNode(htmlNode, key, StateBindings.escapeAttributeValue(value))

  for (const attrKey of Object.keys(attrs)) {
    const attrValue = attrs[attrKey]
    const { type, content } = attrValue

    switch (type) {
      case 'static': {
        if (attrKey === 'href' && typeof content === 'string' && content.startsWith('/')) {
          let targetLink

          const targetRoute = (routeDefinitions?.values || []).find(
            (route) => route.pageOptions.navLink === content
          )

          if (targetRoute) {
            targetLink = targetRoute.pageOptions.navLink
          }

          if (!targetRoute && content === '/home') {
            targetLink = '/'
          }

          if (!targetLink && !targetRoute) {
            targetLink = content
          }

          const currentPageRoute = join(...(outputOptions?.folderPath || []), './')
          const localPrefix = GenericUtils.localRelativePath(
            currentPageRoute,
            targetLink === '/' ? 'index' : targetLink
          )

          addAttribute(attrKey, `${localPrefix}.html`)
          break
        }

        if (typeof content === 'boolean') {
          htmlNode.properties[attrKey] = content === true ? 'true' : 'false'
        } else if (typeof content === 'string' || typeof attrValue.content === 'number') {
          let value = StringUtils.encode(String(attrValue.content))

          /*
            elementType of image is always mapped to img.
            For reference, check `html-mapping` file.
          */
          if (
            (elementType === 'img' || elementType === 'video' || elementType === 'audio') &&
            attrKey === 'src' &&
            !isValidURL(value)
          ) {
            /*
              By default we just prefix all the asset paths with just the
              assetPrefix that is configured in the project. But for `html` generators
              we need to prefix that with the current file location.

              Because, all the other frameworks have a build setup. which serves all the
              assets from the `public` folder. But in the case of `html` here is how it works

              We load a file from `index.html` the request for the image goes from
              '...url.../public/...image...'
              If it's a nested url, then the request goes from
              '...url/nested/public/...image..'

              But the nested folder is available only on the root. With this
              The url changes prefixes to

              ../public/playground_assets/..image.. etc depending on the dept the file is in.
            */
            value = join(
              GenericUtils.localRelativePath(join(...outputOptions.folderPath), './'),
              value
            )
          }

          HASTUtils.addAttributeToNode(htmlNode, attrKey, value)
        }

        break
      }

      case 'dynamic': {
        if (content.referenceType === 'locale') {
          const translation = getTranslation(content.id, options)
          const resolvedText = translation
            ? resolveTranslationText(translation)
            : `[locale: ${content.id}]`
          addAttribute(attrKey, resolvedText)
          break
        }

        if (
          content.referenceType === 'global' ||
          (content.referenceType as string) === 'globalState'
        ) {
          addAttribute(attrKey, `[global: ${content.id}]`)
          break
        }

        const value = getValueFromReference(
          content.id,
          content.referenceType === 'prop' ? propDefinitions : stateDefinitions
        )

        // A `func` prop has no meaningful static HTML representation; skip
        // rather than emitting the stringified function body as an attribute.
        if (value.type === 'func') {
          break
        }

        const extracted = extractDefaultValueFromRefPath(value.defaultValue, content.refPath)
        const extractedValue = String(extracted)

        if (
          (elementType === 'img' || elementType === 'video' || elementType === 'audio') &&
          attrKey === 'src' &&
          !extractedValue.startsWith('http')
        ) {
          const path = join(
            GenericUtils.localRelativePath(join(...outputOptions.folderPath), './'),
            extractedValue
          )
          addAttribute(attrKey, path)
          break
        }

        addAttribute(attrKey, extractedValue)
        break
      }

      case 'raw': {
        const rawAttr = attrValue as UIDLRawValue
        addAttribute(attrKey, String(rawAttr.fallback || rawAttr.content))
        break
      }

      case 'expr': {
        const fullPath = content.split('?.')
        const prop = propDefinitions[fullPath?.[0] || '']

        // A repeated element's iteration number, as a repeated tab trigger's `data-tab-index`.
        if (!prop && content === 'index' && typeof currentIndex === 'number') {
          addAttribute(attrKey, String(currentIndex))
          break
        }

        if (!prop) {
          break
        }

        const path =
          typeof currentIndex === 'number'
            ? [currentIndex.toString(), ...fullPath.slice(1)]
            : fullPath.slice(1)
        const value = extractDefaultValueFromRefPath(prop.defaultValue, path)
        if (!value) {
          break
        }
        addAttribute(attrKey, String(value))
        break
      }

      case 'element':
      case 'import':
      case 'object':
        break

      default: {
        throw new HTMLComponentGeneratorError(
          `Received ${JSON.stringify(attrValue, null, 2)} \n in handleAttributes for html`
        )
      }
    }
  }
}

const getValueFromReference = (
  key: string,
  definitions: Record<string, UIDLPropDefinition>
): UIDLPropDefinition | undefined => {
  const usedReferenceValue = definitions[key.includes('?.') ? key.split('?.')[0] : key]

  if (!usedReferenceValue) {
    throw new HTMLComponentGeneratorError(
      `Definition for ${key} is missing from ${JSON.stringify(definitions, null, 2)}`
    )
  }

  if (
    usedReferenceValue?.type &&
    ['string', 'number', 'object', 'element', 'array', 'boolean', 'link', 'func'].includes(
      usedReferenceValue.type
    ) === false
  ) {
    throw new HTMLComponentGeneratorError(
      `Attribute is using dynamic value, but received of type ${JSON.stringify(
        usedReferenceValue,
        null,
        2
      )}`
    )
  }

  if (
    usedReferenceValue.type !== 'element' &&
    usedReferenceValue.hasOwnProperty('defaultValue') === false
  ) {
    throw new HTMLComponentGeneratorError(
      `Default value is missing from dynamic reference - ${JSON.stringify(
        usedReferenceValue,
        null,
        2
      )}`
    )
  }

  return usedReferenceValue
}

const extractDefaultValueFromRefPath = (
  propDefaultValue: PropDefaultValueTypes,
  refPath?: string[]
): PropDefaultValueTypes => {
  if (!refPath || refPath.length === 0) {
    return propDefaultValue
  }

  // Directly handle array indexing for the first segment when applicable
  if (Array.isArray(propDefaultValue)) {
    const [first, ...rest] = refPath
    const idx = Number(first)
    if (!Number.isNaN(idx) && idx >= 0 && idx < propDefaultValue.length) {
      const nextVal = propDefaultValue[idx] as PropDefaultValueTypes
      if (rest.length === 0) {
        return nextVal
      }
      return extractDefaultValueFromRefPath(nextVal, rest)
    }
  }

  if (typeof propDefaultValue !== 'object') {
    return propDefaultValue
  }

  return GenericUtils.getValueFromPath(refPath.join('.'), propDefaultValue) as PropDefaultValueTypes
}
