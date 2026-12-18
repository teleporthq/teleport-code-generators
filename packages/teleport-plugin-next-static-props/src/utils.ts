import * as types from '@babel/types'
import { ASTBuilders, ASTUtils } from '@teleporthq/teleport-plugin-common'
import { UIDLInitialPropsData, UIDLResources } from '@teleporthq/teleport-types'
import { StringUtils } from '@teleporthq/teleport-shared'

export const generateInitialPropsAST = (
  initialPropsData: UIDLInitialPropsData,
  resourceImportName: string,
  globalCache: UIDLResources['cache'],
  skipI18n?: boolean,
  /**
   * Dashboard-layout admin CRUD pages (entity-bound, dynamic-route pages
   * like edit-item/[id]) render with getServerSideProps instead of
   * getStaticProps+ISR: an admin who just saved a row must see the fresh
   * value on the very next request, not after the cache.revalidate window
   * elapses (the "Edit Press Item" staleness bug — a real DB write that
   * looked like it "didn't save" because ISR kept serving the pre-save
   * snapshot for up to 60s). Admin panels are low-traffic and already
   * auth-gated per request, so there is no real CDN-caching upside being
   * traded away. See `createStaticPropsPlugin` for the selection logic.
   */
  useServerSideProps?: boolean,
  /** What the page's read hands the resource after its params (`{ as: 'visitor' }`). */
  readArguments: () => types.Expression[] = () => [],
  /** False when the page's reader is served no row of the table: it renders without one. */
  entityReadable: boolean = true,
  /** The page's address is a translatable column: see `LocalizedRoute`. */
  localizedRoute: LocalizedRoute | null = null
) => {
  // Destructure params from context so expr-type resource params can reference `params` directly
  const paramsDestructureAST = types.variableDeclaration('const', [
    types.variableDeclarator(
      types.objectPattern([
        types.objectProperty(
          types.identifier('params'),
          types.assignmentPattern(types.identifier('params'), types.objectExpression([])),
          false,
          true
        ),
      ]),
      types.identifier('context')
    ),
  ])

  const revalidateSeconds = resolveRevalidateSeconds(
    initialPropsData,
    globalCache,
    useServerSideProps
  )

  const functionContentAST = types.blockStatement([
    paramsDestructureAST,
    types.tryStatement(
      types.blockStatement([
        ...computePropsAST(
          initialPropsData,
          resourceImportName,
          revalidateSeconds,
          skipI18n,
          useServerSideProps,
          readArguments,
          entityReadable,
          localizedRoute
        ),
      ]),
      types.catchClause(
        types.identifier('error'),
        types.blockStatement([
          types.expressionStatement(
            types.callExpression(
              types.memberExpression(types.identifier('console'), types.identifier('log')),
              [types.identifier('error')]
            )
          ),
          // A fetch that FAILED is not a row that does not exist. On a live
          // rebuild it throws, so the last good page stays (see the builder);
          // per-request pages cache nothing and keep answering 404. While the
          // site builds it answers 404 WITH `revalidate`: without it the 404 is
          // cached for good, so one timeout or rate limit left that record
          // unreachable until the next deploy.
          ...(useServerSideProps ? [] : [ASTBuilders.createRethrowFailedReadOutsideBuild('error')]),
          types.returnStatement(
            types.objectExpression(
              [
                types.objectProperty(types.identifier('notFound'), types.booleanLiteral(true)),
                buildRevalidateProperty(revalidateSeconds),
              ].filter(Boolean)
            )
          ),
        ])
      )
    ),
  ])

  return types.exportNamedDeclaration(
    (() => {
      const node = types.functionDeclaration(
        types.identifier(useServerSideProps ? 'getServerSideProps' : 'getStaticProps'),
        [types.identifier('context')],
        functionContentAST,
        false,
        true
      )

      node.async = true
      return node
    })()
  )
}

/*
  Per-page cache can override the global cache.
  Gobally the project don't need to have a cache.
  But for a specific page, it can have a cache.
  Eg:
    Handling paths
    - /blog-posts
    - /blog-pots/${id}

    using webhook. And then letting page cache handler to do pages like
    - /blog-posts/page/${id}
*/
const resolveRevalidateSeconds = (
  initialPropsData: UIDLInitialPropsData,
  globalCache: UIDLResources['cache'],
  useServerSideProps?: boolean
): number | null => {
  // getServerSideProps re-runs on every request — there is no revalidate
  // window to configure, and Next.js errors if the prop is present.
  if (useServerSideProps) {
    return null
  }

  const perPageCache = initialPropsData.cache
  if (perPageCache?.revalidate) {
    return perPageCache.revalidate
  }

  return globalCache?.revalidate || null
}

