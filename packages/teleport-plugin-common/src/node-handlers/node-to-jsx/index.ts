import * as types from '@babel/types'
import {
  UIDLElementNode,
  UIDLRepeatNode,
  UIDLConditionalNode,
  UIDLConditionalExpression,
  UIDLDynamicReference,
  UIDLSlotNode,
  UIDLNode,
  UIDLCMSListNode,
  UIDLCMSItemNode,
  UIDLExpressionValue,
  UIDLCMSListRepeaterNode,
  UIDLCMSMixedTypeNode,
  UIDLElement,
  UIDLDataSourceItemNode,
  UIDLDataSourceListNode,
  UIDLRawValue,
  UIDLDependency,
} from '@teleporthq/teleport-types'
import { UIDLUtils, StringUtils, BoundHtmlTrust } from '@teleporthq/teleport-shared'
import {
  ConditionalIdentifier,
  JSXASTReturnType,
  JSXGenerationOptions,
  JSXGenerationParams,
  NodeToJSX,
} from './types'

import {
  addEventHandlerToTag,
  createConditionIdentifier,
  createDynamicValueExpression,
  createConditionalJSXExpression,
  getRepeatSourceIdentifier,
  resolveGlobalStateName,
  createGlobalStateExpression,
  resolveAndRegisterGlobalStateSource,
  isGlobalStateReference,
  registerGlobalStateReference,
  isGlobalReference,
  registerGlobalReference,
  normalizeGlobalRef,
  createConditionOperandResolver,
  makeControlUncontrolledWhenNoChangeHandler,
} from './utils'
import {
  addChildJSXText,
  addChildJSXTag,
  addAttributeToJSXTag,
  addDynamicAttributeToJSXTag,
  addRawAttributeToJSXTag,
  generateDynamicWindowImport,
  addDynamicExpressionAttributeToJSXTag,
  resolveObjectValue,
  objectToObjectExpression,
  parseStringWithTemplateExpressions,
  parseJSExpressionAsAST,
  resolveAttributeNameForTag,
  convertValueToLiteral,
  sanitizeExprContent,
} from '../../utils/ast-utils'
import { createJSXTag, createSelfClosingJSXTag } from '../../builders/ast-builders'
import { DEFAULT_JSX_OPTIONS } from './constants'
import {
  BOUND_HTML_SANITIZER_NAME,
  BOUND_MARKDOWN_CREATE_ELEMENT_NAME,
  BOUND_MARKDOWN_OPTIONS_NAME,
  boundHtmlSanitizerSource,
  boundMarkdownOptionsSource,
} from './bound-html-sanitizer'
import { ASTBuilders, ASTUtils } from '../..'
import ParsedASTNode from '../../utils/parsed-ast'

// Runtime predicate that drops a DataProvider filter whose destination
// resolves to an empty value: `''` / `null` / `undefined`, or an empty
// array-overlap set (`[]` / `['']`). Selecting a "show all" reset must mean
// "no filter", not a query that matches zero rows. Kept in sync with the
// Next.js pages plugin's `buildNonEmptyDestinationPredicate` (duplicated here
// because teleport-plugin-common must not depend on teleport-plugin-next-data-source).
const buildNonEmptyFilterDestinationPredicate = (): types.ArrowFunctionExpression => {
  const f = types.identifier('__f')
  const dest = types.memberExpression(f, types.identifier('destination'))
  const isEmptyArray = types.logicalExpression(
    '&&',
    types.callExpression(
      types.memberExpression(types.identifier('Array'), types.identifier('isArray')),
      [dest]
    ),
    types.binaryExpression(
      '===',
      types.memberExpression(
        types.callExpression(types.memberExpression(dest, types.identifier('filter')), [
          types.identifier('Boolean'),
        ]),
        types.identifier('length')
      ),
      types.numericLiteral(0)
    )
  )
  return types.arrowFunctionExpression(
    [f],
    types.logicalExpression(
      '&&',
      types.logicalExpression(
        '&&',
        types.logicalExpression(
          '&&',
          types.binaryExpression('!==', dest, types.stringLiteral('')),
          types.binaryExpression('!==', dest, types.nullLiteral())
        ),
        types.binaryExpression('!==', dest, types.identifier('undefined'))
      ),
      types.unaryExpression('!', isEmptyArray)
    )
  )
}

// Same idea one level up: a filter entry survives if it is a group that still
// has children, or a condition whose destination resolved to something real.
const buildSurvivingFilterNodePredicate = (): types.ArrowFunctionExpression => {
  const f = types.identifier('__f')
  const emptyDestination = buildNonEmptyFilterDestinationPredicate().body as types.Expression
  return types.arrowFunctionExpression(
    [f],
    types.conditionalExpression(
      types.binaryExpression(
        '===',
        types.memberExpression(f, types.identifier('type')),
        types.stringLiteral('group')
      ),
      types.binaryExpression(
        '>',
        types.memberExpression(
          types.memberExpression(f, types.identifier('children')),
          types.identifier('length')
        ),
        types.numericLiteral(0)
      ),
      emptyDestination
    )
  )
}

// The inspector authors filters as a TREE — a root `and` group whose children
// are conditions or nested `or` groups. Emitting the tree (rather than mapping
// each entry as if it were a condition, which turned every group into an empty
// `{ source: '', destination: '', operand: '' }` row that the predicate then
// dropped) is what lets the data-source runtime honour the filter at all.
const buildFilterNodeExpression = (
  entry: { type?: string; operator?: string; children?: unknown[] } & {
    source?: string
    destination?: unknown
    operand?: string
  },
  dynamicReferencePrefixMap: Record<string, string>
): types.Expression => {
  if (entry && entry.type === 'group' && Array.isArray(entry.children)) {
    const childExpressions = entry.children.map((child) =>
      buildFilterNodeExpression(child as never, dynamicReferencePrefixMap)
    )
    return types.objectExpression([
      types.objectProperty(types.identifier('type'), types.stringLiteral('group')),
      types.objectProperty(
        types.identifier('operator'),
        types.stringLiteral(entry.operator === 'or' ? 'or' : 'and')
      ),
      types.objectProperty(
        types.identifier('children'),
        types.callExpression(
          types.memberExpression(
            types.arrayExpression(childExpressions),
            types.identifier('filter')
          ),
          [buildSurvivingFilterNodePredicate()]
        )
      ),
    ])
  }

  return types.objectExpression([
    types.objectProperty(types.identifier('type'), types.stringLiteral('condition')),
    types.objectProperty(types.identifier('source'), types.stringLiteral(entry?.source || '')),
    types.objectProperty(
      types.identifier('destination'),
      ASTUtils.convertFilterDestinationToExpression(entry?.destination, {
        dynamicReferencePrefixMap,
      })
    ),
    types.objectProperty(types.identifier('operand'), types.stringLiteral(entry?.operand || '')),
  ])
}

// Global references in the UIDL come in two shapes:
// Shape A: { id: "ecommerce", refPath: ["Cart", "total"] }
// Shape B: { id: undefined, refPath: ["E-commerce", "Settings", "Delivery", "..."] }
// This helper normalizes Shape B into Shape A so downstream code can handle
// both uniformly. The first refPath segment is mapped to a variable name via
// GLOBAL_REF_ID_MAP (exported from ast-utils so all sites stay in sync).
// Expression attributes (UIDLExpressionValue) bypass the dynamic-reference
// tracking in createDynamicValueExpression. When such an expression mentions
// a known global (currentUser/ecommerce/cart/locale/userIsLoggedIn) we still
// Plan v15 Layer 4 — junk-name attribute guard.
// AI fabrication artefacts emit attributes whose KEY is a JS literal
// (`true="true"`, `false="false"`, `0="x"`, `null="..."`). They survive JSX
// parsing (treated as string-valued attrs) but break DOM semantics. The
// upstream Layer 1–3 pipeline should already strip them; this is the final
// codegen safety net.
const CODEGEN_JUNK_ATTR_NAMES: ReadonlySet<string> = new Set(['true', 'false', 'null', 'undefined'])

function isJunkAttributeName(name: string): boolean {
  if (typeof name !== 'string' || name.length === 0) {
    return true
  }
  const lower = name.toLowerCase()
  if (CODEGEN_JUNK_ATTR_NAMES.has(lower)) {
    return true
  }
  if (/^[0-9]+$/.test(name)) {
    return true
  }
  return false
}

function hasCorruptBindingMarkers(value: string): boolean {
  // Entity-escaped `{` / `}` from upstream serialization that should never
  // reach the JSX output verbatim.
  if (/&#123;|&#125;/.test(value)) {
    return true
  }
  // Unbalanced `{{` (no matching `}}`).
  const opens = (value.match(/\{\{/g) || []).length
  const closes = (value.match(/\}\}/g) || []).length
  if (opens > closes) {
    return true
  }
  return false
}

function truncate(value: string): string {
  if (value.length <= 60) {
    return value
  }
  return value.slice(0, 57) + '...'
}

// need to push it into params.globalReferences so downstream plugins inject
// the corresponding `useGlobalContext()` destructuring.
const GLOBAL_EXPRESSION_IDENTIFIERS: Array<{ pattern: RegExp; id: string }> = [
  { pattern: /\bcurrentUser\b/, id: 'currentUser' },
  { pattern: /\buserIsLoggedIn\b/, id: 'userIsLoggedIn' },
  { pattern: /\becommerce\b/, id: 'ecommerce' },
  { pattern: /\bcart\b/, id: 'cart' },
  { pattern: /\blocales?\b/, id: 'locale' },
]

const trackGlobalRefsInExpression = (expression: string, params: JSXGenerationParams): void => {
  if (!expression) {
    return
  }
  for (const { pattern, id } of GLOBAL_EXPRESSION_IDENTIFIERS) {
    if (pattern.test(expression)) {
      params.globalReferences.push(id as Parameters<typeof params.globalReferences.push>[0])
    }
  }

  // Global-state identifiers behave the same way: an expression-shaped UIDL
  // attribute (e.g. cms-mixed-type `itemData`) bypasses the dynamic-ref
  // pipeline that registers `useGlobalState()` destructuring, so we walk the
  // raw expression text and re-attach any state name we recognise. The
  // matched names are added to `globalStateReferences` and the
  // next-global-state component plugin destructures them at codegen time.
  const definitions = params.globalStateDefinitions
  if (!definitions || Object.keys(definitions).length === 0) {
    return
  }
  for (const def of Object.values(definitions)) {
    const name = def?.name
    if (!name) {
      continue
    }
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`\\b${escaped}\\b`).test(expression)) {
      params.globalStateReferences.push({ id: def.id, name })
    }
  }
}

const getElementType = (node: UIDLNode): string | null => {
  if (
    node.type === 'element' &&
    node.content &&
    typeof node.content === 'object' &&
    'elementType' in node.content
  ) {
    return (node.content as any).elementType
  }
  if ((node.type === 'data-source-list' || node.type === 'data-source-item') && node.content) {
    return (node.content as any).elementType || 'DataProvider'
  }
  return null
}

const getClassName = (node: UIDLNode): string | null => {
  if (
    node.type === 'element' &&
    node.content &&
    typeof node.content === 'object' &&
    'key' in node.content
  ) {
    return (node.content as any).key || null
  }
  return null
}

const REACT_CHARTJS2_CHART_TAGS = new Set([
  'Line',
  'Bar',
  'Doughnut',
  'Pie',
  'Radar',
  'Bubble',
  'PolarArea',
  'Scatter',
])

const isReactChartjs2Chart = (
  dependency: UIDLDependency | undefined,
  elementType: string
): boolean => {
  if (dependency?.path !== 'react-chartjs-2') {
    return false
  }
  return REACT_CHARTJS2_CHART_TAGS.has(elementType)
}

/**
 * A chart whose data did not arrive — a query the data source refused, a
 * state still holding an empty fallback — draws an empty chart instead of
 * taking the page down: react-chartjs-2 reads `data.labels` on its first
 * render, and on the server that throw fails the render of the whole page.
 * Rewrites `data={X}` into
 *   data={Array.isArray(X?.datasets) ? X : { labels: [], datasets: [] }}
 * A data object written out in place, or hoisted to a constant of the
 * module, needs no guard and is left as is.
 */
