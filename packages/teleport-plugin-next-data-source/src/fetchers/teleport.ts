import {
  replaceSecretReference,
  generateDateFormatterCode,
  generateSafeJSONParseCode,
  generateFilterTreeHelpersCode,
  generateSearchEscapeHelpersCode,
} from '../utils'
import {
  getTransformationCode,
  getTransformExpression,
  getTransformWrapperCode,
  type EntityTransformOptions,
} from '../transformations'
import { generateSortFallbackFieldHelper, generateSortFieldSqlHelper } from '../product-price-sort'
import { SORT_NULLS_LAST_SQL } from '../list-sort-order'
import { generateRowOrderTiebreakHelper, rowIdentityColumn } from '../row-order'
import { generateProductFilterClauseHelper } from '../product-filter-fields'
import { collectLocalizedColumns, generateLocalizedColumnsHelper } from '../localized-columns'
import { REQUEST_LOCALE_PARAM } from '../request-locale'
import { DataExposure } from '@teleporthq/teleport-shared'
import {
  generateReadGuardCall,
  generateTableAccessPreamble,
  sqlRouteFieldPolicy,
} from './utils/table-access-guard'
import { generateRequestSqlGuardsCode } from './utils/request-sql-guards'
import { generateArrayOverlapSqlCode } from '../array-overlap-sql'
import { generateSearchSqlHelpersCode, PG_SEARCH_SQL } from '../search-relevance'
import { PG_CLIENT_IMPORT } from './pg-client-import'
import {
  generateRelatedNamesCode,
  relatedNamesOf,
  withRelatedNamesExpression,
} from './utils/related-names'

interface TeleportDBConfig {
  host?: string
  port?: number | string
  user?: string
  username?: string
  password?: string
  database?: string
  ssl?: boolean | { ca?: string; cert?: string; key?: string; rejectUnauthorized?: boolean }
  sslConfig?: { ca?: string; cert?: string; key?: string; rejectUnauthorized?: boolean }
  options?: { schema?: string }
  /** The provisioned schema, as the editor recorded it — the source of the per-language columns. */
  selectedTables?: Record<string, { columns?: Array<{ name?: string }> }>
}

const DEFAULT_ENV_KEYS = {
  host: 'TELEPORT_DB_HOST',
  port: 'TELEPORT_DB_PORT',
  user: 'TELEPORT_DB_USER',
  password: 'TELEPORT_DB_PASSWORD',
  database: 'TELEPORT_DB_NAME',
  ssl: 'TELEPORT_DB_SSL',
}

const resolveEnvReference = (value: unknown, defaultEnvKey: string): string => {
  if (typeof value === 'string' && value.startsWith('teleporthq.secrets.')) {
    return replaceSecretReference(value)
  }
  return `process.env.${defaultEnvKey}`
}

export const validateTeleportConfig = (
  config: Record<string, unknown>
): { isValid: boolean; error?: string } => {
  if (!config || typeof config !== 'object') {
    return { isValid: false, error: 'Config must be a valid object' }
  }

  return { isValid: true }
}