/** A FRESH `revalidate` node for one return, or null when there is no window. */
const buildRevalidateProperty = (revalidateSeconds: number | null): types.ObjectProperty | null =>
  revalidateSeconds === null
    ? null
    : types.objectProperty(types.identifier('revalidate'), types.numericLiteral(revalidateSeconds))

const computePropsAST = (
  initialPropsData: UIDLInitialPropsData,
  resourceImportName: string,
  revalidateSeconds: number | null,
  skipI18n?: boolean,
  useServerSideProps?: boolean,
  readArguments: () => types.Expression[] = () => [],
  entityReadable: boolean = true,
  localizedRoute: LocalizedRoute | null = null
) => {
  const funcParams: types.ObjectProperty[] = Object.keys(
    initialPropsData.resource?.params || {}
  ).reduce((acc: types.ObjectProperty[], item) => {
    const prop = initialPropsData.resource.params[item]
    acc.push(types.objectProperty(types.stringLiteral(item), ASTUtils.resolveObjectValue(prop)))

    return acc
  }, [])

  /*
    A FRESH node per return: `revalidate` belongs on every branch of
    getStaticProps, not only the one that renders.

    `notFound` and `redirect` are cached exactly like props are, and a branch
    that omits `revalidate` is cached with no expiry at all — Next.js never
    re-runs getStaticProps for it. A page that redirected once then redirects
    for ever: clearing `redirect_url` in the admin changes the database and
    changes nothing a visitor sees, because the ISR entry is never revisited.
    The same freeze turns an unpublished row's 404 permanent, so publishing it
    later has no effect either.

    On-demand revalidation (the `page-revalidate` node the admin's save runs)
    is what makes the change appear immediately; this is the floor it falls
    back to when that call cannot be made or fails, and the reason a redirect
    is never permanent by accident.
  */
  const revalidateProperty = (): types.ObjectProperty | null =>
    buildRevalidateProperty(revalidateSeconds)

  // The locale tells a localized data source which language to resolve the
  // row into (`es_name` for `es`). A page that WRITES the row it fetched — the
  // getServerSideProps branch, see `useServerSideProps` — must not have it
  // resolved: its form binds the stored per-language columns themselves, and a
  // main-language field seeded with the Spanish copy would save Spanish into
  // the main column. Such a page fetches the row as stored.
  const localeAST =
    skipI18n || useServerSideProps
      ? []
      : [
          types.spreadElement(
            types.logicalExpression(
              '&&',
              types.optionalMemberExpression(
                types.identifier('context'),
                types.identifier('locale'),
                false,
                true
              ),
              types.objectExpression([
                types.objectProperty(
                  types.identifier('locale'),
                  types.memberExpression(types.identifier('context'), types.identifier('locale'))
                ),
              ])
            )
          ),
        ]

  // The resource call, with its `filters` param replaced when asked.
  const fetchCallAST = (filtersOverride?: types.Expression): types.AwaitExpression =>
    types.awaitExpression(
      types.callExpression(types.identifier(resourceImportName), [
        types.objectExpression([
          types.spreadElement(
            types.optionalMemberExpression(
              types.identifier('context'),
              types.identifier('params'),
              false,
              true
            )
          ),
          ...localeAST.map((spread) => types.cloneNode(spread, true)),
          ...funcParams.map((param) =>
            filtersOverride && (param.key as types.StringLiteral).value === 'filters'
              ? types.objectProperty(types.stringLiteral('filters'), filtersOverride)
              : types.cloneNode(param, true)
          ),
        ]),
        ...readArguments(),
      ])
    )

  const declarationAST = types.variableDeclaration('const', [
    types.variableDeclarator(types.identifier('response'), fetchCallAST()),
  ])

  const responseMemberAST = ASTUtils.generateMemberExpressionASTFromPath([
    'response',
    ...ASTUtils.parseValuePath(initialPropsData.exposeAs.valuePath || []),
  ])

  const notFoundReturnAST = () =>
    types.returnStatement(
      types.objectExpression(
        [
          types.objectProperty(types.identifier('notFound'), types.booleanLiteral(true)),
          revalidateProperty(),
        ].filter(Boolean)
      )
    )
  const notFoundAST = types.ifStatement(
    types.unaryExpression('!', responseMemberAST),
    types.blockStatement([
      ...computePreviousSlugRedirectAST(
        initialPropsData,
        skipI18n,
        revalidateProperty,
        fetchCallAST,
        funcParams
      ),
      notFoundReturnAST(),
    ])
  )

  // The route's parameters are props too: a list on the page that shows only
  // the entries of the one the address names (`{ referenceType: 'prop', id:
  // 'id' }`) reads `context.params.id` on the server and `props.id` in the
  // browser — absent from the props, its filter was dropped there and every
  // entry of every record showed. First, so a fetched prop of the same name wins.
  const returnAST = types.returnStatement(
    types.objectExpression(
      [
        types.objectProperty(
          types.identifier('props'),
          types.objectExpression([
            types.spreadElement(
              types.optionalMemberExpression(
                types.identifier('context'),
                types.identifier('params'),
                false,
                true
              )
            ),
            types.objectProperty(
              types.identifier(
                StringUtils.createStateOrPropStoringValue(initialPropsData.exposeAs.name)
              ),
              responseMemberAST,
              false,
              false
            ),
            types.spreadElement(
              types.optionalMemberExpression(
                types.identifier('response'),
                types.identifier('meta'),
                false,
                true
              )
            ),
            ...(localizedRoute
              ? [
                  types.objectProperty(
                    types.identifier(LOCALE_PARAMS_PROP),
                    ASTUtils.parseJSExpressionAsAST(
                      `tqLocaleParamsOf(${LOCALIZED_VALUES}, ${JSON.stringify(
                        localizedRoute.param
                      )})`
                    )
                  ),
                ]
              : []),
          ]),
          false,
          false
        ),
        revalidateProperty(),
      ].filter(Boolean)
    )
  )

  if (!entityReadable) {
    return [buildUnreadableEntityReturnAST(initialPropsData, revalidateProperty)]
  }

  return [
    declarationAST,
    notFoundAST,
    ...computeOwnRowPreferenceAST(initialPropsData, funcParams, fetchCallAST),
    ...computeEntityRedirectAST(initialPropsData, skipI18n, revalidateProperty),
    ...computeLocalizedAddressAST(initialPropsData, localizedRoute, revalidateProperty),
    returnAST,
  ]
}