const guardReactChartJs2DataAttr = (
  chartElement: types.JSXElement,
  hoistedConstants: JSXGenerationParams['hoistedConstants']
): void => {
  const attr = chartElement.openingElement.attributes.find(
    (a): a is types.JSXAttribute =>
      a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === 'data'
  )
  if (!attr || attr.value?.type !== 'JSXExpressionContainer') {
    return
  }
  const source = attr.value.expression
  const hoisted =
    types.isIdentifier(source) && hoistedConstants.some((constant) => constant.name === source.name)
  if (!types.isExpression(source) || types.isObjectExpression(source) || hoisted) {
    return
  }
  attr.value = types.jsxExpressionContainer(
    types.conditionalExpression(
      types.callExpression(
        types.memberExpression(types.identifier('Array'), types.identifier('isArray')),
        [
          types.optionalMemberExpression(
            types.cloneNode(source),
            types.identifier('datasets'),
            false,
            true
          ),
        ]
      ),
      types.cloneNode(source),
      types.objectExpression([
        types.objectProperty(types.identifier('labels'), types.arrayExpression([])),
        types.objectProperty(types.identifier('datasets'), types.arrayExpression([])),
      ])
    )
  )
}

/**
 * Chart.js with maintainAspectRatio:false fills the parent; if height is on the chart
 * component via className, react-chartjs-2 may not apply it to the canvas host correctly
 * inside flex layouts, causing unbounded growth. Wrap in a bounded div and move className
 * to the wrapper; the chart fills with height/width 100%.
 */
const wrapReactChartJs2Element = (
  chartElement: types.JSXElement,
  _node: UIDLElementNode
): types.JSXElement => {
  const attrs = chartElement.openingElement.attributes
  const kept: typeof attrs = []
  let classNameAttr: types.JSXAttribute | null = null
  for (const a of attrs) {
    if (
      a.type === 'JSXAttribute' &&
      a.name.type === 'JSXIdentifier' &&
      a.name.name === 'className'
    ) {
      classNameAttr = a
    } else {
      kept.push(a)
    }
  }
  chartElement.openingElement.attributes = kept
  const hasStyleAttr = kept.some(
    (a) => a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === 'style'
  )
  if (!hasStyleAttr) {
    chartElement.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('style'),
        types.jsxExpressionContainer(
          types.objectExpression([
            types.objectProperty(types.identifier('height'), types.stringLiteral('100%')),
            types.objectProperty(types.identifier('width'), types.stringLiteral('100%')),
          ])
        )
      )
    )
  }

  const wrapperStyle = types.objectExpression([
    types.objectProperty(types.identifier('position'), types.stringLiteral('relative')),
    types.objectProperty(types.identifier('minHeight'), types.numericLiteral(0)),
    types.objectProperty(types.identifier('flexShrink'), types.numericLiteral(0)),
    types.objectProperty(types.identifier('overflow'), types.stringLiteral('hidden')),
  ])

  const wrapperAttrs: types.JSXAttribute[] = [
    types.jsxAttribute(types.jsxIdentifier('style'), types.jsxExpressionContainer(wrapperStyle)),
  ]
  if (classNameAttr) {
    wrapperAttrs.push(classNameAttr)
  }

  return types.jsxElement(
    types.jsxOpeningElement(types.jsxIdentifier('div'), wrapperAttrs),
    types.jsxClosingElement(types.jsxIdentifier('div')),
    [chartElement],
    false
  )
}

const isCalendarKitScheduler = (
  dependency: UIDLDependency | undefined,
  elementType: string
): boolean => {
  return dependency?.path === 'calendarkit-basic' && elementType === 'BasicScheduler'
}

/**
 * calendarkit-basic's BasicScheduler requires `start`/`end` to be Date objects
 * (date-fns internals), but UIDL attrs carry them as ISO strings — both for
 * static event arrays and for state-bound arrays populated by workflows.
 * Rewrites `events={X}` into:
 *   events={(Array.isArray(X) ? X : []).map((e) => ({ ...e, start: new Date(e.start), end: new Date(e.end) }))}
 * The Array.isArray guard renders zero events instead of crashing when a
 * binding resolves to a non-array (e.g. an unparsed JSON-string fallback).
 * A missing `events` attr is left as-is — the component defaults it to [].
 */
const wrapCalendarKitEventsAttr = (calendarElement: types.JSXElement): void => {
  const attr = calendarElement.openingElement.attributes.find(
    (a): a is types.JSXAttribute =>
      a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === 'events'
  )

  if (!attr || attr.value?.type !== 'JSXExpressionContainer') {
    return
  }
  const source = attr.value.expression
  if (!types.isExpression(source)) {
    return
  }

  // A static array literal needs no runtime guard; dynamic references do.
  const guardedSource = types.isArrayExpression(source)
    ? source
    : types.conditionalExpression(
        types.callExpression(
          types.memberExpression(types.identifier('Array'), types.identifier('isArray')),
          [source]
        ),
        types.cloneNode(source),
        types.arrayExpression([])
      )

  const reviveEvent = types.arrowFunctionExpression(
    [types.identifier('e')],
    types.objectExpression([
      types.spreadElement(types.identifier('e')),
      types.objectProperty(
        types.identifier('start'),
        types.newExpression(types.identifier('Date'), [
          types.memberExpression(types.identifier('e'), types.identifier('start')),
        ])
      ),
      types.objectProperty(
        types.identifier('end'),
        types.newExpression(types.identifier('Date'), [
          types.memberExpression(types.identifier('e'), types.identifier('end')),
        ])
      ),
    ])
  )

  attr.value = types.jsxExpressionContainer(
    types.callExpression(types.memberExpression(guardedSource, types.identifier('map')), [
      reviveEvent,
    ])
  )
}

const reorderChildrenForSearch = (children: UIDLNode[]): UIDLNode[] => {
  const searchNodes: UIDLNode[] = []
  const dataProviderNodes: UIDLNode[] = []
  const paginationNodes: UIDLNode[] = []
  const otherNodes: UIDLNode[] = []

  children.forEach((child) => {
    const elementType = getElementType(child)
    const nodeType = child.type
    const className = getClassName(child)

    // Check for search nodes - use className since elementType is replaced by semanticType
    if (
      className &&
      (className.includes('data-source-search') || className.includes('search-node'))
    ) {
      searchNodes.push(child)
    }
    // Check for DataProvider nodes - these should appear SECOND
    else if (
      nodeType === 'data-source-list' ||
      nodeType === 'data-source-item' ||
      elementType === 'DataProvider'
    ) {
      dataProviderNodes.push(child)
    }
    // Check for pagination nodes - use className since elementType is replaced by semanticType
    else if (
      (elementType &&
        (elementType.includes('pagination') || elementType.includes('cms-pagination'))) ||
      (className && (className.includes('pagination') || className.includes('cms-pagination')))
    ) {
      paginationNodes.push(child)
    }
    // Everything else goes in the middle
    else {
      otherNodes.push(child)
    }
  })

  // Only reorder if we have search or pagination nodes alongside a DataProvider
  // This ensures we only reorder when there's an actual pagination/search group
  // If there's no search/pagination, keep original order to preserve DataProvider positions
  const hasSearchOrPagination = searchNodes.length > 0 || paginationNodes.length > 0
  const hasDataProvider = dataProviderNodes.length > 0

  if (hasSearchOrPagination && hasDataProvider) {
    // Order: search nodes first, then data providers, then other nodes, then pagination last
    // This ensures: search input -> DataProvider -> content -> pagination buttons
    return [...searchNodes, ...dataProviderNodes, ...otherNodes, ...paginationNodes]
  } else {
    // No reordering needed - preserve original order
    return children
  }
}

/**
 * Extracts autocomplete context from a thq-autocomplete node's children.
 * Returns the input's field name and the dropdown's isOpen state name,
 * so child option/clear elements can wire up onClick handlers.
 */
const extractAutocompleteContext = (
  children: UIDLNode[],
  formStateName?: string
): JSXGenerationParams['autocompleteContext'] => {
  let fieldName: string | null = null
  let inputHtmlId: string | null = null
  let isOpenStateName: string | null = null

  for (const child of children) {
    if (child.type === 'element') {
      const content = child.content as UIDLElement
      // Check both original elementType and data-thq attr (elementType may have been resolved)
      const dataThq = content.attrs?.['data-thq']
      const thqValue = dataThq?.type === 'static' ? String(dataThq.content) : ''
      if (
        content.elementType === 'thq-autocomplete-input' ||
        thqValue === 'thq-autocomplete-input'
      ) {
        const nameAttr = content.attrs?.name
        if (nameAttr?.type === 'static' && typeof nameAttr.content === 'string') {
          fieldName = nameAttr.content
        }
        const idAttr = content.attrs?.id
        if (idAttr?.type === 'static' && typeof idAttr.content === 'string') {
          inputHtmlId = idAttr.content
        }
      }
    } else if (child.type === 'conditional') {
      const condContent = child.content as UIDLConditionalNode['content']
      const ref = (condContent as any).reference?.content
      if (ref?.referenceType === 'state' && typeof ref.id === 'string') {
        isOpenStateName = ref.id
      }
    }
  }

  if (fieldName && isOpenStateName) {
    return { fieldName, inputHtmlId: inputHtmlId || '', formStateName, isOpenStateName }
  }
  return undefined
}

const maybeAddFormStoreFieldBinding = (
  elementTag: types.JSXElement,
  elementName: string,
  attrs: UIDLElement['attrs'] | undefined,
  params: JSXGenerationParams,
  events?: UIDLElement['events']
) => {
  const stateKey = params.formStoreStateName
  if (!stateKey || !attrs) {
    return
  }

  const nameAttr = attrs.name
  if (!nameAttr || nameAttr.type !== 'static' || typeof nameAttr.content !== 'string') {
    return
  }

  const tag = elementName.toLowerCase()
  const isRichTextEditor = tag === 'richtexteditor'
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && !isRichTextEditor) {
    return
  }

  // Autocomplete inputs manage their own value through workflows and option onClick handlers.
  // Do NOT bind them to the form store — it causes infinite loops with state-change workflows.
  const dataThq = attrs['data-thq']
  if (dataThq?.type === 'static' && String(dataThq.content) === 'thq-autocomplete-input') {
    return
  }

  const fieldName = nameAttr.content
  const stateId = types.identifier(stateKey)
  const fieldAccess = types.memberExpression(stateId, types.stringLiteral(fieldName), true)

  const typeAttr = attrs.type
  const isCheckbox = typeAttr?.type === 'static' && String(typeAttr.content) === 'checkbox'

  const hasValueInAttrs = Object.prototype.hasOwnProperty.call(attrs, 'value')
  const hasCheckedInAttrs = Object.prototype.hasOwnProperty.call(attrs, 'checked')

  if (isRichTextEditor) {
    const valueForEditor = types.logicalExpression('||', fieldAccess, types.stringLiteral(''))
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(types.jsxIdentifier('value'), types.jsxExpressionContainer(valueForEditor))
    )
    const setterName = `set${stateKey.charAt(0).toUpperCase()}${stateKey.slice(1)}`
    const richHandler = parseJSExpressionAsAST(
      `(html) => { ${setterName}(prev => ({ ...prev, ['${fieldName}']: html })); }`
    )
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(types.jsxIdentifier('onChange'), types.jsxExpressionContainer(richHandler))
    )
    return
  }

  if (!hasValueInAttrs && !isCheckbox) {
    const valueExpr = types.logicalExpression('??', fieldAccess, types.stringLiteral(''))
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(types.jsxIdentifier('value'), types.jsxExpressionContainer(valueExpr))
    )
  } else if (isCheckbox && !hasCheckedInAttrs) {
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(types.jsxIdentifier('checked'), types.jsxExpressionContainer(fieldAccess))
    )
  }

  const hasUidlOnChange = events && Object.prototype.hasOwnProperty.call(events, 'onChange')
  if (!hasUidlOnChange) {
    const setterName = `set${stateKey.charAt(0).toUpperCase()}${stateKey.slice(1)}`
    const handler = parseJSExpressionAsAST(
      `(e) => { const t = e.target; if (t.name) { ${setterName}(prev => ({ ...prev, [t.name]: t.type === 'checkbox' ? t.checked : t.value })); } }`
    )
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(types.jsxIdentifier('onChange'), types.jsxExpressionContainer(handler))
    )
  }
}

