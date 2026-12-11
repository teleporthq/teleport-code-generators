import type {
  BoundHtmlSource,
  ProjectBoundHtmlTrust,
  ProjectUIDL,
  UIDLAuthentication,
} from '@teleporthq/teleport-types'
import { FORUM_TABLES } from './content-tables'
import { bareTableName, componentNamesOf, renderedComponentOf } from './data-exposure'
import { CUSTOMER_RECORD_TABLES, resolveStaffRoles } from './table-access'
import { getRepeatIteratorNameAndKey } from './uidl-utils'

/**
 * Bound HTML — an HTML element, a rich text or a Markdown block whose value is
 * bound to data — is injected into the page as markup. Content the site's team
 * wrote (a blog post, a custom page, a product description, a CMS entry, a row
 * of the team's own table) renders exactly as written, scripts and embeds
 * included, as it always has. Content a site visitor may have written (a forum
 * post, a comment, a review, an order, a profile, any column a workflow a
 * visitor can start writes) goes through the sanitizer the page carries
 * (`bound-html-sanitizer.ts` in teleport-plugin-common), and so does a value
 * whose origin cannot be traced (a state, a URL parameter, an expression).
 *
 * The origin is traced at export time: a binding reads its data provider (a
 * table, a CMS resource), the details page's row, a state seeded from a table,
 * or a prop — and a component's prop is traced through every instance the
 * project renders.
 */

type AnyRecord = Record<string, unknown>

const isRecord = (value: unknown): value is AnyRecord =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const staticString = (value: unknown): string | null => {
  const content = isRecord(value) && value.type === 'static' ? value.content : value
  return typeof content === 'string' && content.length > 0 ? content : null
}

/**
 * Customer records the site's team writes, not its visitors: the assistant's
 * knowledge base, the bookable units and the booking settings, the
 * automations and the newsletter's issues.
 */
const TEAM_WRITTEN_RECORD_TABLES = new Set([
  'teleport_ai_chat_knowledge_sources',
  'teleport_ai_chat_documents',
  'teleport_booking_units',
  'teleport_booking_settings',
  'teleport_automations',
  'teleport_newsletter_issues',
])

/**
 * The built-in tables a visitor writes, every column: the customers' own
 * records (orders, carts, reviews, comments, bookings, accounts, what they told
 * the assistant — `TableAccess.CUSTOMER_RECORD_TABLES`) and the forum's.
 */
export const VISITOR_WRITTEN_TABLES: ReadonlyArray<string> = [
  ...CUSTOMER_RECORD_TABLES.filter((table) => !TEAM_WRITTEN_RECORD_TABLES.has(table)),
  ...Object.keys(FORUM_TABLES).map((key) => FORUM_TABLES[key as keyof typeof FORUM_TABLES]),
]

const CRON_TRIGGER = 'event-cron-triggered'

/**
 * Whether a visitor's request can make the route of a workflow (or a custom
 * node) run: every route but a staff-only one and the crons. A webhook carries
 * an outside sender's words and an automation the event's details, so both
 * count as a visitor's.
 */
const visitorCanRun = (owner: AnyRecord, staffRoles: Set<string>): boolean => {
  const trigger = isRecord(owner.trigger) ? owner.trigger.type : undefined
  if (trigger === CRON_TRIGGER) {
    return false
  }
  const protection = isRecord(owner.protection) ? owner.protection : null
  if (protection && protection.requiresAuth === true) {
    const roles = Array.isArray(protection.allowedRoles) ? protection.allowedRoles : []
    return !(roles.length > 0 && roles.every((role) => staffRoles.has(String(role))))
  }
  return true
}