/**
 * A details page whose address is a TRANSLATABLE column: `/blog/[slug]` over a
 * table that keeps `es_slug`, `ja_slug` beside `slug`.
 *
 * The read matches the address in every language of the column, so without
 * this `/es/blog/<the Japanese slug>` rendered the Spanish post — a second page
 * of it under the Spanish site, at an address in another language. A language
 * of the site owns exactly one address per row: its own slug, or the main
 * language's while the row has no slug of its own in it — the address that
 * language's listings link to.
 */
export interface LocalizedRoute {
  /** The route parameter, which is also the row field holding the address. */
  param: string
  /** The page's path, a segment per entry: `['blog', '[slug]']`. */
  segments: string[]
}

/** The page prop with the route parameters of the page in each language (the language switcher, hreflang). */
export const LOCALE_PARAMS_PROP = 'tqLocaleParams'

const LOCALIZED_VALUES = 'localizedRouteValues'

/**
 * Emitted beside a page with a `LocalizedRoute` (see the plugin):
 *
 * - `tqLocalizedRouteValues(row, param, context)`: the row's address in each
 *   language of the site. The row was read in the request's language, so its
 *   own value is that language's address (a row served as stored keeps its
 *   `<locale>_<param>` copy beside it, which wins). Every other language reads
 *   the row's per-language map (`slugByLocale`, which a content post and a
 *   product carry) or, for a row served as stored, its copies — the main
 *   language's value where a language has none. A language that cannot be
 *   worked out is left out rather than guessed.
 * - `tqLocaleParamsOf(values, param)`: `{ es: { slug: 'hola-mundo' } }`.
 */
