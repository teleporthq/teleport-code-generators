import {
  UIDLDataSourceItemNode,
  UIDLDataSourceListNode,
  ChunkDefinition,
  GeneratorOptions,
  FileType,
  UIDLDataSource,
  DataSourceType,
  ChunkType,
  UIDLStateDefinition,
} from '@teleporthq/teleport-types'
import * as types from '@babel/types'
import { ASTBuilders, ASTUtils } from '@teleporthq/teleport-plugin-common'
import { GenericUtils, StringUtils } from '@teleporthq/teleport-shared'
import { generateDataSourceFetcherWithCore } from './data-source-fetchers'
import type { EntityTransformOptions } from './transformations'
import { DATA_SOURCE_ISR_REVALIDATE_SECONDS } from './isr'
import { buildServerLocaleParam, hasLocaleParam, buildClientLocaleParam } from './request-locale'
import { buildStartingSortsValue, readRepeaterSort, type RepeaterSort } from './sort-utils'

const VALID_DATA_SOURCE_TYPES: DataSourceType[] = [
  'rest-api',
  'teleport',
  'postgresql',
  'mysql',
  'mariadb',
  'amazon-redshift',
  'mongodb',
  'cockroachdb',
  'tidb',
  'redis',
  'firestore',
  'clickhouse',
  'airtable',
  'supabase',
  'turso',
  'javascript',
  'google-sheets',
  'csv-file',
]

export const sanitizeFileName = (input: string): string => {
  if (!input || typeof input !== 'string') {
    return 'unknown'
  }

  return (
    input
      // Remove path traversal attempts
      .replace(/\.\./g, '')
      .replace(/[\/\\]/g, '-')
      // Remove invalid filename characters
      .replace(/[<>:"|?*\x00-\x1F]/g, '')
      // Replace spaces with dashes
      .replace(/\s+/g, '-')
      // Remove leading/trailing dashes and dots
      .replace(/^[-_.]+|[-_.]+$/g, '')
      // Limit length to prevent filesystem issues
      .substring(0, 200) || 'unknown'
  )
}

export const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === 'string' && value.trim().length > 0
}

export const hoistLoadingFromRepeater = (dataSourceNode: any): void => {
  if (!dataSourceNode || !dataSourceNode.content) {
    return
  }

  const children = dataSourceNode.children || []

  for (const child of children) {
    if (child.type === 'cms-list-repeater' && child.content?.nodes?.loading) {
      if (!dataSourceNode.content.nodes) {
        dataSourceNode.content.nodes = {}
      }

      if (
        !dataSourceNode.content.nodes.loading &&
        child.content.nodes.loading.content?.children?.length > 0
      ) {
        dataSourceNode.content.nodes.loading = child.content.nodes.loading
      }

      break
    }
  }

  if (dataSourceNode.content.nodes?.success?.content?.children) {
    for (const child of dataSourceNode.content.nodes.success.content.children) {
      if (child.type === 'cms-list-repeater' && child.content?.nodes?.loading) {
        if (
          !dataSourceNode.content.nodes.loading &&
          child.content.nodes.loading.content?.children?.length > 0
        ) {
          dataSourceNode.content.nodes.loading = child.content.nodes.loading
        }

        break
      }
    }
  }
}

// tslint:disable-next-line:no-any
export const validateResourceDefinition = (
  resourceDefinition: any
): {
  isValid: boolean
  error?: string
} => {
  if (!resourceDefinition || typeof resourceDefinition !== 'object') {
    return { isValid: false, error: 'Resource definition is missing or invalid' }
  }

  const { dataSourceId, tableName, dataSourceType } = resourceDefinition

  if (!isNonEmptyString(dataSourceId)) {
    return { isValid: false, error: 'Data source ID is missing or invalid' }
  }

  if (!isNonEmptyString(dataSourceType)) {
    return { isValid: false, error: 'Data source type is missing or invalid' }
  }

  if (!VALID_DATA_SOURCE_TYPES.includes(dataSourceType as DataSourceType)) {
    return { isValid: false, error: `Invalid data source type: ${dataSourceType}` }
  }

  // tableName is optional for some data sources (like REST API, JavaScript, etc.)
  if (tableName !== undefined && !isNonEmptyString(tableName)) {
    return { isValid: false, error: 'Table name must be a non-empty string when provided' }
  }

  return { isValid: true }
}

// tslint:disable-next-line:no-any
export const validateNodeContent = (content: any): { isValid: boolean; error?: string } => {
  if (!content || typeof content !== 'object') {
    return { isValid: false, error: 'Node content is missing or invalid' }
  }

  if (!content.resourceDefinition) {
    return { isValid: false, error: 'Resource definition is missing from node content' }
  }

  // key is optional - we can generate one from the resource definition if missing

  return { isValid: true }
}

export const validateDataSourceConfig = (
  dataSource: UIDLDataSource
): { isValid: boolean; error?: string } => {
  if (!dataSource || typeof dataSource !== 'object') {
    return { isValid: false, error: 'Data source is missing or invalid' }
  }

  if (!isNonEmptyString(dataSource.id)) {
    return { isValid: false, error: 'Data source ID is missing' }
  }

  if (!isNonEmptyString(dataSource.type)) {
    return { isValid: false, error: 'Data source type is missing' }
  }

  if (!dataSource.config || typeof dataSource.config !== 'object') {
    return { isValid: false, error: 'Data source config is missing or invalid' }
  }

  return { isValid: true }
}

export const generateSafeFileName = (
  dataSourceType: string,
  tableName: string,
  dataSourceId: string
): string => {
  const sanitizedType = sanitizeFileName(dataSourceType)
  const sanitizedTable = sanitizeFileName(tableName || 'data')
  const sanitizedId = sanitizeFileName(dataSourceId)

  // Create a unique identifier using parts of the dataSourceId
  const shortId = sanitizedId.substring(0, 8)

  const baseName = `${sanitizedType}-${sanitizedTable}-${shortId}`
  return StringUtils.camelCaseToDashCase(baseName)
}

/**
 * Wires a `DataProvider` to a client-side fetch of its API route.
 *
 * In a localized project (`transformOptions.localization`) the fetch carries
 * the visitor's locale: it is added to the provider's `params` — created when
 * the node declares none — so it reaches the route AND keys the client cache.
 * The caller puts `router` in scope when this answers `true`.
 *
 * @returns `true` when a provider was wired to a client fetch.
 */
export const extractDataSourceIntoNextAPIFolder = (
  node: UIDLDataSourceItemNode | UIDLDataSourceListNode,
  dataSources: Record<string, UIDLDataSource>,
  componentChunk: ChunkDefinition,
  extractedResources: GeneratorOptions['extractedResources'],
  transformOptions: EntityTransformOptions = {}
): boolean => {
  try {
    // Validate node content structure
    const contentValidation = validateNodeContent(node.content)
    if (!contentValidation.isValid) {
      return false
    }

    const { resourceDefinition } = node.content

    // Validate resource definition
    const resourceValidation = validateResourceDefinition(resourceDefinition)
    if (!resourceValidation.isValid) {
      return false
    }

    const { dataSourceId, tableName, dataSourceType } = resourceDefinition

    // Check if dataSources object exists
    if (!dataSources || typeof dataSources !== 'object') {
      return false
    }

    // Check if data source exists
    const dataSource = dataSources[dataSourceId]
    if (!dataSource) {
      return false
    }

    // Validate data source configuration
    const configValidation = validateDataSourceConfig(dataSource)
    if (!configValidation.isValid) {
      return false
    }

    // Check if component chunk has meta and nodesLookup
    if (!componentChunk.meta || !componentChunk.meta.nodesLookup) {
      return false
    }

    // Generate safe file name
    const fileName = generateSafeFileName(dataSourceType, tableName || 'data', dataSourceId)

    // Check if file name is valid
    if (!fileName || fileName === 'unknown') {
      return false
    }

    // Find JSX node by searching through nodesLookup
    // The JSX generator creates keys like: ds-{dataSourceId}-{timestamp}
    // We need to find the node that matches our resourceDefinition
    // IMPORTANT: Match by both dataSourceId AND renderPropIdentifier to handle multiple DataProviders with same data source
    let jsxNode: types.JSXElement | null = null
    const targetRenderProp = node.content?.renderPropIdentifier

    // tslint:disable-next-line:no-any
    for (const jsxElement of Object.values(componentChunk.meta.nodesLookup)) {
      // tslint:disable-next-line:no-any
      if ((jsxElement as any).type === 'JSXElement') {
        const attrs = (jsxElement as types.JSXElement).openingElement.attributes

        // Look for resourceDefinition attribute
        // tslint:disable-next-line:no-any
        const resourceDefAttr = attrs.find(
          (attr) =>
            (attr as any).type === 'JSXAttribute' &&
            (attr as types.JSXAttribute).name.name === 'resourceDefinition'
        ) as types.JSXAttribute | undefined

        // Look for name attribute to match with renderPropIdentifier
        // tslint:disable-next-line:no-any
        const nameAttr = attrs.find(
          (attr) =>
            (attr as any).type === 'JSXAttribute' &&
            (attr as types.JSXAttribute).name.name === 'name'
        ) as types.JSXAttribute | undefined

        if (
          resourceDefAttr &&
          resourceDefAttr.value &&
          resourceDefAttr.value.type === 'JSXExpressionContainer'
        ) {
          const expr = resourceDefAttr.value.expression
          if (expr.type === 'ObjectExpression') {
            // Check if this matches our resourceDefinition
            const props = expr.properties as types.ObjectProperty[]
            // tslint:disable-next-line:no-any
            const idProp = props.find((p: any) => p.key?.value === 'dataSourceId')
            // tslint:disable-next-line:no-any
            const idValue = (idProp as any)?.value?.value

            // Match by dataSourceId
            const dataSourceMatches = idValue === dataSourceId

            // Also check name prop matches renderPropIdentifier
            let renderPropMatches = !targetRenderProp // If no targetRenderProp, don't check it

            if (targetRenderProp && nameAttr && nameAttr.value) {
              // The name attribute value is usually a StringLiteral or JSXExpressionContainer
              if (nameAttr.value.type === 'StringLiteral') {
                if (nameAttr.value.value === targetRenderProp) {
                  renderPropMatches = true
                }
              } else if (nameAttr.value.type === 'JSXExpressionContainer') {
                const nameExpr = nameAttr.value.expression
                if (nameExpr.type === 'StringLiteral' && nameExpr.value === targetRenderProp) {
                  renderPropMatches = true
                }
              }
            }

            // Before matching, check if this node already has fetchData - if so, skip it
            // This is crucial for handling multiple DataProviders with same dataSourceId and name
            const alreadyHasFetchData = attrs.some(
              (attr) => (attr as types.JSXAttribute).name?.name === 'fetchData'
            )

            if (dataSourceMatches && renderPropMatches && !alreadyHasFetchData) {
              jsxNode = jsxElement as types.JSXElement
              break
            } else if (dataSourceMatches && renderPropMatches && alreadyHasFetchData) {
              // Continue searching for the next matching node without fetchData
            }
          }
        }
      }
    }

    if (!jsxNode || jsxNode.type !== 'JSXElement') {
      return false
    }

    // Ensure opening element and attributes exist
    if (!jsxNode.openingElement || !Array.isArray(jsxNode.openingElement.attributes)) {
      return false
    }

    // Check if this node has already been processed (has fetchData attribute)
    const existingFetchData = jsxNode.openingElement.attributes.find(
      (attr) => (attr as types.JSXAttribute).name?.name === 'fetchData'
    )

    if (existingFetchData) {
      return false
    }

    // Check if there are resource params
    const resourceParams = node.content.resource?.params || {}
    const localized = transformOptions.localization !== undefined
    if (localized) {
      addClientLocaleToParams(jsxNode)
    }
    const hasParams = localized || Object.keys(resourceParams).length > 0

    // Build resource path - use template literal if params exist
    let resourcePath: types.StringLiteral | types.TemplateLiteral
    if (hasParams) {
      resourcePath = types.templateLiteral(
        [
          types.templateElement({ raw: `/api/${fileName}?`, cooked: `/api/${fileName}?` }),
          types.templateElement({ raw: '', cooked: '' }),
        ],
        [types.newExpression(types.identifier('URLSearchParams'), [types.identifier('params')])]
      )
    } else {
      resourcePath = types.stringLiteral(`/api/${fileName}`)
    }

    const fetchAST = types.callExpression(
      types.memberExpression(
        types.callExpression(types.identifier('fetch'), [
          resourcePath,
          types.objectExpression([
            types.objectProperty(
              types.identifier('headers'),
              types.objectExpression([
                types.objectProperty(
                  types.stringLiteral('Content-Type'),
                  types.stringLiteral('application/json')
                ),
              ])
            ),
          ]),
        ]),
        types.identifier('then')
      ),
      [
        types.arrowFunctionExpression(
          [types.identifier('res')],
          types.callExpression(
            types.memberExpression(types.identifier('res'), types.identifier('json')),
            []
          )
        ),
      ]
    )

    const dataExpression = ASTUtils.generateMemberExpressionASTFromPath([
      'response',
      'data',
    ]) as types.OptionalMemberExpression

    // If there are params, the arrow function should accept params
    const resourceAST = types.arrowFunctionExpression(
      hasParams ? [types.identifier('params')] : [],
      types.callExpression(types.memberExpression(fetchAST, types.identifier('then'), false), [
        types.arrowFunctionExpression([types.identifier('response')], dataExpression),
      ])
    )

    jsxNode.openingElement.attributes.unshift(
      types.jSXAttribute(
        types.jsxIdentifier('fetchData'),
        types.jsxExpressionContainer(resourceAST)
      )
    )

    const hasPersistDataAttr = jsxNode.openingElement.attributes.some(
      (attr) =>
        attr.type === 'JSXAttribute' &&
        (attr as types.JSXAttribute).name?.name === 'persistDataDuringLoading'
    )

    if (!hasPersistDataAttr) {
      jsxNode.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('persistDataDuringLoading'),
          types.jsxExpressionContainer(types.booleanLiteral(true))
        )
      )
    }

    // Ensure extracted resources object exists
    if (!extractedResources || typeof extractedResources !== 'object') {
      return true
    }

    writeReadRoute(fileName, dataSource, tableName || '', extractedResources, transformOptions)
    return true
  } catch (error) {
    // Catch any unexpected errors to prevent plugin from crashing
    return false
  }
}