export const generateTeleportFetcher = (
  config: Record<string, unknown>,
  tableName: string,
  transformOptions: EntityTransformOptions = {}
): string => {
  const dbConfig = config as TeleportDBConfig
  const schema = dbConfig.options?.schema
  const columnNames = (dbConfig.selectedTables?.[tableName]?.columns || [])
    .map((column) => column.name)
    .filter((name): name is string => typeof name === 'string')
  const localizedColumns = collectLocalizedColumns(columnNames, transformOptions.localization)
  const relatedNames = relatedNamesOf(config, tableName)
  const relatedNamesCode = generateRelatedNamesCode(relatedNames)

  const hostRef = resolveEnvReference(dbConfig.host, DEFAULT_ENV_KEYS.host)
  const portRef = resolveEnvReference(dbConfig.port, DEFAULT_ENV_KEYS.port)
  const userRef = resolveEnvReference(dbConfig.user || dbConfig.username, DEFAULT_ENV_KEYS.user)
  const passwordRef = resolveEnvReference(dbConfig.password, DEFAULT_ENV_KEYS.password)
  const databaseRef = resolveEnvReference(dbConfig.database, DEFAULT_ENV_KEYS.database)

  const sslCode =
    dbConfig.ssl === false
      ? 'false'
      : dbConfig.sslConfig
      ? `{
      ${
        dbConfig.sslConfig.ca
          ? `ca: ${resolveEnvReference(dbConfig.sslConfig.ca, 'TELEPORT_DB_SSL_CA')},`
          : ''
      }
      ${
        dbConfig.sslConfig.cert
          ? `cert: ${resolveEnvReference(dbConfig.sslConfig.cert, 'TELEPORT_DB_SSL_CERT')},`
          : ''
      }
      ${
        dbConfig.sslConfig.key
          ? `key: ${resolveEnvReference(dbConfig.sslConfig.key, 'TELEPORT_DB_SSL_KEY')},`
          : ''
      }
      rejectUnauthorized: false
    }`
      : `(process.env.${DEFAULT_ENV_KEYS.ssl} === 'false' ? false : process.env.${DEFAULT_ENV_KEYS.ssl} === 'true' ? { rejectUnauthorized: false } : undefined)`

  return `${PG_CLIENT_IMPORT}

${generateTableAccessPreamble(
  transformOptions.trustedReaderRoles || [],
  transformOptions.routeExposure ||
    DataExposure.readExposureFor(transformOptions.dataExposure, { tableName }),
  sqlRouteFieldPolicy(config, tableName),
  tableName,
  transformOptions
)}
function normalizePostgresConnectionString(connectionString) {
  if (!connectionString || typeof connectionString !== 'string') return connectionString;
  if (/^postgresql:\\/(?!\\/)/i.test(connectionString)) {
    return connectionString.replace(/^postgresql:\\//i, 'postgresql://');
  }
  return connectionString;
}

function stripSslQueryParamsFromConnectionString(connectionString) {
  if (!connectionString || typeof connectionString !== 'string') return connectionString;
  try {
    var u = new URL(connectionString.replace(/^postgresql:/i, 'postgres:'));
    u.searchParams.delete('sslmode');
    u.searchParams.delete('ssl');
    u.searchParams.delete('sslrootcert');
    u.searchParams.delete('sslcert');
    u.searchParams.delete('sslkey');
    return u.toString().replace(/^postgres:/i, 'postgresql:');
  } catch (e) {
    return connectionString;
  }
}

const getClient = () => {
  var ssl = ${sslCode};
  var connStr = process.env.TELEPORT_DB_CONNECTION_STRING;
  if (connStr) {
    connStr = normalizePostgresConnectionString(connStr);
  }
  if (ssl === false && connStr) {
    connStr = stripSslQueryParamsFromConnectionString(connStr);
  }
  // No query waits on the database longer than this (enforced by the client:
  // a server-side statement_timeout does not survive a pooler).
  if (connStr) {
    return new Client(Object.assign(
      { connectionString: connStr, query_timeout: ${DataExposure.READ_QUERY_TIMEOUT_MS} },
      ssl !== undefined ? { ssl: ssl } : {}
    ));
  }
  return new Client(Object.assign(
    {
      host: ${hostRef},
      port: parseInt(${portRef} || '5432', 10),
      user: ${userRef},
      password: ${passwordRef},
      database: ${databaseRef},
      query_timeout: ${DataExposure.READ_QUERY_TIMEOUT_MS},
    },
    ssl !== undefined ? { ssl: ssl } : {}
  ));
}

${generateSafeJSONParseCode()}

${generateFilterTreeHelpersCode()}

${generateSearchEscapeHelpersCode()}
${generateSearchSqlHelpersCode(PG_SEARCH_SQL)}
${generateArrayOverlapSqlCode()}
${getTransformationCode(tableName, transformOptions)}
${getTransformWrapperCode(tableName, transformOptions)}
${generateRequestSqlGuardsCode()}
const processFilters = (filters, conditions, queryParams, paramIndex, onLocalizedMatch) => {
  if (!filters) return paramIndex
  
  const filterTree = normalizeFilterTree(safeJSONParse(filters))
  if (!filterTree) return paramIndex
  
  const buildCondition = (condition) => {
    const field = condition.source
    const normalizedCondition = normalizeInOperand(condition.operand, condition.destination)
    if (normalizedCondition === null) return null
    const value = normalizedCondition.value
    const operand = normalizedCondition.operand
    
    // The products table's virtual fields (effective price, rating bucket,
    // on-sale flag, variant axes) are whole clauses, not columns - so they are
    // answered before any branch below can interpolate the field name raw.
    const productClause = productFilterClause(field, operand, value, (param) => {
      queryParams.push(param)
      return '$' + paramIndex++
    })
    if (productClause !== null) return productClause

    // A translatable column is compared against the value in every language,
    // so a localized slug resolves under any locale - see localized-columns.ts.
    const localizedClause = localizedEqualityClause(field, operand, value, (param) => {
      queryParams.push(param)
      return '$' + paramIndex++
    }, onLocalizedMatch)
    if (localizedClause !== null) return localizedClause
    assertRequestColumn(field, 'filter field')
    
    if (Array.isArray(value)) {
      if (value.length === 0) return null
      if (operand === 'array_overlap') {
        // The row's list (see array-overlap-sql.ts) shares any value with the set.
        const clause = arrayOverlapSql((localizedColumnList(field) || [field]), '$' + paramIndex)
        queryParams.push(value.map((entry) => String(entry)))
        paramIndex++
        return clause
      }
      const placeholders = value.map(() => \`$\${paramIndex++}\`)
      queryParams.push(...value)
      return operand === '!='
        ? \`\${field} NOT IN (\${placeholders.join(', ')})\`
        : \`\${field} IN (\${placeholders.join(', ')})\`
    }
    
    if (operand === 'array_overlap') {
      if (value === '' || value === null || value === undefined) return null
      // A single comma-joined string (the multi-select Category Filter's
      // ?categoryFilter=a,b,c) expands to multiple ids; one id stays one.
      const overlapValues = String(value).split(',').map((entry) => entry.trim()).filter(Boolean)
      if (overlapValues.length === 0) return null
      const clause = arrayOverlapSql((localizedColumnList(field) || [field]), '$' + paramIndex)
      queryParams.push(overlapValues)
      paramIndex++
      return clause
    }
    
    if (value === null) {
      if (operand === '=') return \`\${field} IS NULL\`
      if (operand === '!=') return \`\${field} IS NOT NULL\`
      return null
    }
    
    // 'like' reads a JSON-list cell for one member (a post's former slugs); the
    // value is a bound parameter, so a pattern never reaches the SQL text.
    const validOps = ['=', '!=', '>', '<', '>=', '<=', 'like']
    const sqlOperator = validOps.includes(operand) ? operand : '='
    const clause = \`\${field} \${sqlOperator} $\${paramIndex}\`
    queryParams.push(value)
    paramIndex++
    return clause
  }
  
  const clause = buildFilterTreeClause(filterTree, buildCondition)
  if (clause) conditions.push(clause)
  
  return paramIndex
}

${generateDateFormatterCode()}

${generateSortFieldSqlHelper(tableName)}

${generateSortFallbackFieldHelper(tableName)}

${generateRowOrderTiebreakHelper(rowIdentityColumn(config, tableName))}

${generateProductFilterClauseHelper(tableName)}

${generateLocalizedColumnsHelper(localizedColumns)}

${relatedNamesCode}// Matches DDL / dangerous statements the raw-query branch should refuse.
// Keep this list conservative — anything destructive or schema-changing is
// out of scope for a client-triggered fetch. SELECT and CTEs (WITH ...) are
// the only shapes consumers legitimately need.
const BLOCKED_RAW_QUERY_PATTERNS = [
  /\\bcreate\\s+(?:temporary\\s+|temp\\s+|unlogged\\s+|global\\s+|local\\s+)?table\\b/i,
  /\\bcreate\\s+(?:unique\\s+)?index\\b/i,
  /\\bcreate\\s+(?:or\\s+replace\\s+)?(?:materialized\\s+)?view\\b/i,
  /\\bcreate\\s+(?:or\\s+replace\\s+)?trigger\\b/i,
  /\\bcreate\\s+(?:or\\s+replace\\s+)?(?:aggregate\\s+)?function\\b/i,
  /\\bcreate\\s+(?:or\\s+replace\\s+)?procedure\\b/i,
  /\\bcreate\\s+(?:database|schema|sequence|extension|type|role|user)\\b/i,
  /\\bdrop\\s+(?:table|view|index|schema|database|sequence|trigger|function|procedure|role|user|extension|type|materialized)\\b/i,
  /\\balter\\s+(?:table|view|index|schema|database|sequence|role|user|system)\\b/i,
  /\\btruncate\\b/i,
  /\\bgrant\\b/i,
  /\\brevoke\\b/i,
  /\\binsert\\b/i,
  /\\bupdate\\b/i,
  /\\bdelete\\b/i,
  /\\bcopy\\b/i,
  /\\bvacuum\\b/i,
  /\\breindex\\b/i,
  /\\bcluster\\b/i,
]

function assertRawQuerySafe(rawQuery) {
  if (typeof rawQuery !== 'string' || rawQuery.length === 0) {
    throw new Error('rawQuery must be a non-empty string')
  }
  // Reject multi-statement payloads — only single SELECT / WITH statements.
  // A trailing semicolon is tolerated but any content after it fails.
  var trimmed = rawQuery.trim().replace(/;\\s*$/, '')
  if (trimmed.indexOf(';') !== -1) {
    throw new Error('rawQuery must contain exactly one statement')
  }
  for (var i = 0; i < BLOCKED_RAW_QUERY_PATTERNS.length; i++) {
    if (BLOCKED_RAW_QUERY_PATTERNS[i].test(trimmed)) {
      throw new Error('rawQuery contains a blocked statement')
    }
  }
  // A read opens with SELECT, WITH, VALUES or TABLE once comments and literals
  // are out; anything else (a DO block, a procedure call) is code, not a read.
  var cleaned = __taCleanSql(trimmed)
  var opening = cleaned.ok ? cleaned.text.replace(/^[\\s(]+/, '') : ''
  if (!/^(?:select|with|values|table)\\b/i.test(opening)) {
    throw new Error('rawQuery must be a single read statement')
  }
}

export default async function handler(req, res) {
${generateReadGuardCall(tableName, 'req.query && req.query.rawQuery')}
  const client = getClient()

  try {
    await client.connect()
    ${schema ? `await client.query('SET search_path TO ${schema}')` : ''}

    // If the caller supplied a rawQuery, run it verbatim (after a safety
    // guard). The schema-driven branch below builds \`SELECT * FROM ${tableName}\`
    // with optional filters — it's the default read path and ignores
    // rawQuery. Page-load workflows and other consumers that need a JOIN
    // or a user-scoped filter pass their fully-rendered SQL here via
    // \`fetchData({ rawQuery })\` and expect it to execute verbatim.
    if (req.query && typeof req.query.rawQuery === 'string' && req.query.rawQuery.length > 0) {
      assertRawQuerySafe(req.query.rawQuery)
      // A page's own statement, read for a visitor, runs over the rows a
      // visitor is served of every narrowed table it names.
      const rawSql = __rowAccess.narrowRaw ? __brpNarrowRawQuery(req.query.rawQuery) : req.query.rawQuery
      // Whatever the statement calls, it cannot write.
      await client.query('BEGIN READ ONLY')
      let rawResult
      try {
        rawResult = await client.query(rawSql)
      } finally {
        await client.query('ROLLBACK').catch(() => undefined)
      }
      const rawRows = Array.isArray(rawResult?.rows) ? rawResult.rows : []
      const rawPlain = rawRows.map((row) =>
        row && typeof row.toJSON === 'function' ? row.toJSON() : row
      )
      const rawSafe = JSON.parse(JSON.stringify(rawPlain, dateReplacer))
      return res.status(200).json({
        success: true,
        // Every row here ends up in a browser (a page's props or a client
        // refetch), so no credential column survives, whatever joined it.
        data: __taWithoutCredentials(
          __rowAccess.narrowRaw ? __brpStripHiddenOfRaw(req.query.rawQuery, rawSafe) : rawSafe,
          null
        ),
        timestamp: Date.now()
      })
    }

    const { query, queryColumns, limit, page, perPage, sortBy, sortOrder, filters, sorts, offset } = req.query
    // A visitor never filters, sorts or searches by a column it is not served.
    if (__rowPolicy) __brpAssertVisibleFields(__rowPolicy, req.query)
    // The language the page is in - what a translatable sort orders by.
    const requestLocale = typeof req.query.${REQUEST_LOCALE_PARAM} === 'string' ? req.query.${REQUEST_LOCALE_PARAM} : null
    
    const conditions = []
    const queryParams = []
    let paramIndex = 1
    let searchRank = ''
    let searchFrom = ''
    
    if (query) {
      let columns = []
      
      if (queryColumns) {
        const parsed = safeJSONParse(queryColumns)
        columns = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : [])
      } else {
        try {
          const schemaQuery = \`
            SELECT column_name 
            FROM information_schema.columns 
            WHERE table_name = $1
            ${schema ? `AND table_schema = $2` : ''}
            ORDER BY ordinal_position
          \`
          const schemaParams = ${
            schema
              ? `[${JSON.stringify(tableName)}, ${JSON.stringify(schema)}]`
              : `[${JSON.stringify(tableName)}]`
          }
          
          const schemaResult = await client.query(schemaQuery, schemaParams)
          // A credential column is never searched: a search is an oracle for it.
          columns = schemaResult.rows.map(row => row.column_name).filter((column) => !__taIsCredentialColumn(column))
        } catch (schemaError) {
          console.warn('Failed to fetch column names from information_schema:', schemaError.message)
        }
      }
      if (__rowPolicy) columns = __brpVisibleColumns(__rowPolicy, columns)
      
      const search = buildSearchSql(query, columns, paramIndex)
      if (search) {
        conditions.push(search.where)
        queryParams.push(...search.params)
        paramIndex = search.nextIndex
        searchRank = search.rank
        searchFrom = search.from
      }
    }
    
    // An address matched in every language reads the row it names in the
    // request's language first - see localizedMatchRank.
    const localizedMatchRanks = []
    paramIndex = processFilters(filters, conditions, queryParams, paramIndex, (field, param) => {
      const rank = localizedMatchRank(field, param, requestLocale)
      if (rank) localizedMatchRanks.push(rank)
    })
    const matchOrder = localizedMatchRanks.join(', ')
    if (__rowPolicy) conditions.push('(' + __rowPolicy.predicate + ')')
    
    // A search's worked-out texts stay out of the rows: only the table's own columns.
    let sql = \`SELECT \${searchFrom ? '${tableName}.*' : '*'} FROM ${tableName}\${searchFrom}\`
    
    if (conditions.length > 0) {
      sql += \` WHERE \${conditions.join(' AND ')}\`
    }
    
    // Handle sorts - new array format. Two ORDER BY clauses are built: the one
    // actually used (a translatable column in the request's language, the
    // products table's price rewrites, rows without a value last), and a
    // plain-column twin kept only as the fallback below.
    // A search orders its matches by where the words are first; the sort
    // orders the rows within each of those groups.
    let orderBySql = ''
    let plainOrderBySql = ''
    const searchOrder = searchRank ? searchRank + ', ' : ''
    if (sorts) {
      const parsedSorts = safeJSONParse(sorts)
      if (Array.isArray(parsedSorts) && parsedSorts.length > 0) {
        const valid = parsedSorts.filter((sort) => sort && sort.field)
        valid.forEach((sort) => assertRequestColumn(sort.field, 'sort field'))
        const orderOf = (sort) => (sort.order || '').toUpperCase().startsWith('DESC') ? 'DESC' : 'ASC'
        const orderClauses = valid.map((sort) => \`\${localizedSortFieldSql(sort.field, requestLocale) || sortFieldSql(sort.field)} \${orderOf(sort)}${SORT_NULLS_LAST_SQL}\`)
        const plainClauses = valid.map((sort) => \`\${sortFallbackField(sort.field)} \${orderOf(sort)}\`)

        if (orderClauses.length > 0) {
          // The row's own key last, so equal rows can't repeat across pages
          // or vanish between them. A requested order stays first; the
          // address match only settles its ties.
          const tiebreak =
            (matchOrder ? ', ' + matchOrder : '') +
            rowOrderTiebreak(valid.map((sort) => sort.field), orderOf(valid[valid.length - 1]))
          orderBySql = \` ORDER BY \${searchOrder}\${orderClauses.join(', ')}\${tiebreak}\`
          plainOrderBySql = \` ORDER BY \${searchOrder}\${plainClauses.join(', ')}\${tiebreak}\`
        }
      }
    } else if (sortBy) {
      assertRequestColumn(sortBy, 'sort field')
      const sortByDirection = (sortOrder || '').toUpperCase().startsWith('DESC') ? 'DESC' : 'ASC'
      const tiebreak = (matchOrder ? ', ' + matchOrder : '') + rowOrderTiebreak([sortBy], sortByDirection)
      orderBySql = \` ORDER BY \${searchOrder}\${localizedSortFieldSql(sortBy, requestLocale) || sortBy} \${sortByDirection}${SORT_NULLS_LAST_SQL}\${tiebreak}\`
      plainOrderBySql = \` ORDER BY \${searchOrder}\${sortBy} \${sortByDirection}\${tiebreak}\`
    }
    if (!orderBySql && (searchRank || matchOrder)) {
      orderBySql = plainOrderBySql =
        ' ORDER BY ' + [searchRank, matchOrder].filter(Boolean).join(', ') + rowOrderTiebreak([], 'ASC')
    }
    const usedRewrittenSort = orderBySql !== plainOrderBySql

    // Whole numbers only, and a browser's read capped - see __taReadWindow.
    const __window = __taReadWindow(req)
    const limitValue = __window.limit || __window.perPage
    const offsetValue = __window.offset !== undefined ? __window.offset : (__window.page && __window.perPage ? (__window.page - 1) * __window.perPage : undefined)

    let sqlTail = ''
    if (limitValue !== undefined) {
      sqlTail += \` LIMIT \${limitValue}\`
    }
    
    if (offsetValue !== undefined) {
      sqlTail += \` OFFSET \${offsetValue}\`
    }

    const baseSql = sql
    sql = baseSql + orderBySql + sqlTail

    // The discount-aware price ordering is an inline sub-select over a JSON
    // column. It is written to be unraisable, but it runs inside ORDER BY for
    // the whole table - so if a database ever rejects it, fall back to ordering
    // by the stored list price rather than serving an empty products page. The
    // translatable-column ordering takes the same exit: a per-language column
    // the schema had at generation time may have been dropped since. So does
    // the empty-values-last ordering.
    let result
    try {
      result = await client.query(sql, queryParams)
    } catch (sortError) {
      if (!usedRewrittenSort) throw sortError
      console.warn(
        'Rewritten sort failed; falling back to the plain column:',
        sortError && sortError.message
      )
      result = await client.query(baseSql + plainOrderBySql + sqlTail, queryParams)
    }
    const rows = Array.isArray(result?.rows) ? result.rows : []
    const plainRows = rows.map((row) =>
      row && typeof row.toJSON === 'function' ? row.toJSON() : row
    )
    const safeData = ${withRelatedNamesExpression(
      relatedNames,
      'JSON.parse(JSON.stringify(plainRows, dateReplacer))'
    )}
    ${
      getTransformExpression(tableName)
        ? `const transformedData = ${getTransformExpression(tableName)}`
        : ''
    }

    // Stamp each row with a globally-correct 1-based \`__rowNumber\` (the page
    // offset is applied server-side above), so list index columns keep counting
    // across pages instead of restarting at 1. Renderer-internal field — it is
    // filtered from ordinary field bindings and only read by the index column.
    const __finalData = ${getTransformExpression(tableName) ? 'transformedData' : 'safeData'}
    const __rowNumberStart = (typeof offsetValue === 'number' && !isNaN(offsetValue)) ? offsetValue : 0
    const __numberedData = Array.isArray(__finalData)
      ? __finalData.map((__row, __i) =>
          __row && typeof __row === 'object' && !Array.isArray(__row)
            ? Object.assign({}, __row, { __rowNumber: __rowNumberStart + __i + 1 })
            : __row)
      : __finalData

    return res.status(200).json({
      success: true,
      data: __taWithoutCredentials(
        __rowPolicy ? __brpStripHidden(__rowPolicy, __numberedData) : __numberedData,
        ${JSON.stringify(tableName)}
      ),
      timestamp: Date.now()
    })
  } catch (error) {
    console.error('Teleport DB fetch error:', error)
    // A database error names tables, columns and values: it stays in the server
    // log. Only an error this route raised for the caller (it carries a status)
    // is repeated to it.
    return res.status(error.status || 500).json({
      success: false,
      error: error.status ? error.message : 'Failed to fetch data',
      timestamp: Date.now()
    })
  } finally {
    if (client) {
      try {
        await client.end()
      } catch (error) {
        console.error('Error closing database client:', error)
      }
    }
  }
}
`
}