const columnName = (value: unknown): string | null => {
  const name = typeof value === 'string' ? value.replace(/["'`]/g, '').trim().toLowerCase() : ''
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : null
}

/** The columns a create or update step writes; null when it does not say. */
const mappedColumns = (mappings: unknown): string[] | null => {
  const names = Array.isArray(mappings)
    ? mappings.map((mapping) =>
        isRecord(mapping) ? mapping.column || mapping.name || mapping.field : null
      )
    : isRecord(mappings)
    ? Object.keys(mappings)
    : []
  const columns = names.map(columnName).filter((name): name is string => !!name)
  return columns.length > 0 ? columns : null
}

/** A statement's text with every parenthesised part taken out. */
const withoutParentheses = (text: string): string => {
  let out = ''
  let depth = 0
  for (const char of text) {
    if (char === '(') {
      depth++
    } else if (char === ')') {
      depth = Math.max(0, depth - 1)
    } else if (depth === 0) {
      out += char
    }
  }
  return out
}

/** The tables (and columns, when it names them) an SQL text inserts into or updates. */
const sqlWrites = (sql: string): Array<{ table: string; columns: string[] | null }> => {
  const writes: Array<{ table: string; columns: string[] | null }> = []
  const insert = /\binsert\s+into\s+([\w."`]+)\s*(\(([^)]*)\))?/gi
  let match = insert.exec(sql)
  while (match) {
    const columns = match[3]
      ? match[3]
          .split(',')
          .map(columnName)
          .filter((name): name is string => !!name)
      : []
    writes.push({ table: bareTableName(match[1]), columns: columns.length > 0 ? columns : null })
    match = insert.exec(sql)
  }
  const update =
    /\bupdate\s+([\w."`]+)\s+set\s+([\s\S]*?)(?=\bwhere\b|\breturning\b|\bfrom\b|;|$)/gi
  match = update.exec(sql)
  while (match) {
    const columns = withoutParentheses(match[2])
      .split(',')
      .map((assignment) => columnName(assignment.split('=')[0]))
      .filter((name): name is string => !!name)
    writes.push({ table: bareTableName(match[1]), columns: columns.length > 0 ? columns : null })
    match = update.exec(sql)
  }
  return writes
}

/**
 * By bare table name, the columns a site visitor writes (`'*'`: all of them):
 * the built-in visitor tables, and whatever a create, update or SQL step of a
 * workflow or custom node a visitor can start writes.
 */
export const resolveVisitorColumns = (
  workflows: ProjectUIDL['workflows'] | undefined,
  auth?: UIDLAuthentication | null
): Record<string, string[] | '*'> => {
  const columns: Record<string, string[] | '*'> = {}
  const add = (table: string, written: string[] | null) => {
    const key = bareTableName(table)
    const known = columns[key]
    if (!key || known === '*') {
      return
    }
    columns[key] = written ? Array.from(new Set((known || []).concat(written))) : '*'
  }
  VISITOR_WRITTEN_TABLES.forEach((table) => add(table, null))

  const staffRoles = new Set(resolveStaffRoles(auth))
  const valuesOf = (record: unknown): unknown[] =>
    isRecord(record) ? Object.keys(record).map((key) => record[key]) : []
  const owners = [
    ...valuesOf(workflows && workflows.workflows),
    ...valuesOf(workflows && workflows.customNodes),
  ]
  owners.forEach((owner) => {
    if (!isRecord(owner) || !Array.isArray(owner.nodes) || !visitorCanRun(owner, staffRoles)) {
      return
    }
    owner.nodes.forEach((node) => {
      const config = isRecord(node) && isRecord(node.config) ? node.config : null
      if (!config) {
        return
      }
      if (node.type === 'data-create-item' || node.type === 'data-update-item') {
        const table = staticString(config.tableName)
        if (table) {
          add(table, mappedColumns(config.columnMappings))
        }
      } else if (node.type === 'data-raw-query') {
        const sql = staticString(config.query)
        if (sql) {
          sqlWrites(sql).forEach((write) => add(write.table, write.columns))
        }
      }
    })
  })
  return columns
}

/* ------------------------------------------------------------------------ */
/* Tracing a binding                                                         */
/* ------------------------------------------------------------------------ */

/** What a binding can read where it sits, in a page or a component. */
export interface BoundHtmlScope {
  trust: ProjectBoundHtmlTrust
  /** The page's or component's props, by name. */
  props: Record<string, BoundHtmlSource[]>
  /** Where a prop the map does not name comes from. */
  unknownProp: BoundHtmlSource[]
  /** The states seeded from a table, by state id. */
  states: Record<string, BoundHtmlSource[]>
  /** The enclosing repeater's or data provider's item (a `local` reference). */
  local?: BoundHtmlSource[]
  /** The enclosing data provider's item (a `ctx` reference). */
  ctx?: BoundHtmlSource[]
  /** A details page's row: what a `local` or `ctx` reference outside any provider reads. */
  details?: BoundHtmlSource[]
  /** The render-prop and iterator names in scope (`params` for a CMS list's rows). */
  named: Record<string, BoundHtmlSource[]>
}

/** Deep enough to name a column under an array or an object; a cycle stops here. */
const MAX_PATH = 6

const extend = (sources: BoundHtmlSource[], path: unknown[]): BoundHtmlSource[] => {
  const segments = path.map(String)
  return sources.map((source) =>
    typeof source === 'string'
      ? source
      : { table: source.table, path: [...source.path, ...segments].slice(0, MAX_PATH) }
  )
}

const tableSources = (table: string | null): BoundHtmlSource[] =>
  table ? [{ table, path: [] }] : ['trusted']

/** A CMS resource's rows: a table's when it reads one, else the CMS's own (the team's) content. */
export const resourceSources = (
  trust: ProjectBoundHtmlTrust,
  resource: unknown
): BoundHtmlSource[] => {
  if (!isRecord(resource)) {
    return ['untrusted']
  }
  const params = isRecord(resource.params) ? resource.params : {}
  const id = typeof resource.id === 'string' ? resource.id : ''
  return tableSources(staticString(params.tableName) || trust.resourceTables[id] || null)
}

/** A data provider's rows: its table's. */
export const dataSourceSources = (definition: unknown): BoundHtmlSource[] =>
  tableSources(isRecord(definition) ? staticString(definition.tableName) : null)

/** What a dynamic reference reads, its own path included. */
export const sourcesOfReference = (
  scope: BoundHtmlScope,
  reference: unknown
): BoundHtmlSource[] => {
  const content = isRecord(reference) && isRecord(reference.content) ? reference.content : null
  if (!content) {
    return ['untrusted']
  }
  const refPath = Array.isArray(content.refPath) ? content.refPath : []
  const id = String(content.id)
  switch (content.referenceType) {
    case 'prop':
      return Object.prototype.hasOwnProperty.call(scope.props, id)
        ? extend(scope.props[id], refPath)
        : scope.unknownProp
    case 'local':
    case 'ctx': {
      const item = content.referenceType === 'local' ? scope.local : scope.ctx
      const read = item || scope.details
      return read ? extend(read, refPath) : ['untrusted']
    }
    case 'state':
      return scope.states[id] ? extend(scope.states[id], refPath) : ['untrusted']
    case 'locale':
      return ['trusted']
    default:
      return ['untrusted']
  }
}

/** What an attribute's or a child's value reads: a typed value is the team's. */
export const sourcesOfAttribute = (scope: BoundHtmlScope, value: unknown): BoundHtmlSource[] => {
  if (!isRecord(value)) {
    return ['trusted']
  }
  if (value.type === 'dynamic') {
    return sourcesOfReference(scope, value)
  }
  if (value.type === 'raw' && isRecord(value.dynamic)) {
    return sourcesOfReference(scope, value.dynamic)
  }
  if (value.type === 'expr') {
    return expressionSources(scope, value.content)
  }
  return value.type === 'object' ? ['untrusted'] : ['trusted']
}

/** Names an expression reads that hold no data: the language's own and JavaScript's built-ins. */
const EXPRESSION_WORDS = new Set([
  'Array',
  'Boolean',
  'Date',
  'Infinity',
  'JSON',
  'Math',
  'NaN',
  'Number',
  'Object',
  'String',
  'break',
  'case',
  'catch',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'of',
  'return',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
])

const IDENTIFIER = '[A-Za-z_$][\\w$]*'

/** The names an expression declares for itself (a function's parameters, its variables). */
const declaredNames = (code: string): Set<string> => {
  const names = new Set<string>()
  const lists = [
    new RegExp(`\\b(?:var|let|const)\\s+(${IDENTIFIER})`, 'g'),
    new RegExp(`\\bcatch\\s*\\(\\s*(${IDENTIFIER})`, 'g'),
    new RegExp(`\\bfunction\\s*(?:${IDENTIFIER})?\\s*\\(([^)]*)\\)`, 'g'),
    /\(([^()]*)\)\s*=>/g,
    new RegExp(`(${IDENTIFIER})\\s*=>`, 'g'),
  ]
  lists.forEach((pattern) => {
    let match = pattern.exec(code)
    while (match) {
      match[1].split(',').forEach((name) => {
        const trimmed = name.trim()
        if (trimmed) {
          names.add(trimmed)
        }
      })
      match = pattern.exec(code)
    }
  })
  return names
}

/**
 * What a JavaScript expression reads (`block`, `props.teleportPage?.blocks`,
 * `row?.gallery || []`): every name it reads that holds data must be traced —
 * a prop, or a provider's or repeater's item in scope. Anything else (a state,
 * a global) makes it untraced; literals alone are the team's.
 */
export const expressionSources = (
  scope: BoundHtmlScope,
  expression: unknown
): BoundHtmlSource[] => {
  if (typeof expression !== 'string' || !expression.trim()) {
    return ['untrusted']
  }
  // `row?.['gallery']` reads as `row.gallery`; then no string's words count as names.
  const code = expression
    .replace(/\??\.?\[\s*(['"])([A-Za-z_$][\w$]*)\1\s*\]/g, '.$2')
    .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""')
  const declared = declaredNames(code)
  const chain = new RegExp(`(^|[^\\w$.?])(${IDENTIFIER})((?:\\s*\\??\\.\\s*${IDENTIFIER})*)`, 'g')
  const sources: BoundHtmlSource[] = []
  let match = chain.exec(code)
  while (match) {
    const root = match[2]
    const path = match[3]
      .split('.')
      .map((segment) => segment.replace(/[?\s]/g, ''))
      .filter((segment) => segment.length > 0)
    if (EXPRESSION_WORDS.has(root) || declared.has(root)) {
      // Holds no data of its own.
    } else if (root === 'props' && path.length > 0) {
      sources.push(
        ...sourcesOfReference(scope, {
          content: { referenceType: 'prop', id: path[0], refPath: path.slice(1) },
        })
      )
    } else if (scope.named[root]) {
      sources.push(...extend(scope.named[root], path))
    } else {
      return ['untrusted']
    }
    match = chain.exec(code)
  }
  // Reading no data at all, it is literals the team typed.
  return sources.length > 0 ? sources : ['trusted']
}

/** The store's and the blog's own lists a CMS repeater can iterate. */
const TEAM_LIST_SOURCES = new Set([
  'ecommerce',
  'ecommerceCategories',
  'blogCategories',
  'helpCategories',
  'bookingCategories',
])

/** The rows a CMS list repeater iterates (`source`, `params` by default). */
export const repeaterSources = (scope: BoundHtmlScope, source: unknown): BoundHtmlSource[] => {
  const name = typeof source === 'string' ? source : 'params'
  return TEAM_LIST_SOURCES.has(name) ? ['trusted'] : expressionSources(scope, name)
}

/** The scope inside a node that brings its own rows into scope, or null for any other node. */
export const innerScope = (
  type: unknown,
  content: AnyRecord,
  scope: BoundHtmlScope
): BoundHtmlScope | null => {
  const named = (name: unknown, sources: BoundHtmlSource[]) =>
    typeof name === 'string' && name ? { ...scope.named, [name]: sources } : scope.named
  switch (type) {
    case 'data-source-list':
    case 'data-source-item': {
      const rows = dataSourceSources(content.resourceDefinition)
      return {
        ...scope,
        local: rows,
        ctx: rows,
        named: named(content.renderPropIdentifier, rows),
      }
    }
    case 'cms-item': {
      const rows = resourceSources(scope.trust, content.resource)
      return { ...scope, local: rows, named: named(content.renderPropIdentifier, rows) }
    }
    case 'cms-list':
      return { ...scope, named: named('params', resourceSources(scope.trust, content.resource)) }
    case 'cms-list-repeater': {
      const rows = repeaterSources(scope, content.source)
      return {
        ...scope,
        local: rows,
        ctx: rows,
        named: named(content.renderPropIdentifier, rows),
      }
    }
    case 'repeat': {
      const { iteratorName } = getRepeatIteratorNameAndKey(
        isRecord(content.meta) ? (content.meta as never) : {}
      )
      const rows = sourcesOfAttribute(scope, content.dataSource)
      return { ...scope, local: rows, named: named(iteratorName, rows) }
    }
    default:
      return null
  }
}

const isTrustedSource = (trust: ProjectBoundHtmlTrust, source: BoundHtmlSource): boolean => {
  if (source === 'trusted') {
    return true
  }
  if (source === 'untrusted') {
    return false
  }
  const written = trust.visitorColumns[bareTableName(source.table)]
  if (!written) {
    return true
  }
  if (written === '*') {
    return false
  }
  // The column: the first segment that is not an array position.
  const column = source.path.find((segment) => !/^\d+$/.test(segment))
  return !!column && written.indexOf(column.toLowerCase()) === -1
}

/** Whether a bound value is the team's own content, to inject as written. */
export const isTrustedHtml = (trust: ProjectBoundHtmlTrust, sources: BoundHtmlSource[]): boolean =>
  sources.length > 0 && sources.every((source) => isTrustedSource(trust, source))

const statesSeededFromTables = (stateDefinitions: unknown): Record<string, BoundHtmlSource[]> => {
  const states: Record<string, BoundHtmlSource[]> = {}
  if (!isRecord(stateDefinitions)) {
    return states
  }
  Object.keys(stateDefinitions).forEach((key) => {
    const definition = stateDefinitions[key]
    const binding = isRecord(definition) ? definition.dataSourceBinding : null
    const refPath = isRecord(binding) && Array.isArray(binding.refPath) ? binding.refPath : []
    if (typeof refPath[0] === 'string' && refPath[0]) {
      // The table is the binding's first segment; the rest picks rows.
      states[key] = [{ table: refPath[0], path: [] }]
    }
  })
  return states
}

/** A page's props: the row or rows its static props read, exposed under one name. */
const pageScope = (
  trust: ProjectBoundHtmlTrust,
  initialPropsData: unknown,
  stateDefinitions: unknown
): BoundHtmlScope => {
  const exposeAs =
    isRecord(initialPropsData) && isRecord(initialPropsData.exposeAs)
      ? initialPropsData.exposeAs
      : null
  const name = exposeAs && typeof exposeAs.name === 'string' ? exposeAs.name : ''
  const rows = name ? resourceSources(trust, (initialPropsData as AnyRecord).resource) : null
  const states = statesSeededFromTables(stateDefinitions)
  return {
    trust,
    props: rows ? { [name]: rows } : {},
    unknownProp: ['untrusted'],
    states,
    ...(rows ? { details: rows } : {}),
    // An expression names a state by its name.
    named: { ...states },
  }
}

/**
 * The scope a page or component is generated in: a page's props come from its
 * static props' resource, a component's from every instance the project
 * renders (`componentProps`). A prop nothing traces is `untrusted`.
 */
export const scopeForComponent = (
  trust: ProjectBoundHtmlTrust,
  uidl: { name?: string; stateDefinitions?: unknown; outputOptions?: unknown }
): BoundHtmlScope => {
  const outputOptions = isRecord(uidl.outputOptions) ? uidl.outputOptions : {}
  if (isRecord(outputOptions.initialPropsData)) {
    return pageScope(trust, outputOptions.initialPropsData, uidl.stateDefinitions)
  }
  const name = typeof uidl.name === 'string' ? uidl.name : ''
  const props = Object.prototype.hasOwnProperty.call(trust.componentProps, name)
    ? trust.componentProps[name]
    : {}
  const states = statesSeededFromTables(uidl.stateDefinitions)
  return { trust, props, unknownProp: ['untrusted'], states, named: { ...states } }
}

/* ------------------------------------------------------------------------ */
/* The whole project                                                         */
/* ------------------------------------------------------------------------ */

const sourceKey = (source: BoundHtmlSource): string =>
  typeof source === 'string' ? source : `${source.table}:${source.path.join('.')}`

/** Rounds of tracing props through components that render components; a chain is never deeper. */
const MAX_ROUNDS = 30

const computed = new WeakMap<object, ProjectBoundHtmlTrust>()

/**
 * Which columns visitors write, and what every instance hands each
 * component's props, for the whole project.
 */
export const resolveBoundHtmlTrust = (uidl: ProjectUIDL): ProjectBoundHtmlTrust => {
  const known = computed.get(uidl)
  if (known) {
    return known
  }

  const resourceTables: Record<string, string> = {}
  const resourceItems = ((uidl.resources && uidl.resources.items) || {}) as Record<string, unknown>
  Object.keys(resourceItems).forEach((id) => {
    const item = resourceItems[id]
    const table =
      isRecord(item) && isRecord(item.params) ? staticString(item.params.tableName) : null
    if (table) {
      resourceTables[id] = table
    }
  })

  const trust: ProjectBoundHtmlTrust = {
    visitorColumns: resolveVisitorColumns(uidl.workflows, uidl.authentication),
    componentProps: {},
    resourceTables,
  }

  const components = (uidl.components || {}) as unknown as Record<string, AnyRecord>
  const componentNames = componentNamesOf(uidl)
  const root = uidl.root as unknown as AnyRecord
  const rootContent = isRecord(root.node) && isRecord(root.node.content) ? root.node.content : {}
  const children = Array.isArray(rootContent.children) ? rootContent.children : []
  const routeDefinition = isRecord(root.stateDefinitions) ? root.stateDefinitions.route : null
  const routeValues =
    isRecord(routeDefinition) && Array.isArray(routeDefinition.values) ? routeDefinition.values : []
  const isRouteNode = (child: unknown): child is AnyRecord =>
    isRecord(child) &&
    child.type === 'conditional' &&
    isRecord(child.content) &&
    isRecord(child.content.reference) &&
    isRecord(child.content.reference.content) &&
    child.content.reference.content.id === 'route'

  // What one round found: by component, by prop, the sources by key.
  type Found = Record<string, Record<string, Map<string, BoundHtmlSource>>>

  const walk = (value: unknown, scope: BoundHtmlScope, found: Found) => {
    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, scope, found))
      return
    }
    if (!isRecord(value)) {
      return
    }
    const content = isRecord(value.content) ? value.content : null
    const inner = content ? innerScope(value.type, content, scope) : null
    if (inner) {
      walk(content, inner, found)
      return
    }
    const componentKey = content ? renderedComponentOf(value, componentNames) : null
    if (componentKey && content) {
      const component = components[componentKey] || {}
      const attrs = isRecord(content.attrs) ? content.attrs : {}
      const propNames = new Set([
        ...Object.keys(isRecord(component.propDefinitions) ? component.propDefinitions : {}),
        ...Object.keys(attrs),
      ])
      const props = (found[componentKey] = found[componentKey] || {})
      propNames.forEach((prop) => {
        // A prop the instance does not set shows its default: the team's.
        const sources = Object.prototype.hasOwnProperty.call(attrs, prop)
          ? sourcesOfAttribute(scope, attrs[prop])
          : (['trusted'] as BoundHtmlSource[])
        const seen = (props[prop] = props[prop] || new Map<string, BoundHtmlSource>())
        sources.forEach((source) => seen.set(sourceKey(source), source))
      })
    }
    Object.keys(value).forEach((key) => walk(value[key], scope, found))
  }

  let previous = ''
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const found: Found = {}
    children.forEach((child) => {
      if (isRouteNode(child)) {
        const routeContent = child.content as AnyRecord
        const definition = routeValues.find(
          (entry) => isRecord(entry) && entry.value === routeContent.value
        )
        const pageOptions =
          isRecord(definition) && isRecord(definition.pageOptions) ? definition.pageOptions : {}
        walk(routeContent.node, pageScope(trust, pageOptions.initialPropsData, null), found)
      } else {
        // The layout every page shares: no props of its own.
        walk(child, pageScope(trust, null, root.stateDefinitions), found)
      }
    })
    Object.keys(components).forEach((key) => {
      const component = components[key]
      const states = statesSeededFromTables(component.stateDefinitions)
      walk(
        component.node,
        {
          trust,
          props: trust.componentProps[key] || {},
          // Not traced yet this round: it adds nothing until it is.
          unknownProp: [],
          states,
          named: { ...states },
        },
        found
      )
    })

    const next: ProjectBoundHtmlTrust['componentProps'] = {}
    Object.keys(found)
      .sort()
      .forEach((key) => {
        next[key] = {}
        Object.keys(found[key])
          .sort()
          .forEach((prop) => {
            next[key][prop] = Array.from(found[key][prop].keys())
              .sort()
              .map((sourceId) => found[key][prop].get(sourceId) as BoundHtmlSource)
          })
      })
    trust.componentProps = next
    const signature = JSON.stringify(next)
    if (signature === previous) {
      break
    }
    previous = signature
  }

  computed.set(uidl, trust)
  return trust
}