/**
 * Writes a table's read route (`pages/api/<fileName>.js`) into the generated
 * files: a re-export of the handler when the table's module already exists
 * (`utils/data-sources/<fileName>.js`, written for a server-side read), else the
 * handler itself. `false` when the source's route could not be generated.
 */
const writeReadRoute = (
  fileName: string,
  dataSource: UIDLDataSource,
  tableName: string,
  extractedResources: NonNullable<GeneratorOptions['extractedResources']>,
  transformOptions: EntityTransformOptions
): boolean => {
  if (extractedResources[`utils/${fileName}`]) {
    const apiRouteCode = `import dataSourceModule from '../../utils/data-sources/${fileName}'

export default dataSourceModule.handler
`

    extractedResources[`api/${fileName}`] = {
      fileName,
      fileType: FileType.JS,
      path: ['pages', 'api'],
      content: apiRouteCode,
    }
    return true
  }

  // Generate fetcher code for API route (exports just the handler)
  let fetcherCode: string
  try {
    fetcherCode = generateDataSourceFetcherWithCore(dataSource, tableName, true, transformOptions)
  } catch (error) {
    return false
  }

  extractedResources[`api/${fileName}`] = {
    fileName,
    fileType: FileType.JS,
    path: ['pages', 'api'],
    content: fetcherCode,
  }
  return true
}

/**
 * Makes sure the module the app's own server code reads `tableName` through —
 * `utils/data-sources/<fileName>`, whose `fetchData` a page's server-side fetch
 * calls — is among the generated files, for a reader that is not a page. A
 * module another reader of the table already wrote is left as it is. `false`
 * when the source has no module to offer.
 */
export const ensureDataSourceModule = (
  fileName: string,
  dataSource: UIDLDataSource,
  tableName: string,
  extractedResources: GeneratorOptions['extractedResources'],
  transformOptions: EntityTransformOptions = {}
): boolean => {
  if (!extractedResources || !fileName || fileName === 'unknown') {
    return false
  }
  if (!validateDataSourceConfig(dataSource).isValid) {
    return false
  }
  if (extractedResources[`utils/${fileName}`]) {
    return true
  }
  let moduleCode: string
  try {
    moduleCode = generateDataSourceFetcherWithCore(dataSource, tableName, false, transformOptions)
  } catch (error) {
    return false
  }
  extractedResources[`utils/${fileName}`] = {
    fileName,
    fileType: FileType.JS,
    path: ['utils', 'data-sources'],
    content: moduleCode,
  }
  return true
}

/**
 * Makes sure the read route a browser fetches `tableName` from —
 * `/api/<fileName>`, `fileName` from `generateSafeFileName` — is among the
 * generated files, for a reader that is not a `DataProvider` (a component's
 * state filled from the table). A route another reader of the table already
 * wrote is left as it is. `false` when the source has no route to offer.
 */
export const ensureDataSourceReadRoute = (
  fileName: string,
  dataSource: UIDLDataSource,
  tableName: string,
  extractedResources: GeneratorOptions['extractedResources'],
  transformOptions: EntityTransformOptions = {}
): boolean => {
  if (!extractedResources || !fileName || fileName === 'unknown') {
    return false
  }
  if (!validateDataSourceConfig(dataSource).isValid) {
    return false
  }
  if (extractedResources[`api/${fileName}`]) {
    return true
  }
  return writeReadRoute(fileName, dataSource, tableName || '', extractedResources, transformOptions)
}

