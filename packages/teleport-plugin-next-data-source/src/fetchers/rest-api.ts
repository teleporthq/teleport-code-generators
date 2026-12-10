import {
  generateCollectionPathHelperCode,
  generateDateFormatterCode,
  generateSortFilterHelperCode,
  generateSafeJSONParseCode,
  generateFilterTreeHelpersCode,
  replaceSecretReference,
} from '../utils'
import { generateSearchRankHelperCode } from '../search-relevance'
import {
  RESTAPICacheConfig,
  generateRESTAPIResponseCacheCode,
  resolveRESTAPICacheTTLSeconds,
} from './utils/rest-api-response-cache'

export const validateRESTAPIConfig = (
  config: Record<string, unknown>
): { isValid: boolean; error?: string } => {
  if (!config || typeof config !== 'object') {
    return { isValid: false, error: 'Config must be a valid object' }
  }

  if (!config.url || typeof config.url !== 'string' || config.url.trim() === '') {
    return { isValid: false, error: 'URL is required' }
  }

  try {
    const url = new URL(config.url)
    if (!['http:', 'https:'].includes(url.protocol)) {
      return { isValid: false, error: 'URL must use HTTP or HTTPS protocol' }
    }
  } catch {
    return { isValid: false, error: 'Invalid URL format' }
  }

  if (config.method) {
    const validMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
    if (typeof config.method !== 'string' || !validMethods.includes(config.method.toUpperCase())) {
      return { isValid: false, error: 'Invalid HTTP method' }
    }
  }

  return { isValid: true }
}

interface Authorization {
  type?: string
  credentials?: {
    apiKey?: string
    token?: string
    username?: string
    password?: string
    clientSecret?: string
  }
}

const SECRET_REFERENCE_PREFIX = 'teleporthq.secrets.'

/**
 * A credential as a JavaScript expression: a stored secret
 * (`teleporthq.secrets.<NAME>`) reads its environment variable, so the key is
 * not in the route source; a typed value is a quoted string literal, so no
 * quote or line break in it can become code.
 */
const credentialExpression = (value: unknown): string =>
  replaceSecretReference(value === undefined || value === null ? '' : String(value))

const generateAuthCode = (authorization: Authorization): string => {
  if (!authorization || authorization.type === 'none') {
    return ''
  }

  const { type } = authorization
  const credentials = authorization.credentials || {}

  switch (type) {
    case 'api-key':
      // The same header the editor's data fetcher sends, so a source that works
      // on the canvas works on the live site.
      return `headers['X-API-Key'] = ${credentialExpression(credentials.apiKey)}`
    case 'bearer-token':
    case 'jwt-bearer':
      return `headers['Authorization'] = 'Bearer ' + ${credentialExpression(credentials.token)}`
    case 'basic-auth':
      return `headers['Authorization'] = 'Basic ' + Buffer.from(${credentialExpression(
        credentials.username
      )} + ':' + ${credentialExpression(credentials.password)}).toString('base64')`
    case 'oauth2':
      return `headers['Authorization'] = 'Bearer ' + ${credentialExpression(
        credentials.clientSecret
      )}`
    default:
      return ''
  }
}

/** The configured headers; one holding a stored secret reads it from the environment. */
const headersExpression = (headers: Record<string, string> = {}): string => {
  const entries = Object.entries(headers)
  const readsSecret = entries.some(
    ([, value]) => typeof value === 'string' && value.startsWith(SECRET_REFERENCE_PREFIX)
  )
  if (!readsSecret) {
    return JSON.stringify(headers)
  }
  return `{ ${entries
    .map(([key, value]) => `${JSON.stringify(key)}: ${replaceSecretReference(value)}`)
    .join(', ')} }`
}

interface RESTAPIConfig {
  url?: string
  method?: string
  headers?: Record<string, string>
  queryParams?: Record<string, string>
  authorization?: Authorization
  bodyType?: string
  body?: string
  cache?: RESTAPICacheConfig
}