// Style plugins (styled-jsx, css-modules, styled-components, react-jss, plugin-css)
// emit ONE flat, component-scope CSS block/class-map from `element.style`, so a
// dynamic style value only resolves correctly there when the identifier it needs
// is reachable from that top-level scope (e.g. `token`/`prop`). A `ctx` reference
// resolves to the render-prop identifier of the enclosing repeater/data-source —
// only in scope inside that repeater's own render callback — and other reference
// types (`state`, `local`, `global`, `globalState`, ...) are never routed through
// `element.style` by any known UIDL producer either. When one shows up anyway, the
// only place that still knows the correct enclosing scope is here, while building
// this exact JSX node, so resolve it into an inline `style` attribute (mirroring
// how `dynamicStyleBindings` already handles ctx/state-bound styles) and strip it
// out of `element.style` so no downstream style plugin re-processes — and chokes
// on — the same entry.
const resolveScopedDynamicStyleValues = (
  style: UIDLElement['style'],
  elementTag: types.JSXElement,
  params: JSXGenerationParams,
  options: JSXGenerationOptions
): void => {
  if (!style) {
    return
  }

  const inlineStyleOverrides: Record<string, ParsedASTNode> = {}
  for (const cssProperty of Object.keys(style)) {
    const styleValue = style[cssProperty]
    const camelCaseProperty = StringUtils.cssPropertyToInlineStyleKey(cssProperty)

    // A pre-resolved expression style value (e.g. a data-source-bound style whose
    // mapper already produced the full member-access expression). The UIDL style
    // type is narrowed to static|dynamic, so read the discriminator via a cast.
    // Inline the parsed expression and strip it so no CSS/styled-jsx plugin sees it.
    const rawStyleValue = styleValue as { type?: string; content?: unknown }
    if (rawStyleValue.type === 'expr') {
      const exprContent = rawStyleValue.content
      if (typeof exprContent === 'string' && exprContent.length > 0) {
        inlineStyleOverrides[camelCaseProperty] = new ParsedASTNode(
          parseJSExpressionAsAST(exprContent)
        )
        delete style[cssProperty]
      }
      continue
    }

    // Skip: `token` → CSS variable (handled by the style plugin); a SIMPLE `prop`
    // (no refPath) → the style plugin's `${props.x}` interpolation. A prop WITH a
    // refPath (an object prop's field, e.g. `product.color`) MUST be inlined here
    // instead — styled-jsx's prop case emits only `props.<id>` and would drop the
    // refPath, producing `props.product` instead of `props.product.color`.
    const isSimpleProp =
      styleValue.type === 'dynamic' &&
      styleValue.content.referenceType === 'prop' &&
      !(styleValue.content.refPath && styleValue.content.refPath.length > 0)
    if (
      styleValue.type !== 'dynamic' ||
      styleValue.content.referenceType === 'token' ||
      isSimpleProp
    ) {
      continue
    }

    const resolvedExpr = resolveDynamicReferenceExpression(styleValue, params, options)
    const fallback = (styleValue.content as { fallback?: string | number | boolean }).fallback
    const finalExpr =
      fallback !== undefined && fallback !== ''
        ? types.logicalExpression('||', resolvedExpr, convertValueToLiteral(fallback))
        : resolvedExpr
    inlineStyleOverrides[camelCaseProperty] = new ParsedASTNode(finalExpr)

    delete style[cssProperty]
  }

  if (Object.keys(inlineStyleOverrides).length > 0) {
    addAttributeToJSXTag(elementTag, 'style', inlineStyleOverrides)
  }
}

const generateElementNode: NodeToJSX<UIDLElementNode, types.JSXElement> = (
  node,
  params,
  jsxOptions
) => {
  const { dependencies, nodesLookup } = params
  const options = { ...DEFAULT_JSX_OPTIONS, ...jsxOptions }
  const { elementType, selfClosing, children, key, attrs, dependency, events, style } = node.content

  const originalElementName = elementType || 'component'
  let tagName = originalElementName

  // Check if this is a fragment element - normalize to Fragment before processing
  const isFragment = tagName.toLowerCase() === 'fragment'
  if (isFragment) {
    tagName = 'Fragment'
  }

  if (dependency) {
    if (
      options.dependencyHandling === 'import' ||
      (options.dependencyHandling === 'ignore' && dependency?.type === 'package')
    ) {
      const existingDependency = dependencies[tagName]
      if (existingDependency && existingDependency?.path !== dependency?.path) {
        tagName = `${StringUtils.dashCaseToUpperCamelCase(
          StringUtils.removeIllegalCharacters(dependency.path)
        )}${tagName}`
        dependencies[tagName] = {
          ...dependency,
          meta: {
            ...dependency.meta,
            originalName: originalElementName,
          },
        }
      } else {
        // Make a copy to avoid reference leaking
        dependencies[tagName] = { ...dependency }
      }
    }

    if (dependency?.meta && `needsWindowObject` in dependency.meta) {
      const dynamicWindowImport = generateDynamicWindowImport('useEffect', dependency.path)
      params.windowImports[dependency.path] = dynamicWindowImport
    }
  } else if (isFragment) {
    // If no dependency was provided but this is a fragment, add Fragment dependency
    if (options.dependencyHandling === 'import') {
      dependencies.Fragment = {
        type: 'library',
        path: 'react',
        version: '^17.0.2',
        meta: {
          namedImport: true,
        },
      }
    }
  }

  const elementName =
    dependency && dependency.type === 'local' && options.customElementTag
      ? options.customElementTag(tagName)
      : tagName

  const elementTag = selfClosing ? createSelfClosingJSXTag(elementName) : createJSXTag(elementName)

  if (attrs) {
    addAttributesToJSXTag(
      attrs,
      elementTag,
      options,
      params,
      node.content.semanticType || elementType
    )
  }

  resolveScopedDynamicStyleValues(style, elementTag, params, options)

  if (events) {
    Object.keys(events).forEach((eventKey) => {
      addEventHandlerToTag(elementTag, eventKey, events[eventKey], params, options)
    })
  }

  // Generate onChange handler for form elements with data-store-values-state
  let childParams = params
  if (attrs?.['data-store-values-state']) {
    const storeAttr = attrs['data-store-values-state']
    if (storeAttr.type === 'static' && typeof storeAttr.content === 'string') {
      const stateName = storeAttr.content
      childParams = { ...params, formStoreStateName: stateName }
      const setterName = `set${stateName.charAt(0).toUpperCase()}${stateName.slice(1)}`
      const handler = parseJSExpressionAsAST(
        `(e) => { const t = e.target; if (t.name && t.getAttribute('data-thq') !== 'thq-autocomplete-input') { ${setterName}(prev => ({ ...prev, [t.name]: t.type === 'checkbox' ? t.checked : t.value })); } }`
      )
      elementTag.openingElement.attributes.push(
        types.jsxAttribute(types.jsxIdentifier('onChange'), types.jsxExpressionContainer(handler))
      )
    }
  }

  maybeAddFormStoreFieldBinding(elementTag, elementName, attrs, childParams, events)

  // thq-autocomplete-input: make uncontrolled by converting `value` → `defaultValue`
  // A controlled autocomplete input triggers state-change workflows on every keystroke,
  // which normalizes the typed text and prevents free typing for search/filtering.
  const dataThqAttr = attrs?.['data-thq']
  const dataThqValue = dataThqAttr?.type === 'static' ? String(dataThqAttr.content) : ''

  if (dataThqValue === 'thq-autocomplete-input') {
    const jsxAttrs = elementTag.openingElement.attributes
    const valueIdx = jsxAttrs.findIndex(
      (a) => a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === 'value'
    )
    if (valueIdx !== -1) {
      // Convert value → defaultValue so the input is uncontrolled but has initial value
      const valueAttr = jsxAttrs[valueIdx] as types.JSXAttribute
      jsxAttrs.splice(
        valueIdx,
        1,
        types.jsxAttribute(types.jsxIdentifier('defaultValue'), valueAttr.value)
      )
    }
  }

  // A controlled form control (`<input>`/`<textarea>`/`<select>` with a `value`,
  // or a checkbox/radio with `checked`) that has NO change handler is FROZEN by
  // React — the user cannot type, and a console warning is emitted. This is the
  // edit-form failure mode: entity-bound fields rendered as
  // `value={props.item?.title}` with no state mirror (the worker deliberately
  // does NOT mirror entity columns into state — see crud-edit-form contract).
  // Render such controls UNCONTROLLED (`defaultValue`/`defaultChecked`) so they
  // are editable AND the DOM value reflects edits, which is exactly what
  // form-submit workflows read (`document.getElementById(id).value`). Controls
  // that ARE controlled (an onChange was attached above — via events, the
  // form-store binding, or a workflow trigger) keep `value`/`checked`, and
  // read-only/disabled display fields are left untouched.
  makeControlUncontrolledWhenNoChangeHandler(elementTag, elementName)

  if (dataThqValue === 'thq-autocomplete' && children) {
    const acCtx = extractAutocompleteContext(children, childParams.formStoreStateName)
    if (acCtx) {
      childParams = { ...childParams, autocompleteContext: acCtx }
    }
  }

  // thq-autocomplete-option: add onClick to select the option value
  if (dataThqValue === 'thq-autocomplete-option' && params.autocompleteContext) {
    const { fieldName, formStateName, isOpenStateName, inputHtmlId } = params.autocompleteContext
    const isOpenSetterName = `set${isOpenStateName.charAt(0).toUpperCase()}${isOpenStateName.slice(
      1
    )}`

    let handlerCode: string
    // The autocomplete input is uncontrolled, so always set the DOM value.
    // If form-store mode, also update the form state for form submission.
    const inputLookup = inputHtmlId
      ? `document.getElementById('${inputHtmlId}')`
      : `e.currentTarget.closest('[data-thq="thq-autocomplete"]').querySelector('[data-thq="thq-autocomplete-input"]')`
    const formStoreUpdate = formStateName
      ? `var setter = ${`set${formStateName.charAt(0).toUpperCase()}${formStateName.slice(
          1
        )}`}; setter(function(prev) { return Object.assign({}, prev, { ['${fieldName}']: text }); });`
      : ''
    handlerCode = `(e) => { var text = (e.currentTarget.textContent || '').trim(); var input = ${inputLookup}; if (input) { input.value = text; } ${formStoreUpdate} ${isOpenSetterName}(false); }`
    const handler = parseJSExpressionAsAST(handlerCode)
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(types.jsxIdentifier('onClick'), types.jsxExpressionContainer(handler))
    )
  }

  // thq-autocomplete-clear: add onClick to clear the input value and close dropdown
  if (dataThqValue === 'thq-autocomplete-clear' && params.autocompleteContext) {
    const { fieldName, formStateName, isOpenStateName, inputHtmlId } = params.autocompleteContext
    const isOpenSetterName = `set${isOpenStateName.charAt(0).toUpperCase()}${isOpenStateName.slice(
      1
    )}`

    let handlerCode: string
    const clearInputLookup = inputHtmlId
      ? `document.getElementById('${inputHtmlId}')`
      : `e.currentTarget.closest('[data-thq="thq-autocomplete"]').querySelector('[data-thq="thq-autocomplete-input"]')`
    const clearFormStoreUpdate = formStateName
      ? `var setter = ${`set${formStateName.charAt(0).toUpperCase()}${formStateName.slice(
          1
        )}`}; setter(function(prev) { return Object.assign({}, prev, { ['${fieldName}']: '' }); });`
      : ''
    handlerCode = `(e) => { var input = ${clearInputLookup}; if (input) { input.value = ''; } ${clearFormStoreUpdate} ${isOpenSetterName}(false); }`
    const handler = parseJSExpressionAsAST(handlerCode)
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(types.jsxIdentifier('onClick'), types.jsxExpressionContainer(handler))
    )
  }

  // A markdown-node can carry its rich-text content as a dynamic/expr child
  // (e.g. CMS-bound rich text) rather than as a `raw` attribute. The raw-attribute
  // path is handled in addAttributesToJSXTag; here we handle the children path so
  // the content is injected as HTML (dangerouslySetInnerHTML) instead of being
  // printed as an escaped raw value by the generic expression handler.
  const isMarkdownNode =
    node.content.semanticType === 'markdown-node' || originalElementName === 'markdown-node'
  const hasRawAttr = attrs
    ? Object.keys(attrs).some((attrKey) => attrs[attrKey]?.type === 'raw')
    : false

  let markdownChildrenHandled = false
  if (isMarkdownNode && !selfClosing && !hasRawAttr && children && children.length > 0) {
    const markdownChild = children.find(
      (child) => child.type === 'expr' || child.type === 'dynamic'
    )
    let markdownExpr: types.Expression | undefined
    if (markdownChild?.type === 'expr') {
      markdownExpr = ASTUtils.getExpressionFromUIDLExpressionNode(markdownChild)
    } else if (markdownChild?.type === 'dynamic') {
      markdownExpr = resolveDynamicReferenceExpression(markdownChild, childParams, options)
    }
    if (markdownExpr) {
      injectMarkdownExpression(
        elementTag,
        markdownExpr,
        '',
        childParams,
        markdownChild.type === 'expr' || needsSanitizer(markdownChild, options)
      )
      markdownChildrenHandled = true
    }
  }

  // A controlled <textarea> — one carrying a `value` (or `defaultValue`) prop —
  // must NOT also render children. React's server renderer throws
  // "If you supply `value` on a <textarea> you must not supply children.", which
  // aborts static export of the whole page. The details-page / entity binder can
  // leave the original text content in place when it adds a `value` binding to a
  // textarea (harmless for <input>, fatal for <textarea>). We still GENERATE the
  // children below so every UIDL node lands in `nodesLookup` (the styled-jsx pass
  // requires it), but we do not attach them to the textarea — the value prop is
  // the single source of truth.
  const isTextArea =
    originalElementName.toLowerCase() === 'textarea' || node.content.semanticType === 'textarea'
  // The check must run against the JSX opening element (not just UIDL attrs):
  // maybeAddFormStoreFieldBinding injects a `value` attr onto named textareas
  // inside a data-store-values-state form AFTER UIDL attrs are processed, and
  // that injected binding makes the textarea controlled all the same.
  const jsxTagHasControlledValue = elementTag.openingElement.attributes.some(
    (attr) =>
      attr.type === 'JSXAttribute' &&
      attr.name.type === 'JSXIdentifier' &&
      (attr.name.name === 'value' || attr.name.name === 'defaultValue')
  )
  const skipAttachingChildren =
    isTextArea &&
    (jsxTagHasControlledValue ||
      (!!attrs &&
        (Object.prototype.hasOwnProperty.call(attrs, 'value') ||
          Object.prototype.hasOwnProperty.call(attrs, 'defaultValue'))))

  if (!markdownChildrenHandled && !selfClosing && children) {
    // Reorder children to ensure search nodes appear before DataProvider nodes
    const reorderedChildren = reorderChildrenForSearch(children)

    reorderedChildren.forEach((child) => {
      const childTags = generateNode(child, childParams, options)
      if (skipAttachingChildren) {
        return
      }
      childTags.forEach((childTag) => {
        if (typeof childTag === 'string') {
          addChildJSXText(elementTag, childTag)
        } else if (childTag.type === 'JSXExpressionContainer' || childTag.type === 'JSXElement') {
          // Backstop for an UNCONTROLLED <textarea> whose value binding arrived
          // as a child (we only reach here when skipAttachingChildren is false —
          // the textarea has NO value/defaultValue attr). A <textarea> has no
          // value attribute in HTML, so React stringifies an element/expression
          // CHILD to the literal "[object Object]" inside the field (run 97ac2650
          // Add Note). The primary fix hoists the binding to a value= attribute at
          // import time (ai-state-binding-preprocessor.hoistTextareaChildBindingToValue);
          // this net drops any stray dynamic child so it can never render
          // "[object Object]". Static text children (the typeof-string branch
          // above) are untouched.
          if (isTextArea) {
            return
          }
          addChildJSXTag(elementTag, childTag)
        } else {
          addChildJSXTag(elementTag, types.jsxExpressionContainer(childTag))
        }
      })
    })
  }

  if (dependency && isReactChartjs2Chart(dependency, originalElementName)) {
    guardReactChartJs2DataAttr(elementTag, params.hoistedConstants)
    const wrapped = wrapReactChartJs2Element(elementTag, node)
    nodesLookup[key] = wrapped
    return wrapped
  }

  if (dependency && isCalendarKitScheduler(dependency, originalElementName)) {
    wrapCalendarKitEventsAttr(elementTag)
  }

  nodesLookup[key] = elementTag
  return elementTag
}