/**
 * Puts `locale: router?.locale` into a provider's `params` object literal,
 * creating the attribute when the node declared no params at all.
 */
const addClientLocaleToParams = (jsxNode: types.JSXElement): void => {
  const attrs = jsxNode.openingElement.attributes
  let paramsAttr = attrs.find(
    (attr): attr is types.JSXAttribute =>
      attr.type === 'JSXAttribute' &&
      attr.name.type === 'JSXIdentifier' &&
      attr.name.name === 'params'
  )
  if (!paramsAttr) {
    paramsAttr = types.jsxAttribute(
      types.jsxIdentifier('params'),
      types.jsxExpressionContainer(types.objectExpression([]))
    )
    attrs.push(paramsAttr)
  }
  const value = paramsAttr.value
  if (
    value?.type !== 'JSXExpressionContainer' ||
    value.expression.type !== 'ObjectExpression' ||
    hasLocaleParam(value.expression.properties)
  ) {
    return
  }
  value.expression.properties.push(buildClientLocaleParam())
}

export const isEmbeddedDataSource = (dataSourceType: string): boolean => {
  return ['javascript', 'csv-file'].includes(dataSourceType)
}

export const replaceSecretReference = (
  value: unknown,
  options: { templateLiteral?: boolean } = {}
): string => {
  const { templateLiteral = false } = options
  // Handle null and undefined
  if (value === null) {
    return 'null'
  }

  if (value === undefined) {
    return 'undefined'
  }

  // Handle non-string values
  if (typeof value !== 'string') {
    try {
      return JSON.stringify(value)
    } catch (error) {
      // Handle circular references or non-serializable values
      return 'null'
    }
  }

  // Check if it's a secret reference
  if (value.startsWith('teleporthq.secrets.')) {
    const envVar = value.replace('teleporthq.secrets.', '')

    // Validate environment variable name
    // Must be alphanumeric, underscores, and start with letter or underscore
    if (/^[A-Z_][A-Z0-9_]*$/i.test(envVar)) {
      return templateLiteral ? `\${process.env.${envVar}}` : `process.env.${envVar}`
    } else {
      // Invalid env var name, use as regular string
      return JSON.stringify(value)
    }
  }

  // Regular string value
  try {
    return JSON.stringify(value)
  } catch (error) {
    // Fallback for any serialization issues
    return '""'
  }
}

/**
 * Emit runtime helpers that every SQL-based fetcher needs to safely
 * apply the `{ query, queryColumns }` search contract:
 *
 *   - `SEARCH_LIKE_ESCAPE_CHAR` — the char we register via `ESCAPE '|'`
 *     in LIKE / ILIKE expressions. `|` is not special in any SQL
 *     dialect's string-literal grammar, so the emitted SQL parses
 *     unambiguously across Postgres, MySQL (regardless of
 *     `NO_BACKSLASH_ESCAPES`), and SQLite.
 *
 *   - `escapeLikePattern(term)` — prefixes `|` to `|`, `%`, `_` so a
 *     user typing `50%` matches a literal `%` rather than any-chars.
 *
 *   - `sanitizeSearchIdentifier(name)` — validates column identifiers
 *     against `[A-Za-z_][A-Za-z0-9_]*` and throws on anything else. The
 *     caller is responsible for wrapping in the dialect's quote chars.
 *
 * Kept as a single snippet so every fetcher imports the exact same
 * contract and the canvas preview (data-fetcher-worker /
 * database-provider-worker) and the generated Next.js app emit
 * byte-identical search SQL.
 */
export const generateSearchEscapeHelpersCode = (): string => {
  return `const SEARCH_LIKE_ESCAPE_CHAR = '|'
const escapeLikePattern = (term) => {
  return String(term == null ? '' : term).replace(/[|%_]/g, (m) => SEARCH_LIKE_ESCAPE_CHAR + m)
}
const sanitizeSearchIdentifier = (name) => {
  if (typeof name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error('Invalid search column identifier: ' + String(name))
  }
  return name
}`
}

export const generateSafeJSONParseCode = (): string => {
  return `const safeJSONParse = (value) => {
  if (!value) return value
  if (typeof value === 'object') return value
  try {
    return JSON.parse(value)
  } catch (e) {
    console.warn('Failed to parse JSON:', e)
    return value
  }
}`
}

/**
 * Runtime helper that narrows a fetched payload down to the array of records.
 *
 * Emitted into the REST API and JavaScript fetchers, which are the only two
 * whose payload shape is whatever the remote end decided. `collectionPath`
 * arrives as a request param — the JSON-encoded array the UIDL carries
 * (`["results"]`), or an already-parsed array, or not at all. Only a details
 * page sends one; every other caller gets the payload untouched.
 *
 * Returns the payload UNCHANGED when there is no path, and also when the path
 * does not lead to an array — a source whose response shape drifted then keeps
 * behaving exactly as it did before the path was introduced, instead of
 * collapsing to an empty result the caller cannot explain.
 */
export const generateCollectionPathHelperCode = (): string => {
  return `const parsePayloadPath = (rawPath) => {
  if (!rawPath) return null
  let path = rawPath
  if (typeof path === 'string') {
    try {
      path = JSON.parse(path)
    } catch {
      path = path.split('.').filter(Boolean)
    }
  }
  return Array.isArray(path) && path.length > 0 ? path : null
}

const readPayloadPath = (payload, path) => {
  let current = payload
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment)
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined
      }
      current = current[index]
      continue
    }
    if (!current || typeof current !== 'object' || !(segment in current)) {
      return undefined
    }
    current = current[segment]
  }
  return current
}

const resolveCollectionPath = (payload, rawPath) => {
  const path = parsePayloadPath(rawPath)
  if (!path) return payload
  const current = readPayloadPath(payload, path)
  return Array.isArray(current) ? current : payload
}

// A list bound to an array INSIDE the payload (\`data?.results\`) still has to be
// searched, filtered, sorted and paged, but the page reads it back through the
// same path, so the wrapper must survive. Returns the inner array plus a way to
// put the processed array back, or null when the path does not lead to one.
const openItemsEnvelope = (payload, rawPath) => {
  const path = parsePayloadPath(rawPath)
  if (!path) return null
  const items = readPayloadPath(payload, path)
  if (!Array.isArray(items)) return null
  const rebuild = (node, depth, next) => {
    if (depth === path.length) return next
    const child = rebuild(node[path[depth]], depth + 1, next)
    if (Array.isArray(node)) {
      const copy = node.slice()
      copy[Number(path[depth])] = child
      return copy
    }
    return { ...node, [path[depth]]: child }
  }
  return { items, close: (next) => rebuild(payload, 0, next) }
}`
}

export const generateDateFormatterCode = (): string => {
  return `const formatDateValue = (date) => {
  const options = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }
  
  const timeOptions = {
    hour: '2-digit',
    minute: '2-digit',
  }
  
  const hasTime = date.getHours() !== 0 || date.getMinutes() !== 0 || date.getSeconds() !== 0
  
  if (hasTime) {
    return date.toLocaleString('en-US', { ...options, ...timeOptions })
  }
  
  return date.toLocaleDateString('en-US', options)
}

const dateReplacer = (key, value) => {
  if (value instanceof Date) {
    return formatDateValue(value)
  }
  return value
}`
}

/**
 * Every leaf condition of a filters array, unwrapping any `{ type: 'group' }`
 * envelopes the inspector wrapped them in. Generator-side checks that ask
 * "does any destination reference state / a route param?" must look through
 * groups — asking `entry.destination` of a group silently answers "no", which
 * is how a dynamic filter ends up baked into initialData at build time.
 */
export const collectFilterLeafConditions = (entries: unknown): unknown[] => {
  if (!Array.isArray(entries)) {
    return []
  }
  const leaves: unknown[] = []
  const walk = (entry: unknown): void => {
    if (!entry || typeof entry !== 'object') {
      return
    }
    const node = entry as { type?: string; children?: unknown[] }
    if (node.type === 'group') {
      ;(node.children || []).forEach(walk)
      return
    }
    leaves.push(entry)
  }
  entries.forEach(walk)
  return leaves
}

/**
 * Rebuilds a filters array keeping its group structure, dropping leaf
 * conditions that `keepCondition` rejects and any group left empty by that.
 * Used so the SSG emit can discard unresolvable dynamic destinations without
 * flattening an `or` group into ANDs on the way.
 */