export const LOCALIZED_ROUTE_CODE = `function tqLocalizedRouteValues(row, param, context) {
  var values = {}
  if (!row || typeof row !== 'object' || !context) return values
  var locales = Array.isArray(context.locales) ? context.locales : []
  var main = context.defaultLocale
  var present = function (value) {
    return value !== undefined && value !== null && String(value) !== ''
  }
  var copyOf = function (locale) {
    return locale === main ? undefined : row[locale + '_' + param]
  }
  var byLocale = param === 'slug' && row.slugByLocale && typeof row.slugByLocale === 'object' ? row.slugByLocale : null
  var stored = locales.some(function (locale) {
    return locale !== main && Object.prototype.hasOwnProperty.call(row, locale + '_' + param)
  })
  locales.forEach(function (locale) {
    var value
    if (locale === context.locale) value = present(copyOf(locale)) ? copyOf(locale) : row[param]
    else if (byLocale) value = present(byLocale[locale]) ? byLocale[locale] : byLocale[main]
    else if (stored) value = present(copyOf(locale)) ? copyOf(locale) : row[param]
    if (present(value)) values[locale] = String(value)
  })
  return values
}

function tqLocaleParamsOf(values, param) {
  var params = {}
  Object.keys(values).forEach(function (locale) {
    var entry = {}
    entry[param] = values[locale]
    params[locale] = entry
  })
  return params
}`

/**
 * The row the page found may be named by its address in ANOTHER language
 * (`/es/blog/<Japanese slug>`, a language switch that kept the address, an old
 * link): it answers with a 301 to its address in the page's language, so a
 * language of the site has one page per row. Never while the site builds —
 * Next.js fails the whole build on a redirect there, and the paths it builds
 * are the main language's own addresses anyway.
 *
 *   const localizedRouteValues = tqLocalizedRouteValues(response?.data?.[0], 'slug', context)
 *   if (process.env.NEXT_PHASE !== 'phase-production-build' &&
 *       localizedRouteValues[context.locale] !== undefined &&
 *       localizedRouteValues[context.locale] !== String(params?.['slug'] ?? '')) {
 *     return { redirect: { destination: '/blog/<address>' (locale-prefixed), statusCode: 301 }, revalidate }
 *   }
 */
const computeLocalizedAddressAST = (
  initialPropsData: UIDLInitialPropsData,
  localizedRoute: LocalizedRoute | null,
  revalidateProperty: () => types.ObjectProperty | null
): types.Statement[] => {
  if (!localizedRoute) {
    return []
  }
  const param = JSON.stringify(localizedRoute.param)
  const address = `${LOCALIZED_VALUES}[context.locale]`
  const valuesAST = types.variableDeclaration('const', [
    types.variableDeclarator(
      types.identifier(LOCALIZED_VALUES),
      types.callExpression(types.identifier('tqLocalizedRouteValues'), [
        ASTUtils.generateMemberExpressionASTFromPath([
          'response',
          ...ASTUtils.parseValuePath(initialPropsData.exposeAs.valuePath || []),
        ]),
        types.stringLiteral(localizedRoute.param),
        types.identifier('context'),
      ])
    ),
  ])
  const segments = localizedRoute.segments.map((segment) => {
    if (segment === `[${localizedRoute.param}]`) {
      return `encodeURIComponent(${address})`
    }
    const dynamic = segment.match(/^\[(.+)\]$/)
    return dynamic
      ? `encodeURIComponent(String(params?.[${JSON.stringify(dynamic[1])}] ?? ''))`
      : JSON.stringify(segment)
  })
  const destination = ASTUtils.parseJSExpressionAsAST(`'/' + [${segments.join(', ')}].join('/')`)
  const condition = ASTUtils.parseJSExpressionAsAST(
    `process.env.NEXT_PHASE !== 'phase-production-build' && ${address} !== undefined && ${address} !== String(params?.[${param}] ?? '')`
  )
  return [
    valuesAST,
    types.ifStatement(
      condition,
      types.blockStatement([
        types.returnStatement(
          types.objectExpression(
            [
              types.objectProperty(
                types.identifier('redirect'),
                types.objectExpression([
                  types.objectProperty(
                    types.identifier('destination'),
                    localeAwareDestination(destination, false)
                  ),
                  types.objectProperty(types.identifier('statusCode'), types.numericLiteral(301)),
                ])
              ),
              revalidateProperty(),
            ].filter(Boolean)
          )
        ),
      ])
    ),
  ]
}