export default generateElementNode

const addAttributesToJSXTag = (
  attrs: UIDLElement['attrs'],
  elementTag: types.JSXElement,
  options: JSXGenerationOptions,
  params: JSXGenerationParams,
  elementName?: string
) => {
  Object.keys(attrs ?? {}).forEach((attrKey) => {
    const attributeValue = attrs[attrKey]

    if (!attributeValue.type) {
      return
    }

    // Skip code-gen directives - handled in generateElementNode
    if (attrKey === 'data-store-values-state') {
      return
    }

    // The editor's settings configure an editor; a rich text mapped to a plain
    // element (no editor in the target) has none, and React rejects them on a DOM tag.
    if (
      elementName === 'rich-text-editor-node' &&
      (attrKey === 'quillTheme' || attrKey === 'quillFormats') &&
      isIntrinsicJSXTag(elementTag)
    ) {
      return
    }

    // Plan v15 Layer 4 — codegen safety net.
    //
    // Drop attributes that look like AI fabrication artefacts even when the
    // upstream pipeline missed them. These never produce valid DOM/JSX:
    //   1. attr names that are pure JS literals (`true`, `false`, bare
    //      numbers, `null`, `undefined`) — e.g. the `true="true"` that
    //      shipped with the broken Navigation in the 2026-05-24 run.
    //   2. static string values that contain entity-escaped binding markers
    //      (`&#123;` / `&#125;`) — emitting them produces broken DOM text.
    //   3. static string values that contain an UNBALANCED `{{` (no
    //      matching `}}`) — always garbage, never valid.
    if (isJunkAttributeName(attrKey)) {
      // eslint-disable-next-line no-console
      console.warn(
        `[codegen safety net] dropping junk-name attribute "${attrKey}" on <${
          elementName ?? 'element'
        }>`
      )
      return
    }
    if (attributeValue.type === 'static') {
      const staticContent = (attributeValue as { content?: unknown }).content
      if (typeof staticContent === 'string' && hasCorruptBindingMarkers(staticContent)) {
        // eslint-disable-next-line no-console
        console.warn(
          `[codegen safety net] dropping attribute "${attrKey}" on <${
            elementName ?? 'element'
          }> — value has entity-escaped or truncated binding markers (${truncate(staticContent)})`
        )
        return
      }
    }

    // React takes `style` as an object, never as text: a `style="color: red"`
    // attribute (a custom attribute typed in the editor) throws React error #62
    // while the page prerenders and fails the whole build. The text becomes the
    // object it meant; a value that is not plain CSS text is dropped.
    if (attrKey === 'style') {
      const inlineStyle =
        attributeValue.type === 'static'
          ? parseInlineStyleText((attributeValue as { content?: unknown }).content)
          : undefined
      if (inlineStyle && Object.keys(inlineStyle).length > 0) {
        addAttributeToJSXTag(elementTag, 'style', inlineStyle)
      } else {
        // eslint-disable-next-line no-console
        console.warn(
          `[codegen safety net] dropping "style" attribute on <${
            elementName ?? 'element'
          }> — React takes style as an object, and this value is not CSS text`
        )
      }
      return
    }

    switch (attributeValue.type) {
      case 'dynamic':
        const dynamicRef = attributeValue as UIDLDynamicReference
        const {
          content: { referenceType },
        } = dynamicRef

        if (referenceType === 'global') {
          const normRef = normalizeGlobalRef(dynamicRef)
          params.globalReferences.push(
            normRef.content.id as Parameters<typeof params.globalReferences.push>[0]
          )
          // Use the normalized ref to generate the attribute expression
          const globalExpr = createDynamicValueExpression(normRef, options)
          elementTag.openingElement.attributes.push(
            types.jsxAttribute(
              types.jsxIdentifier(resolveAttributeNameForTag(elementTag, attrKey)),
              types.jsxExpressionContainer(globalExpr)
            )
          )
          break
        }

        if ((referenceType as string) === 'globalState') {
          const gsName = resolveGlobalStateName(
            dynamicRef.content.id,
            params.globalStateDefinitions
          )
          params.globalStateReferences.push({ id: dynamicRef.content.id, name: gsName })
          const expr = createGlobalStateExpression(dynamicRef as any, params.globalStateDefinitions)
          elementTag.openingElement.attributes.push(
            types.jsxAttribute(
              types.jsxIdentifier(resolveAttributeNameForTag(elementTag, attrKey)),
              types.jsxExpressionContainer(expr)
            )
          )
          break
        }

        // A translated attribute (`placeholder`, `alt`, `title`, `aria-label`, …).
        // It cannot be emitted the way a translated CHILD is — that path produces a
        // `<span>` the framework plugin fills through `dangerouslySetInnerHTML`, and
        // an attribute needs a plain string. So the attribute is written with the
        // main-language text (carried on the reference's `fallback`) and recorded on
        // `params.localeAttributeReferences`; the target framework's i18n plugin
        // rewrites the recorded attributes into its own translation lookup — see
        // `createNextInternationalizationPlugin`. A framework without such a plugin
        // keeps the main-language string, which is valid, readable markup.
        if (referenceType === 'locale') {
          const translationKey = dynamicRef.content.id
          if (!translationKey) {
            break
          }

          // `fallback` only exists on the plain reference member of the union, and
          // narrowing happened on the destructured `referenceType`, not on the ref.
          const { fallback } = dynamicRef.content as { fallback?: string | number | boolean }
          const attribute = types.jsxAttribute(
            types.jsxIdentifier(resolveAttributeNameForTag(elementTag, attrKey)),
            types.stringLiteral(StringUtils.encode(fallback === undefined ? '' : String(fallback)))
          )
          elementTag.openingElement.attributes.push(attribute)
          params.localeAttributeReferences.push({ attribute, key: translationKey })
          break
        }

        // A value read through a mapper (`aria-pressed` from a filter's state, a
        // formatted date) renders through it, as a text binding does. Emitted as
        // the bare reference, the attribute carried the raw value.
        if ((dynamicRef.content as { valueMapper?: string }).valueMapper?.trim()) {
          elementTag.openingElement.attributes.push(
            types.jsxAttribute(
              types.jsxIdentifier(resolveAttributeNameForTag(elementTag, attrKey)),
              types.jsxExpressionContainer(
                createDynamicValueExpression(dynamicRef, options) as types.Expression
              )
            )
          )
          break
        }

        switch (referenceType) {
          default:
            const prefix =
              options.dynamicReferencePrefixMap[referenceType as 'prop' | 'state' | 'local'] || ''
            const idWithRefPath = UIDLUtils.generateIdWithRefPath(
              dynamicRef.content.id,
              dynamicRef.content.refPath
            )
            addDynamicAttributeToJSXTag(elementTag, attrKey, idWithRefPath, prefix)

            break
        }
        break
      case 'import':
        addDynamicAttributeToJSXTag(elementTag, attrKey, attributeValue.content.id)
        break
      case 'raw': {
        const rawValue = attributeValue as UIDLRawValue
        if (elementName === 'markdown-node') {
          if (rawValue.dynamic) {
            applyDynamicMarkdownInjection(elementTag, rawValue, params, options)
          } else {
            applyStaticMarkdownInjection(elementTag, rawValue, params)
          }
          break
        }
        if (elementName === 'rich-text-editor-node') {
          applyRichTextEditorRawAttribute(elementTag, attrKey, rawValue, params, options)
          break
        }
        if (rawValue.dynamic) {
          applyDynamicHtmlInjection(elementTag, rawValue, params, options)
          break
        }
        addRawAttributeToJSXTag(elementTag, attrKey, attributeValue)
        break
      }
      case 'comp-style':
        addAttributeToJSXTag(elementTag, attrKey, attributeValue.content)
        break
      case 'static':
        if (
          typeof attributeValue.content === 'object' &&
          attributeValue.content !== null &&
          !Array.isArray(attributeValue.content)
        ) {
          const constName = `__staticProp${params.hoistedConstants.length}`
          const expression = objectToObjectExpression(
            attributeValue.content as Record<string, unknown>
          )
          params.hoistedConstants.push({ name: constName, expression })
          elementTag.openingElement.attributes.push(
            types.jsxAttribute(
              types.jsxIdentifier(resolveAttributeNameForTag(elementTag, attrKey)),
              types.jsxExpressionContainer(types.identifier(constName))
            )
          )
        } else {
          addAttributeToJSXTag(elementTag, attrKey, attributeValue.content)
        }
        break
      case 'expr':
        addDynamicExpressionAttributeToJSXTag(elementTag, attributeValue, attrKey)
        // Scan the *sanitized* content so any globals introduced by the
        // repair (e.g. `/profile/${}` → `/profile/${currentUser?.id}`) still
        // trigger the downstream useGlobalContext() wiring.
        trackGlobalRefsInExpression(
          sanitizeExprContent(String(attributeValue.content), attrKey),
          params
        )
        break

      case 'element':
        addAttributeToJSXTag(
          elementTag,
          attrKey,
          generateElementNode(attributeValue, params, options)
        )

        break

      case 'object': {
        const content = attributeValue.content
        if (typeof content !== 'object') {
          return
        }
        const expression = objectToObjectExpression(content as Record<string, unknown>)
        elementTag.openingElement.attributes.push(
          types.jsxAttribute(types.jsxIdentifier(attrKey), types.jsxExpressionContainer(expression))
        )
        break
      }

      default:
        throw new Error(
          `generateElementNode could not generate code for attribute of type ${JSON.stringify(
            attributeValue
          )}`
        )
    }
  })
}