export const pruneFilterTree = (
  entries: unknown[],
  keepCondition: (condition: unknown) => boolean
): unknown[] => {
  const prune = (entry: unknown): unknown | null => {
    if (!entry || typeof entry !== 'object') {
      return null
    }
    const node = entry as { type?: string; children?: unknown[] }
    if (node.type === 'group') {
      const children = (node.children || []).map(prune).filter(Boolean)
      if (children.length === 0) {
        return null
      }
      return { ...node, children }
    }
    return keepCondition(entry) ? entry : null
  }
  return entries.map(prune).filter(Boolean) as unknown[]
}

/**
 * Runtime helpers for the filter TREE the GUI authors.
 *
 * The inspector emits filters as a tree — a root `{ type: 'group', operator,
 * children }` whose children are `{ type: 'condition', source, destination,
 * operand }` leaves or further groups (an `or` group nested inside the root
 * `and` is how "A and (B or C)" is expressed). Older projects, and params built
 * by hand, still send a flat array of bare conditions or a plain `{ key: value }`
 * map.
 *
 * Every fetcher used to hand-roll `parsedFilters.forEach(f => { if (!f.source)
 * return ... })`, which silently DROPPED any group — a group has no `.source`,
 * so the whole filter became a no-op and the page rendered unfiltered rows.
 * These helpers exist so no fetcher has to know the shape: `normalizeFilterTree`
 * turns all three input forms into one tree, and the walkers below consume it.
 */
export const generateFilterTreeHelpersCode = (): string => {
  return `const normalizeFilterTree = (parsed) => {
  if (parsed === null || parsed === undefined) return null

  const toNode = (entry) => {
    if (!entry || typeof entry !== 'object') return null
    if (entry.type === 'group') {
      const children = Array.isArray(entry.children)
        ? entry.children.map(toNode).filter(Boolean)
        : []
      if (children.length === 0) return null
      return { type: 'group', operator: entry.operator === 'or' ? 'or' : 'and', children }
    }
    if (!entry.source || entry.destination === undefined) return null
    return {
      type: 'condition',
      source: entry.source,
      destination: entry.destination,
      operand: entry.operand || '=',
    }
  }

  const children = Array.isArray(parsed)
    ? parsed.map(toNode).filter(Boolean)
    : Object.entries(parsed).map(([source, destination]) =>
        toNode({ source, destination, operand: '=' })
      ).filter(Boolean)

  if (children.length === 0) return null
  // A single root group is already the tree; wrapping it in another and-group
  // would only add a redundant level.
  if (children.length === 1 && children[0].type === 'group') return children[0]
  return { type: 'group', operator: 'and', children }
}

const evaluateFilterTree = (node, testCondition) => {
  if (!node) return true
  if (node.type === 'group') {
    if (node.children.length === 0) return true
    return node.operator === 'or'
      ? node.children.some((child) => evaluateFilterTree(child, testCondition))
      : node.children.every((child) => evaluateFilterTree(child, testCondition))
  }
  return testCondition(node)
}

const buildFilterTreeClause = (node, buildCondition) => {
  if (!node) return null
  if (node.type === 'group') {
    const parts = []
    for (const child of node.children) {
      const clause = buildFilterTreeClause(child, buildCondition)
      if (clause) parts.push(clause)
    }
    if (parts.length === 0) return null
    if (parts.length === 1) return parts[0]
    return '(' + parts.join(node.operator === 'or' ? ' OR ' : ' AND ') + ')'
  }
  return buildCondition(node)
}

// The generic multi-value operand. The editor sends the destination either as
// an array or as one comma-joined string (a URL-bound state such as
// "acme,globex"); both become an array, and "in" becomes "=" so every
// fetcher's existing array branch answers with IN (...). An empty set means
// "no filter", never "match nothing".
const normalizeInOperand = (operand, value) => {
  if (operand !== 'in') return { operand, value }
  const entries = Array.isArray(value) ? value : [value]
  const values = entries
    .flatMap((entry) => (typeof entry === 'string' ? entry.split(',') : [entry]))
    .map((entry) => (typeof entry === 'string' ? entry.trim() : entry))
    .filter((entry) => entry !== '' && entry !== null && entry !== undefined)
  if (values.length === 0) return null
  return { operand: '=', value: values }
}

const flattenFilterConditions = (node) => {
  if (!node) return []
  if (node.type === 'group') {
    return node.children.reduce((acc, child) => acc.concat(flattenFilterConditions(child)), [])
  }
  return [node]
}`
}

export const generateSortFilterHelperCode = (): string => {
  return `function getNestedValue(obj, path) {
  if (!obj || typeof obj !== 'object') return undefined
  const keys = path.split('.')
  let value = obj
  for (const key of keys) {
    if (value && typeof value === 'object' && key in value) {
      value = value[key]
    } else {
      return undefined
    }
  }
  return value
}

function compareValues(value, target, operand) {
  if (value === null || value === undefined || target === null || target === undefined) {
    switch (operand) {
      case '=': return value == target
      case '!=': return value != target
      default: return false
    }
  }

  if (typeof value === 'number' && typeof target === 'number') {
    switch (operand) {
      case '=': return value === target
      case '!=': return value !== target
      case '>': return value > target
      case '>=': return value >= target
      case '<': return value < target
      case '<=': return value <= target
      default: return true
    }
  }

  if (typeof value === 'string' && typeof target === 'string') {
    switch (operand) {
      case '=': return value === target
      case '!=': return value !== target
      case '>': return value > target
      case '>=': return value >= target
      case '<': return value < target
      case '<=': return value <= target
      default: return true
    }
  }

  const valueDate = value instanceof Date ? value : (typeof value === 'string' ? new Date(value) : null)
  const targetDate = target instanceof Date ? target : (typeof target === 'string' ? new Date(target) : null)
  if (valueDate && targetDate && !isNaN(valueDate.getTime()) && !isNaN(targetDate.getTime())) {
    const valueTime = valueDate.getTime()
    const targetTime = targetDate.getTime()
    switch (operand) {
      case '=': return valueTime === targetTime
      case '!=': return valueTime !== targetTime
      case '>': return valueTime > targetTime
      case '>=': return valueTime >= targetTime
      case '<': return valueTime < targetTime
      case '<=': return valueTime <= targetTime
      default: return true
    }
  }

  if (Array.isArray(value) && Array.isArray(target)) {
    switch (operand) {
      case '=': return JSON.stringify(value) === JSON.stringify(target)
      case '!=': return JSON.stringify(value) !== JSON.stringify(target)
      case '>': return value.length > target.length
      case '>=': return value.length >= target.length
      case '<': return value.length < target.length
      case '<=': return value.length <= target.length
      default: return true
    }
  }

  if (Array.isArray(value) && !Array.isArray(target)) {
    switch (operand) {
      case '=': return value.includes(target)
      case '!=': return !value.includes(target)
      default: return false
    }
  }

  if (typeof value === 'object' && typeof target === 'object') {
    switch (operand) {
      case '=': return JSON.stringify(value) === JSON.stringify(target)
      case '!=': return JSON.stringify(value) !== JSON.stringify(target)
      default: return false
    }
  }

  switch (operand) {
    case '=': return value == target
    case '!=': return value != target
    case '>': return Number(value) > Number(target)
    case '>=': return Number(value) >= Number(target)
    case '<': return Number(value) < Number(target)
    case '<=': return Number(value) <= Number(target)
    default: return true
  }
}`
}

export const sanitizeNumericParam = (value: unknown, defaultValue: number = 0): number => {
  if (typeof value === 'number' && !isNaN(value) && isFinite(value)) {
    return Math.max(0, Math.floor(value))
  }

  if (typeof value === 'string') {
    const parsed = parseInt(value, 10)
    if (!isNaN(parsed) && isFinite(parsed)) {
      return Math.max(0, parsed)
    }
  }

  return defaultValue
}

export const sanitizePort = (port: unknown, defaultPort: number): number => {
  const sanitized = sanitizeNumericParam(port, defaultPort)
  // Ensure port is in valid range (1-65535)
  if (sanitized < 1 || sanitized > 65535) {
    return defaultPort
  }
  return sanitized
}

export const isValidUrl = (url: unknown): boolean => {
  if (typeof url !== 'string' || !url) {
    return false
  }

  try {
    const parsed = new URL(url)
    // Check for valid protocols
    return ['http:', 'https:', 'mongodb:', 'redis:', 'postgresql:', 'mysql:'].includes(
      parsed.protocol
    )
  } catch {
    return false
  }
}

export const sanitizeIdentifier = (identifier: unknown): string => {
  if (typeof identifier !== 'string' || !identifier) {
    return ''
  }

  // Remove dangerous characters, only allow safe ones
  return identifier.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 64)
}

/**
 * Checks if a dynamic param is resolvable from the route's dynamic attribute
 * (i.e. available via context.params in getStaticProps/getServerSideProps).
 */
const isDynamicParamRouteResolvable = (
  param: { type: string; content?: { referenceType?: string; id?: string } },
  dynamicRouteAttr: string
): boolean => {
  if (param.type !== 'dynamic') {
    return false
  }
  return param.content?.referenceType === 'prop' && param.content?.id === dynamicRouteAttr
}