/**
 * The page, without its row: `{ props: { ...context?.params, <exposeAs>: null } }`.
 *
 * For a page whose reader is served no row of the table it shows (an order, a
 * gift card — see `TableAccess.pageDataReadsNoRowOf`). Reading it as the
 * store put another member's row in the page data of whoever opened the
 * address; reading it as the visitor is always refused, which would 404 the
 * page whatever else it shows.
 */
const buildUnreadableEntityReturnAST = (
  initialPropsData: UIDLInitialPropsData,
  revalidateProperty: () => types.ObjectProperty | null
): types.ReturnStatement =>
  types.returnStatement(
    types.objectExpression(
      [
        types.objectProperty(
          types.identifier('props'),
          types.objectExpression([
            types.spreadElement(
              types.optionalMemberExpression(
                types.identifier('context'),
                types.identifier('params'),
                false,
                true
              )
            ),
            types.objectProperty(
              types.identifier(
                StringUtils.createStateOrPropStoringValue(initialPropsData.exposeAs.name)
              ),
              types.nullLiteral()
            ),
          ])
        ),
        revalidateProperty(),
      ].filter(Boolean)
    )
  )

/**
 * A page that shows a SUBSET of a table's rows (`redirect.unlessFieldEquals`)
 * and names the filter selecting its own rows (`redirect.ownRowsFilter`): two
 * rows can share an address — two products with one slug on different
 * product pages. When the row found belongs to another page, an own row at
 * the same address is fetched and shown instead, so the page redirects only
 * when it has none (and never while pre-rendering the paths it lists itself,
 * which Next.js refuses and fails the build on).
 *
 *   if (String(response?.data?.[0]?.<field> ?? '') !== '<value>') {
 *     const ownRowsResponse = await <resource>({ ...same params,
 *       filters: JSON.stringify(JSON.parse(<filters>).concat(<ownRowsFilter>)) })
 *     if (ownRowsResponse?.data?.[0]) {
 *       response.data = ownRowsResponse.data
 *     }
 *   }
 *
 * `response` itself stays the one declaration later plugins find; only the
 * rows inside it are swapped.
 */
const computeOwnRowPreferenceAST = (
  initialPropsData: UIDLInitialPropsData,
  funcParams: types.ObjectProperty[],
  fetchCallAST: (filtersOverride?: types.Expression) => types.AwaitExpression
): types.Statement[] => {
  const redirect = initialPropsData.redirect
  const guard = redirect?.unlessFieldEquals
  const ownRowsFilter = redirect?.ownRowsFilter
  const valuePath = initialPropsData.exposeAs.valuePath || []
  const filtersParam = funcParams.find(
    (param) => (param.key as types.StringLiteral).value === 'filters'
  )
  // The rows sit one level above the row (`data` of `data.0`); a row that IS
  // the response cannot be swapped.
  if (!guard || !ownRowsFilter?.length || !filtersParam || valuePath.length < 2) {
    return []
  }

  const rowsPath = valuePath.slice(0, -1)
  const assignablePath = (root: string): types.MemberExpression | types.Identifier =>
    rowsPath.reduce<types.MemberExpression | types.Identifier>(
      (object, segment) =>
        /^\d+$/.test(segment)
          ? types.memberExpression(object, types.numericLiteral(Number(segment)), true)
          : types.memberExpression(object, types.identifier(segment)),
      types.identifier(root)
    )
  const ownRowAST = ASTUtils.generateMemberExpressionASTFromPath([
    'ownRowsResponse',
    ...ASTUtils.parseValuePath(valuePath),
  ])
  const combinedFiltersAST = types.callExpression(
    types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
    [
      types.callExpression(
        types.memberExpression(
          types.callExpression(
            types.memberExpression(types.identifier('JSON'), types.identifier('parse')),
            [types.cloneNode(filtersParam.value as types.Expression, true)]
          ),
          types.identifier('concat')
        ),
        [types.valueToNode(ownRowsFilter)]
      ),
    ]
  )

  return [
    types.ifStatement(
      types.binaryExpression(
        '!==',
        types.callExpression(types.identifier('String'), [
          types.logicalExpression(
            '??',
            ASTUtils.generateMemberExpressionASTFromPath([
              'response',
              ...ASTUtils.parseValuePath(valuePath),
              guard.field,
            ]),
            types.stringLiteral('')
          ),
        ]),
        types.stringLiteral(guard.value)
      ),
      types.blockStatement([
        types.variableDeclaration('const', [
          types.variableDeclarator(
            types.identifier('ownRowsResponse'),
            fetchCallAST(combinedFiltersAST)
          ),
        ]),
        types.ifStatement(
          ownRowAST,
          types.blockStatement([
            types.expressionStatement(
              types.assignmentExpression(
                '=',
                assignablePath('response'),
                assignablePath('ownRowsResponse')
              )
            ),
          ])
        ),
      ])
    ),
  ]
}