/**
 * Converts text containing {{ expr }} templates into a mix of JSX text and expression containers.
 * e.g. "x{{ (state.score / 10) || '0' }}" → ["x", JSXExpressionContainer((score / 10) || '0')]
 *
 * Uses parseStringWithTemplateExpressions to parse the template into a TemplateLiteral AST,
 * then converts its quasis (text parts) and expressions into JSX children.
 */
const convertTextTemplateToJSX = (text: string): JSXASTReturnType[] => {
  try {
    const templateLiteral = parseStringWithTemplateExpressions(text)
    const result: JSXASTReturnType[] = []

    for (let i = 0; i < templateLiteral.quasis.length; i++) {
      const quasi = templateLiteral.quasis[i]
      const textPart = quasi.value.cooked || quasi.value.raw
      if (textPart) {
        result.push(StringUtils.encode(textPart))
      }
      if (i < templateLiteral.expressions.length) {
        result.push(
          types.jsxExpressionContainer(templateLiteral.expressions[i] as types.Expression)
        )
      }
    }

    return result.length > 0 ? result : [StringUtils.encode(text)]
  } catch {
    // If parsing fails, fall back to encoded text
    return [StringUtils.encode(text)]
  }
}

const generateNode: NodeToJSX<UIDLNode, JSXASTReturnType[]> = (node, params, options) => {
  switch (node.type) {
    case 'expr':
      return [generateExpressionNode(node, params, options)]

    case 'raw': {
      const rawNode = node as UIDLRawValue
      if (rawNode.dynamic) {
        const dynamicExpr = resolveDynamicReferenceExpression(rawNode.dynamic, params, options)
        const fallback = rawNode.fallback || rawNode.content
        return [ASTBuilders.createDynamicDOMInjectionNode(dynamicExpr, fallback)]
      }
      return [
        options.domHTMLInjection
          ? options.domHTMLInjection(node.content.toString())
          : node.content.toString(),
      ]
    }

    case 'inject':
      if (node?.dependency) {
        params.dependencies.Script = node.dependency
      }
      return [node.content.toString()]

    case 'static': {
      const textContent = node.content.toString()
      // Check if the text contains {{ }} template expressions
      if (/\{\{/.test(textContent)) {
        return convertTextTemplateToJSX(textContent)
      }
      return [StringUtils.encode(textContent)]
    }

    case 'dynamic':
      switch (node.content.referenceType) {
        case 'prop': {
          // If the dynamic node is a prop and has a default value of type UIDLElementNode,
          // we should use it with a logical expression.
          const prop = params.propDefinitions[node.content.id]
          if (prop?.type === 'element' && prop.defaultValue) {
            const prefix = options.dynamicReferencePrefixMap[node.content.referenceType] || ''

            const propDefault = prop.defaultValue as UIDLElementNode
            const jsxNode = params.nodesLookup[propDefault.content.key]

            if (jsxNode === undefined) {
              throw Error(`Prop ${node.content.id} is of type element \n
              The JSXNode of the prop-${node.content.id} is missing from the nodesLookup`)
            }

            return [
              types.logicalExpression(
                '??',
                prefix === ''
                  ? types.identifier(node.content.id)
                  : types.memberExpression(
                      types.identifier(prefix),
                      types.identifier(node.content.id)
                    ),
                jsxNode as types.JSXElement
              ),
            ]
          }

          return [createDynamicValueExpression(node, options)]
        }

        case 'locale': {
          // Locale is not handled the same in all frameworks.
          // So, we need to handle it differently using individual plugins for each framework.
          const emptyExpression = types.jsxEmptyExpression()
          emptyExpression.innerComments = [
            {
              type: 'CommentBlock',
              value: `locale-${node.content.id}`,
            },
          ]
          const expression = types.jsxExpressionContainer(emptyExpression)
          const jsxTag = createJSXTag('span')
          addChildJSXTag(jsxTag, expression)

          params.localeReferences.push(jsxTag)
          return [jsxTag]
        }

        case 'global': {
          const globalNode = normalizeGlobalRef(node)
          params.globalReferences.push(
            globalNode.content.id as Parameters<typeof params.globalReferences.push>[0]
          )
          return [createDynamicValueExpression(globalNode, options)]
        }

        default:
          if ((node.content.referenceType as string) === 'globalState') {
            const gsName = resolveGlobalStateName(node.content.id, params.globalStateDefinitions)
            params.globalStateReferences.push({ id: node.content.id, name: gsName })
            return [
              createGlobalStateExpression(
                node as any,
                params.globalStateDefinitions
              ) as JSXASTReturnType,
            ]
          }
          return [createDynamicValueExpression(node, options)]
      }

    case 'cms-item':
    case 'cms-list':
      return generateCMSNode(node, params, options)

    case 'cms-list-repeater':
      return generateCMSListRepeaterNode(node, params, options)

    case 'cms-mixed-type':
      return generateCMSMixedTypeNode(node, params, options)

    case 'data-source-item':
    case 'data-source-list':
      return generateDataSourceNode(node, params, options)

    case 'element': {
      // Check if this element node is wrapping a data-source node
      if (
        node.content &&
        typeof node.content === 'object' &&
        'type' in node.content &&
        (node.content.type === 'data-source-item' || node.content.type === 'data-source-list')
      ) {
        // Treat it as a data-source node
        // tslint:disable-next-line:no-any
        return generateDataSourceNode(node.content as any, params, options)
      }
      const elementTag = generateElementNode(node, params, options)
      const renderingConditions = (node.content as UIDLElement | undefined)?.renderingConditions
      if (renderingConditions) {
        return [
          wrapWithConditional(
            elementTag,
            renderingConditions.reference,
            renderingConditions.condition,
            params,
            options
          ),
        ]
      }
      return [elementTag]
    }

    case 'repeat':
      return generateRepeatNode(node, params, options)

    case 'conditional':
      return generateConditionalNode(node, params, options)

    case 'slot':
      if (options.slotHandling === 'native') {
        return [generateNativeSlotNode(node, params, options)]
      } else {
        return generatePropsSlotNode(node, params, options)
      }

    default:
      throw new Error(
        `generateNodeSyntax encountered a node of unsupported type: ${JSON.stringify(
          node,
          null,
          2
        )}`
      )
  }
}

const generateExpressionNode: NodeToJSX<UIDLExpressionValue, types.JSXExpressionContainer> = (
  node
) => {
  const expression = ASTUtils.getExpressionFromUIDLExpressionNode(node)

  // Wrap expression to safely handle objects/arrays: (typeof val === 'object' && val !== null) ? JSON.stringify(val) : val
  const safeExpression = types.conditionalExpression(
    types.logicalExpression(
      '&&',
      types.binaryExpression(
        '===',
        types.unaryExpression('typeof', expression, true),
        types.stringLiteral('object')
      ),
      types.binaryExpression('!==', expression, types.nullLiteral())
    ),
    types.callExpression(
      types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
      [expression]
    ),
    expression
  )

  return types.jsxExpressionContainer(safeExpression)
}

const generateCMSMixedTypeNode: NodeToJSX<UIDLCMSMixedTypeNode, types.JSXElement[]> = (
  node,
  params,
  options
) => {
  const {
    nodes: { error, fallback },
    elementType,
    renderPropIdentifier,
    mappings = {},
    attrs,
    dependency,
  } = node.content
  const jsxTag = StringUtils.dashCaseToUpperCamelCase(elementType)
  const cmsMixedNode = ASTBuilders.createJSXTag(jsxTag, [], true)
  const mappingsObject: types.ObjectProperty[] = []

  if (attrs) {
    addAttributesToJSXTag(attrs, cmsMixedNode, options, params)
  }

  if (dependency) {
    params.dependencies[elementType] = dependency
  }

  Object.keys(mappings).forEach((key) => {
    const element = generateElementNode(mappings[key], params, options)
    mappingsObject.push(
      types.objectProperty(
        types.identifier(`"${key}"`),
        types.arrowFunctionExpression([types.identifier(renderPropIdentifier)], element)
      )
    )
  })

  cmsMixedNode.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('mappingConfiguration'),
      types.jsxExpressionContainer(types.objectExpression(mappingsObject))
    )
  )

  if (fallback) {
    cmsMixedNode.openingElement.attributes.push(
      types.jSXAttribute(
        types.jsxIdentifier('renderDefault'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression(
            [types.identifier(renderPropIdentifier)],
            generateElementNode(fallback, params, options)
          )
        )
      )
    )
  }

  if (error) {
    cmsMixedNode.openingElement.attributes.push(
      types.jSXAttribute(
        types.jsxIdentifier('renderError'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression(
            [types.identifier(renderPropIdentifier)],
            generateElementNode(error, params, options)
          )
        )
      )
    )
  }

  return [cmsMixedNode]
}