/**
 * Checks if a filter destination (within a static filters array) is resolvable
 * from the route's dynamic attribute.
 */
const isFilterDestinationRouteResolvable = (
  destination: unknown,
  dynamicRouteAttr: string
): boolean => {
  if (!ASTUtils.isUIDLDynamicReference(destination)) {
    return false
  }
  const content = (destination as { content: { referenceType: string; id: string } }).content
  return content.referenceType === 'prop' && content.id === dynamicRouteAttr
}

/**
 * Determines if any resource params have dynamic values that cannot be resolved
 * server-side. Params whose dynamic references match the page's dynamicRouteAttribute
 * can be resolved from context.params and are NOT considered unresolvable.
 */
// tslint:disable-next-line:no-any
export const hasUnresolvableDynamicParams = (
  params: Record<string, any>,
  dynamicRouteAttr?: string
): boolean => {
  return Object.values(params).some((param: any) => {
    if (param.type === 'expr') {
      return true
    }

    if (param.type === 'dynamic') {
      if (dynamicRouteAttr && isDynamicParamRouteResolvable(param, dynamicRouteAttr)) {
        return false
      }
      return true
    }

    if (param.type === 'static' && Array.isArray(param.content)) {
      const leafConditions = collectFilterLeafConditions(param.content)
      const hasDynamicDestinations = leafConditions.some(
        (item: any) =>
          item && typeof item === 'object' && ASTUtils.isUIDLDynamicReference(item?.destination)
      )

      if (hasDynamicDestinations && dynamicRouteAttr) {
        const allResolvable = leafConditions.every((item: any) => {
          if (!item || typeof item !== 'object') {
            return true
          }
          if (!ASTUtils.isUIDLDynamicReference(item.destination)) {
            return true
          }
          return isFilterDestinationRouteResolvable(item.destination, dynamicRouteAttr)
        })
        return !allResolvable
      }

      return hasDynamicDestinations
    }

    return false
  })
}

const isValidJSIdentifier = (name: string): boolean => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name)

/**
 * Generates context.params.attr or context.params['attr'] depending on
 * whether the attribute name is a valid JS identifier.
 */
const createContextParamsAccess = (attr: string): types.MemberExpression => {
  const contextParams = types.memberExpression(
    types.identifier('context'),
    types.identifier('params')
  )
  return isValidJSIdentifier(attr)
    ? types.memberExpression(contextParams, types.identifier(attr))
    : types.memberExpression(contextParams, types.stringLiteral(attr), true)
}

/**
 * Builds an AST ObjectExpression for a filter item, resolving dynamic destinations
 * that reference the route attribute to context.params[attr].
 */
const buildFilterObjectAST = (
  filterItem: Record<string, unknown>,
  dynamicRouteAttr?: string
): types.ObjectExpression => {
  const properties: types.ObjectProperty[] = []

  for (const [key, value] of Object.entries(filterItem)) {
    if (value === undefined) {
      continue
    }

    if (key === 'destination' && dynamicRouteAttr && ASTUtils.isUIDLDynamicReference(value)) {
      const content = (value as { content: { id: string } }).content
      properties.push(
        types.objectProperty(types.stringLiteral(key), createContextParamsAccess(content.id))
      )
    } else if (typeof value === 'string') {
      properties.push(types.objectProperty(types.stringLiteral(key), types.stringLiteral(value)))
    } else if (typeof value === 'number') {
      properties.push(types.objectProperty(types.stringLiteral(key), types.numericLiteral(value)))
    } else if (typeof value === 'boolean') {
      properties.push(types.objectProperty(types.stringLiteral(key), types.booleanLiteral(value)))
    } else if (value === null) {
      properties.push(types.objectProperty(types.stringLiteral(key), types.nullLiteral()))
    } else if (Array.isArray(value)) {
      properties.push(
        types.objectProperty(
          types.stringLiteral(key),
          types.arrayExpression(value.map((v) => ASTUtils.convertValueToLiteral(v)))
        )
      )
    } else if (typeof value === 'object') {
      properties.push(
        types.objectProperty(
          types.stringLiteral(key),
          ASTUtils.objectToObjectExpression(value as Record<string, unknown>)
        )
      )
    }
  }

  return types.objectExpression(properties)
}

// tslint:disable-next-line:no-any
const isSortKeyed = (properties: types.ObjectProperty[]): boolean =>
  properties.some(
    (property) =>
      (property.key.type === 'StringLiteral' && property.key.value === 'sorts') ||
      (property.key.type === 'Identifier' && property.key.name === 'sorts')
  )

/** The first list repeater inside a data-source node: the list its rows are fetched for. */
// tslint:disable-next-line:no-any
const findListRepeater = (node: any): Record<string, any> | undefined => {
  // tslint:disable-next-line:no-any
  const visit = (current: any): Record<string, any> | undefined => {
    if (!current || typeof current !== 'object') {
      return undefined
    }
    if (current.type === 'cms-list-repeater') {
      return current.content ?? {}
    }
    const content = current.content
    const children = [
      ...(Array.isArray(content?.children) ? content.children : []),
      ...(content?.nodes && typeof content.nodes === 'object' ? Object.values(content.nodes) : []),
    ]
    for (const child of children) {
      const found = visit(child)
      if (found !== undefined) {
        return found
      }
    }
    return undefined
  }
  return visit(node)
}

/**
 * The order a list's page fetch carries, in what tells it apart from another
 * list's fetch with the same params (`claimParamsPropKey`): the column the
 * editor fixed, or a sort the visitor picks at the values they start with.
 */
const prefetchOrderOf = (
  // tslint:disable-next-line:no-any
  repeater: Record<string, any> | undefined,
  sort: RepeaterSort
): unknown =>
  sort.fixed ??
  (sort.dynamic && sort.starting
    ? {
        sort: repeater?.sort,
        sortDirection: repeater?.sortDirection ?? null,
        starting: sort.starting,
      }
    : undefined)