/**
 * `context?.locale && context.locale !== context?.defaultLocale && <url>.startsWith('/')
 *   ? `/${context.locale}${<url>}` : <url>` — a site-internal destination keeps
 * the visitor's locale: next.config.js redirects are locale-aware, data-fetching
 * redirects are not.
 */
const localeAwareDestination = (
  destination: types.Expression,
  skipI18n: boolean | undefined
): types.Expression =>
  skipI18n
    ? destination
    : types.conditionalExpression(
        types.logicalExpression(
          '&&',
          types.logicalExpression(
            '&&',
            types.optionalMemberExpression(
              types.identifier('context'),
              types.identifier('locale'),
              false,
              true
            ),
            types.binaryExpression(
              '!==',
              types.memberExpression(types.identifier('context'), types.identifier('locale')),
              types.optionalMemberExpression(
                types.identifier('context'),
                types.identifier('defaultLocale'),
                false,
                true
              )
            )
          ),
          types.callExpression(
            types.memberExpression(
              types.cloneNode(destination, true),
              types.identifier('startsWith')
            ),
            [types.stringLiteral('/')]
          )
        ),
        types.templateLiteral(
          [
            types.templateElement({ raw: '/', cooked: '/' }, false),
            types.templateElement({ raw: '', cooked: '' }, false),
            types.templateElement({ raw: '', cooked: '' }, true),
          ],
          [
            types.memberExpression(types.identifier('context'), types.identifier('locale')),
            types.cloneNode(destination, true),
          ]
        ),
        types.cloneNode(destination, true)
      )

/**
 * Inside the notFound branch of a details page (`redirect.previousSlugs`): the
 * address names no row, so look for one that USED to have it — the JSON list
 * of former slugs holds it in quotes — and send the reader to its current
 * address with a 301. Nothing found: the 404 that follows stands.
 *
 *   const movedResponse = await fetch({ …, filters: JSON.stringify([{ … like … }]) })
 *   const movedTo = movedResponse?.data?.[0]?.<currentField>
 *   if (movedTo) { return { redirect: { destination, statusCode: 301 }, revalidate } }
 */