export const generateTeleportCountFetcher = (
  config: Record<string, unknown>,
  tableName: string
): string => {
  const dbConfig = config as TeleportDBConfig
  const hasSchema = !!dbConfig.options?.schema

  return `
async function getCount(req, res) {
${generateReadGuardCall(tableName, null)}
  const client = getClient()

  try {
    await client.connect()
    const { query, queryColumns, filters } = req.query
    if (__rowPolicy) __brpAssertVisibleFields(__rowPolicy, req.query)
    const conditions = []
    const queryParams = []
    let paramIndex = 1
    let searchFrom = ''

    if (query) {
      let columns = []
      
      if (queryColumns) {
        const parsed = safeJSONParse(queryColumns)
        columns = Array.isArray(parsed) ? parsed : [parsed]
      } else {
        try {
          const schemaQuery = \`
            SELECT column_name 
            FROM information_schema.columns 
            WHERE table_name = $1
            ${hasSchema ? `AND table_schema = $2` : ''}
            ORDER BY ordinal_position
          \`
          const schemaParams = ${
            hasSchema
              ? `[${JSON.stringify(tableName)}, ${JSON.stringify(dbConfig.options!.schema)}]`
              : `[${JSON.stringify(tableName)}]`
          }
          
          const schemaResult = await client.query(schemaQuery, schemaParams)
          // A credential column is never searched: a search is an oracle for it.
          columns = schemaResult.rows.map(row => row.column_name).filter((column) => !__taIsCredentialColumn(column))
        } catch (schemaError) {
          console.warn('Failed to fetch column names from information_schema:', schemaError.message)
        }
      }
      if (__rowPolicy) columns = __brpVisibleColumns(__rowPolicy, columns)
      
      const search = buildSearchSql(query, columns, paramIndex)
      if (search) {
        conditions.push(search.where)
        queryParams.push(...search.params)
        paramIndex = search.nextIndex
        searchFrom = search.from
      }
    }

    paramIndex = processFilters(filters, conditions, queryParams, paramIndex)
    if (__rowPolicy) conditions.push('(' + __rowPolicy.predicate + ')')

    let countSql = \`SELECT COUNT(*) FROM ${tableName}\${searchFrom}\`
    if (conditions.length > 0) {
      countSql += \` WHERE \${conditions.join(' AND ')}\`
    }

    const result = await client.query(countSql, queryParams)
    const count = parseInt(result.rows[0].count, 10)

    return res.status(200).json({
      success: true,
      count: count,
      timestamp: Date.now()
    })
  } catch (error) {
    console.error('Error getting count:', error)
    return res.status(error.status || 500).json({
      success: false,
      error: error.status ? error.message : 'Failed to get count',
      timestamp: Date.now()
    })
  } finally {
    if (client) {
      try {
        await client.end()
      } catch (error) {
        console.error('Error closing database client:', error)
      }
    }
  }
}
`
}