export const extractDataSourceIntoGetStaticProps = (
  node: UIDLDataSourceItemNode | UIDLDataSourceListNode,
  dataSources: Record<string, UIDLDataSource>,
  componentChunk: ChunkDefinition,
  getStaticPropsChunk: any,
  chunks: any[],
  extractedResources: GeneratorOptions['extractedResources'],
  dependencies: Record<string, any>,
  dynamicRouteAttr?: string,
  folderPath?: string[],
  transformOptions: EntityTransformOptions = {},
  // What the read hands the module after its params: `{ as: 'visitor' }` on
  // every page but an admin page only trusted readers open (see
  // `RouteUtils.pageDataReadArguments`).
  readArguments: () => types.Expression[] = () => [],
  // The page's states: a list sorted by one is fetched by the value it starts at.
  stateDefinitions?: Record<string, UIDLStateDefinition>
): { success: boolean; chunk?: any } => {
  try {
    // Validate node content
    const contentValidation = validateNodeContent(node.content)
    if (!contentValidation.isValid) {
      return { success: false }
    }

    const { resourceDefinition } = node.content
    const resourceValidation = validateResourceDefinition(resourceDefinition)
    if (!resourceValidation.isValid) {
      return { success: false }
    }

    const { dataSourceId, tableName, dataSourceType } = resourceDefinition

    if (!dataSources || typeof dataSources !== 'object') {
      return { success: false }
    }

    const dataSource = dataSources[dataSourceId]
    if (!dataSource) {
      return { success: false }
    }

    const configValidation = validateDataSourceConfig(dataSource)
    if (!configValidation.isValid) {
      return { success: false }
    }

    if (!componentChunk.meta || !componentChunk.meta.nodesLookup) {
      return { success: false }
    }

    // Generate prop key using renderPropIdentifier and resource ID for uniqueness
    // This ensures each DataProvider instance gets its own fetch and initialData even when
    // multiple instances share the same renderPropIdentifier but have different params (sorts, filters)
    const renderPropIdentifier = node.content?.renderPropIdentifier
    // tslint:disable-next-line:no-any
    const resourceId = (node.content?.resource as any)?.id

    // Always generate a unique base key from dataSourceId and tableName
    const sanitizedDsName = StringUtils.dashCaseToCamelCase(
      sanitizeFileName(dataSource.name || dataSourceId)
    )
    const sanitizedTableName = StringUtils.dashCaseToCamelCase(
      sanitizeFileName(tableName || 'data')
    )
    const baseKey = `${sanitizedDsName}_${sanitizedTableName}_data`

    let resourcePropKey: string
    if (renderPropIdentifier && resourceId) {
      // Include resource ID to differentiate between same renderProp but different params
      const sanitizedResourceId = StringUtils.dashCaseToCamelCase(
        sanitizeFileName(resourceId).replace(/^TQ_/, '')
      )
      resourcePropKey = `${renderPropIdentifier}_${sanitizedResourceId}`
    } else {
      // Use base key for uniqueness (even if renderPropIdentifier exists, base key ensures uniqueness across different data sources)
      resourcePropKey = baseKey
    }
    // tslint:disable-next-line:no-any
    const nodeResource = (node.content as any).resource
    const repeater = findListRepeater(node)
    const repeaterSort = readRepeaterSort(repeater?.sort, repeater?.sortDirection, stateDefinitions)
    const propKey = claimParamsPropKey(
      componentChunk,
      resourcePropKey,
      nodeResource,
      prefetchOrderOf(repeater, repeaterSort)
    )

    // Find matching JSX nodes for this data source
    // Strategy depends on whether we have a unique resource ID:
    // - With resource ID: each UIDL node updates ONE JSX element (unique data per element)
    // - Without resource ID: one UIDL node can update ALL matching JSX elements (shared data)
    const hasUniqueResourceId = !!resourceId
    const matchingJsxNodes: types.JSXElement[] = []

    // Helper function to recursively traverse the AST and find matching JSX elements
    const traverseAST = (astNode: any) => {
      // Stop all traversal once we found a match with unique resource ID
      if (hasUniqueResourceId && matchingJsxNodes.length > 0) {
        return
      }

      if (!astNode || typeof astNode !== 'object') {
        return
      }

      if (astNode.type === 'JSXElement') {
        const jsxElement = astNode as types.JSXElement
        const attrs = jsxElement.openingElement.attributes

        const resourceDefAttr = attrs.find(
          (attr) =>
            (attr as any).type === 'JSXAttribute' &&
            (attr as types.JSXAttribute).name.name === 'resourceDefinition'
        ) as types.JSXAttribute | undefined

        const nameAttr = attrs.find(
          (attr) =>
            (attr as any).type === 'JSXAttribute' &&
            (attr as types.JSXAttribute).name.name === 'name'
        ) as types.JSXAttribute | undefined

        const paramsAttr = attrs.find(
          (attr) =>
            (attr as any).type === 'JSXAttribute' &&
            (attr as types.JSXAttribute).name.name === 'params'
        ) as types.JSXAttribute | undefined

        // Check if this node already has initialData - if so, skip it
        const hasInitialData = attrs.some(
          (attr) => (attr as types.JSXAttribute).name?.name === 'initialData'
        )

        if (
          !hasInitialData &&
          resourceDefAttr &&
          resourceDefAttr.value &&
          resourceDefAttr.value.type === 'JSXExpressionContainer'
        ) {
          const expr = resourceDefAttr.value.expression
          if (expr.type === 'ObjectExpression') {
            const props = expr.properties as types.ObjectProperty[]
            // tslint:disable-next-line:no-any
            const idProp = props.find((p: any) => p.key?.value === 'dataSourceId')
            // tslint:disable-next-line:no-any
            const idValue = (idProp as any)?.value?.value

            // tslint:disable-next-line:no-any
            const tableNameProp = props.find((p: any) => p.key?.value === 'tableName')
            // tslint:disable-next-line:no-any
            const tableNameValue = (tableNameProp as any)?.value?.value

            // Match by name attribute to ensure we get the right renderPropIdentifier
            let nameMatches = true
            if (renderPropIdentifier && nameAttr && nameAttr.value) {
              nameMatches = false
              if (nameAttr.value.type === 'StringLiteral') {
                nameMatches = nameAttr.value.value === renderPropIdentifier
              } else if (nameAttr.value.type === 'JSXExpressionContainer') {
                const nameExpr = nameAttr.value.expression
                if (nameExpr.type === 'StringLiteral') {
                  nameMatches = nameExpr.value === renderPropIdentifier
                }
              }
            }

            // Check if params match (for nodes with the same renderPropIdentifier but different params)
            // We only compare simple numeric params that affect data fetching (limit, page, perPage)
            // Other params like queryColumns are handled by pagination plugin and don't affect matching
            // tslint:disable-next-line:no-any
            const nodeResourceParams = (node.content as any).resource?.params || {}
            let paramsMatch = true

            // Extract numeric params from JSX that affect data fetching
            const jsxLimitParams: Record<string, number | undefined> = {}
            let jsxHasParams = false

            if (
              paramsAttr &&
              paramsAttr.value &&
              paramsAttr.value.type === 'JSXExpressionContainer'
            ) {
              jsxHasParams = true
              const paramsExpr = paramsAttr.value.expression
              let objExpr: types.ObjectExpression | null = null

              // Handle useMemo wrapper
              if (
                paramsExpr.type === 'CallExpression' &&
                (paramsExpr.callee as any).name === 'useMemo'
              ) {
                const memoArgs = paramsExpr.arguments
                if (memoArgs.length > 0 && memoArgs[0].type === 'ArrowFunctionExpression') {
                  const arrowFunc = memoArgs[0] as types.ArrowFunctionExpression
                  if (arrowFunc.body.type === 'ObjectExpression') {
                    objExpr = arrowFunc.body as types.ObjectExpression
                  }
                }
              } else if (paramsExpr.type === 'ObjectExpression') {
                // Direct object expression (before useMemo wrapping)
                objExpr = paramsExpr as types.ObjectExpression
              }

              if (objExpr) {
                objExpr.properties.forEach((prop: any) => {
                  if (prop.type === 'ObjectProperty') {
                    let key: string | undefined
                    if (prop.key.type === 'Identifier') {
                      key = prop.key.name
                    } else if (prop.key.type === 'StringLiteral') {
                      key = prop.key.value
                    }

                    // Only extract limit param - this is what differentiates data fetches
                    if (key === 'limit' && prop.value.type === 'NumericLiteral') {
                      jsxLimitParams[key] = prop.value.value
                    }
                  }
                })
              }
            }

            // Extract limit from resource params
            const resourceLimit =
              nodeResourceParams.limit?.type === 'static'
                ? nodeResourceParams.limit.content
                : undefined

            // Compare limit params - this determines if data fetches are equivalent
            const jsxLimit = jsxLimitParams.limit
            if (jsxLimit !== undefined || resourceLimit !== undefined) {
              // If either has limit, both must have the same limit value
              paramsMatch = jsxLimit === resourceLimit
            } else if (!jsxHasParams && Object.keys(nodeResourceParams).length > 0) {
              // JSX has no params but resource has params - check if resource only has non-limit params
              // If resource has limit, no match; otherwise match
              paramsMatch = resourceLimit === undefined
            } else if (jsxHasParams && Object.keys(nodeResourceParams).length === 0) {
              // JSX has params but resource doesn't - check if JSX only has non-limit params
              // If JSX has limit, no match; otherwise match
              paramsMatch = jsxLimit === undefined
            }
            // else: both don't have params or both have equivalent limit - match

            // Collect matching nodes that don't have initialData yet and have matching params
            if (
              idValue === dataSourceId &&
              tableNameValue === tableName &&
              nameMatches &&
              paramsMatch
            ) {
              matchingJsxNodes.push(jsxElement)
              // If we have a unique resource ID, stop after finding the first match
              // Otherwise, collect all matching nodes
              if (hasUniqueResourceId) {
                return
              }
            }
          }
        }
      }

      // Recursively traverse all properties (unless we already found a match with unique resource ID)
      if (!hasUniqueResourceId || matchingJsxNodes.length === 0) {
        for (const key in astNode) {
          if (astNode.hasOwnProperty(key)) {
            const value = astNode[key]
            if (Array.isArray(value)) {
              value.forEach((item) => traverseAST(item))
            } else if (typeof value === 'object') {
              traverseAST(value)
            }
          }
        }
      }
    }

    // Traverse the entire component AST content
    traverseAST(componentChunk.content)

    // Even if all JSX nodes already have initialData, we should still add the fetch to getStaticProps
    // This handles cases where multiple data-source-list nodes share the same renderPropIdentifier
    // but have different params (e.g., one with limit, one without)
    const nodesToUpdate: types.JSXElement[] = matchingJsxNodes

    // Check if filters have dynamic destinations (can't use initialData in this case)
    // tslint:disable-next-line:no-any
    const resourceParamsForFilters = (node.content as any).resource?.params || {}
    const nodeFilters = resourceParamsForFilters.filters?.content || []
    const hasDynamicFilterDestinations = collectFilterLeafConditions(nodeFilters).some((f: any) =>
      ASTUtils.isUIDLDynamicReference(f?.destination)
    )

    // Update all target JSX nodes with initialData (only those that don't already have it)
    for (const jsxNode of nodesToUpdate) {
      // For SSR/SSG with initialData, rename 'children' to 'renderSuccess'
      const childrenAttrIndex = jsxNode.openingElement.attributes.findIndex(
        (attr) => (attr as types.JSXAttribute).name?.name === 'children'
      )

      if (childrenAttrIndex !== -1) {
        const childrenAttr = jsxNode.openingElement.attributes[
          childrenAttrIndex
        ] as types.JSXAttribute
        const renderSuccessAttr = types.jsxAttribute(
          types.jsxIdentifier('renderSuccess'),
          childrenAttr.value
        )
        jsxNode.openingElement.attributes[childrenAttrIndex] = renderSuccessAttr
      }

      // Remove existing initialData and persistDataDuringLoading attributes to avoid duplicates
      jsxNode.openingElement.attributes = jsxNode.openingElement.attributes.filter(
        (attr) =>
          (attr as types.JSXAttribute).name?.name !== 'initialData' &&
          (attr as types.JSXAttribute).name?.name !== 'persistDataDuringLoading'
      )

      // Only add initialData if filters don't have dynamic destinations
      // (dynamic destinations can't be resolved at build time, so initialData would be incorrect)
      if (!hasDynamicFilterDestinations) {
        const initialDataAttr = types.jsxAttribute(
          types.jsxIdentifier('initialData'),
          types.jsxExpressionContainer(
            types.memberExpression(types.identifier('props'), types.identifier(propKey))
          )
        )
        jsxNode.openingElement.attributes.push(initialDataAttr)
      }

      // Add persistDataDuringLoading={true}
      const persistDataAttr = types.jsxAttribute(
        types.jsxIdentifier('persistDataDuringLoading'),
        types.jsxExpressionContainer(types.booleanLiteral(true))
      )
      jsxNode.openingElement.attributes.push(persistDataAttr)
    }
    // End of target node processing

    // Generate safe file name for the fetcher
    const fileName = generateSafeFileName(dataSourceType, tableName || 'data', dataSourceId)

    if (!fileName || fileName === 'unknown') {
      return { success: false }
    }

    // Generate fetcher code with core function
    let fetcherCode: string
    try {
      fetcherCode = generateDataSourceFetcherWithCore(
        dataSource,
        tableName || '',
        false,
        transformOptions
      )
    } catch (error) {
      // tslint:disable-next-line:no-console
      console.error(`Failed to generate fetcher for ${dataSourceType} (${dataSourceId}):`, error)
      return { success: false }
    }

    // Ensure extracted resources object exists
    if (!extractedResources || typeof extractedResources !== 'object') {
      return { success: false }
    }

    // Add the fetcher to utils folder (for server-side use)
    // Use a unique key to avoid conflicts with API routes
    extractedResources[`utils/${fileName}`] = {
      fileName,
      fileType: FileType.JS,
      path: ['utils', 'data-sources'],
      content: fetcherCode,
    }

    // Add dependency for the fetcher
    const fetcherImportName = StringUtils.dashCaseToCamelCase(fileName)
    // Relative path from the page back to the project root. `folderPath` holds
    // the subfolders WITHIN pages/ (e.g. ['admin'] for pages/admin/X.js), so
    // the pages/ folder itself has to be counted too — which is exactly what
    // the shared helper does (see `generatePageDependenciesPrefix`).
    const relativePrefix = GenericUtils.generatePageToRootPrefix({ folderPath })
    dependencies[fetcherImportName] = {
      type: 'local',
      path: `${relativePrefix}utils/data-sources/${fileName}`,
    }

    // Build params object from resource params
    // tslint:disable-next-line:no-any
    const resourceParams = (node.content as any).resource?.params || {}
    const paramsProperties: types.ObjectProperty[] = []

    // tslint:disable-next-line:no-any
    Object.entries(resourceParams).forEach(([key, value]: [string, any]) => {
      if (value.type === 'static') {
        let astValue: any

        if (value.content === null || value.content === undefined) {
          // Skip null/undefined values entirely
          return
        } else if (Array.isArray(value.content)) {
          // Filter out null/undefined values from the array
          const validItems = value.content.filter(
            (item: any) => item !== null && item !== undefined
          )

          // Skip the array entirely if it's empty or only had null values
          if (validItems.length === 0) {
            return
          }

          // For sorts, filters, and queryColumns, stringify the array for consistency with API handler
          if (key === 'sorts' || key === 'filters' || key === 'queryColumns') {
            let itemsToProcess = validItems
            if (key === 'filters') {
              // Keep filter conditions that are either static or route-resolvable
              // (via dynamicRouteAttr) and drop the ones with unresolvable dynamic
              // destinations. Pruned through the tree so a condition nested in a
              // group is judged on its own destination, and an `or` group keeps
              // its shape on the way to the data source.
              itemsToProcess = pruneFilterTree(validItems, (item: any) => {
                if (!ASTUtils.isUIDLDynamicReference(item?.destination)) {
                  return true
                }
                if (dynamicRouteAttr) {
                  return isFilterDestinationRouteResolvable(item.destination, dynamicRouteAttr)
                }
                return false
              })
              if (itemsToProcess.length === 0) {
                return
              }
            }

            const hasRouteResolvableFilters =
              key === 'filters' &&
              dynamicRouteAttr &&
              collectFilterLeafConditions(itemsToProcess).some(
                (item: any) =>
                  item &&
                  typeof item === 'object' &&
                  ASTUtils.isUIDLDynamicReference(item?.destination)
              )

            // Recurses through groups so a route-resolvable destination nested
            // inside one still gets its `context.params.*` AST instead of being
            // emitted as a raw UIDL dynamic-reference object.
            const buildFilterEntryAST = (item: any): types.Expression => {
              if (typeof item === 'string') {
                return types.stringLiteral(item)
              }
              if (typeof item === 'number') {
                return types.numericLiteral(item)
              }
              if (typeof item === 'boolean') {
                return types.booleanLiteral(item)
              }
              if (typeof item !== 'object' || item === null) {
                return types.nullLiteral()
              }
              if (item.type === 'group' && Array.isArray(item.children)) {
                return types.objectExpression([
                  types.objectProperty(types.identifier('type'), types.stringLiteral('group')),
                  types.objectProperty(
                    types.identifier('operator'),
                    types.stringLiteral(item.operator === 'or' ? 'or' : 'and')
                  ),
                  types.objectProperty(
                    types.identifier('children'),
                    types.arrayExpression(item.children.map(buildFilterEntryAST))
                  ),
                ])
              }
              if (hasRouteResolvableFilters && ASTUtils.isUIDLDynamicReference(item?.destination)) {
                return buildFilterObjectAST(item, dynamicRouteAttr)
              }
              return ASTUtils.objectToObjectExpression(item)
            }

            const arrayExpr = types.arrayExpression(itemsToProcess.map(buildFilterEntryAST))
            // Wrap in JSON.stringify()
            astValue = types.callExpression(
              types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
              [arrayExpr]
            )
          } else {
            // Handle other array values normally
            astValue = types.arrayExpression(
              validItems.map((item: any) => {
                if (typeof item === 'string') {
                  return types.stringLiteral(item)
                }
                if (typeof item === 'number') {
                  return types.numericLiteral(item)
                }
                if (typeof item === 'boolean') {
                  return types.booleanLiteral(item)
                }
                if (typeof item === 'object' && item !== null) {
                  // Handle object items (like sort/filter objects)
                  return ASTUtils.objectToObjectExpression(item)
                }
                return types.nullLiteral()
              })
            )
          }
        } else if (typeof value.content === 'string') {
          astValue = types.stringLiteral(value.content)
        } else if (typeof value.content === 'number') {
          astValue = types.numericLiteral(value.content)
        } else if (typeof value.content === 'boolean') {
          astValue = types.booleanLiteral(value.content)
        } else {
          // Skip other null-like values
          return
        }

        paramsProperties.push(types.objectProperty(types.stringLiteral(key), astValue))
      } else if (
        value.type === 'dynamic' &&
        dynamicRouteAttr &&
        isDynamicParamRouteResolvable(value, dynamicRouteAttr)
      ) {
        paramsProperties.push(
          types.objectProperty(
            types.stringLiteral(key),
            createContextParamsAccess(value.content.id)
          )
        )
      }
    })

    // The sort the list's repeater carries, when the resource names none — the
    // rows the page is pre-rendered with come in the order the list shows them
    // (the browser keeps them: the provider skips its first fetch). A sort the
    // visitor picks is fetched as they start with it, by the browser's own sort
    // expression (`buildStartingSortsValue`), and the list keeps the rows only
    // while the sort stays there (`seedPlainListWhileSortStarts`).
    if (!isSortKeyed(paramsProperties) && repeaterSort.fixed) {
      paramsProperties.push(
        types.objectProperty(
          types.stringLiteral('sorts'),
          types.callExpression(
            types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
            [
              types.arrayExpression([
                types.objectExpression([
                  types.objectProperty(
                    types.identifier('field'),
                    types.stringLiteral(repeaterSort.fixed.field)
                  ),
                  types.objectProperty(
                    types.identifier('order'),
                    types.stringLiteral(repeaterSort.fixed.order)
                  ),
                ]),
              ]),
            ]
          )
        )
      )
    } else if (!isSortKeyed(paramsProperties) && repeaterSort.dynamic && repeaterSort.starting) {
      paramsProperties.push(
        types.objectProperty(
          types.stringLiteral('sorts'),
          buildStartingSortsValue(repeaterSort.dynamic, repeaterSort.starting)
        )
      )
    }

    // getStaticProps runs once per language: the prefetch is for that language.
    if (transformOptions.localization !== undefined) {
      paramsProperties.push(buildServerLocaleParam())
    }

    const fetchCallExpression = types.callExpression(
      types.memberExpression(types.identifier(fetcherImportName), types.identifier('fetchData')),
      [types.objectExpression(paramsProperties), ...readArguments()]
    )

    const safeFetchExpression = createSafeFetchExpression(fetchCallExpression, propKey)

    // Get response value path (if specified)
    const responseMemberAST = node.content.valuePath
      ? ASTUtils.generateMemberExpressionASTFromPath([
          propKey,
          ...ASTUtils.parseValuePath(node.content.valuePath),
        ])
      : types.identifier(propKey)

    // Create or update getStaticProps chunk
    let tryBlock: types.TryStatement | null = null

    if (!getStaticPropsChunk) {
      tryBlock = types.tryStatement(
        types.blockStatement([
          types.returnStatement(
            types.objectExpression([
              types.objectProperty(
                types.identifier('props'),
                types.objectExpression([
                  types.objectProperty(types.identifier(propKey), responseMemberAST, false, false),
                ])
              ),
              types.objectProperty(
                types.identifier('revalidate'),
                types.numericLiteral(DATA_SOURCE_ISR_REVALIDATE_SECONDS)
              ),
            ])
          ),
        ]),
        types.catchClause(
          types.identifier('error'),
          types.blockStatement([
            types.expressionStatement(
              types.callExpression(
                types.memberExpression(types.identifier('console'), types.identifier('error')),
                [types.stringLiteral('Error in getStaticProps:'), types.identifier('error')]
              )
            ),
            // A live rebuild keeps the last good page; the build's empty page
            // carries the window, or it would stay empty until the next deploy.
            ASTBuilders.createRethrowFailedReadOutsideBuild('error'),
            types.returnStatement(
              types.objectExpression([
                types.objectProperty(types.identifier('props'), types.objectExpression([])),
                types.objectProperty(
                  types.identifier('revalidate'),
                  types.numericLiteral(DATA_SOURCE_ISR_REVALIDATE_SECONDS)
                ),
              ])
            ),
          ])
        )
      )

      getStaticPropsChunk = {
        name: 'getStaticProps',
        type: ChunkType.AST,
        fileType: FileType.JS,
        content: types.exportNamedDeclaration(
          types.functionDeclaration(
            types.identifier('getStaticProps'),
            [types.identifier('context')],
            types.blockStatement([tryBlock]),
            false,
            true
          )
        ),
        linkAfter: ['jsx-component'],
      }

      chunks.push(getStaticPropsChunk)
    } else {
      // Update existing getStaticProps
      const functionDeclaration = (getStaticPropsChunk.content as types.ExportNamedDeclaration)
        .declaration as types.FunctionDeclaration
      const functionBody = functionDeclaration.body.body
      tryBlock = functionBody.find(
        (subNode) => subNode.type === 'TryStatement'
      ) as types.TryStatement

      if (!tryBlock) {
        return { success: false }
      }
    }

    if (!tryBlock) {
      return { success: false }
    }

    // Ensure props include current data source
    const returnStatement: types.ReturnStatement = tryBlock.block.body.find(
      (subNode) => subNode.type === 'ReturnStatement'
    ) as types.ReturnStatement

    if (!returnStatement) {
      return { success: false }
    }

    const propsObject = (returnStatement.argument as types.ObjectExpression).properties.find(
      (property) => ((property as types.ObjectProperty).key as types.Identifier).name === 'props'
    ) as types.ObjectProperty

    const propsValue = propsObject.value as types.ObjectExpression

    // Check if propKey already exists in the parallel fetch metadata
    const parallelFetchMeta = getStaticPropsChunk.meta?.parallelFetchData as
      | ParallelFetchMeta
      | undefined
    const existingInFetchMeta = parallelFetchMeta?.names.includes(propKey)

    // Always ensure both the fetch and the prop are in sync
    if (!existingInFetchMeta) {
      // Add to parallel fetch metadata
      registerParallelFetch(getStaticPropsChunk, tryBlock, propKey, safeFetchExpression)

      // Check if prop exists in return object
      const existingProp = propsValue.properties.find(
        (prop) =>
          prop.type === 'ObjectProperty' &&
          prop.key.type === 'Identifier' &&
          (prop.key as types.Identifier).name === propKey
      )

      // Add prop if it doesn't exist
      if (!existingProp) {
        propsValue.properties.unshift(
          types.objectProperty(types.identifier(propKey), responseMemberAST, false, false)
        )
      }
    }

    return { success: true, chunk: getStaticPropsChunk }
  } catch (error) {
    return { success: false }
  }
}