const computePreviousSlugRedirectAST = (
  initialPropsData: UIDLInitialPropsData,
  skipI18n: boolean | undefined,
  revalidateProperty: () => types.ObjectProperty | null,
  fetchCallAST: (filtersOverride?: types.Expression) => types.AwaitExpression,
  funcParams: types.ObjectProperty[]
): types.Statement[] => {
  const previous = initialPropsData.redirect?.previousSlugs
  if (!previous) {
    return []
  }
  const routeParam = types.logicalExpression(
    '??',
    types.optionalMemberExpression(
      types.optionalMemberExpression(
        types.identifier('context'),
        types.identifier('params'),
        false,
        true
      ),
      types.identifier(previous.param),
      false,
      true
    ),
    types.stringLiteral('')
  )
  // '%"' + String(<param>).replace(/[\\%_]/g, '\\$&') + '"%' — the slug as the
  // JSON list quotes it, its LIKE wildcards escaped so `/blog/%25` matches
  // no renamed post.
  const escapedParam = types.callExpression(
    types.memberExpression(
      types.callExpression(types.identifier('String'), [routeParam]),
      types.identifier('replace')
    ),
    [types.regExpLiteral('[\\\\%_]', 'g'), types.stringLiteral('\\$&')]
  )
  const pattern = types.binaryExpression(
    '+',
    types.binaryExpression('+', types.stringLiteral('%"'), escapedParam),
    types.stringLiteral('"%')
  )
  const likeCondition = types.arrayExpression([
    types.objectExpression([
      types.objectProperty(types.identifier('type'), types.stringLiteral('condition')),
      types.objectProperty(types.identifier('source'), types.stringLiteral(previous.column)),
      types.objectProperty(types.identifier('destination'), pattern),
      types.objectProperty(types.identifier('operand'), types.stringLiteral('like')),
    ]),
  ])
  // The page's own conditions stay (a draft's former address never redirects
  // to it); only the address condition gives way to the former-slugs one:
  //   JSON.stringify(JSON.parse(<filters>).filter((c) => c.source !== '<currentField>').concat([like]))
  const pageFilters = funcParams.find(
    (param) => (param.key as types.StringLiteral).value === 'filters'
  )
  const filters = pageFilters
    ? types.callExpression(
        types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
        [
          types.callExpression(
            types.memberExpression(
              types.callExpression(
                types.memberExpression(
                  types.callExpression(
                    types.memberExpression(types.identifier('JSON'), types.identifier('parse')),
                    [types.cloneNode(pageFilters.value as types.Expression, true)]
                  ),
                  types.identifier('filter')
                ),
                [
                  types.arrowFunctionExpression(
                    [types.identifier('condition')],
                    types.binaryExpression(
                      '!==',
                      types.memberExpression(
                        types.identifier('condition'),
                        types.identifier('source')
                      ),
                      types.stringLiteral(previous.currentField)
                    )
                  ),
                ]
              ),
              types.identifier('concat')
            ),
            [likeCondition]
          ),
        ]
      )
    : types.callExpression(
        types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
        [likeCondition]
      )
  const movedResponseAST = types.variableDeclaration('const', [
    types.variableDeclarator(types.identifier('movedResponse'), fetchCallAST(filters)),
  ])
  const movedToAST = types.variableDeclaration('const', [
    types.variableDeclarator(
      types.identifier('movedTo'),
      ASTUtils.generateMemberExpressionASTFromPath([
        'movedResponse',
        ...ASTUtils.parseValuePath(initialPropsData.exposeAs.valuePath || []),
        previous.currentField,
      ])
    ),
  ])
  const prefix = previous.urlPrefix.endsWith('/') ? previous.urlPrefix : `${previous.urlPrefix}/`
  const destination = types.binaryExpression(
    '+',
    types.stringLiteral(prefix),
    types.identifier('movedTo')
  )
  const redirectAST = types.ifStatement(
    types.identifier('movedTo'),
    types.blockStatement([
      types.returnStatement(
        types.objectExpression(
          [
            types.objectProperty(
              types.identifier('redirect'),
              types.objectExpression([
                types.objectProperty(
                  types.identifier('destination'),
                  localeAwareDestination(destination, skipI18n)
                ),
                types.objectProperty(types.identifier('statusCode'), types.numericLiteral(301)),
              ])
            ),
            revalidateProperty(),
          ].filter(Boolean)
        )
      ),
    ])
  )
  return [movedResponseAST, movedToAST, redirectAST]
}

/**
 * Entity-level redirect for details pages (`initialPropsData.redirect`): when
 * the fetched row's destination field holds a value, the page answers with an
 * HTTP redirect instead of rendering. Placed AFTER the notFound check (a
 * missing row still 404s) and emitted as an IfStatement wrapping its return —
 * several downstream plugins (`addDynamicSeoPropsToGetStaticProps`, the
 * parallel/inline-fetch plugins) locate the props return via
 * `.find((s) => s.type === 'ReturnStatement')` on the try block, so this must
 * never introduce another top-level ReturnStatement.
 */