const generateCMSNode: NodeToJSX<UIDLCMSListNode | UIDLCMSItemNode, types.JSXElement[]> = (
  node,
  params,
  options
) => {
  const {
    initialData,
    key,
    renderPropIdentifier,
    resource: { params: resourceParams } = {},
    router,
    elementType,
    dependency,
  } = node.content
  const { loading, error, success } = node.content.nodes
  const jsxTag = StringUtils.dashCaseToUpperCamelCase(elementType)

  if (router && options?.dependencyHandling === 'import') {
    params.dependencies.useRouter = router
  }

  if (!success) {
    return []
  }

  if (dependency && options.dependencyHandling === 'import') {
    params.dependencies[elementType] = dependency
  }

  const cmsNode = ASTBuilders.createJSXTag(jsxTag, [], true)

  const cmsDataNodeIdAttr = (node.content as { attrs?: { dataNodeId?: { content?: string } } })
    .attrs?.dataNodeId
  if (cmsDataNodeIdAttr?.content) {
    addAttributeToJSXTag(cmsNode, 'dataNodeId', cmsDataNodeIdAttr.content)
  }

  if (node.type === 'cms-item') {
    cmsNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderSuccess'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression(
            [types.identifier(renderPropIdentifier)],
            generateNode(success, params, {
              ...options,
              localIdentifier: renderPropIdentifier,
              boundHtml: boundHtmlScopeInside(node.type, node.content, options),
            })[0] as types.JSXElement
          )
        )
      )
    )
  }

  if (node.type === 'cms-list') {
    cmsNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderSuccess'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression(
            [types.identifier('params')],
            generateNode(success, params, {
              ...options,
              boundHtml: boundHtmlScopeInside(node.type, node.content, options),
            })[0] as types.JSXElement
          )
        )
      )
    )
  }
  if (dependency && options.dependencyHandling === 'import') {
    params.dependencies.Repeater = dependency
  }
  if (loading) {
    cmsNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderLoading'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression(
            [],
            generateNode(loading, params, options)[0] as types.JSXElement
          )
        )
      )
    )
  }

  if (error) {
    cmsNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderError'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression(
            [],
            generateNode(error, params, options)[0] as types.JSXElement
          )
        )
      )
    )
  }

  if (initialData && initialData.content.referenceType) {
    const refType = initialData.content.referenceType as 'prop' | 'state' | 'local'
    const initialDataExpr =
      refType === 'prop'
        ? types.memberExpression(
            types.identifier(options.dynamicReferencePrefixMap[refType]),
            types.identifier(initialData.content.id)
          )
        : types.identifier(initialData.content.id)

    cmsNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('initialData'),
        types.jsxExpressionContainer(initialDataExpr)
      )
    )

    cmsNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('persistDataDuringLoading'),
        types.jsxExpressionContainer(types.booleanLiteral(true))
      )
    )

    if (refType === 'prop') {
      let keyValue = 'props?.pagination?.page'

      if (node.type === 'cms-item') {
        const { entityKeyProperty } = node.content
        const entityName = initialData.content.id
        keyValue = entityKeyProperty
          ? `props?.${entityName}?.${entityKeyProperty}`
          : `props?.${entityName}?.id`
      }

      cmsNode.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('key'),
          types.jsxExpressionContainer(types.identifier(keyValue))
        )
      )
    }
  }

  if (Object.keys(resourceParams || {}).length > 0) {
    const nodeParams: types.ObjectProperty[] = Object.keys(resourceParams).reduce(
      (acc: types.ObjectProperty[], attrKey) => {
        const property = resourceParams[attrKey]

        if (property.type === 'static') {
          acc.push(types.objectProperty(types.stringLiteral(attrKey), resolveObjectValue(property)))
        }

        if (property.type === 'expr') {
          const expression = ASTUtils.getExpressionFromUIDLExpressionNode(property)
          acc.push(types.objectProperty(types.stringLiteral(attrKey), expression))
        }

        if (property.type === 'dynamic') {
          acc.push(
            types.objectProperty(
              types.stringLiteral(attrKey),
              property.content.referenceType === 'prop'
                ? types.memberExpression(
                    types.identifier(
                      options.dynamicReferencePrefixMap[property.content.referenceType]
                    ),
                    types.identifier(property.content.id)
                  )
                : types.identifier(property.content.id)
            )
          )
        }

        return acc
      },
      []
    )
    cmsNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('params'),
        types.jsxExpressionContainer(types.objectExpression(nodeParams))
      )
    )
  }

  params.nodesLookup[key] = cmsNode
  return [cmsNode]
}

const generateDataSourceNode: NodeToJSX<
  UIDLDataSourceItemNode | UIDLDataSourceListNode,
  types.JSXElement[]
> = (node, params, options) => {
  const { renderPropIdentifier, elementType, dependency, resourceDefinition } = node.content

  const key = node.content.key || `ds-${resourceDefinition.dataSourceId}-${Date.now()}`
  const name = node.content.name || renderPropIdentifier

  // tslint:disable-next-line:no-any
  const children =
    node.content.children && node.content.children.length > 0
      ? node.content.children
      : (node.content as any).nodes?.success
      ? [(node.content as any).nodes.success]
      : []

  const jsxTag = StringUtils.dashCaseToUpperCamelCase(elementType)

  if (dependency && options.dependencyHandling === 'import') {
    params.dependencies[elementType] = dependency
  }

  const dataSourceNode = ASTBuilders.createJSXTag(jsxTag, [], true)

  const dataSourceDataNodeIdAttr = (
    node.content as { attrs?: { dataNodeId?: { content?: string } } }
  ).attrs?.dataNodeId
  if (dataSourceDataNodeIdAttr?.content) {
    addAttributeToJSXTag(dataSourceNode, 'dataNodeId', dataSourceDataNodeIdAttr.content)
  }

  dataSourceNode.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('resourceDefinition'),
      types.jsxExpressionContainer(
        types.objectExpression([
          types.objectProperty(
            types.stringLiteral('type'),
            types.stringLiteral('external-data-source')
          ),
          types.objectProperty(
            types.stringLiteral('dataSourceId'),
            types.stringLiteral(resourceDefinition.dataSourceId)
          ),
          types.objectProperty(
            types.stringLiteral('tableName'),
            types.stringLiteral(resourceDefinition.tableName)
          ),
          types.objectProperty(
            types.stringLiteral('dataSourceType'),
            types.stringLiteral(resourceDefinition.dataSourceType)
          ),
        ])
      )
    )
  )

  dataSourceNode.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('name'),
      types.jsxExpressionContainer(types.stringLiteral(name))
    )
  )

  if (children && children.length > 0) {
    // Pass the render prop identifier as the 'ctx' prefix for data source context references
    // and as the localIdentifier so conditional nodes resolve local refs correctly
    const childOptions = {
      ...options,
      localIdentifier: renderPropIdentifier,
      dynamicReferencePrefixMap: {
        ...options.dynamicReferencePrefixMap,
        ctx: renderPropIdentifier,
      },
      boundHtml: boundHtmlScopeInside(node.type, node.content, options),
    }
    const childrenNodes = children.flatMap((child) => generateNode(child, params, childOptions))
    const renderFunction = types.arrowFunctionExpression(
      [types.identifier(renderPropIdentifier)],
      types.jsxFragment(
        types.jsxOpeningFragment(),
        types.jsxClosingFragment(),
        childrenNodes as types.JSXElement[]
      )
    )
    dataSourceNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderSuccess'),
        types.jsxExpressionContainer(renderFunction)
      )
    )
  }

  // tslint:disable-next-line:no-any
  if ((node.content as any).nodes?.loading) {
    // tslint:disable-next-line:no-any
    const loadingNode = generateNode((node.content as any).nodes.loading, params, options)[0]
    dataSourceNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderLoading'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression([], loadingNode as types.JSXElement)
        )
      )
    )
  }

  // tslint:disable-next-line:no-any
  if ((node.content as any).nodes?.error) {
    // tslint:disable-next-line:no-any
    const errorNode = generateNode((node.content as any).nodes.error, params, options)[0]
    dataSourceNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderError'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression([], errorNode as types.JSXElement)
        )
      )
    )
  }

  // Add resource params if they exist
  // tslint:disable-next-line:no-any
  const resourceParams = (node.content as any).resource?.params
  if (resourceParams && Object.keys(resourceParams).length > 0) {
    const nodeParams: types.ObjectProperty[] = Object.keys(resourceParams).reduce(
      (acc: types.ObjectProperty[], attrKey) => {
        const property = resourceParams[attrKey]

        if (property.type === 'static') {
          // Special handling for filters array - convert dynamic destinations
          if (attrKey === 'filters' && Array.isArray(property.content)) {
            const filterEntries = property.content.map((filter: never) =>
              buildFilterNodeExpression(filter, options.dynamicReferencePrefixMap)
            )
            // Drop conditions whose destination resolves to an empty value at
            // runtime (empty string / null / undefined, or an empty
            // array-overlap set) so a "show all" reset means no filter rather
            // than a query that matches zero rows. Mirrors the Next.js pages
            // path's `buildNonEmptyDestinationPredicate` (kept inline here
            // because teleport-plugin-common must not depend on the
            // next-data-source plugin).
            // JSON.stringify because these params are handed to
            // `new URLSearchParams(params)`, which would otherwise stringify the
            // array to '[object Object]' and lose every filter in transit.
            acc.push(
              types.objectProperty(
                types.stringLiteral(attrKey),
                types.callExpression(
                  types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
                  [
                    types.callExpression(
                      types.memberExpression(
                        types.arrayExpression(filterEntries),
                        types.identifier('filter')
                      ),
                      [buildSurvivingFilterNodePredicate()]
                    ),
                  ]
                )
              )
            )
          } else {
            acc.push(
              types.objectProperty(types.stringLiteral(attrKey), resolveObjectValue(property))
            )
          }
        }

        if (property.type === 'expr') {
          const expression = ASTUtils.getExpressionFromUIDLExpressionNode(property)
          acc.push(types.objectProperty(types.stringLiteral(attrKey), expression))
        }

        if (property.type === 'dynamic') {
          const refType = property.content.referenceType as 'prop' | 'state' | 'local'
          acc.push(
            types.objectProperty(
              types.stringLiteral(attrKey),
              property.content.referenceType === 'prop'
                ? types.memberExpression(
                    types.identifier(options.dynamicReferencePrefixMap[refType]),
                    types.identifier(property.content.id)
                  )
                : types.identifier(property.content.id)
            )
          )
        }

        return acc
      },
      []
    )
    dataSourceNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('params'),
        types.jsxExpressionContainer(types.objectExpression(nodeParams))
      )
    )
  }

  // Add initialData if the UIDL node has it (similar to CMS nodes)
  // tslint:disable-next-line:no-any
  const nodeInitialData = (node.content as any).initialData
  if (nodeInitialData && nodeInitialData.content?.referenceType) {
    const refType = nodeInitialData.content.referenceType as 'prop' | 'state' | 'local'
    const initialDataExpr =
      refType === 'prop'
        ? types.memberExpression(
            types.identifier(options.dynamicReferencePrefixMap[refType]),
            types.identifier(nodeInitialData.content.id)
          )
        : types.identifier(nodeInitialData.content.id)

    dataSourceNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('initialData'),
        types.jsxExpressionContainer(initialDataExpr)
      )
    )

    dataSourceNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('persistDataDuringLoading'),
        types.jsxExpressionContainer(types.booleanLiteral(true))
      )
    )
  }

  params.nodesLookup[key] = dataSourceNode
  return [dataSourceNode]
}

const generateRepeatNode: NodeToJSX<UIDLRepeatNode, types.JSXExpressionContainer[]> = (
  node,
  params,
  options
) => {
  const { node: repeatContent, dataSource, meta } = node.content
  const { iteratorName, iteratorKey } = UIDLUtils.getRepeatIteratorNameAndKey(meta)
  const contentASTs = generateNode(repeatContent, params, {
    ...options,
    localIdentifier: iteratorName,
    boundHtml: boundHtmlScopeInside(node.type, node.content, options),
  }) as types.JSXElement[]

  const localIteratorPrefix = options.dynamicReferencePrefixMap.local
  contentASTs.forEach((contentAST) => {
    addDynamicAttributeToJSXTag(contentAST, 'key', iteratorKey, localIteratorPrefix)
  })

  const source = getRepeatSourceIdentifier(dataSource, options)

  const arrowFunctionArguments = [types.identifier(iteratorName)]
  if (meta.useIndex) {
    arrowFunctionArguments.push(types.identifier('index'))
  }

  return contentASTs.map((contentAST) =>
    types.jsxExpressionContainer(
      types.callExpression(types.memberExpression(source, types.identifier('map')), [
        types.arrowFunctionExpression(arrowFunctionArguments, contentAST),
      ])
    )
  )
}

// Tracks a condition reference's global / globalState usage on params and
// resolves it to a ConditionalIdentifier. Shared by the top-level reference
// and the optional per-entry references of a conditional expression.
const trackAndResolveConditionIdentifier = (
  reference: UIDLConditionalNode['content']['reference'],
  params: JSXGenerationParams,
  options: JSXGenerationOptions
): ConditionalIdentifier => {
  if (isGlobalStateReference(reference)) {
    registerGlobalStateReference(reference, params)
  }

  const effectiveRef = isGlobalReference(reference)
    ? (registerGlobalReference(reference, params) as typeof reference)
    : reference
  return createConditionIdentifier(effectiveRef, params, options)
}

// Shared between UIDLConditionalNode (wraps a child subtree) and the inline
// `renderingConditions` property on UIDLElement content. Tracks global and
// globalState references on params, resolves the condition identifier — plus
// one identifier per entry that carries its own `reference` — and builds the
// `condition && <content/>` logical expression.
const wrapWithConditional = (
  subTree: JSXASTReturnType,
  reference: UIDLConditionalNode['content']['reference'],
  condition: UIDLConditionalExpression,
  params: JSXGenerationParams,
  options: JSXGenerationOptions
): types.LogicalExpression => {
  const conditionIdentifier = trackAndResolveConditionIdentifier(reference, params, options)
  return createConditionalJSXExpression(subTree, condition, conditionIdentifier, {
    localIdentifier: options.localIdentifier,
    detailsPageExposeAsName: options.detailsPageExposeAsName || params.detailsPageExposeAsName,
    // Leaf entries (any nesting depth) with their own left side resolve —
    // and globals-track — through the same path as the top-level reference.
    resolveEntryIdentifier: (conditionEntry) =>
      conditionEntry.reference
        ? trackAndResolveConditionIdentifier(conditionEntry.reference, params, options)
        : undefined,
    resolveOperandReference: createConditionOperandResolver(params),
  })
}