/**
 * The URL with the data source's query params appended, built the way the
 * editor's own fetch builds it (`RestApiService.constructUrl` in the
 * data-fetcher worker: `searchParams.append` per param).
 *
 * The params used to be dropped here, so the published site asked the API a
 * different question than the editor did — `?per_page=10` or `?category=x`
 * configured on the source, and every row of the unfiltered response came back.
 */
const buildRequestURL = (
  url: string | undefined,
  queryParams?: Record<string, string>
): string | undefined => {
  const params = Object.entries(queryParams || {}).filter(
    ([key, value]) => key.trim() !== '' && typeof value === 'string'
  )
  if (!url || params.length === 0) {
    return url
  }

  const requestURL = new URL(url)
  params.forEach(([key, value]) => requestURL.searchParams.append(key, value))
  return requestURL.toString()
}

export const generateRESTAPIFetcher = (config: Record<string, unknown>): string => {
  const restConfig = config as RESTAPIConfig
  const authCode = generateAuthCode(restConfig.authorization || {})
  // Every cache-only fragment below is empty when caching is off, so an
  // uncached data source keeps generating byte-identical output.
  const cacheTTLSeconds = resolveRESTAPICacheTTLSeconds(restConfig.cache)
  const cached = cacheTTLSeconds !== undefined

  return `import fetch from 'node-fetch'

${generateSafeJSONParseCode()}

${generateSearchRankHelperCode()}

${generateDateFormatterCode()}

${generateSortFilterHelperCode()}

${generateFilterTreeHelpersCode()}

${generateCollectionPathHelperCode()}${
    cached ? `\n\n${generateRESTAPIResponseCacheCode(cacheTTLSeconds)}` : ''
  }

export default async function handler(req, res) {
  try {
    const { query, queryColumns, limit, page, perPage, sortBy, sortOrder, filters, sorts, offset, collectionPath, itemsPath } = req.query
    
    const url = ${JSON.stringify(buildRequestURL(restConfig.url, restConfig.queryParams))}
    const method = ${JSON.stringify(restConfig.method || 'GET')}
    
    const headers = ${headersExpression(restConfig.headers)}
    ${authCode}
    
    const options = {
      method,
      headers
    }
    
    ${
      restConfig.method === 'POST' || restConfig.method === 'PUT' || restConfig.method === 'PATCH'
        ? `
    if (req.body) {
      options.body = ${
        restConfig.bodyType === 'json' || !restConfig.bodyType
          ? 'JSON.stringify(req.body)'
          : 'req.body'
      }
    }${
      // A server-side call (getStaticProps -> fetchData -> handler) has no
      // request body, so without this the configured body was silently dropped
      // and the endpoint was called with none — while the editor, which always
      // sends it, showed the rows the body produces. Only fills the gap: a
      // caller that DID supply a body still wins, above.
      restConfig.body
        ? ` else {
      options.body = ${JSON.stringify(restConfig.body)}
    }`
        : ''
    }
    `
        : ''
    }
    
    const response = await ${cached ? 'fetchRestApiWithCache' : 'fetch'}(url, options)
    
    if (!response.ok) {
      return res.status(response.status).json({
        success: false,
        error: \`HTTP \${response.status}: \${response.statusText}\`,
        timestamp: Date.now()
      })
    }
    
    let data = ${cached ? 'JSON.parse(response.bodyText)' : 'await response.json()'}
    
    data = resolveCollectionPath(data, collectionPath)
    const itemsEnvelope = openItemsEnvelope(data, itemsPath)
    if (itemsEnvelope) {
      data = itemsEnvelope.items
    }
    
    if (Array.isArray(data)) {
      if (query && query.trim()) {
        if (queryColumns) {
          try {
            const parsed = safeJSONParse(queryColumns)
            const columns = Array.isArray(parsed) ? parsed : [parsed]
            data = data.filter((item) => matchesSearch(item, query, columns, getNestedValue))
          } catch (err) {
            console.error('Error parsing queryColumns:', err)
          }
        } else {
          const terms = searchTerms(query)
          data = data.filter((item) => {
            try {
              const text = searchText(item)
              return terms.every((term) => text.indexOf(term) !== -1)
            } catch {
              return false
            }
          })
        }
      }
      
      if (filters) {
        try {
          const filterTree = normalizeFilterTree(safeJSONParse(filters))
          
          if (filterTree) {
            data = data.filter((item) =>
              evaluateFilterTree(filterTree, (condition) => {
                const value = getNestedValue(item, condition.source)
                const target = condition.destination
                const operand = condition.operand
                
                if (Array.isArray(target)) {
                  if (operand === '!=') {
                    return !target.includes(value)
                  }
                  return target.includes(value)
                }
                
                return compareValues(value, target, operand)
              })
            )
          }
        } catch (err) {
          console.error('Error parsing filters:', err)
        }
      }
      
      if (sorts) {
        try {
          const parsedSorts = safeJSONParse(sorts)
          if (Array.isArray(parsedSorts) && parsedSorts.length > 0) {
            data.sort((a, b) => {
              for (const sort of parsedSorts) {
                if (!sort.field) continue
                const aVal = getNestedValue(a, sort.field)
                const bVal = getNestedValue(b, sort.field)
                const sortOrderValue = (sort.order || '').toLowerCase().startsWith('desc') ? -1 : 1
                
                let comparison = 0
                if (aVal === null || aVal === undefined) {
                  comparison = bVal === null || bVal === undefined ? 0 : -1
                } else if (bVal === null || bVal === undefined) {
                  comparison = 1
                } else if (typeof aVal === 'number' && typeof bVal === 'number') {
                  comparison = aVal - bVal
                } else if (aVal instanceof Date && bVal instanceof Date) {
                  comparison = aVal.getTime() - bVal.getTime()
                } else {
                  const aStr = String(aVal)
                  const bStr = String(bVal)
                  if (aStr < bStr) comparison = -1
                  else if (aStr > bStr) comparison = 1
                }
                
                if (comparison !== 0) return comparison * sortOrderValue
              }
              return 0
            })
          }
        } catch (err) {
          console.error('Error parsing sorts:', err)
        }
      } else if (sortBy && sortBy.trim()) {
        data.sort((a, b) => {
          const aVal = getNestedValue(a, sortBy)
          const bVal = getNestedValue(b, sortBy)
          const sortOrderValue = (sortOrder || '').toLowerCase().startsWith('desc') ? -1 : 1
          
          let comparison = 0
          if (aVal === null || aVal === undefined) {
            comparison = bVal === null || bVal === undefined ? 0 : -1
          } else if (bVal === null || bVal === undefined) {
            comparison = 1
          } else if (typeof aVal === 'number' && typeof bVal === 'number') {
            comparison = aVal - bVal
          } else if (aVal instanceof Date && bVal instanceof Date) {
            comparison = aVal.getTime() - bVal.getTime()
          } else {
            const aStr = String(aVal)
            const bStr = String(bVal)
            if (aStr < bStr) comparison = -1
            else if (aStr > bStr) comparison = 1
          }
          
          return comparison * sortOrderValue
        })
      }
      
      if (query && queryColumns) {
        data = rankBySearch(data, query, safeJSONParse(queryColumns), getNestedValue)
      }
      
      const limitValue = limit || perPage
      const pageValue = page ? Math.max(1, parseInt(page)) : undefined
      const offsetValue = offset !== undefined ? Math.max(0, parseInt(offset)) : (pageValue && perPage ? (pageValue - 1) * Math.max(1, parseInt(perPage)) : 0)
      
      if (limitValue) {
        const limitInt = Math.max(1, parseInt(limitValue))
        data = data.slice(offsetValue, offsetValue + limitInt)
      } else if (offsetValue > 0) {
        data = data.slice(offsetValue)
      }
    }
    
    if (itemsEnvelope) {
      data = itemsEnvelope.close(data)
    }
    
    const safeData = JSON.parse(JSON.stringify(data, dateReplacer))
    
    ${
      cached ? 'applyRestApiCacheHeaders(req, res, response.fetchedAt)\n    \n    ' : ''
    }return res.status(200).json({
      success: true,
      data: safeData,
      timestamp: Date.now()
    })
  } catch (error) {
    console.error('REST API fetch error:', error)
    return res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch data',
      timestamp: Date.now()
    })
  }
}
`
}