const computeEntityRedirectAST = (
  initialPropsData: UIDLInitialPropsData,
  skipI18n: boolean | undefined,
  revalidateProperty: () => types.ObjectProperty | null
): types.Statement[] => {
  const redirect = initialPropsData.redirect
  if (!redirect?.destinationField) {
    return []
  }

  const rowPath = [
    'response',
    ...ASTUtils.parseValuePath(initialPropsData.exposeAs.valuePath || []),
  ]
  const destinationAST = ASTUtils.generateMemberExpressionASTFromPath([
    ...rowPath,
    redirect.destinationField,
  ])

  // const entityRedirectUrl = response?.data?.[0]?.<destinationField>
  // …or, when the page shows a SUBSET of the table's rows (`unlessFieldEquals`):
  // const entityRedirectUrl =
  //   String(response?.data?.[0]?.<field> ?? '') !== '<value>'
  //     ? response?.data?.[0]?.<destinationField>
  //     : undefined
  const guard = redirect.unlessFieldEquals
  const destinationDeclarationAST = types.variableDeclaration('const', [
    types.variableDeclarator(
      types.identifier('entityRedirectUrl'),
      guard
        ? types.conditionalExpression(
            types.binaryExpression(
              '!==',
              types.callExpression(types.identifier('String'), [
                types.logicalExpression(
                  '??',
                  ASTUtils.generateMemberExpressionASTFromPath([...rowPath, guard.field]),
                  types.stringLiteral('')
                ),
              ]),
              types.stringLiteral(guard.value)
            ),
            destinationAST,
            types.identifier('undefined')
          )
        : destinationAST
    ),
  ])

  // Site-internal destinations must keep the visitor's locale: next.config.js
  // redirects are locale-aware, data-fetching redirects are not, so a `/`
  // destination is prefixed with the active non-default locale by hand.
  const localeAwareDestinationAST = skipI18n
    ? types.identifier('entityRedirectUrl')
    : types.conditionalExpression(
        types.logicalExpression(
          '&&',
          types.logicalExpression(
            '&&',
            types.optionalMemberExpression(
              types.identifier('context'),
              types.identifier('locale'),
              false,
              true
            ),
            types.binaryExpression(
              '!==',
              types.memberExpression(types.identifier('context'), types.identifier('locale')),
              types.optionalMemberExpression(
                types.identifier('context'),
                types.identifier('defaultLocale'),
                false,
                true
              )
            )
          ),
          types.callExpression(
            types.memberExpression(
              types.identifier('entityRedirectUrl'),
              types.identifier('startsWith')
            ),
            [types.stringLiteral('/')]
          )
        ),
        types.templateLiteral(
          [
            types.templateElement({ raw: '/', cooked: '/' }, false),
            types.templateElement({ raw: '', cooked: '' }, false),
            types.templateElement({ raw: '', cooked: '' }, true),
          ],
          [
            types.memberExpression(types.identifier('context'), types.identifier('locale')),
            types.identifier('entityRedirectUrl'),
          ]
        ),
        types.identifier('entityRedirectUrl')
      )

  // statusCode: real 301/302 — `permanent: true/false` would answer 308/307.
  const statusCodeAST = redirect.typeField
    ? types.conditionalExpression(
        types.binaryExpression(
          '===',
          ASTUtils.generateMemberExpressionASTFromPath([...rowPath, redirect.typeField]),
          types.stringLiteral('302')
        ),
        types.numericLiteral(302),
        types.numericLiteral(301)
      )
    : types.numericLiteral(redirect.statusCode ?? 301)

  const redirectReturnAST = types.returnStatement(
    types.objectExpression(
      [
        types.objectProperty(
          types.identifier('redirect'),
          types.objectExpression([
            types.objectProperty(types.identifier('destination'), localeAwareDestinationAST),
            types.objectProperty(types.identifier('statusCode'), statusCodeAST),
          ])
        ),
        // Without this the redirect is cached with no expiry — see
        // `revalidateProperty`. A redirect an editor can switch off must not
        // outlive the row that asked for it.
        revalidateProperty(),
      ].filter(Boolean)
    )
  )

  // Next.js fails the whole build on a redirect while pre-rendering. A page
  // showing a subset of the rows lists only its own in its paths, so this is a
  // safety net: the path answers 404 until its revalidate window, then redirects.
  const buildPhaseNotFoundAST = guard
    ? [
        types.ifStatement(
          types.binaryExpression(
            '===',
            types.memberExpression(
              types.memberExpression(types.identifier('process'), types.identifier('env')),
              types.identifier('NEXT_PHASE')
            ),
            types.stringLiteral('phase-production-build')
          ),
          types.blockStatement([
            types.returnStatement(
              types.objectExpression(
                [
                  types.objectProperty(types.identifier('notFound'), types.booleanLiteral(true)),
                  revalidateProperty(),
                ].filter(Boolean)
              )
            ),
          ])
        ),
      ]
    : []

  return [
    destinationDeclarationAST,
    types.ifStatement(
      types.identifier('entityRedirectUrl'),
      types.blockStatement([...buildPhaseNotFoundAST, redirectReturnAST])
    ),
  ]
}