const generateConditionalNode: NodeToJSX<UIDLConditionalNode, types.LogicalExpression[]> = (
  node,
  params,
  options
) => {
  const { reference, value } = node.content
  const subTrees = generateNode(node.content.node, params, options)

  const condition: UIDLConditionalExpression =
    value !== undefined && value !== null
      ? { conditions: [{ operand: value, operation: '===' }] }
      : node.content.condition

  return subTrees.map((subTree) =>
    wrapWithConditional(subTree, reference, condition, params, options)
  )
}

// The repeater renders its `loading` branch INSTEAD of itself when the node
// carries an `isLoading` signal. Hence `JSXASTReturnType[]` rather than
// `types.JSXElement[]`: that form is a conditional EXPRESSION, which the parent
// element loop wraps in a `{ … }` container the same way it already does for a
// conditional node's logical expression.
const generateCMSListRepeaterNode: NodeToJSX<UIDLCMSListRepeaterNode, JSXASTReturnType[]> = (
  node,
  params,
  options
) => {
  const jsxTag = StringUtils.dashCaseToUpperCamelCase(node.content.elementType)
  const repeaterNode = ASTBuilders.createJSXTag(jsxTag, [], true)

  const dataNodeIdAttr = (node.content as { attrs?: { dataNodeId?: { content?: string } } }).attrs
    ?.dataNodeId
  if (dataNodeIdAttr?.content) {
    addAttributeToJSXTag(repeaterNode, 'dataNodeId', dataNodeIdAttr.content)
  }

  // When the repeater source is a global context like "ecommerce", resolve to
  // the appropriate array from the ecommerce context based on what the repeater
  // iterates over (determined by renderPropIdentifier). The editor's mapper
  // keeps only the global's id, not the array's path, so the identifier is the
  // whole contract: every e-commerce list the editor builds names its context
  // after one of these keys.
  let repeaterItemsExpr: types.Expression
  const source = node.content.source ?? 'params'
  if (source === 'ecommerce') {
    const rpId = node.content.renderPropIdentifier || ''
    // Map renderPropIdentifier to the correct ecommerce context path
    const ecommercePathMap: Record<string, string[]> = {
      paymentProvider: ['paymentProviders'],
      // The providers a cart holding a subscription is offered — the checkout's
      // second method list. Same fallthrough hazard as `shippingMethod`.
      subscriptionPaymentProvider: ['subscriptionPaymentProviders'],
      storeLocation: ['storeLocations'],
      // The checkout's shipping-method list (`Cart.shippingOptions`). Without
      // this entry it fell to the cart items below and offered the buyer their
      // own products as shipping methods.
      shippingMethod: ['Cart', 'shippingOptions'],
      // The checkout's "Choose your discount" list, in each fulfilment shape.
      discountOption: ['Cart', 'discountOptions'],
      discountOptionPickup: ['Cart', 'discountOptionsPickup'],
    }
    // Default: cart items for orderItem, cartItem, or any unrecognized identifier
    const path = ecommercePathMap[rpId] || ['Cart', 'items']

    let expr: types.Expression = types.identifier('ecommerce')
    for (const seg of path) {
      expr = types.optionalMemberExpression(expr, types.identifier(seg), false, true)
    }
    repeaterItemsExpr = types.logicalExpression('||', expr, types.arrayExpression([]))
    params.globalReferences.push('ecommerce' as Parameters<typeof params.globalReferences.push>[0])
  } else if (source === 'ecommerceCategories') {
    // The `E-Commerce Categories` global (the nested category tree) is baked
    // onto the ecommerce context as `ecommerce.ecommerceCategories`. Fixed
    // one-segment path (independent of the item name) → `ecommerce?.ecommerceCategories || []`.
    const expr = types.optionalMemberExpression(
      types.identifier('ecommerce'),
      types.identifier('ecommerceCategories'),
      false,
      true
    )
    repeaterItemsExpr = types.logicalExpression('||', expr, types.arrayExpression([]))
    params.globalReferences.push('ecommerce' as Parameters<typeof params.globalReferences.push>[0])
  } else if (source === 'blogCategories') {
    // The `Blog Categories` global. Unlike the store's taxonomy this one is NOT
    // on a provider context — the generated `@/blog-context` module exposes it
    // through a memoized `useBlogCategories()` hook, which the component plugin
    // destructures into a plain `blogCategories` identifier when it sees this
    // reference. → `blogCategories || []`.
    repeaterItemsExpr = types.logicalExpression(
      '||',
      types.identifier('blogCategories'),
      types.arrayExpression([])
    )
    params.globalReferences.push(
      'blogCategories' as Parameters<typeof params.globalReferences.push>[0]
    )
  } else if (source === 'helpCategories') {
    // The Help Center's taxonomy, exposed by the same module as `useHelpCategories()`.
    repeaterItemsExpr = types.logicalExpression(
      '||',
      types.identifier('helpCategories'),
      types.arrayExpression([])
    )
    params.globalReferences.push(
      'helpCategories' as Parameters<typeof params.globalReferences.push>[0]
    )
  } else if (source === 'bookingCategories') {
    // The `Booking Categories` global, like the blog's: the generated
    // `@/booking-context` module's `useBookingCategories()` hook, destructured
    // into a plain `bookingCategories` identifier. → `bookingCategories || []`.
    repeaterItemsExpr = types.logicalExpression(
      '||',
      types.identifier('bookingCategories'),
      types.arrayExpression([])
    )
    params.globalReferences.push(
      'bookingCategories' as Parameters<typeof params.globalReferences.push>[0]
    )
  } else {
    // Resolve any global-state reference encoded in `source` and register it
    // so the `next-global-state` component plugin destructures the matching
    // identifier from `useGlobalState()`. Without this, sources emitted as
    // either `<globalStateName> || []` (modern) or `globalState_<defId>`
    // (legacy) compile to a `ReferenceError` at render time because the
    // identifier never enters scope.
    const resolvedSource = resolveAndRegisterGlobalStateSource(source, params)
    repeaterItemsExpr = types.identifier(resolvedSource)
  }

  repeaterNode.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('items'),
      types.jsxExpressionContainer(repeaterItemsExpr)
    )
  )

  const listElement = generateNode(node.content.nodes.list, params, {
    ...options,
    localIdentifier: node.content.renderPropIdentifier,
    dynamicReferencePrefixMap: {
      ...options.dynamicReferencePrefixMap,
      ctx: node.content.renderPropIdentifier,
    },
    boundHtml: boundHtmlScopeInside(node.type, node.content, options),
  })[0] as types.JSXElement

  // Create key as template literal: `${item?.id}${index}`
  const keyAttribute = types.jsxAttribute(
    types.jsxIdentifier('key'),
    types.jsxExpressionContainer(
      types.templateLiteral(
        [
          types.templateElement({ raw: '', cooked: '' }, false),
          types.templateElement({ raw: '', cooked: '' }, false),
          types.templateElement({ raw: '', cooked: '' }, true),
        ],
        [
          types.optionalMemberExpression(
            types.identifier(node.content.renderPropIdentifier),
            types.identifier('id'),
            false,
            true
          ),
          types.identifier('index'),
        ]
      )
    )
  )
  listElement.openingElement.attributes.push(keyAttribute)

  repeaterNode.openingElement.attributes.push(
    types.jsxAttribute(
      types.jSXIdentifier('renderItem'),
      types.jsxExpressionContainer(
        types.arrowFunctionExpression(
          [types.identifier(node.content.renderPropIdentifier), types.identifier('index')],
          listElement
        )
      )
    )
  )

  if ('empty' in node.content.nodes) {
    repeaterNode.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('renderEmpty'),
        types.jsxExpressionContainer(
          types.arrowFunctionExpression(
            [],
            generateNode(node.content.nodes.empty, params, options)[0] as types.JSXElement
          )
        )
      )
    )
  }

  // Generated on EVERY repeater for its side effects — `nodesLookup` registration,
  // style classes, and the head snippets a loading template rides out on (a
  // skeleton card's `@keyframes`). Whether the result is also RENDERED depends on
  // `isLoading` below.
  let loadingElement: JSXASTReturnType | undefined
  if ('loading' in node.content.nodes) {
    loadingElement = generateNode(node.content.nodes.loading, params, options)[0]
  }

  if (node.content?.dependency && options.dependencyHandling === 'import') {
    params.dependencies[jsxTag] = node.content.dependency
  }

  // A repeater fed by a DATA SOURCE never carries `isLoading`: it sits inside a
  // `DataProvider` that owns the fetch, and its loading branch is hoisted onto
  // that provider's `renderLoading` (`hoistLoadingFromRepeaterToDataSource`).
  // Emitting it here as well would draw the same branch twice. A repeater fed by
  // a plain STATE has no provider, so this is the only thing that can tell it a
  // fetch is in flight — without it the `loading` branch is generated and then
  // thrown away, which is why a state-backed list used to show its EMPTY branch
  // for the whole duration of the fetch.
  const { isLoading } = node.content
  if (
    isLoading &&
    loadingElement &&
    typeof loadingElement !== 'string' &&
    // A `JSXExpressionContainer` is only legal as a CHILD, never as a ternary
    // branch. The loading root is a fragment or an element, so this never fires
    // in practice — it is here so a future node type cannot emit invalid code.
    loadingElement.type !== 'JSXExpressionContainer'
  ) {
    // `String(x) === 'true'`, never a bare truthiness test. The flag is a page
    // state, and a generated string state holds the STRING `'false'` when it is
    // off — which is truthy. `String()` equally accepts a real boolean.
    const flag =
      isLoading.type === 'expr'
        ? ASTUtils.getExpressionFromUIDLExpressionNode(isLoading)
        : types.stringLiteral(String(isLoading.content))

    return [
      types.conditionalExpression(
        types.binaryExpression(
          '===',
          types.callExpression(types.identifier('String'), [flag]),
          types.stringLiteral('true')
        ),
        loadingElement,
        repeaterNode
      ),
    ]
  }

  return [repeaterNode]
}

const generatePropsSlotNode: NodeToJSX<UIDLSlotNode, types.JSXExpressionContainer[]> = (
  node: UIDLSlotNode,
  params,
  options
) => {
  // React/Preact do not have native slot nodes and implement this differently through the props.children syntax.
  // Unfortunately, names slots are ignored because React/Preact treat all the inner content of the component as props.children
  const childrenProp: UIDLDynamicReference = {
    type: 'dynamic',
    content: {
      referenceType: 'prop',
      id: 'children',
    },
  }

  const childrenExpression = createDynamicValueExpression(childrenProp, options)

  if (node.content.fallback) {
    const fallbackContents = generateNode(node.content.fallback, params, options)
    // only static dynamic or element are allowed here

    return fallbackContents.map((fallbackContent) => {
      const fallbackNode =
        typeof fallbackContent === 'string'
          ? types.stringLiteral(fallbackContent)
          : (fallbackContent as types.JSXElement | types.MemberExpression)

      // props.children with fallback
      return types.jsxExpressionContainer(
        types.logicalExpression('||', childrenExpression, fallbackNode)
      )
    })
  }

  return [types.jsxExpressionContainer(childrenExpression)]
}

const generateNativeSlotNode: NodeToJSX<UIDLSlotNode, types.JSXElement> = (
  node,
  params,
  options
) => {
  const slotNode = createSelfClosingJSXTag('slot')

  if (node.content.name) {
    addAttributeToJSXTag(slotNode, 'name', node.content.name)
  }

  if (node.content.fallback) {
    const fallbackContents = generateNode(node.content.fallback, params, options)

    fallbackContents.forEach((fallbackContent) => {
      if (typeof fallbackContent === 'string') {
        addChildJSXText(slotNode, fallbackContent)
      } else if (fallbackContent.type === 'MemberExpression') {
        addChildJSXTag(slotNode, types.jsxExpressionContainer(fallbackContent))
      } else {
        addChildJSXTag(slotNode, fallbackContent as types.JSXElement)
      }
    })
  }

  return slotNode
}