interface ParallelFetchMeta {
  names: string[]
  expressions: types.Expression[]
  declaration?: types.VariableDeclaration
}

/**
 * The getStaticProps prop a provider's prefetch lands in: `resourcePropKey`,
 * suffixed when a provider with DIFFERENT params already holds it on this page.
 *
 * Every provider bound to the same table carries the same resource id
 * (`TQ_<source><table>`) and its own params, so the resource-derived key alone
 * gave a list limited to 10 rows and a text bound to the same source ONE
 * prefetch — whichever ran first. The other rendered its rows (`initialData`
 * skips the provider's own first fetch): every row in the limited list, or ten
 * where the text read the fifteenth. Providers with equal params still share
 * one key, and one fetch.
 */
const claimParamsPropKey = (
  componentChunk: ChunkDefinition,
  resourcePropKey: string,
  resource: { params?: Record<string, unknown> } | undefined,
  // The list's own sort rides on its prefetch too (`prefetchOrderOf`).
  prefetchOrder?: unknown
): string => {
  const meta = componentChunk.meta as { dataSourcePropKeyParams?: Record<string, string> }
  const claimed = meta.dataSourcePropKeyParams ?? (meta.dataSourcePropKeyParams = {})
  const signature = JSON.stringify([resource?.params ?? {}, prefetchOrder ?? null])

  let propKey = resourcePropKey
  for (let suffix = 2; claimed[propKey] !== undefined && claimed[propKey] !== signature; suffix++) {
    propKey = `${resourcePropKey}_${suffix}`
  }
  claimed[propKey] = signature
  return propKey
}