const resolveDynamicReferenceExpression = (
  dynamicRef: UIDLDynamicReference,
  params: JSXGenerationParams,
  options: JSXGenerationOptions
): types.Expression => {
  const { referenceType } = dynamicRef.content

  if (referenceType === 'global') {
    const normDynRef = normalizeGlobalRef(dynamicRef)
    params.globalReferences.push(
      normDynRef.content.id as Parameters<typeof params.globalReferences.push>[0]
    )
    return createDynamicValueExpression(normDynRef, options)
  }

  if ((referenceType as string) === 'globalState') {
    const gsName = resolveGlobalStateName(dynamicRef.content.id, params.globalStateDefinitions)
    params.globalStateReferences.push({ id: dynamicRef.content.id, name: gsName })
    return createGlobalStateExpression(
      dynamicRef as any,
      params.globalStateDefinitions
    ) as types.Expression
  }

  return createDynamicValueExpression(dynamicRef, options)
}

const applyDynamicHtmlInjection = (
  elementTag: types.JSXElement,
  rawValue: UIDLRawValue,
  params: JSXGenerationParams,
  options: JSXGenerationOptions
) => {
  const dynamicExpr = resolveDynamicReferenceExpression(rawValue.dynamic, params, options)
  const fallbackContent = rawValue.fallback || rawValue.content
  const fallbackExpr = types.stringLiteral(fallbackContent)
  const valueExpr = types.logicalExpression(
    '||',
    needsSanitizer(rawValue.dynamic, options)
      ? sanitizeBoundHtml(dynamicExpr, params)
      : dynamicExpr,
    fallbackExpr
  )

  ;(elementTag.openingElement.name as types.JSXIdentifier).name = 'span'
  if (elementTag.closingElement) {
    ;(elementTag.closingElement.name as types.JSXIdentifier).name = 'span'
  }
  elementTag.openingElement.selfClosing = true
  elementTag.closingElement = null
  elementTag.children = []

  elementTag.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('dangerouslySetInnerHTML'),
      types.jsxExpressionContainer(
        types.objectExpression([types.objectProperty(types.identifier('__html'), valueExpr)])
      )
    )
  )

  Object.keys(params.dependencies).forEach((key) => {
    if (params.dependencies[key]?.path?.includes('dangerous-html')) {
      delete params.dependencies[key]
    }
  })
}

/** Adds a module-level constant to the component once, by name. */
const hoistConstantOnce = (params: JSXGenerationParams, name: string, source: string) => {
  if (!params.hoistedConstants.some((constant) => constant.name === name)) {
    params.hoistedConstants.push({ name, expression: ASTUtils.parseJSExpressionAsAST(source) })
  }
}

/**
 * Whether a bound HTML value goes through the sanitizer: when a visitor may
 * have written it, or nothing traces where it comes from. Content the site's
 * team wrote (its own tables' columns, its CMS, a details page's row) is
 * injected as written, as it always was. Without the project's picture (a
 * component generated on its own) every bound value is sanitized.
 */
const needsSanitizer = (reference: unknown, options: JSXGenerationOptions): boolean =>
  !options.boundHtml ||
  !BoundHtmlTrust.isTrustedHtml(
    options.boundHtml.trust,
    BoundHtmlTrust.sourcesOfReference(options.boundHtml, reference)
  )

/** The scope inside a data provider or repeater: its rows are what `local` and `ctx` read. */
const boundHtmlScopeInside = (
  type: string,
  content: unknown,
  options: JSXGenerationOptions
): BoundHtmlTrust.BoundHtmlScope | undefined =>
  options.boundHtml
    ? BoundHtmlTrust.innerScope(type, content as Record<string, unknown>, options.boundHtml) ||
      options.boundHtml
    : undefined

/**
 * A bound HTML value a visitor may have written goes through the sanitizer
 * the component carries (`bound-html-sanitizer.ts`) before it is injected.
 * Static HTML the team typed is never wrapped.
 */
const sanitizeBoundHtml = (
  expression: types.Expression,
  params: JSXGenerationParams
): types.Expression => {
  hoistConstantOnce(params, BOUND_HTML_SANITIZER_NAME, boundHtmlSanitizerSource())
  return types.callExpression(types.identifier(BOUND_HTML_SANITIZER_NAME), [expression])
}

const applyStaticMarkdownInjection = (
  elementTag: types.JSXElement,
  rawValue: UIDLRawValue,
  params: JSXGenerationParams
) => {
  injectMarkdownExpression(
    elementTag,
    types.stringLiteral(rawValue.content || ''),
    '',
    params,
    false
  )
}

const applyDynamicMarkdownInjection = (
  elementTag: types.JSXElement,
  rawValue: UIDLRawValue,
  params: JSXGenerationParams,
  options: JSXGenerationOptions
) => {
  const dynamicExpr = resolveDynamicReferenceExpression(rawValue.dynamic, params, options)
  const fallbackContent = rawValue.fallback || rawValue.content
  injectMarkdownExpression(
    elementTag,
    dynamicExpr,
    fallbackContent,
    params,
    needsSanitizer(rawValue.dynamic, options)
  )
}

/**
 * Renders a markdown-node's rich-text content through the `markdown-to-jsx` <Markdown>
 * component (the React generator's mapping for markdown-node).
 *
 * markdown-to-jsx parses BOTH markdown syntax AND embedded HTML, so it renders correctly
 * whether the CMS field returns markdown (`# Heading`) or HTML markup (`<p>…</p>`). A raw
 * HTML approach (dangerouslySetInnerHTML) would ignore markdown, and a markdown-only
 * renderer (react-markdown) escapes HTML — markdown-to-jsx covers both at once.
 *
 * Shared by every way a markdown-node can carry its content:
 * - a static `raw` attribute (see applyStaticMarkdownInjection)
 * - a `raw` attribute holding a dynamic reference (see applyDynamicMarkdownInjection)
 * - a dynamic/expr child, e.g. CMS-bound rich text (see generateElementNode)
 *
 * Produces: <Markdown>{expr || fallback}</Markdown>
 */
const injectMarkdownExpression = (
  elementTag: types.JSXElement,
  expression: types.Expression,
  fallbackContent: string,
  params: JSXGenerationParams,
  sanitize: boolean
) => {
  // markdown-to-jsx requires a string child; guard dynamic expressions with a fallback so
  // a nullish CMS value renders as empty rather than throwing. Static literals need no guard.
  const childExpr = types.isStringLiteral(expression)
    ? expression
    : types.logicalExpression('||', expression, types.stringLiteral(fallbackContent || ''))

  ;(elementTag.openingElement.name as types.JSXIdentifier).name = 'Markdown'
  elementTag.openingElement.selfClosing = false
  if (!elementTag.closingElement) {
    elementTag.closingElement = types.jsxClosingElement(types.jsxIdentifier('Markdown'))
  } else {
    ;(elementTag.closingElement.name as types.JSXIdentifier).name = 'Markdown'
  }
  elementTag.children = [types.jsxExpressionContainer(childExpr)]

  params.dependencies.Markdown = {
    type: 'package',
    path: 'markdown-to-jsx',
    version: '7.7.12',
  }

  // A bound value a visitor may have written renders its raw HTML through the
  // sanitizer's lists.
  if (sanitize) {
    hoistConstantOnce(params, BOUND_HTML_SANITIZER_NAME, boundHtmlSanitizerSource())
    hoistConstantOnce(params, BOUND_MARKDOWN_OPTIONS_NAME, boundMarkdownOptionsSource())
    params.dependencies[BOUND_MARKDOWN_CREATE_ELEMENT_NAME] = {
      type: 'library',
      path: 'react',
      version: '>=16.8.0',
      meta: { namedImport: true, originalName: 'createElement' },
    }
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('options'),
        types.jsxExpressionContainer(types.identifier(BOUND_MARKDOWN_OPTIONS_NAME))
      )
    )
  }
}

/** A DOM tag (`div`), as opposed to a component (`RichTextEditor`): React's own rule. */
const isIntrinsicJSXTag = (elementTag: types.JSXElement) => {
  const tagName = elementTag.openingElement.name
  return types.isJSXIdentifier(tagName) && /^[a-z]/.test(tagName.name)
}

/**
 * A rich text in a target with no editor component (plain React, Preact: the
 * element maps to a `div`) shows its markup as its content. Handed over as a
 * `value`, a `div` showed an empty box. The same value the Next editor shows:
 * the stored markup, or a bound value with its fallback until it arrives.
 */
const applyRichTextMarkupAsContent = (
  elementTag: types.JSXElement,
  rawValue: UIDLRawValue,
  params: JSXGenerationParams,
  options: JSXGenerationOptions
) => {
  const markupExpr = rawValue.dynamic
    ? types.logicalExpression(
        '||',
        needsSanitizer(rawValue.dynamic, options)
          ? sanitizeBoundHtml(
              resolveDynamicReferenceExpression(rawValue.dynamic, params, options),
              params
            )
          : resolveDynamicReferenceExpression(rawValue.dynamic, params, options),
        types.stringLiteral(rawValue.fallback || rawValue.content || '')
      )
    : types.stringLiteral(rawValue.content || '')

  elementTag.openingElement.selfClosing = true
  elementTag.closingElement = null
  elementTag.children = []
  elementTag.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('dangerouslySetInnerHTML'),
      types.jsxExpressionContainer(
        types.objectExpression([types.objectProperty(types.identifier('__html'), markupExpr)])
      )
    )
  )
}

/**
 * Handles raw attributes on a rich-text-editor-node element.
 *
 * - `html` attribute → becomes a `value` prop (static string or dynamic expression with fallback)
 * - `quillFormats` attribute → parsed from JSON string into a JS array expression
 */
const applyRichTextEditorRawAttribute = (
  elementTag: types.JSXElement,
  attrKey: string,
  rawValue: UIDLRawValue,
  params: JSXGenerationParams,
  options: JSXGenerationOptions
) => {
  if (attrKey === 'html' && isIntrinsicJSXTag(elementTag)) {
    applyRichTextMarkupAsContent(elementTag, rawValue, params, options)
    return
  }

  if (attrKey === 'html' && params.formStoreStateName) {
    return
  }

  if (attrKey === 'html') {
    if (rawValue.dynamic) {
      const dynamicExpr = resolveDynamicReferenceExpression(rawValue.dynamic, params, options)
      const fallbackContent = rawValue.fallback || rawValue.content || ''
      const valueExpr = types.logicalExpression(
        '||',
        dynamicExpr,
        types.stringLiteral(fallbackContent)
      )
      elementTag.openingElement.attributes.push(
        types.jsxAttribute(types.jsxIdentifier('value'), types.jsxExpressionContainer(valueExpr))
      )
    } else {
      const content = rawValue.content || ''
      addAttributeToJSXTag(elementTag, 'value', content)
    }
    return
  }

  if (attrKey === 'quillFormats') {
    let formats: string[] | null = null
    try {
      const parsed = JSON.parse(rawValue.content)
      if (Array.isArray(parsed)) {
        formats = parsed
      }
    } catch {
      // Parsing failed → don't add the attribute; component will use all formats
    }

    if (formats === null) {
      // Parse failure or not an array → omit attribute so component uses all formats
      return
    }

    const arrayExpr = types.arrayExpression(formats.map((f) => types.stringLiteral(f)))
    elementTag.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('quillFormats'),
        types.jsxExpressionContainer(arrayExpr)
      )
    )
    return
  }

  // Any other raw attribute on rich-text-editor-node: fall through to default handling
  addRawAttributeToJSXTag(elementTag, attrKey, rawValue)
}

/**
 * `color: red; margin-top: 4px` → `{ color: 'red', marginTop: '4px' }`, the
 * shape React wants for `style`. Custom properties keep their `--name`.
 */
function parseInlineStyleText(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const inlineStyle: Record<string, string> = {}
  value.split(';').forEach((declaration) => {
    const separator = declaration.indexOf(':')
    if (separator < 1) {
      return
    }
    const property = declaration.slice(0, separator).trim()
    const propertyValue = declaration.slice(separator + 1).trim()
    if (!property || !propertyValue) {
      return
    }
    const key = property.startsWith('--')
      ? property
      : StringUtils.cssPropertyToInlineStyleKey(property)
    inlineStyle[key] = propertyValue
  })
  return inlineStyle
}