const createSafeFetchExpression = (
  fetchCallExpression: types.CallExpression,
  label: string
): types.Expression => {
  const errorIdentifier = types.identifier('error')

  const catchHandler = types.arrowFunctionExpression(
    [errorIdentifier],
    types.blockStatement([
      types.expressionStatement(
        types.callExpression(
          types.memberExpression(types.identifier('console'), types.identifier('error')),
          [types.stringLiteral(`Error fetching ${label}:`), errorIdentifier]
        )
      ),
      types.returnStatement(types.arrayExpression([])),
    ])
  )

  return types.callExpression(
    types.memberExpression(fetchCallExpression, types.identifier('catch')),
    [catchHandler]
  )
}

const registerParallelFetch = (
  getStaticPropsChunk: ChunkDefinition,
  tryBlock: types.TryStatement,
  propKey: string,
  expression: types.Expression
) => {
  if (!getStaticPropsChunk.meta) {
    getStaticPropsChunk.meta = {}
  }

  const meta =
    (getStaticPropsChunk.meta.parallelFetchData as ParallelFetchMeta) ??
    ((getStaticPropsChunk.meta.parallelFetchData = {
      names: [],
      expressions: [],
    }) as ParallelFetchMeta)

  meta.names.push(propKey)
  meta.expressions.push(expression)

  updateParallelFetchStatement(tryBlock, meta)
}

const updateParallelFetchStatement = (tryBlock: types.TryStatement, meta: ParallelFetchMeta) => {
  if (meta.declaration) {
    const existingIndex = tryBlock.block.body.indexOf(meta.declaration)
    if (existingIndex !== -1) {
      tryBlock.block.body.splice(existingIndex, 1)
    }
  }

  const promiseAllCall = types.awaitExpression(
    types.callExpression(
      types.memberExpression(types.identifier('Promise'), types.identifier('all')),
      [types.arrayExpression(meta.expressions.map((expression) => expression))]
    )
  )

  const arrayPattern = types.arrayPattern(meta.names.map((name) => types.identifier(name)))

  meta.declaration = types.variableDeclaration('const', [
    types.variableDeclarator(arrayPattern, promiseAllCall),
  ])

  tryBlock.block.body.unshift(meta.declaration)
}
