import {
  ComponentPlugin,
  ComponentPluginFactory,
  ChunkType,
  FileType,
  UIDLStateDefinition,
} from '@teleporthq/teleport-types'
import * as types from '@babel/types'
import { parseExpression } from '@babel/parser'
import { ASTStatementOrder, GenericUtils, StringUtils } from '@teleporthq/teleport-shared'
import { hoistGatedInlineHooks } from './gated-hooks'
import {
  ASTUtils,
  RouteUtils,
  URLQueryWriter,
  URLSearchParamSync,
} from '@teleporthq/teleport-plugin-common'
import { collectFilterLeafConditions, generateSafeFileName, pruneFilterTree } from './utils'
import { generateDataSourceFetcherWithCore } from './data-source-fetchers'
import { buildProductTransformOptions, type EntityTransformOptions } from './transformations'
import {
  appendSortsParam,
  buildSortAtStartGuard,
  buildStartingSortsValue,
  DynamicSortAST,
  readRepeaterSort,
  type SortStateDefault,
} from './sort-utils'
import {
  appendFiltersParam,
  buildStaticFiltersStringifyCall,
  pushStateIdsAsDeps,
  pushPropIdsAsDeps,
} from './filter-utils'
import { appendItemsPathParam, extractItemsPath } from './items-path'
import { resolveRepeaterPerPage } from './repeater-page-size'
import {
  applyLoadingStateToDataProvider,
  buildLoadingStateDeclarations,
  getLoadingStateVars,
} from './loading-state'
import type { DataSourceServerCacheOptions, ResolvedDataSourceCache } from './cache/types'
import { mergeServerCacheOptions, resolveCacheFromRepeaterContent } from './cache/config'
import {
  buildCacheHydrationEffect,
  buildCacheStoreThen,
  buildCachedFetchBody,
  buildCachedParamsDeclarations,
  paramsVarFor,
  registerCacheClientImports,
} from './cache/ast'
import {
  convertControlToButton,
  dropInactivePaginationControls,
  findAllPaginationControls,
  findPaginationControl,
  PAGINATION_FOR_ATTR,
  readJSXAttributeString,
  setJSXExpressionAttribute,
  type PaginationControlKind,
} from './pagination-controls'
import { findRangeControls, wireRangeControl } from './range-control'
import { findAllSearchInputsInJSX, pairSearchInputs, wireSearchInput } from './search-input'
import { buildCountFetchEffect, buildCountSeqDeclaration } from './count-effect'
import {
  findAllSearchClearButtonsInJSX,
  findSiblingSearchInput,
  wireSearchClearButton,
} from './search-clear'
import {
  buildPageTokensDeclaration,
  wireNumberedPagination,
  type NumberedPaginationVars,
} from './numbered-pagination'
import {
  buildAccumulatingRequestMark,
  buildAccumulatingResponseHandler,
  buildAppendingRequestCheck,
  buildFirstPageDeclaration,
  buildFirstPageSeedEffect,
  buildInfiniteScrollDeclarations,
  buildSentinelElement,
  buildSentinelObserverEffect,
  buildServerRowsExpression,
  getInfiniteScrollVars,
} from './infinite-scroll'
import {
  buildFilterSortPageResetEffect,
  buildPageResetRefDeclaration,
  hasNoPageResetDeps,
  type PageResetDeps,
} from './page-reset'
import { buildPageUrlRefDeclaration, buildPageUrlSyncEffect } from './page-url-sync'
import { isLocalizedProject } from './content-localization'
import {
  appendClientLocaleParam,
  buildClientLocaleExpression,
  buildServerLocaleParam,
  ensureRouterDeclaration,
  hasLocaleParam,
} from './request-locale'

// ----- searchDefaultValue support -----
//
// `searchDefaultValue` on a `cms-list-repeater` UIDL node seeds the
// generated search input and the pre-debounce combined state. UIDL
// stores the attribute as either `{type:'static',content:string}` (a
// hard-coded initial value) or `{type:'expr',content:string}` (a JS
// expression referencing props / state / router query / a URL param
// helper). Static strings become `types.stringLiteral(...)` and
// expressions are parsed via `@babel/parser.parseExpression` into a
// real AST node we slot straight into `useState(...)`.
type SearchDefaultValue =
  | { kind: 'static'; value: string }
  | { kind: 'expression'; ast: types.Expression }

// tslint:disable-next-line:no-any
function parseSearchDefaultValue(raw: any): SearchDefaultValue | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined
  }
  if (raw.type === 'static' && typeof raw.content === 'string' && raw.content.length > 0) {
    return { kind: 'static', value: raw.content }
  }
  if ((raw.type === 'expr' || raw.type === 'dynamic') && typeof raw.content === 'string') {
    const src = raw.content.trim()
    if (src.length === 0) {
      return undefined
    }
    try {
      const ast = parseExpression(src, { sourceType: 'module', plugins: ['jsx'] })
      return { kind: 'expression', ast: ast as types.Expression }
    } catch {
      // Fall back to no seed if the expression is malformed — better to
      // render an empty input than to emit broken code.
      return undefined
    }
  }
  return undefined
}

function searchDefaultValueInitAST(value: SearchDefaultValue | undefined): types.Expression {
  if (!value) {
    return types.stringLiteral('')
  }
  if (value.kind === 'static') {
    return types.stringLiteral(value.value)
  }
  // Clone so multiple `useState(...)` call sites each get an
  // independent AST node — Babel does not support shared references.
  return types.cloneNode(value.ast, /* deep */ true) as types.Expression
}

// Builds the `useState(...)` initializer for the search query: the
// `searchDefaultValue` seed (empty string by default), never the address. A
// statically generated page is rendered on the server without the visitor's
// `?searchKeyword=`, and the browser's first render must match it — a query
// seeded from `window.location.search` rendered a filled input and skipped the
// prefetched rows there, and React warned of a hydration mismatch. A URL-bound
// search adopts the address after mount instead (`pushSearchUrlSyncEffects`),
// as the page number does (`page-url-sync.ts`).
//
// Returns a fresh AST on every call (no shared node references) so the same
// initializer can seed both the immediate `ds_N_searchQuery` state and the
// debounced `ds_N_state.debouncedQuery` value.
function buildSearchQueryInitAST(usage: DataSourceUsage): types.Expression {
  return searchDefaultValueInitAST(usage.searchDefaultValue)
}

// ==================== UIDL-FIRST STATE MANAGEMENT ====================
// This module uses a UIDL-first approach: we scan the UIDL FIRST to identify
// ALL data source usages and assign unique state IDs BEFORE any JSX processing.
// This ensures consistent state mapping across DataProviders, search inputs, and pagination buttons.

interface DataSourceUsage {
  // Unique sequential index for this usage (0, 1, 2, ...)
  index: number
  // The data-source-list renderPropIdentifier (e.g., "dsadsa3_users_data")
  dataSourceIdentifier: string
  // The cms-list-repeater renderPropIdentifier (e.g., "context_1i871")
  arrayMapperRenderProp: string
  // The array mapper's editor node id (`nodeId` on the cms-list-repeater), which
  // a `range` control placed outside the pagination container names in its
  // `data-tq-pagination-for` attribute. Absent from UIDL exported before it.
  nodeId?: string
  // Resource definition from UIDL
  resourceDefinition: {
    dataSourceId: string
    tableName: string
    dataSourceType: string
  }
  // Pagination config
  paginated: boolean
  perPage: number
  // Search config
  searchEnabled: boolean
  searchDebounce: number
  // Initial value for the search input. Static strings are seeded as
  // `useState(<string>)`; dynamic UIDL expressions are parsed via
  // `@babel/parser` and slotted in as real AST nodes so the generated
  // component can reference props / state / router-query / URL-param
  // helpers in the initial value.
  searchDefaultValue?: SearchDefaultValue
  // URL query-param key the search input is two-way bound to (e.g.
  // `'searchKeyword'`). When present, the generated component seeds the search
  // query from `window.location.search`, mirrors browser navigation back into
  // the input (read-back), and pushes the debounced query onto the URL
  // (write-back) via the shared `URLSearchParamSync` builders — the same
  // loop-free mechanism the `selectedCategory` / `sortBy` dropdowns use.
  searchUrlParamKey?: string
  // Query columns from resource params
  queryColumns: string[]
  // Sorts from resource params (legacy static-array form)
  // tslint:disable-next-line:no-any
  sorts: any[]
  // Dynamic single-column sort bound to component state (set when legacy sorts empty
  // and cms-list-repeater declares sort/sortDirection fields)
  dynamicSort?: DynamicSortAST
  // With `dynamicSort`: the states it reads, at the values a visitor starts
  // with (`readSortStateDefaults`). The build fetches the first page by that
  // sort, and the list takes those rows while the sort is still there. Absent
  // when the build cannot know the starting sort: the list then fetches its
  // first page in the browser.
  startingSort?: SortStateDefault[]
  // Filters from resource params, as the TREE the inspector authored: condition
  // leaves and `{ type: 'group', operator, children }` entries (see
  // `readFilterTree`). Anything that needs the leaves walks the tree with
  // `collectFilterLeafConditions`; the emit sites write the tree out whole, so
  // an `or` group reaches the data source as an `or`.
  // tslint:disable-next-line:no-any
  filters: any[]
  // State IDs from dynamic filter destinations (for useMemo dependencies).
  // Only `state` references land here; their dep/guard expression is a bare
  // identifier. `prop` refs go to `filterPropIds` (dep expression `props.<id>`)
  // and `urlSearchParams` refs to `filterUrlSearchParamKeys` (dep expression
  // `router.query.<key>`), because each resolves to a different scope.
  filterStateIds: string[]
  // Prop IDs from dynamic filter destinations. Kept separate from
  // `filterStateIds` so their dep/guard expression is `props.<id>` (matching the
  // VALUE side in `convertFilterDestinationToExpression`) rather than a bare
  // identifier — a bare `<id>` is undefined in the component scope and crashes
  // prerender with `ReferenceError: <id> is not defined`.
  filterPropIds: string[]
  // URL search-param keys referenced by filter destinations (e.g.
  // `'categoryFilter'`). Drives `const router = useRouter()` injection and
  // the corresponding `router.query.<key>` entries in `useMemo` deps so the
  // client-side fetch refires when the buyer navigates between
  // `?categoryFilter=Rings` and `?categoryFilter=Necklaces`.
  filterUrlSearchParamKeys: string[]
  // Resolved caching setup for this mapper, or `undefined` when it does not
  // cache — in which case every emit site below must produce exactly what it
  // produced before caching existed.
  cache?: ResolvedDataSourceCache
  // Which pagination controls this mapper wires. `'numbered'` additionally wires
  // First/Last and repeats the authored page-number template button; `'buttons'`
  // is today's Previous/Next pair. Normalised to `'buttons'` whenever
  // `infiniteScroll` is set — an accumulating list has no pages to jump between.
  paginationMode: 'buttons' | 'numbered'
  // Append rows instead of replacing them page by page. Suppresses every
  // pagination control except an authored Load More button.
  infiniteScroll: boolean
  // With `infiniteScroll`: append on a Load More click rather than automatically
  // when the visitor scrolls to the end of the list.
  infiniteScrollLoadMore: boolean
  // URL query-param key the current page is two-way bound to (e.g. `'page'`) —
  // the pagination counterpart of `searchUrlParamKey`, sharing its
  // `URLSearchParamSync` builders. Page 1 is written as the ABSENCE of the key.
  // Cleared when `infiniteScroll` is set.
  pageUrlParamKey?: string
  // Path to the rows inside a wrapped REST/JavaScript payload, when the list is
  // bound to one (`data?.templates` -> `['templates']`). See `items-path.ts`.
  itemsPath?: string[]
  // Computed category
  category: 'paginated+search' | 'paginated-only' | 'search-only' | 'plain'
}

interface StateRegistry {
  usages: DataSourceUsage[]
  // Map from dataSourceIdentifier to all usages with that identifier
  byDataSourceId: Map<string, DataSourceUsage[]>
  // Map from arrayMapperRenderProp to usage
  byArrayMapperRenderProp: Map<string, DataSourceUsage>
}

// The UIDL's `filters.content` array is the tree the inspector authored:
// `{ type: 'group', operator: 'and' | 'or', children: [...] }` entries around
// `{ source, destination, operand }` conditions, nested as deep as the user
// grouped them. The tree is kept as it is — the generated fetchers read it with
// `normalizeFilterTree`, so an `or` group stays an `or`. Only junk is dropped:
// an entry that is neither a group nor a condition (a half-built inspector
// row) would otherwise reach the API as `{ source: '', destination: '' }`.
// Entries without an explicit `type` are the legacy flat form and are
// conditions.
function readFilterTree(filters: any[]): any[] {
  if (!Array.isArray(filters)) {
    return []
  }
  return pruneFilterTree(
    filters,
    (entry: any) => entry.type === undefined || entry.type === 'condition'
  )
}

// Walks the filter tree to extract every `urlSearchParams` reference key
// (e.g. `'categoryFilter'`). Used to (a) inject `const router = useRouter()`
// once at the top of the component, (b) wire `router.query.<key>` into the
// `useMemo` dependency array so the client-side fetch reruns whenever the
// buyer navigates to a URL with a different `?key=value`. Returned in the
// order keys first appear so the generated dep array stays stable.
function collectFilterUrlSearchParamKeys(filters: any[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const f of collectFilterLeafConditions(filters) as any[]) {
    const dest = f?.destination
    if (!ASTUtils.isUIDLDynamicReference(dest)) {
      continue
    }
    const content = (dest as { content?: { referenceType?: string; id?: string } }).content
    if (!content || content.referenceType !== 'urlSearchParams' || !content.id) {
      continue
    }
    if (seen.has(content.id)) {
      continue
    }
    seen.add(content.id)
    out.push(content.id)
  }
  return out
}

// The filter tree with every dynamic destination pruned — what `getStaticProps`
// can resolve at build time. Groups keep their operator; a group left empty by
// the pruning disappears with it (`pruneFilterTree`).
function staticFiltersOf(usage: DataSourceUsage): any[] {
  return pruneFilterTree(
    usage.filters || [],
    (f: any) => !ASTUtils.isUIDLDynamicReference(f.destination)
  )
}

// Returns true when any filter destination is a `urlSearchParams` dynamic
// reference — used by the plugin to know it needs to import `useRouter` and
// emit `const router = useRouter()` at the top of the component. Cheaper to
// test against the precomputed key list once than to walk all filters on
// every check.
function hasUrlSearchParamFilters(usage: DataSourceUsage): boolean {
  return usage.filterUrlSearchParamKeys.length > 0
}

// Appends `router.query.<key>` member expressions to a useMemo deps array so
// every client-side fetch refires when the buyer navigates between URLs
// that differ only by `?key=value`. React's shallow-compare semantics treat
// the member expression as a distinct value per render, so the array stays
// stable across paints with the same query string and changes the moment
// the URL does. Skip the bare-identifier dedupe `filterStateIds` uses —
// member expressions never collide with state identifiers, and the deps
// array allows duplicates without harm.
function pushUrlSearchParamMemoDeps(memoDeps: types.Expression[], usage: DataSourceUsage): void {
  for (const key of usage.filterUrlSearchParamKeys) {
    memoDeps.push(
      types.memberExpression(
        types.memberExpression(types.identifier('router'), types.identifier('query')),
        types.identifier(key)
      )
    )
  }
}

// Builds the AST for `!router.query.<key1> && !router.query.<key2> && ...`,
// used as a runtime guard around `initialData={props.X}` so the server-
// prefetched (unfiltered) data is only handed to `DataProvider` when the
// URL has no active filter. Without this guard, navigating to
// `/products-list?categoryFilter=Rings` (especially via soft Next.js
// transitions where the page component remounts with fresh getStaticProps
// but the buyer's URL filter is still in scope) shows the unfiltered list
// for the first paint AND keeps it on screen because `DataProvider`'s
// `passFetchBecauseWeHaveInitialData` ref skips the very first fetch when
// `initialData !== undefined`. By emitting `undefined` here whenever ANY
// url-search-param filter is set, the DataProvider's mount-time fetch runs
// immediately with the filtered params instead of presenting stale data.
//
// Returns `null` when the usage has no url-search-param filters at all —
// callers fall back to the existing `props.X` expression unchanged so
// non-filtered pages still benefit from the SSR prefetch.
function buildNoUrlFilterGuard(usage: DataSourceUsage): types.Expression | null {
  if (
    usage.filterUrlSearchParamKeys.length === 0 &&
    usage.filterStateIds.length === 0 &&
    usage.filterPropIds.length === 0
  ) {
    return null
  }
  const guards: types.Expression[] = []
  for (const key of usage.filterUrlSearchParamKeys) {
    guards.push(
      types.unaryExpression(
        '!',
        types.memberExpression(
          types.memberExpression(types.identifier('router'), types.identifier('query')),
          types.identifier(key)
        ),
        true
      )
    )
  }
  // State-bound filter destinations (e.g. `selectedCategory`) emit as bare
  // identifiers, so the corresponding guard is `!selectedCategory`. An empty
  // string ('') for the state — which the GUI emits when the user picks the
  // "All Categories" reset option — is falsy and so passes through the guard
  // exactly like a missing URL param: initialData (unfiltered prefetch) wins
  // until the user picks a real value.
  for (const id of usage.filterStateIds) {
    guards.push(types.unaryExpression('!', types.identifier(id), true))
  }
  // Prop-bound filter destinations read `props.<id>` (a constant per page
  // instance), so the guard is `!props.<id>` — mirroring the value expression
  // exactly so the bare-identifier ReferenceError can't reappear here.
  for (const id of usage.filterPropIds) {
    guards.push(
      types.unaryExpression(
        '!',
        types.memberExpression(types.identifier('props'), types.identifier(id)),
        true
      )
    )
  }
  return guards.reduce((acc, next) => types.logicalExpression('&&', acc, next))
}

// Wraps an existing `initialData` condition with the additional "no URL
// filter active" guard so server-prefetched data is only handed to
// DataProvider when both (a) the original guard (page === 1, no search
// query, etc.) AND (b) every relevant `router.query.<key>` is falsy. See
// `buildNoUrlFilterGuard` for the rationale on why bare-identity feature
// detection is safer than the `dynamicSort`-style "always undefined" path.
function wrapInitialDataWithUrlFilterGuard(
  baseCondition: types.Expression,
  usage: DataSourceUsage
): types.Expression {
  const noFilterGuard = buildNoUrlFilterGuard(usage)
  if (!noFilterGuard) {
    return baseCondition
  }
  return types.logicalExpression('&&', baseCondition, noFilterGuard)
}

// Builds the destination AST for a single filter entry. Replaces the bare
// `ASTUtils.convertFilterDestinationToExpression(filter.destination)` call
// at every emit site so `urlSearchParams` references resolve to
// `router?.query?.<key>` instead of falling through to a bare identifier
// (which the existing helper would emit, leaving the client-side fetch
// referencing an undeclared symbol).
//
// State and prop references delegate back to the shared helper so the
// existing inspector behaviour (state-bound filter destinations) keeps
// working unchanged. `router?.query?.<key>` is the same shape the
// `createNextUrlSearchParamsPlugin`-driven `dynamicReferencePrefixMap`
// emits for page-level navlink reads.
function buildFilterDestinationExpression(destination: unknown): types.Expression {
  if (ASTUtils.isUIDLDynamicReference(destination)) {
    const content = (destination as { content?: { referenceType?: string; id?: string } }).content
    if (content?.referenceType === 'urlSearchParams' && content?.id) {
      // router?.query?.<id> — the optional-chain survives the first paint
      // where Next.js's `useRouter()` returns `null` during static export
      // hydration, so the fetch doesn't crash with "Cannot read properties
      // of null" before the router is ready.
      return types.optionalMemberExpression(
        types.optionalMemberExpression(
          types.identifier('router'),
          types.identifier('query'),
          false,
          true
        ),
        types.identifier(content.id),
        false,
        true
      )
    }
  }
  return ASTUtils.convertFilterDestinationToExpression(destination)
}

// Scan UIDL to find all data source usages and build a registry
function buildStateRegistry(
  uidlNode: any,
  stateDefinitions?: Record<string, UIDLStateDefinition>
): StateRegistry {
  const usages: DataSourceUsage[] = []
  const byDataSourceId = new Map<string, DataSourceUsage[]>()
  const byArrayMapperRenderProp = new Map<string, DataSourceUsage>()
  let index = 0

  const traverse = (
    node: any,
    parentDataSource?: { identifier: string; resourceDef: any; resourceParams: any }
  ): void => {
    if (!node || typeof node !== 'object') {
      return
    }

    // Found a data-source-list (DataProvider)
    if (node.type === 'data-source-list' && node.content?.renderPropIdentifier) {
      const dsIdentifier = node.content.renderPropIdentifier
      const resourceDef = node.content.resourceDefinition || {}
      const resourceParams = node.content.resource?.params || {}

      // Look for cms-list-repeater inside this data-source-list
      const newParent = {
        identifier: dsIdentifier,
        resourceDef,
        resourceParams,
      }

      // Traverse into success/error/loading nodes
      if (node.content.nodes?.success) {
        traverse(node.content.nodes.success, newParent)
      }
      if (node.content.nodes?.error) {
        traverse(node.content.nodes.error, newParent)
      }
      if (node.content.nodes?.loading) {
        traverse(node.content.nodes.loading, newParent)
      }
      return
    }

    // Found a cms-list-repeater (Repeater with pagination/search config)
    const isCmsListRepeater =
      node.type === 'cms-list-repeater' ||
      (node.type === 'element' && node.content?.elementType === 'cms-list-repeater')

    if (isCmsListRepeater && parentDataSource) {
      const content = node.content || node
      const arrayMapperRenderProp = content.renderPropIdentifier

      if (arrayMapperRenderProp) {
        // Extract query columns from parent's resource params
        let queryColumns: string[] = []
        if (parentDataSource.resourceParams?.queryColumns?.content) {
          queryColumns = parentDataSource.resourceParams.queryColumns.content
        }

        // Extract sorts from parent's resource params (legacy static array form)
        let sorts: any[] = []
        if (parentDataSource.resourceParams?.sorts?.content) {
          sorts = parentDataSource.resourceParams.sorts.content
        }

        // If legacy sorts aren't set, fall back to the single-column sort fields
        // on the cms-list-repeater. A FIXED one (a column chosen in the editor,
        // e.g. a blog listing's newest first) is a static sort: read as dynamic,
        // it made the list drop the server-side first page (`initialData` below
        // is skipped for a dynamic sort) — the pre-rendered HTML carried no
        // posts, and the browser fetched page 1 a second time. Only a sort
        // bound to state (the admin panel's sortable columns) is dynamic.
        //
        // A sort the visitor picks still starts somewhere — the store's sort
        // dropdown at "Name A-Z". Known at build time, it orders the
        // server-side first page, which the list then shows while the visitor
        // leaves the sort alone. Read as a plain list's page fetch reads it.
        const repeaterSort =
          !sorts || sorts.length === 0
            ? readRepeaterSort(content.sort, content.sortDirection, stateDefinitions)
            : {}
        if (repeaterSort.fixed) {
          sorts = [repeaterSort.fixed]
        }
        const dynamicSort = repeaterSort.dynamic
        const startingSort = repeaterSort.starting

        // Extract filters from parent's resource params, keeping the group tree
        // the inspector authored (see `readFilterTree`).
        let filters: any[] = []
        if (parentDataSource.resourceParams?.filters?.content) {
          filters = readFilterTree(parentDataSource.resourceParams.filters.content)
        }

        // Split dynamic destination keys by reference type. `state`/`prop`
        // refs resolve to bare identifiers (so they're useMemo deps as-is);
        // `urlSearchParams` refs resolve to `router.query.<key>` and need a
        // `useRouter()` declaration injected separately.
        const filterStateIds: string[] = []
        const filterPropIds: string[] = []
        for (const f of collectFilterLeafConditions(filters) as any[]) {
          if (!ASTUtils.isUIDLDynamicReference(f.destination)) {
            continue
          }
          const destinationContent = (
            f.destination as { content?: { referenceType?: string; id?: string } }
          ).content
          if (!destinationContent || !destinationContent.id) {
            continue
          }
          if (destinationContent.referenceType === 'urlSearchParams') {
            continue
          }
          // `prop` destinations resolve to `props.<id>` (see
          // buildFilterDestinationExpression / convertFilterDestinationToExpression),
          // so they must NOT be emitted as bare deps. Route them to filterPropIds.
          if (destinationContent.referenceType === 'prop') {
            filterPropIds.push(destinationContent.id)
            continue
          }
          filterStateIds.push(destinationContent.id)
        }
        const filterUrlSearchParamKeys: string[] = collectFilterUrlSearchParamKeys(filters)

        // Extract limit from parent's resource params (for plain array mappers)
        let limit = 0
        if (parentDataSource.resourceParams?.limit?.content) {
          limit = parentDataSource.resourceParams.limit.content
        }

        // For paginated mappers, use perPage from cms-list-repeater
        // For plain mappers, use limit from data-source-list resource params
        const effectivePerPage = content.paginated
          ? resolveRepeaterPerPage(content.perPage)
          : limit || content.perPage

        const searchDefaultValue = parseSearchDefaultValue(content.searchDefaultValue)

        // URL two-way binding key for the search input. Only honoured when it
        // is a non-empty string; blank / non-string values fall back to the
        // plain (non-URL-synced) search behaviour.
        const searchUrlParamKey =
          typeof content.searchUrlParamKey === 'string' &&
          content.searchUrlParamKey.trim().length > 0
            ? content.searchUrlParamKey.trim()
            : undefined

        // An accumulating list has no discrete pages, so it can neither jump
        // between them nor put one in the URL. Normalising here — rather than at
        // each of the ~6 emit sites — keeps every downstream branch able to trust
        // `paginationMode` / `pageUrlParamKey` on their own.
        const infiniteScroll = !!content.infiniteScroll
        const pageUrlParamKey =
          !infiniteScroll &&
          typeof content.pageUrlParamKey === 'string' &&
          content.pageUrlParamKey.trim().length > 0
            ? content.pageUrlParamKey.trim()
            : undefined
        const paginationMode: 'buttons' | 'numbered' =
          !infiniteScroll && content.paginationMode === 'numbered' ? 'numbered' : 'buttons'

        const usage: DataSourceUsage = {
          index: index++,
          dataSourceIdentifier: parentDataSource.identifier,
          arrayMapperRenderProp,
          nodeId: typeof content.nodeId === 'string' ? content.nodeId : undefined,
          resourceDefinition: {
            dataSourceId: parentDataSource.resourceDef.dataSourceId || '',
            tableName: parentDataSource.resourceDef.tableName || '',
            dataSourceType: parentDataSource.resourceDef.dataSourceType || '',
          },
          paginated: !!content.paginated,
          perPage: effectivePerPage,
          searchEnabled: !!content.searchEnabled,
          searchDebounce: content.searchDebounce || 300,
          searchDefaultValue,
          searchUrlParamKey,
          queryColumns,
          sorts,
          dynamicSort,
          startingSort,
          filters,
          filterStateIds,
          filterPropIds,
          filterUrlSearchParamKeys,
          cache: resolveCacheFromRepeaterContent(content.cache, parentDataSource.resourceDef),
          paginationMode,
          infiniteScroll,
          infiniteScrollLoadMore: infiniteScroll && !!content.infiniteScrollLoadMore,
          pageUrlParamKey,
          itemsPath: extractItemsPath(
            content.source,
            parentDataSource.identifier,
            parentDataSource.resourceDef.dataSourceType || ''
          ),
          category: 'plain',
        }

        // Determine category
        if (usage.paginated && usage.searchEnabled) {
          usage.category = 'paginated+search'
        } else if (usage.paginated) {
          usage.category = 'paginated-only'
        } else if (usage.searchEnabled) {
          usage.category = 'search-only'
        }

        usages.push(usage)

        // Add to maps
        if (!byDataSourceId.has(usage.dataSourceIdentifier)) {
          byDataSourceId.set(usage.dataSourceIdentifier, [])
        }
        byDataSourceId.get(usage.dataSourceIdentifier)!.push(usage)
        byArrayMapperRenderProp.set(arrayMapperRenderProp, usage)
      }

      // Continue traversing inside the repeater
      if (content.nodes?.list) {
        traverse(content.nodes.list, parentDataSource)
      }
      return
    }

    // Recurse into children
    if (node.content?.children && Array.isArray(node.content.children)) {
      for (const child of node.content.children) {
        traverse(child, parentDataSource)
      }
    }
    if (node.content?.node) {
      traverse(node.content.node, parentDataSource)
    }
    if (node.content?.nodes) {
      if (node.content.nodes.success) {
        traverse(node.content.nodes.success, parentDataSource)
      }
      if (node.content.nodes.error) {
        traverse(node.content.nodes.error, parentDataSource)
      }
      if (node.content.nodes.loading) {
        traverse(node.content.nodes.loading, parentDataSource)
      }
      if (node.content.nodes.list) {
        traverse(node.content.nodes.list, parentDataSource)
      }
      if (node.content.nodes.empty) {
        traverse(node.content.nodes.empty, parentDataSource)
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        traverse(child, parentDataSource)
      }
    }
  }

  traverse(uidlNode)

  return { usages, byDataSourceId, byArrayMapperRenderProp }
}

// Generate state variable names for a usage
function getStateVarsForUsage(usage: DataSourceUsage): {
  pageStateVar: string
  setPageStateVar: string
  maxPagesStateVar: string
  setMaxPagesStateVar: string
  /** The counted row total behind a `range` control; `null` until counted. */
  totalStateVar: string
  setTotalStateVar: string
  searchQueryVar: string
  setSearchQueryVar: string
  debouncedSearchQueryVar: string
  setDebouncedSearchQueryVar: string
  combinedStateVar: string
  setCombinedStateVar: string
  skipDebounceRefVar: string
  /** Ref numbering the count requests, so an overtaken count response is dropped. */
  countSeqRefVar: string
  propsPrefix: string
} {
  const idx = usage.index

  return {
    pageStateVar: `ds_${idx}_page`,
    setPageStateVar: `setDs_${idx}_page`,
    maxPagesStateVar: `ds_${idx}_maxPages`,
    setMaxPagesStateVar: `setDs_${idx}_maxPages`,
    totalStateVar: `ds_${idx}_total`,
    setTotalStateVar: `setDs_${idx}_total`,
    searchQueryVar: `ds_${idx}_searchQuery`,
    setSearchQueryVar: `setDs_${idx}_searchQuery`,
    debouncedSearchQueryVar: `ds_${idx}_debouncedQuery`,
    setDebouncedSearchQueryVar: `setDs_${idx}_debouncedQuery`,
    combinedStateVar: `ds_${idx}_state`,
    setCombinedStateVar: `setDs_${idx}_state`,
    skipDebounceRefVar: `ds_${idx}_skipDebounce`,
    countSeqRefVar: `ds_${idx}_countSeq`,
    propsPrefix: `${usage.dataSourceIdentifier}_ds_${idx}`,
  }
}

// True when a usage actually emits the search ⇄ URL sync effects: it must carry
// a non-empty `searchUrlParamKey` AND own a search query state (only the
// `paginated+search` and `search-only` categories declare `ds_N_searchQuery`).
// Single source of truth for both the effect emission and the `useRouter`
// injection, so a `searchUrlParamKey` mistakenly set on a non-search mapper
// never injects an unused `const router = useRouter()`.
function usageHasSearchUrlSync(usage: DataSourceUsage): boolean {
  return (
    !!usage.searchUrlParamKey &&
    (usage.category === 'paginated+search' || usage.category === 'search-only')
  )
}

// The page ⇄ URL counterpart of `usageHasSearchUrlSync`: the usage must carry a
// `pageUrlParamKey` AND own a page state (only the paginated categories declare
// `ds_N_page` / `ds_N_state.page`). `infiniteScroll` usages are already excluded
// by the registry, which clears their key.
function usageHasPageUrlSync(usage: DataSourceUsage): boolean {
  return (
    !!usage.pageUrlParamKey &&
    usage.paginated &&
    !usage.infiniteScroll &&
    (usage.category === 'paginated+search' || usage.category === 'paginated-only')
  )
}

// Emits the two URL-sync effects for a search input bound to a URL param
// (`searchUrlParamKey`), reusing the shared `URLSearchParamSync` builders so the
// search input behaves exactly like the `selectedCategory` / `sortBy` dropdowns:
//
//   • read-back  (URL → input): browser back/forward, shallow `router.push`,
//     and deep links flow into the immediate `ds_N_searchQuery` input state;
//     the existing debounce effect then carries the change into the debounced
//     value and the data fetch.
//   • write-back (debounced → URL): the DEBOUNCED query is pushed onto the URL
//     so it survives reloads and is shareable. Keying on the debounced value
//     (not the raw input) means the URL updates only after the user stops
//     typing — never on every keystroke — honouring the "search runs after a
//     debounce" contract and avoiding a flood of `router.replace` history
//     churn.
//
// Loop-free: the write-back skips when the URL already equals the value, and the
// read-back uses functional `setState(prev => prev === next ? prev : next)`, so
// a user edit fires write-back once and the echoed read-back bails without a
// re-render. No-op unless the usage actually has a search query state
// (paginated+search or search-only) AND a non-empty `searchUrlParamKey`.
function pushSearchUrlSyncEffects(
  effectStatements: types.Statement[],
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): void {
  if (!usageHasSearchUrlSync(usage)) {
    return
  }

  // The canonical (debounced) query the URL should reflect. For
  // paginated+search it lives on the combined state object as
  // `ds_N_state.debouncedQuery`; for search-only it is the standalone
  // `ds_N_debouncedQuery` state.
  const buildDebouncedValueExpr = (): types.Expression =>
    usage.category === 'paginated+search'
      ? types.memberExpression(
          types.identifier(vars.combinedStateVar),
          types.identifier('debouncedQuery')
        )
      : types.identifier(vars.debouncedSearchQueryVar)

  // The query starts at its default (see `buildSearchQueryInitAST`), so the
  // pair must agree on who goes first: the read-back adopts the address, THEN
  // the write-back may write — before that, its first run would delete the very
  // `?<key>=` the read-back is about to adopt.
  const adoptedRefVar = `ds_${usage.index}_searchUrlAdopted`
  const adopterVar = `ds_${usage.index}_adoptUrlSearch`
  effectStatements.push(
    types.variableDeclaration('const', [
      types.variableDeclarator(
        types.identifier(adoptedRefVar),
        types.callExpression(types.identifier('useRef'), [types.booleanLiteral(false)])
      ),
    ]),
    buildUrlSearchAdopter(adopterVar, usage, vars)
  )

  // write-back: debounced query → `?<searchUrlParamKey>=`
  effectStatements.push(
    URLSearchParamSync.buildUrlWriteBackEffect(
      usage.searchUrlParamKey,
      buildDebouncedValueExpr(),
      buildDebouncedValueExpr(),
      undefined,
      adoptedRefVar
    )
  )
  // read-back: `?<searchUrlParamKey>=` → the input AND the applied query at once
  // (`ds_N_adoptUrlSearch`), so an address is not a typed change: it skips the
  // debounce and keeps a page the address carries — `?searchKeyword=x&page=3`
  // lands on page 3.
  effectStatements.push(
    URLSearchParamSync.buildUrlReadBackEffect(
      usage.searchUrlParamKey,
      adopterVar,
      undefined,
      adoptedRefVar
    )
  )
}

// `const ds_N_adoptUrlSearch = (update) => { … }`: the setter the search's URL
// read-back calls with its `(prev) => next` updater. It moves the input and the
// applied (debounced) query together. A list whose page is in the address
// keeps its page — the page sync sets it from the same address. Any other
// list starts the new query on page 1, as a typed change does in the debounce
// effect: an appending list has usually advanced past page 1 by the time the
// router is ready, and the query's first answer would otherwise be its page 2
// — empty for a query only a few rows match.
function buildUrlSearchAdopter(
  adopterVar: string,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): types.VariableDeclaration {
  const update = types.identifier('update')
  const pageReset = usageHasPageUrlSync(usage)
    ? []
    : [types.objectProperty(types.identifier('page'), types.numericLiteral(1))]
  const applyToDebounced =
    usage.category === 'paginated+search'
      ? // setDs_N_state((state) => {
        //   const next = update(state.debouncedQuery)
        //   return next === state.debouncedQuery ? state : { ...state, page: 1, debouncedQuery: next }
        // })
        types.callExpression(types.identifier(vars.setCombinedStateVar), [
          types.arrowFunctionExpression(
            [types.identifier('state')],
            types.blockStatement([
              types.variableDeclaration('const', [
                types.variableDeclarator(
                  types.identifier('next'),
                  types.callExpression(types.identifier('update'), [
                    types.memberExpression(
                      types.identifier('state'),
                      types.identifier('debouncedQuery')
                    ),
                  ])
                ),
              ]),
              types.returnStatement(
                types.conditionalExpression(
                  types.binaryExpression(
                    '===',
                    types.identifier('next'),
                    types.memberExpression(
                      types.identifier('state'),
                      types.identifier('debouncedQuery')
                    )
                  ),
                  types.identifier('state'),
                  types.objectExpression([
                    types.spreadElement(types.identifier('state')),
                    ...pageReset,
                    types.objectProperty(
                      types.identifier('debouncedQuery'),
                      types.identifier('next')
                    ),
                  ])
                )
              ),
            ])
          ),
        ])
      : types.callExpression(types.identifier(vars.setDebouncedSearchQueryVar), [update])
  return types.variableDeclaration('const', [
    types.variableDeclarator(
      types.identifier(adopterVar),
      types.arrowFunctionExpression(
        [types.identifier('update')],
        types.blockStatement([
          types.expressionStatement(
            types.callExpression(types.identifier(vars.setSearchQueryVar), [
              types.identifier('update'),
            ])
          ),
          types.expressionStatement(applyToDebounced),
        ])
      )
    ),
  ])
}

// How one usage reads and writes its current page.
//
// A paginated+search list keeps the page inside a combined
// `{ page, debouncedQuery }` object so a search reset can replace both at once,
// while a paginated-only list has a plain `ds_N_page`. Every control that moves
// the page goes through this pair rather than re-deriving the distinction.
function getPageAccessors(
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): {
  currentPageExpr: () => types.Expression
  buildSetPageStatement: (pageExpr: types.Expression) => types.Expression
} {
  const isCombinedState = usage.category === 'paginated+search'

  return {
    currentPageExpr: () =>
      isCombinedState
        ? types.memberExpression(types.identifier(vars.combinedStateVar), types.identifier('page'))
        : types.identifier(vars.pageStateVar),
    // Functional updates that bail when the page is unchanged: clicking the
    // page you are already on must not schedule a render, and with it a refetch.
    buildSetPageStatement: (pageExpr: types.Expression) =>
      isCombinedState
        ? types.callExpression(types.identifier(vars.setCombinedStateVar), [
            types.arrowFunctionExpression(
              [types.identifier('state')],
              types.conditionalExpression(
                types.binaryExpression(
                  '===',
                  types.memberExpression(types.identifier('state'), types.identifier('page')),
                  types.cloneNode(pageExpr, true) as types.Expression
                ),
                types.identifier('state'),
                types.objectExpression([
                  types.spreadElement(types.identifier('state')),
                  types.objectProperty(
                    types.identifier('page'),
                    types.cloneNode(pageExpr, true) as types.Expression
                  ),
                ])
              )
            ),
          ])
        : types.callExpression(types.identifier(vars.setPageStateVar), [
            types.arrowFunctionExpression(
              [types.identifier('page')],
              types.conditionalExpression(
                types.binaryExpression(
                  '===',
                  types.identifier('page'),
                  types.cloneNode(pageExpr, true) as types.Expression
                ),
                types.identifier('page'),
                types.cloneNode(pageExpr, true) as types.Expression
              )
            ),
          ]),
  }
}

/**
 * Advance one page, unless the count already says this is the last one. Shared
 * by the scroll sentinel and the Load More button.
 *
 * ⛔ The next page is derived from the updater's OWN argument, never from the
 * page in scope. The sentinel's effect is re-armed on `hasMore` / `maxPages`,
 * and neither changes on an append while the total is unknown — so a captured
 * `ds_N_page` would still read 1 on the second intersection and the list would
 * stop growing after one page, on exactly the sources that cannot be counted.
 */
function buildAdvancePageStatement(
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): types.Statement {
  const isCombinedState = usage.category === 'paginated+search'
  const paramName = isCombinedState ? 'state' : 'page'
  const pageOfParam = (): types.Expression =>
    isCombinedState
      ? types.memberExpression(types.identifier(paramName), types.identifier('page'))
      : types.identifier(paramName)

  // maxPages > 0 && <param page> >= maxPages
  const atLastPage = types.logicalExpression(
    '&&',
    types.binaryExpression('>', types.identifier(vars.maxPagesStateVar), types.numericLiteral(0)),
    types.binaryExpression('>=', pageOfParam(), types.identifier(vars.maxPagesStateVar))
  )
  const nextPage = types.binaryExpression('+', pageOfParam(), types.numericLiteral(1))

  return types.expressionStatement(
    types.callExpression(
      types.identifier(isCombinedState ? vars.setCombinedStateVar : vars.setPageStateVar),
      [
        types.arrowFunctionExpression(
          [types.identifier(paramName)],
          types.conditionalExpression(
            atLastPage,
            types.identifier(paramName),
            isCombinedState
              ? types.objectExpression([
                  types.spreadElement(types.identifier(paramName)),
                  types.objectProperty(types.identifier('page'), nextPage),
                ])
              : nextPage
          )
        ),
      ]
    )
  )
}

// The accumulator, the end-of-data flag and (in auto mode) the sentinel ref,
// declared only for a mapper that appends.
function pushInfiniteScrollDeclarations(
  stateDeclarations: types.Statement[],
  effectStatements: types.Statement[],
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): void {
  if (!usage.infiniteScroll || !usage.paginated) {
    return
  }
  const infiniteVars = getInfiniteScrollVars(usage.index)
  const { currentPageExpr } = getPageAccessors(usage, vars)
  const usesSentinel = !usage.infiniteScrollLoadMore

  stateDeclarations.push(
    ...buildInfiniteScrollDeclarations(
      infiniteVars,
      vars.maxPagesStateVar,
      currentPageExpr(),
      usesSentinel
    )
  )

  if (usesSentinel) {
    effectStatements.push(
      buildSentinelObserverEffect(infiniteVars, vars.maxPagesStateVar, () =>
        buildAdvancePageStatement(usage, vars)
      )
    )
  }
}

// The `useMemo` holding the visible page numbers, declared only for a mapper in
// numbered mode.
function pushPageTokensDeclaration(
  stateDeclarations: types.Statement[],
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): void {
  if (usage.paginationMode !== 'numbered' || !usage.paginated) {
    return
  }
  const { currentPageExpr } = getPageAccessors(usage, vars)
  stateDeclarations.push(
    buildPageTokensDeclaration(usage.index, vars.maxPagesStateVar, currentPageExpr())
  )
}

// Emits the page ⇄ `?<key>=` sync for a mapper bound to `pageUrlParamKey` — the
// pagination counterpart of `pushSearchUrlSyncEffects`, but a SINGLE effect
// that owns both directions. `page-url-sync.ts` explains at length why the
// usual read-back / write-back pair cannot be used here.
//
// ⛔ MUST be pushed AFTER the filter/sort reset effect. Both can fire in one
// flush on a navigation that changes filter and page together; effects run in
// emission order, so this one running LAST is what makes the URL win when it
// carries a page, while a plain user filter change (whose URL has not moved
// yet) is left with the reset's page 1 and writes that back.
function pushPageUrlSyncEffects(
  stateDeclarations: types.Statement[],
  effectStatements: types.Statement[],
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): void {
  if (!usageHasPageUrlSync(usage)) {
    return
  }
  const refVar = `ds_${usage.index}_pageUrlRef`
  const { currentPageExpr, buildSetPageStatement } = getPageAccessors(usage, vars)

  stateDeclarations.push(buildPageUrlRefDeclaration(refVar))
  effectStatements.push(
    buildPageUrlSyncEffect({
      paramKey: usage.pageUrlParamKey as string,
      refVar,
      currentPageExpr,
      buildSetPageStatement,
    })
  )
}

// The name of the ref holding this usage's last-seen filter/sort signature.
function getPageResetRefVar(usage: DataSourceUsage): string {
  return `ds_${usage.index}_filterResetRef`
}

// Everything that can narrow this list: filter destinations (state-, prop- and
// URL-bound) plus the state a dynamic sort reads. Sort does not change WHICH
// rows match, but it does change which row is on which page, so holding the
// visitor on page 5 across a sort change shows them an arbitrary window of a
// list they just reordered.
function collectPageResetDeps(usage: DataSourceUsage): PageResetDeps {
  return {
    stateIds: [...usage.filterStateIds, ...(usage.dynamicSort?.depStateIds ?? [])],
    propIds: usage.filterPropIds,
    urlSearchParamKeys: usage.filterUrlSearchParamKeys,
  }
}

// Emits the "a filter or sort changed ⇒ go back to page 1" effect for one
// paginated usage. No-op for a list nothing can filter or reorder, so a mapper
// without filters generates byte-for-byte what it always did.
function pushFilterSortPageResetEffect(
  stateDeclarations: types.Statement[],
  effectStatements: types.Statement[],
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): void {
  if (!usage.paginated) {
    return
  }
  const deps = collectPageResetDeps(usage)
  if (hasNoPageResetDeps(deps)) {
    return
  }

  const refVar = getPageResetRefVar(usage)
  stateDeclarations.push(buildPageResetRefDeclaration(refVar))

  // The setter bails when the page is already 1 (see `getPageAccessors`), so a
  // visitor who was on page 1 all along and merely ticked a category does not
  // get an extra render — and with it an extra fetch.
  const { buildSetPageStatement } = getPageAccessors(usage, vars)

  effectStatements.push(
    buildFilterSortPageResetEffect(refVar, deps, () =>
      types.expressionStatement(buildSetPageStatement(types.numericLiteral(1)))
    )
  )
}

// ==================== MAIN PLUGIN ====================

export const createNextArrayMapperPaginationPlugin: ComponentPluginFactory<{}> = () => {
  const paginationPlugin: ComponentPlugin = async (structure) => {
    const { uidl, chunks, dependencies, options } = structure

    const componentChunk = chunks.find((chunk) => chunk.name === 'jsx-component')
    if (!componentChunk || componentChunk.type !== ChunkType.AST) {
      return structure
    }

    if (!options || !options.dataSources || !options.extractedResources) {
      return structure
    }

    const variableDeclaration = componentChunk.content as types.VariableDeclaration
    if (!variableDeclaration.declarations || variableDeclaration.declarations.length === 0) {
      return structure
    }
    const declarator = variableDeclaration.declarations[0] as types.VariableDeclarator
    if (!declarator.init) {
      return structure
    }
    const arrowFunction = declarator.init as types.ArrowFunctionExpression
    if (!arrowFunction.body) {
      return structure
    }
    const blockStatement = arrowFunction.body as types.BlockStatement

    // The "Showing 1–8 of 12" texts. Known up front because a component that
    // draws one needs the counted TOTAL in state — `ds_N_maxPages` alone cannot
    // say how many rows there are — and that state, with the live count that
    // fills it, is declared per usage below. A component without one emits
    // exactly what it always did.
    const rangeControls = findRangeControls(blockStatement)
    const hasRangeControl = rangeControls.length > 0

    // STEP 1: Build state registry from UIDL
    const registry = buildStateRegistry(uidl.node, uidl.stateDefinitions)

    if (registry.usages.length === 0) {
      return structure
    }

    // Check if this is a page or component
    // Pages have getStaticProps, components don't
    const getStaticPropsChunk = chunks.find((chunk) => chunk.name === 'getStaticProps')
    const isPage = !!getStaticPropsChunk

    // In a multi-language project every fetch says which language it is for —
    // see `request-locale.ts`. Decided once for the whole component.
    const localized = isLocalizedProject(options)

    // Add React dependencies
    if (!dependencies.useState) {
      dependencies.useState = {
        type: 'library',
        path: 'react',
        version: '',
        meta: { namedImport: true },
      }
    }
    if (!dependencies.useMemo) {
      dependencies.useMemo = {
        type: 'library',
        path: 'react',
        version: '',
        meta: { namedImport: true },
      }
    }
    if (!dependencies.useCallback) {
      dependencies.useCallback = {
        type: 'library',
        path: 'react',
        version: '',
        meta: { namedImport: true },
      }
    }
    if (!dependencies.useRef) {
      dependencies.useRef = {
        type: 'library',
        path: 'react',
        version: '',
        meta: { namedImport: true },
      }
    }
    if (!dependencies.useEffect) {
      dependencies.useEffect = {
        type: 'library',
        path: 'react',
        version: '',
        meta: { namedImport: true },
      }
    }

    if (!componentChunk.meta) {
      componentChunk.meta = {}
    }
    componentChunk.meta.isClientComponent = true

    // STEP 2: Generate state declarations for all usages
    const stateDeclarations: types.Statement[] = []
    const effectStatements: types.Statement[] = []

    registry.usages.forEach((usage) => {
      if (usage.category === 'plain') {
        return // Plain mappers don't need state
      }

      const vars = getStateVarsForUsage(usage)

      if (usage.category === 'paginated+search') {
        // Combined state object for pagination + search
        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.identifier(vars.skipDebounceRefVar),
              types.callExpression(types.identifier('useRef'), [types.booleanLiteral(true)])
            ),
          ])
        )

        // maxPages state
        const maxPagesInit = isPage
          ? types.logicalExpression(
              '||',
              types.optionalMemberExpression(
                types.identifier('props'),
                types.identifier(`${vars.propsPrefix}_maxPages`),
                false,
                true
              ),
              types.numericLiteral(0)
            )
          : types.numericLiteral(0)

        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.arrayPattern([
                types.identifier(vars.maxPagesStateVar),
                types.identifier(vars.setMaxPagesStateVar),
              ]),
              types.callExpression(types.identifier('useState'), [maxPagesInit])
            ),
          ])
        )

        // Combined state { page, debouncedQuery }
        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.arrayPattern([
                types.identifier(vars.combinedStateVar),
                types.identifier(vars.setCombinedStateVar),
              ]),
              types.callExpression(types.identifier('useState'), [
                types.objectExpression([
                  types.objectProperty(types.identifier('page'), types.numericLiteral(1)),
                  types.objectProperty(
                    types.identifier('debouncedQuery'),
                    buildSearchQueryInitAST(usage)
                  ),
                ]),
              ])
            ),
          ])
        )

        // Immediate search query state — seeded with `searchDefaultValue`, like
        // the debounced value above. A deep-linked `?searchKeyword=` is adopted
        // after mount by the URL read-back, which sets both at once; the
        // paginated+search `initialData` is gated on `!ds_N_state.debouncedQuery`,
        // so the adopted query makes the DataProvider fetch filtered rows
        // instead of reusing the unfiltered SSG prefetch the first render shows.
        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.arrayPattern([
                types.identifier(vars.searchQueryVar),
                types.identifier(vars.setSearchQueryVar),
              ]),
              types.callExpression(types.identifier('useState'), [buildSearchQueryInitAST(usage)])
            ),
          ])
        )

        // Debounce effect
        effectStatements.push(
          types.expressionStatement(
            types.callExpression(types.identifier('useEffect'), [
              types.arrowFunctionExpression(
                [],
                types.blockStatement([
                  types.ifStatement(
                    types.memberExpression(
                      types.identifier(vars.skipDebounceRefVar),
                      types.identifier('current')
                    ),
                    types.blockStatement([
                      types.expressionStatement(
                        types.assignmentExpression(
                          '=',
                          types.memberExpression(
                            types.identifier(vars.skipDebounceRefVar),
                            types.identifier('current')
                          ),
                          types.booleanLiteral(false)
                        )
                      ),
                      types.returnStatement(),
                    ])
                  ),
                  types.variableDeclaration('const', [
                    types.variableDeclarator(
                      types.identifier('timer'),
                      types.callExpression(types.identifier('setTimeout'), [
                        types.arrowFunctionExpression(
                          [],
                          types.blockStatement([
                            // ⛔ Functional, and a no-op when the query has not
                            // actually moved. This effect fires on ANY change to
                            // the input state — including the URL read-back
                            // echoing back a value the visitor never typed (a
                            // browser Forward to `?searchKeyword=x&page=3`) — and
                            // replacing the whole object would silently drop the
                            // page it had just adopted, as well as remount the
                            // provider on a `key` that contains the query.
                            types.expressionStatement(
                              types.callExpression(types.identifier(vars.setCombinedStateVar), [
                                types.arrowFunctionExpression(
                                  [types.identifier('state')],
                                  types.conditionalExpression(
                                    types.binaryExpression(
                                      '===',
                                      types.memberExpression(
                                        types.identifier('state'),
                                        types.identifier('debouncedQuery')
                                      ),
                                      types.identifier(vars.searchQueryVar)
                                    ),
                                    types.identifier('state'),
                                    types.objectExpression([
                                      types.objectProperty(
                                        types.identifier('page'),
                                        types.numericLiteral(1)
                                      ),
                                      types.objectProperty(
                                        types.identifier('debouncedQuery'),
                                        types.identifier(vars.searchQueryVar)
                                      ),
                                    ])
                                  )
                                ),
                              ])
                            ),
                          ])
                        ),
                        types.numericLiteral(usage.searchDebounce),
                      ])
                    ),
                  ]),
                  types.returnStatement(
                    types.arrowFunctionExpression(
                      [],
                      types.callExpression(types.identifier('clearTimeout'), [
                        types.identifier('timer'),
                      ])
                    )
                  ),
                ])
              ),
              types.arrayExpression([types.identifier(vars.searchQueryVar)]),
            ])
          )
        )

        // Count refetch effect
        const fileName = generateSafeFileName(
          usage.resourceDefinition.dataSourceType,
          usage.resourceDefinition.tableName,
          usage.resourceDefinition.dataSourceId
        )
        const urlParams: types.ObjectProperty[] = [
          types.objectProperty(
            types.identifier('query'),
            types.memberExpression(
              types.identifier(vars.combinedStateVar),
              types.identifier('debouncedQuery')
            )
          ),
        ]
        if (usage.queryColumns.length > 0) {
          urlParams.push(
            types.objectProperty(
              types.identifier('queryColumns'),
              types.callExpression(
                types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
                [types.arrayExpression(usage.queryColumns.map((c) => types.stringLiteral(c)))]
              )
            )
          )
        }
        // Add sorts to count fetch params if present
        if (usage.sorts && usage.sorts.length > 0) {
          urlParams.push(
            types.objectProperty(
              types.identifier('sorts'),
              types.callExpression(
                types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
                [
                  types.arrayExpression(
                    usage.sorts.map((sort: any) =>
                      types.objectExpression([
                        types.objectProperty(
                          types.identifier('field'),
                          types.stringLiteral(sort.field || '')
                        ),
                        types.objectProperty(
                          types.identifier('order'),
                          types.stringLiteral(sort.order || '')
                        ),
                      ])
                    )
                  ),
                ]
              )
            )
          )
        }
        // Add filters to count fetch params if present
        appendFiltersParam(urlParams, usage.filters, buildFilterDestinationExpression)
        appendItemsPathParam(urlParams, usage.itemsPath, 'collectionPath')

        const countEffectDeps: types.Expression[] = [
          types.memberExpression(
            types.identifier(vars.combinedStateVar),
            types.identifier('debouncedQuery')
          ),
        ]
        // Refresh the count whenever a state-bound filter destination changes
        // (e.g. user picks a category) so pagination tracks the filtered
        // result-set, not the mount-time unfiltered total. Without these
        // deps, ds_0_maxPages stays at the original count and the "Next"
        // button stays enabled past the actual last page of the filtered
        // results — letting the user click into empty pages.
        const countEffectSeen = new Set<string>()
        pushStateIdsAsDeps(countEffectDeps, countEffectSeen, usage.filterStateIds)
        pushPropIdsAsDeps(countEffectDeps, countEffectSeen, usage.filterPropIds)
        // Same goes for URL-driven filters (already documented above).
        pushUrlSearchParamMemoDeps(countEffectDeps, usage)
        if (hasRangeControl) {
          stateDeclarations.push(buildTotalDeclaration(vars))
        }
        stateDeclarations.push(buildCountSeqDeclaration(vars.countSeqRefVar))
        effectStatements.push(
          buildCountFetchEffect({
            fileName,
            perPage: usage.perPage,
            setMaxPagesVar: vars.setMaxPagesStateVar,
            setTotalVar: hasRangeControl ? vars.setTotalStateVar : undefined,
            urlParams,
            deps: countEffectDeps,
            countSeqRefVar: vars.countSeqRefVar,
          })
        )

        // Two-way URL sync for the search input when bound to a URL param.
        pushSearchUrlSyncEffects(effectStatements, usage, vars)

        // Visible page numbers, when this mapper draws a numbered strip.
        pushPageTokensDeclaration(stateDeclarations, usage, vars)
        // Accumulation state, when it appends instead of paging.
        pushInfiniteScrollDeclarations(stateDeclarations, effectStatements, usage, vars)

        // A filter or sort change invalidates the page the visitor is on.
        pushFilterSortPageResetEffect(stateDeclarations, effectStatements, usage, vars)
        // Ordering matters — see `pushPageUrlSyncEffects`: the read-back runs
        // after the reset so a URL that names a page wins over it.
        pushPageUrlSyncEffects(stateDeclarations, effectStatements, usage, vars)
      } else if (usage.category === 'paginated-only') {
        // Simple page state
        const maxPagesInit = isPage
          ? types.logicalExpression(
              '||',
              types.optionalMemberExpression(
                types.identifier('props'),
                types.identifier(`${vars.propsPrefix}_maxPages`),
                false,
                true
              ),
              types.numericLiteral(0)
            )
          : types.numericLiteral(0)

        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.arrayPattern([
                types.identifier(vars.maxPagesStateVar),
                types.identifier(vars.setMaxPagesStateVar),
              ]),
              types.callExpression(types.identifier('useState'), [maxPagesInit])
            ),
          ])
        )

        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.arrayPattern([
                types.identifier(vars.pageStateVar),
                types.identifier(vars.setPageStateVar),
              ]),
              types.callExpression(types.identifier('useState'), [types.numericLiteral(1)])
            ),
          ])
        )

        // The live row count behind `ds_N_maxPages`.
        //
        // Components have never had a build-time count to fall back on, so they
        // have always fetched one here. Pages seed theirs from `getStaticProps`,
        // which only knows the STATIC filters — good enough to enable/disable a
        // "Next" button, but not to label a numbered strip or to know when an
        // infinite list has reached its end, so those two modes fetch a live
        // count as well.
        // A range text needs the live count too: the build-time count only
        // ever became a page count, never the total it shows.
        const needsLiveCount =
          !isPage || usage.paginationMode === 'numbered' || usage.infiniteScroll || hasRangeControl
        if (needsLiveCount) {
          const fileName = generateSafeFileName(
            usage.resourceDefinition.dataSourceType,
            usage.resourceDefinition.tableName,
            usage.resourceDefinition.dataSourceId
          )

          // ⛔ This list has no search input, so no `query` param — but it may
          // well have filters, and omitting them (as this call site did until
          // the shared builder replaced it) counts the WHOLE table: "Next"
          // stayed enabled far past the end of a filtered result set.
          const countUrlParams: types.ObjectProperty[] = []
          if (usage.queryColumns.length > 0) {
            countUrlParams.push(
              types.objectProperty(
                types.identifier('queryColumns'),
                types.callExpression(
                  types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
                  [types.arrayExpression(usage.queryColumns.map((c) => types.stringLiteral(c)))]
                )
              )
            )
          }
          appendFiltersParam(countUrlParams, usage.filters, buildFilterDestinationExpression)
          appendItemsPathParam(countUrlParams, usage.itemsPath, 'collectionPath')

          // Default to mount-only; refresh when ANY filter destination
          // changes — state-bound (e.g. `selectedCategory`) and URL-driven —
          // so the pagination control reflects the current filtered count
          // instead of the unfiltered mount-time total.
          const countDeps: types.Expression[] = []
          const countDepsSeen = new Set<string>()
          pushStateIdsAsDeps(countDeps, countDepsSeen, usage.filterStateIds)
          pushPropIdsAsDeps(countDeps, countDepsSeen, usage.filterPropIds)
          pushUrlSearchParamMemoDeps(countDeps, usage)

          if (hasRangeControl) {
            stateDeclarations.push(buildTotalDeclaration(vars))
          }
          stateDeclarations.push(buildCountSeqDeclaration(vars.countSeqRefVar))
          effectStatements.push(
            buildCountFetchEffect({
              fileName,
              perPage: usage.perPage,
              setMaxPagesVar: vars.setMaxPagesStateVar,
              setTotalVar: hasRangeControl ? vars.setTotalStateVar : undefined,
              urlParams: countUrlParams,
              deps: countDeps,
              countSeqRefVar: vars.countSeqRefVar,
            })
          )
        }

        // Visible page numbers, when this mapper draws a numbered strip.
        pushPageTokensDeclaration(stateDeclarations, usage, vars)
        // Accumulation state, when it appends instead of paging.
        pushInfiniteScrollDeclarations(stateDeclarations, effectStatements, usage, vars)

        // A filter or sort change invalidates the page the visitor is on.
        pushFilterSortPageResetEffect(stateDeclarations, effectStatements, usage, vars)
        // Ordering matters — see `pushPageUrlSyncEffects`: the read-back runs
        // after the reset so a URL that names a page wins over it.
        pushPageUrlSyncEffects(stateDeclarations, effectStatements, usage, vars)
      } else if (usage.category === 'search-only') {
        // Search-only state
        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.identifier(vars.skipDebounceRefVar),
              types.callExpression(types.identifier('useRef'), [types.booleanLiteral(true)])
            ),
          ])
        )

        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.arrayPattern([
                types.identifier(vars.debouncedSearchQueryVar),
                types.identifier(vars.setDebouncedSearchQueryVar),
              ]),
              types.callExpression(types.identifier('useState'), [buildSearchQueryInitAST(usage)])
            ),
          ])
        )

        stateDeclarations.push(
          types.variableDeclaration('const', [
            types.variableDeclarator(
              types.arrayPattern([
                types.identifier(vars.searchQueryVar),
                types.identifier(vars.setSearchQueryVar),
              ]),
              types.callExpression(types.identifier('useState'), [buildSearchQueryInitAST(usage)])
            ),
          ])
        )

        // Debounce effect
        effectStatements.push(
          types.expressionStatement(
            types.callExpression(types.identifier('useEffect'), [
              types.arrowFunctionExpression(
                [],
                types.blockStatement([
                  types.ifStatement(
                    types.memberExpression(
                      types.identifier(vars.skipDebounceRefVar),
                      types.identifier('current')
                    ),
                    types.blockStatement([
                      types.expressionStatement(
                        types.assignmentExpression(
                          '=',
                          types.memberExpression(
                            types.identifier(vars.skipDebounceRefVar),
                            types.identifier('current')
                          ),
                          types.booleanLiteral(false)
                        )
                      ),
                      types.returnStatement(),
                    ])
                  ),
                  types.variableDeclaration('const', [
                    types.variableDeclarator(
                      types.identifier('timer'),
                      types.callExpression(types.identifier('setTimeout'), [
                        types.arrowFunctionExpression(
                          [],
                          types.blockStatement([
                            types.expressionStatement(
                              types.callExpression(
                                types.identifier(vars.setDebouncedSearchQueryVar),
                                [types.identifier(vars.searchQueryVar)]
                              )
                            ),
                          ])
                        ),
                        types.numericLiteral(usage.searchDebounce),
                      ])
                    ),
                  ]),
                  types.returnStatement(
                    types.arrowFunctionExpression(
                      [],
                      types.callExpression(types.identifier('clearTimeout'), [
                        types.identifier('timer'),
                      ])
                    )
                  ),
                ])
              ),
              types.arrayExpression([types.identifier(vars.searchQueryVar)]),
            ])
          )
        )

        // Two-way URL sync for the search input when bound to a URL param.
        pushSearchUrlSyncEffects(effectStatements, usage, vars)
      }
    })

    // Insert state declarations at the beginning
    stateDeclarations.reverse().forEach((s) => blockStatement.body.unshift(s))

    // Inject `const router = useRouter()` at the very top of the component
    // body whenever any usage's filters reference URL search params (e.g.
    // a navlink that bakes `?categoryFilter=Rings` into the href). The
    // filter destination expressions emitted earlier reference `router.query`
    // directly, so the symbol must be in scope by the time the component
    // body runs. We add the dependency + declaration here rather than
    // relying on the sibling `createNextUrlSearchParamsPlugin` because
    // (a) that plugin only fires when the UIDL declares `pageOptions.searchParams`,
    // and (b) component-level data fetches can use URL params even when
    // the page itself has no `searchParams` definition (e.g. a navigation
    // component embedded on a page that didn't author the param). The
    // `body.some(isUseRouterDecl)` guard keeps us idempotent with both the
    // search-params plugin and the i18n plugin, both of which may have
    // already unshifted the same declaration.
    // `useRouter` is also required when a search input is two-way bound to a
    // URL param (`searchUrlParamKey`) — its read-back / write-back effects read
    // `router.query` / `router.isReady` and call `router.replace`. Gated on the
    // same predicate as the effects themselves so router is only injected when
    // it is actually used.
    // A localized project reads `router.locale` into every wired provider's
    // params (each of them fetches client-side), so the router is needed as
    // soon as there is anything to wire.
    const needsUseRouter =
      localized ||
      registry.usages.some(
        (u) => hasUrlSearchParamFilters(u) || usageHasSearchUrlSync(u) || usageHasPageUrlSync(u)
      )
    if (needsUseRouter) {
      ensureRouterDeclaration(blockStatement.body, dependencies)
    }

    // Both the search write-back and the page ⇄ URL effect write the URL through
    // the shared `URLQueryWriter`, so the ref + helper they close over must be in
    // the body. Idempotent with `createNextUrlSearchParamsPlugin`, which needs the
    // same pair for the category/sort dropdowns and may have run first.
    if (registry.usages.some((u) => usageHasSearchUrlSync(u) || usageHasPageUrlSync(u))) {
      URLQueryWriter.ensureQuerySyncDeclarations(blockStatement.body)
    }

    // Insert effects before return statement
    const returnIndex = blockStatement.body.findIndex((s: any) => s.type === 'ReturnStatement')
    const insertIndex = returnIndex !== -1 ? returnIndex : blockStatement.body.length
    effectStatements.reverse().forEach((e) => blockStatement.body.splice(insertIndex, 0, e))

    // STEP 3: Find all DataProviders in JSX that have Repeaters and wire them to correct states
    const dataProviders = findAllDataProvidersInJSX(blockStatement)

    // Filter to only DataProviders with Repeaters (array mappers)
    const dataProvidersWithRepeaters = dataProviders.filter((dp) => {
      const hasRepeater = findArrayMapperRenderPropInDataProvider(dp) !== undefined
      return hasRepeater
    })

    // Track which usage index we're on for each dataSourceIdentifier
    // We use pure order-based matching - the order of DataProviders in JSX should match UIDL order
    const usageIndexByDataSourceId = new Map<string, number>()

    // `useRef` / `useState` pairs backing the refetch loading state of every
    // DataProvider that ended up wired below. Collected here because whether a
    // provider can use one depends on its JSX (it needs a `renderLoading` slot),
    // which is only known once the category updaters above have run.
    const loadingStateDeclarations: types.Statement[] = []
    // Usage indexes whose provider actually got the refetch loading state.
    const usagesWithLoadingState = new Set<number>()
    // Which mapper each `DataProvider` JSX element belongs to, so the pagination
    // widgets can be matched to their owner rather than counted off in order.
    const usageByProviderNode = new Map<any, DataSourceUsage>()
    const cacheDeclarations: types.Statement[] = []
    // Only a page has rows of its own to start an appending list from: its
    // `getStaticProps` fetched page 1 (`updateGetStaticProps`).
    const firstPageDeclarations: types.Statement[] | undefined = isPage ? [] : undefined

    dataProvidersWithRepeaters.forEach((dp) => {
      const nameAttr = dp.openingElement.attributes.find(
        (attr: any) => attr.type === 'JSXAttribute' && attr.name.name === 'name'
      )
      if (!nameAttr?.value?.expression?.value) {
        return
      }

      const dataSourceIdentifier = nameAttr.value.expression.value

      // Use pure order-based matching within each dataSourceIdentifier
      const usages = registry.byDataSourceId.get(dataSourceIdentifier) || []
      const currentIndex = usageIndexByDataSourceId.get(dataSourceIdentifier) || 0

      if (currentIndex >= usages.length) {
        return
      }

      const usage = usages[currentIndex]
      usageIndexByDataSourceId.set(dataSourceIdentifier, currentIndex + 1)
      usageByProviderNode.set(dp, usage)

      const vars = getStateVarsForUsage(usage)
      const fileName = generateSafeFileName(
        usage.resourceDefinition.dataSourceType,
        usage.resourceDefinition.tableName,
        usage.resourceDefinition.dataSourceId
      )

      // Update DataProvider based on category
      if (usage.category === 'paginated+search') {
        updateDataProviderForPaginatedSearch(
          dp,
          usage,
          vars,
          fileName,
          cacheDeclarations,
          localized,
          firstPageDeclarations
        )
      } else if (usage.category === 'paginated-only') {
        updateDataProviderForPaginationOnly(
          dp,
          usage,
          vars,
          fileName,
          cacheDeclarations,
          localized,
          firstPageDeclarations
        )
      } else if (usage.category === 'search-only') {
        updateDataProviderForSearchOnly(dp, usage, vars, fileName, cacheDeclarations, localized)
      } else if (usage.category === 'plain') {
        updateDataProviderForPlain(dp, fileName, usage, localized)
      }

      // Show the array mapper's loading state while a category/sort/search
      // change refetches, instead of leaving the previous rows on screen with
      // no feedback. Runs last so it sees the `fetchData` and
      // `persistDataDuringLoading` attributes the updaters above just wrote.
      // An appending list keeps its rows on screen while its next page loads;
      // only a list loading afresh falls through to the loading slot.
      const loadingVars = getLoadingStateVars(usage.index)
      const appendingRequest =
        usage.infiniteScroll && usage.paginated
          ? buildAppendingRequestCheck(getInfiniteScrollVars(usage.index))
          : undefined
      if (applyLoadingStateToDataProvider(dp, loadingVars, appendingRequest)) {
        loadingStateDeclarations.push(
          ...buildLoadingStateDeclarations(loadingVars, !!appendingRequest)
        )
        // Recorded because the loading state is only declared for a provider
        // that HAS a loading slot; a Load More button wired later may only
        // reference `ds_N_isFetching` if it actually exists.
        usagesWithLoadingState.add(usage.index)
      }

      // An auto-loading list needs something at the end of the rows for its
      // IntersectionObserver to watch.
      if (usage.infiniteScroll && usage.paginated && !usage.infiniteScrollLoadMore) {
        insertSentinelAfterProvider(blockStatement, dp, (parentTag) =>
          buildSentinelElement(getInfiniteScrollVars(usage.index), parentTag)
        )
      }

      // Create API route for all categories (including 'plain' for components)
      ensureAPIRouteExists(
        options.extractedResources,
        usage,
        options.dataSources,
        buildProductTransformOptions(options)
      )
    })

    // tslint:disable-next-line:no-any
    const sharedOptions = options as any
    if (!sharedOptions.serverCacheByFile) {
      sharedOptions.serverCacheByFile = new Map()
    }
    applyServerCacheToDataSourceModules(
      options.extractedResources,
      registry,
      options.dataSources,
      buildProductTransformOptions(options),
      sharedOptions.serverCacheByFile
    )

    // Declare the loading-state hooks alongside the other data-source state, at
    // the top of the component body. Unconditional and in a fixed order, so the
    // hook order stays stable across renders.
    loadingStateDeclarations.reverse().forEach((s) => blockStatement.body.unshift(s))

    const cachedScopes = Array.from(
      new Set(
        registry.usages
          .filter((usage) => usage.cache?.client)
          .map((usage) => (usage.cache as ResolvedDataSourceCache).scope)
      )
    )

    if (cacheDeclarations.length || cachedScopes.length) {
      // One effect per page covering every scope on it: flips the hydration
      // latch, then asks once whether any of this page's tables changed while
      // the visitor was away. Without it a browser serving everything from its
      // own cache would never learn about a write at all. It has to land
      // BEFORE the component's `return` — a plain `push` at this point in the
      // pipeline appends after it, where React never registers the hook.
      ASTStatementOrder.insertStatementsBeforeReturn(blockStatement, [
        buildCacheHydrationEffect(cachedScopes),
      ])
      // `ds_N_params` / `ds_N_cached` read the `ds_N_state` hooks declared
      // above, so they are placed at the earliest point where everything they
      // reference is already in scope — never blindly at the top, which is
      // exactly the `Cannot access 'ds_0_state' before initialization` crash.
      ASTStatementOrder.insertStatementsAfterDependencies(blockStatement, cacheDeclarations)
      registerCacheClientImports(dependencies, uidl.outputOptions?.folderPath)
    }

    // After the cache declarations: a cached list's first page reads the
    // `ds_N_params` they hoisted.
    if (firstPageDeclarations?.length) {
      ASTStatementOrder.insertStatementsAfterDependencies(blockStatement, firstPageDeclarations)
    }

    // STEP 3.5: Handle DataProviders WITHOUT repeaters (data-source-item type)
    // These access single items like data[0].name and should not re-render on state changes
    // We wrap their params in useMemo to prevent reference changes from triggering re-renders
    const dataProvidersWithoutRepeaters = dataProviders.filter((dp) => {
      const hasRepeater = findArrayMapperRenderPropInDataProvider(dp) !== undefined
      return !hasRepeater
    })

    dataProvidersWithoutRepeaters.forEach((dp) => {
      stabilizeDataProviderWithoutRepeater(dp)
    })

    // STEP 4: Wire search inputs — a platform input by its place among the
    // search-enabled mappers, a page's own marked input by the mapper it names
    // (`search-input.ts`).
    const searchInputs = findAllSearchInputsInJSX(blockStatement)
    const usageBySearchInput = pairSearchInputs(searchInputs, registry.usages)
    for (const input of searchInputs) {
      const usage = usageBySearchInput.get(input.node)
      if (usage) {
        wireSearchInput(input, getStateVarsForUsage(usage))
      }
    }

    // STEP 4.5: Wire the clear buttons, each to the input it shares a parent with.
    findAllSearchClearButtonsInJSX(blockStatement).forEach((button) => {
      const input = findSiblingSearchInput(
        button,
        searchInputs.map((entry) => entry.node)
      )
      const usage = input ? usageBySearchInput.get(input) : undefined
      if (usage) {
        wireSearchClearButton(button, getStateVarsForUsage(usage))
      }
    })

    // STEP 5: Wire pagination widgets
    //
    // Each widget belongs to the mapper whose `DataProvider` it follows in the
    // document — the builder emits it as a sibling of (or inside) that provider.
    //
    // ⛔ Not a positional zip of "widgets" against "paginated usages": the two
    // lists no longer have to be the same length, because an infinite-scroll
    // mapper renders no widget. Counting one for it would shift every later
    // mapper onto the wrong usage and wire one list's buttons to another list's
    // state. Anchoring on the provider cannot drift for the same reason the
    // provider loop above cannot.
    findPaginationNodesWithOwners(blockStatement, usageByProviderNode).forEach(
      ({ node, usage }) => {
        if (!usage) {
          return
        }
        wirePaginationWidget(
          node,
          usage,
          getStateVarsForUsage(usage),
          usagesWithLoadingState.has(usage.index)
        )
      }
    )

    // STEP 5b: Wire the range texts that name their mapper.
    //
    // A `range` control carrying `data-tq-pagination-for` belongs to the mapper
    // whose editor node id it names, wherever it sits — a template's footer or
    // toolbar is laid out by the author, not inside a pagination container, so
    // the container-ownership rule above cannot reach it. One without the
    // attribute was wired by its container in STEP 5; one naming a mapper this
    // component does not render stays as drawn.
    rangeControls.forEach((control) => {
      const ownerNodeId = readJSXAttributeString(control, PAGINATION_FOR_ATTR)
      if (!ownerNodeId) {
        return
      }
      const owner = registry.usages.find((usage) => usage.nodeId === ownerNodeId)
      if (owner) {
        wireRangeControlFor(control, owner, getStateVarsForUsage(owner))
      }
    })

    // STEP 6: Update getStaticProps if this is a page. Its rows are what the
    // page renders, so they are read as a visitor is served them — unless only
    // the store's trusted readers can open the page (`pageDataReadArguments`).
    if (isPage) {
      updateGetStaticProps(
        chunks,
        registry,
        dependencies,
        uidl.outputOptions?.folderPath,
        localized,
        () => RouteUtils.pageDataReadArguments(uidl, options.auth)
      )
    }

    // Last, once every provider carries its final `params` and `fetchData`:
    // a list under a tab panel or a show-when must still call its hooks on
    // every render.
    hoistGatedInlineHooks(blockStatement)

    return structure
  }

  return paginationPlugin
}

// ==================== HELPER FUNCTIONS ====================

/**
 * Inserts the scroll sentinel immediately after a `DataProvider`, as its next
 * sibling, so it sits below the rendered rows.
 *
 * It has to be a sibling: the provider's own child is a render-prop function,
 * and anything placed inside it would be re-created on every fetch — the
 * observer would then be watching an element that is no longer in the document.
 * The sentinel is built for the element it lands in (`buildSentinelElement`):
 * a fragment is transparent, a component's children may go anywhere.
 *
 * Returns false when the provider has no element parent to splice into (a
 * provider returned directly from the component), leaving the list on its
 * count-driven `hasMore` rather than injecting a stray node.
 */
function insertSentinelAfterProvider(
  blockStatement: types.BlockStatement,
  provider: any,
  buildSentinel: (parentTag: string | null) => types.JSXElement
): boolean {
  let inserted = false

  const elementTagOf = (node: any, enclosing: string | null): string | null => {
    if (node?.type === 'JSXFragment') {
      return enclosing
    }
    if (node?.type !== 'JSXElement') {
      return enclosing
    }
    const name = node.openingElement?.name
    if (name?.type !== 'JSXIdentifier') {
      return null
    }
    if (name.name === 'Fragment') {
      return enclosing
    }
    return /^[a-z]/.test(name.name) ? name.name : null
  }

  const traverse = (node: any, enclosing: string | null): void => {
    if (!node || inserted) {
      return
    }
    const tag = elementTagOf(node, enclosing)
    if (Array.isArray(node.children)) {
      const at = node.children.indexOf(provider)
      if (at !== -1) {
        node.children.splice(at + 1, 0, buildSentinel(tag))
        inserted = true
        return
      }
      node.children.forEach((child: any) => traverse(child, tag))
    }
    if (node.body) {
      if (Array.isArray(node.body)) {
        node.body.forEach((child: any) => traverse(child, tag))
      } else {
        traverse(node.body, tag)
      }
    }
    if (node.consequent) {
      traverse(node.consequent, tag)
    }
    if (node.alternate) {
      traverse(node.alternate, tag)
    }
    // `{activeTabIndex === 0 && (<div>…<DataProvider/>…</div>)}` — a tab
    // panel, a gated section: the provider sits on the RIGHT of a logical
    // expression (or in a ternary's `test`), which is not a child, a body or
    // an argument. Left unvisited, the products list under the first tab of
    // a shop was never paginated or seeded, and rendered nothing.
    if (node.left) {
      traverse(node.left, tag)
    }
    if (node.right) {
      traverse(node.right, tag)
    }
    if (node.test) {
      traverse(node.test, tag)
    }
    if (node.expression) {
      traverse(node.expression, tag)
    }
    if (node.argument) {
      traverse(node.argument, tag)
    }
  }

  traverse(blockStatement, null)
  return inserted
}

function findAllDataProvidersInJSX(blockStatement: types.BlockStatement): any[] {
  const results: any[] = []

  const traverse = (node: any): void => {
    if (!node) {
      return
    }

    if (node.type === 'JSXElement' && node.openingElement?.name?.name === 'DataProvider') {
      results.push(node)
    }

    if (node.children && Array.isArray(node.children)) {
      node.children.forEach((c: any) => traverse(c))
    }

    if (node.body) {
      if (Array.isArray(node.body)) {
        node.body.forEach((s: any) => traverse(s))
      } else {
        traverse(node.body)
      }
    }

    if (node.consequent) {
      traverse(node.consequent)
    }

    if (node.alternate) {
      traverse(node.alternate)
    }
    // `{activeTabIndex === 0 && (<div>…<DataProvider/>…</div>)}` — a tab
    // panel, a gated section: the provider sits on the RIGHT of a logical
    // expression (or in a ternary's `test`), which is not a child, a body or
    // an argument. Left unvisited, the products list under the first tab of
    // a shop was never paginated or seeded, and rendered nothing.
    if (node.left) {
      traverse(node.left)
    }
    if (node.right) {
      traverse(node.right)
    }
    if (node.test) {
      traverse(node.test)
    }

    if (node.expression) {
      traverse(node.expression)
    }

    if (node.argument) {
      traverse(node.argument)
    }

    if (node.arguments) {
      node.arguments.forEach((a: any) => traverse(a))
    }
  }

  traverse(blockStatement)
  return results
}

function findArrayMapperRenderPropInDataProvider(dataProvider: any): string | undefined {
  const renderSuccessAttr = dataProvider.openingElement.attributes.find(
    (attr: any) => attr.type === 'JSXAttribute' && attr.name.name === 'renderSuccess'
  )

  if (!renderSuccessAttr?.value?.expression) {
    return undefined
  }

  const findRepeater = (node: any): any => {
    if (!node) {
      return null
    }

    if (node.type === 'JSXElement' && node.openingElement?.name?.name === 'Repeater') {
      return node
    }

    if (node.body) {
      return findRepeater(node.body)
    }

    if (node.children && Array.isArray(node.children)) {
      for (const c of node.children) {
        const r = findRepeater(c)
        if (r) {
          return r
        }
      }
    }
    return null
  }

  const repeater = findRepeater(renderSuccessAttr.value.expression)
  if (!repeater) {
    return undefined
  }

  const renderItemAttr = repeater.openingElement.attributes.find(
    (attr: any) => attr.type === 'JSXAttribute' && attr.name.name === 'renderItem'
  )

  if (!renderItemAttr?.value?.expression?.params?.[0]?.name) {
    return undefined
  }

  return renderItemAttr.value.expression.params[0].name
}

/**
 * Every pagination widget in the JSX, paired with the mapper it belongs to.
 *
 * Ownership follows document order: a widget belongs to the most recent
 * `DataProvider` seen before it, which is exactly how the builder emits it —
 * as a sibling that follows its provider, or nested inside that provider's
 * subtree. A widget that precedes every provider (nothing sensible to wire it
 * to) comes back with no owner and is left alone.
 */
function findPaginationNodesWithOwners(
  blockStatement: types.BlockStatement,
  usageByProviderNode: Map<any, DataSourceUsage>
): Array<{ node: any; usage?: DataSourceUsage }> {
  const results: Array<{ node: any; usage?: DataSourceUsage }> = []
  let currentUsage: DataSourceUsage | undefined

  const traverse = (node: any): void => {
    if (!node) {
      return
    }

    if (node.type === 'JSXElement') {
      const owner = usageByProviderNode.get(node)
      if (owner) {
        currentUsage = owner
      }
      const classAttr = node.openingElement?.attributes?.find(
        (attr: any) => attr.type === 'JSXAttribute' && attr.name.name === 'className'
      )
      const className = classAttr?.value?.value || classAttr?.value?.expression?.value || ''
      if (className.includes('cms-pagination-node')) {
        results.push({ node, usage: currentUsage })
      }
    }

    if (node.children && Array.isArray(node.children)) {
      node.children.forEach((c: any) => traverse(c))
    }
    if (node.body) {
      if (Array.isArray(node.body)) {
        node.body.forEach((s: any) => traverse(s))
      } else {
        traverse(node.body)
      }
    }
    if (node.consequent) {
      traverse(node.consequent)
    }
    if (node.alternate) {
      traverse(node.alternate)
    }
    // `{activeTabIndex === 0 && (<div>…<DataProvider/>…</div>)}` — a tab
    // panel, a gated section: the provider sits on the RIGHT of a logical
    // expression (or in a ternary's `test`), which is not a child, a body or
    // an argument. Left unvisited, the products list under the first tab of
    // a shop was never paginated or seeded, and rendered nothing.
    if (node.left) {
      traverse(node.left)
    }
    if (node.right) {
      traverse(node.right)
    }
    if (node.test) {
      traverse(node.test)
    }
    if (node.expression) {
      traverse(node.expression)
    }
    if (node.argument) {
      traverse(node.argument)
    }
  }

  traverse(blockStatement)
  return results
}

/**
 * Emits the provider's `params` and, for a cached mapper, the peek beside it.
 *
 * An uncached mapper keeps the inline `params={useMemo(...)}` it has always had,
 * byte for byte. A cached one hoists that memo into a component const so the
 * peek can depend on the same object identity instead of rebuilding it; so does
 * an appending list that starts from its page's rows (`hoistInto`), whose first
 * page is filed in the accumulator under those params.
 *
 * Returns the identifier holding the params when they were hoisted, and the one
 * holding the peeked rows when this mapper caches.
 */
function pushParamsAttribute(
  // tslint:disable-next-line:no-any
  dp: any,
  usage: DataSourceUsage,
  paramsProps: types.ObjectProperty[],
  memoDeps: types.Expression[],
  cacheDeclarations: types.Statement[],
  hoistInto?: types.Statement[]
): { paramsIdentifier?: string; cachedIdentifier?: string } {
  const paramsMemo = types.callExpression(types.identifier('useMemo'), [
    types.arrowFunctionExpression([], types.objectExpression(paramsProps)),
    types.arrayExpression(memoDeps),
  ])

  // A state-bound sort gets no cache peek. The peek is `initialData` by another
  // name, and such a list takes the server's rows only while its sort is still
  // where the visitor starts (`buildStartingSortGuard`); the peek was never
  // extended to it.
  const cache = usage.cache?.client && !usage.dynamicSort ? usage.cache : undefined

  if (!cache) {
    if (!hoistInto) {
      dp.openingElement.attributes.push(
        types.jsxAttribute(types.jsxIdentifier('params'), types.jsxExpressionContainer(paramsMemo))
      )
      return {}
    }
    const paramsIdentifier = paramsVarFor(usage.index)
    hoistInto.push(
      types.variableDeclaration('const', [
        types.variableDeclarator(types.identifier(paramsIdentifier), paramsMemo),
      ])
    )
    dp.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('params'),
        types.jsxExpressionContainer(types.identifier(paramsIdentifier))
      )
    )
    return { paramsIdentifier }
  }

  const hoisted = buildCachedParamsDeclarations({ index: usage.index, paramsMemo, cache })
  cacheDeclarations.push(...hoisted.declarations)

  dp.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('params'),
      types.jsxExpressionContainer(types.identifier(hoisted.paramsIdentifier))
    )
  )

  return { paramsIdentifier: hoisted.paramsIdentifier, cachedIdentifier: hoisted.cachedIdentifier }
}

// Whether the rows `getStaticProps` fetched can be this list's first page at
// all. A sort bound to state can only be served them when the build knows the
// sort the visitor starts with (`startingSort`) and fetched by it; otherwise
// the fetch has no sort, and its rows are not the list's first page.
function prefetchFollowsSort(usage: DataSourceUsage): boolean {
  return !usage.dynamicSort || !!usage.startingSort
}

// `sortBy === "name-asc"`: the visitor has not moved the sort from where it
// starts, so the build-time rows are still its first page. `null` for a list
// whose sort the visitor cannot pick, or one that reads no state.
function buildStartingSortGuard(usage: DataSourceUsage): types.Expression | null {
  return usage.dynamicSort && usage.startingSort ? buildSortAtStartGuard(usage.startingSort) : null
}

// `<condition> && <starting-sort guard>`, or the condition alone.
function withStartingSortGuard(
  condition: types.Expression,
  usage: DataSourceUsage
): types.Expression {
  const sortGuard = buildStartingSortGuard(usage)
  return sortGuard ? types.logicalExpression('&&', condition, sortGuard) : condition
}

// An appending list on a page starts from the rows its `getStaticProps`
// fetched, when they can be its first page (`prefetchFollowsSort`).
function startsFromServerRows(usage: DataSourceUsage): boolean {
  return usage.infiniteScroll && usage.paginated && prefetchFollowsSort(usage)
}

/**
 * `initialData={ds_N_firstPage}` on an appending list, beside the frozen first
 * page and the effect that files it as page 1 of the accumulator (see
 * `infinite-scroll.ts`).
 *
 * The rows stand in for page 1 only while they answer the list's query: no
 * search (`queryGuard`), the sort where the visitor starts, no filter set (the
 * guards the paged lists use), and at least one row — an empty build-time
 * answer, which a failed fetch also gives, leaves the browser to fetch page 1
 * as before.
 */
function pushInfiniteScrollFirstPage(
  // tslint:disable-next-line:no-any
  dp: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>,
  paramsIdentifier: string,
  declarations: types.Statement[],
  queryGuard: types.Expression | null,
  instanceDeps: types.Expression[]
): void {
  const infiniteVars = getInfiniteScrollVars(usage.index)
  const serverPayload = (): types.Expression =>
    types.optionalMemberExpression(
      types.identifier('props'),
      types.identifier(vars.propsPrefix),
      false,
      true
    )
  const hasServerRows = types.binaryExpression(
    '>',
    types.optionalMemberExpression(
      buildServerRowsExpression(serverPayload(), usage.itemsPath),
      types.identifier('length'),
      false,
      true
    ),
    types.numericLiteral(0)
  )
  const startsFromServer = [
    queryGuard,
    buildStartingSortGuard(usage),
    buildNoUrlFilterGuard(usage),
    hasServerRows,
  ]
    .filter((guard): guard is types.Expression => guard !== null)
    .reduce((all, guard) => types.logicalExpression('&&', all, guard))

  declarations.push(
    buildFirstPageDeclaration(infiniteVars, startsFromServer, serverPayload(), instanceDeps),
    buildFirstPageSeedEffect(infiniteVars, paramsIdentifier, usage.perPage, usage.itemsPath)
  )
  dp.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('initialData'),
      types.jsxExpressionContainer(types.identifier(infiniteVars.firstPageVar))
    )
  )
}

function updateDataProviderForPaginatedSearch(
  dp: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>,
  fileName: string,
  cacheDeclarations: types.Statement[],
  localized: boolean,
  firstPageDeclarations?: types.Statement[]
): void {
  const attrs = dp.openingElement.attributes

  // Remove existing params, key, initialData, fetchData, persistDataDuringLoading
  dp.openingElement.attributes = attrs.filter(
    (attr: any) =>
      !['params', 'key', 'initialData', 'fetchData', 'persistDataDuringLoading'].includes(
        attr.name?.name
      )
  )

  // Add params with useMemo
  const paramsProps: types.ObjectProperty[] = [
    types.objectProperty(
      types.identifier('page'),
      types.memberExpression(types.identifier(vars.combinedStateVar), types.identifier('page'))
    ),
    types.objectProperty(types.identifier('perPage'), types.numericLiteral(usage.perPage)),
    types.objectProperty(
      types.identifier('query'),
      types.memberExpression(
        types.identifier(vars.combinedStateVar),
        types.identifier('debouncedQuery')
      )
    ),
  ]
  if (usage.queryColumns.length > 0) {
    paramsProps.push(
      types.objectProperty(
        types.identifier('queryColumns'),
        types.callExpression(
          types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
          [types.arrayExpression(usage.queryColumns.map((c) => types.stringLiteral(c)))]
        )
      )
    )
  }

  // Add sorts if present (legacy static array wins; otherwise dynamic state-bound sort)
  appendSortsParam(paramsProps, usage.sorts, usage.dynamicSort)

  // Add filters if present
  appendFiltersParam(paramsProps, usage.filters, buildFilterDestinationExpression)
  appendItemsPathParam(paramsProps, usage.itemsPath, 'itemsPath')

  // Build useMemo dependencies including filter state IDs and dynamic sort state IDs
  const memoDeps: types.Expression[] = [types.identifier(vars.combinedStateVar)]
  const seenDeps = new Set<string>([vars.combinedStateVar])
  pushStateIdsAsDeps(memoDeps, seenDeps, usage.filterStateIds)
  pushPropIdsAsDeps(memoDeps, seenDeps, usage.filterPropIds)
  if (usage.dynamicSort) {
    pushStateIdsAsDeps(memoDeps, seenDeps, usage.dynamicSort.depStateIds)
  }
  pushUrlSearchParamMemoDeps(memoDeps, usage)
  if (localized) {
    appendClientLocaleParam(paramsProps, memoDeps)
  }

  const seedInto = startsFromServerRows(usage) ? firstPageDeclarations : undefined
  const { paramsIdentifier, cachedIdentifier: cachedInitialData } = pushParamsAttribute(
    dp,
    usage,
    paramsProps,
    memoDeps,
    cacheDeclarations,
    seedInto
  )

  // Add initialData: the server-prefetched page 1 while it is the page on show
  // — page 1, no search, no filter set, and a sort the visitor picks still where
  // they start (the prefetch ran by that sort). A list whose starting sort the
  // build cannot know never takes it: that prefetch ran without a sort, so
  // reusing it would mask the current sort AND make DataProvider skip its first
  // client fetch (its internal guard only skips when initialData is defined on
  // mount). Any other sort is fetched fresh, through the useMemo params.
  //
  // An appending list takes its own: `initialData` makes DataProvider skip its
  // first fetch, so the prefetched page 1 has to be filed in the accumulator
  // too, or appending page 2 would REPLACE the visible rows with page 2 alone.
  // The provider remounts per query (its `key`), so the first page is frozen
  // per query.
  if (seedInto && paramsIdentifier) {
    const appliedQuery = (): types.MemberExpression =>
      types.memberExpression(
        types.identifier(vars.combinedStateVar),
        types.identifier('debouncedQuery')
      )
    pushInfiniteScrollFirstPage(
      dp,
      usage,
      vars,
      paramsIdentifier,
      seedInto,
      types.unaryExpression('!', appliedQuery(), true),
      [appliedQuery()]
    )
  } else if (prefetchFollowsSort(usage) && !usage.infiniteScroll) {
    const initialDataCondition = wrapInitialDataWithUrlFilterGuard(
      withStartingSortGuard(
        types.logicalExpression(
          '&&',
          types.binaryExpression(
            '===',
            types.memberExpression(
              types.identifier(vars.combinedStateVar),
              types.identifier('page')
            ),
            types.numericLiteral(1)
          ),
          types.unaryExpression(
            '!',
            types.memberExpression(
              types.identifier(vars.combinedStateVar),
              types.identifier('debouncedQuery')
            ),
            true
          )
        ),
        usage
      ),
      usage
    )
    dp.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('initialData'),
        types.jsxExpressionContainer(
          types.conditionalExpression(
            initialDataCondition,
            types.optionalMemberExpression(
              types.identifier('props'),
              types.identifier(vars.propsPrefix),
              false,
              true
            ),
            cachedInitialData ? types.identifier(cachedInitialData) : types.identifier('undefined')
          )
        )
      )
    )
  }

  // Add key. Sort is intentionally NOT part of the key — a key change would
  // remount the DataProvider, and a fresh mount re-arms the internal
  // "skip-first-fetch-when-we-have-initialData" guard, which would prevent the
  // new sort params from reaching the fetcher. Leaving sort out of the key
  // lets the useMemo params identity change alone drive refetch.
  //
  // ⛔ The page is left out too when the list APPENDS: remounting on every
  // appended page would unmount the accumulated rows and refetch from scratch.
  // The query stays in the key, so a new search still starts a clean list.
  dp.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('key'),
      types.jsxExpressionContainer(
        usage.infiniteScroll
          ? types.templateLiteral(
              [
                types.templateElement({
                  raw: `${usage.dataSourceIdentifier}-`,
                  cooked: `${usage.dataSourceIdentifier}-`,
                }),
                types.templateElement({ raw: '', cooked: '' }),
              ],
              [
                types.memberExpression(
                  types.identifier(vars.combinedStateVar),
                  types.identifier('debouncedQuery')
                ),
              ]
            )
          : types.templateLiteral(
              [
                types.templateElement({
                  raw: `${usage.dataSourceIdentifier}-`,
                  cooked: `${usage.dataSourceIdentifier}-`,
                }),
                types.templateElement({ raw: '-', cooked: '-' }),
                types.templateElement({ raw: '', cooked: '' }),
              ],
              [
                types.memberExpression(
                  types.identifier(vars.combinedStateVar),
                  types.identifier('page')
                ),
                types.memberExpression(
                  types.identifier(vars.combinedStateVar),
                  types.identifier('debouncedQuery')
                ),
              ]
            )
      )
    )
  )

  // Add fetchData
  dp.openingElement.attributes.push(buildFetchDataForUsage(fileName, usage))

  // Add persistDataDuringLoading
  dp.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('persistDataDuringLoading'),
      types.jsxExpressionContainer(types.booleanLiteral(true))
    )
  )
}

function updateDataProviderForPaginationOnly(
  dp: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>,
  fileName: string,
  cacheDeclarations: types.Statement[],
  localized: boolean,
  firstPageDeclarations?: types.Statement[]
): void {
  const attrs = dp.openingElement.attributes

  dp.openingElement.attributes = attrs.filter(
    (attr: any) =>
      !['params', 'key', 'initialData', 'fetchData', 'persistDataDuringLoading'].includes(
        attr.name?.name
      )
  )

  // Build params properties
  const paramsProps: types.ObjectProperty[] = [
    types.objectProperty(types.identifier('page'), types.identifier(vars.pageStateVar)),
    types.objectProperty(types.identifier('perPage'), types.numericLiteral(usage.perPage)),
  ]

  // Add sorts if present (legacy static array wins; otherwise dynamic state-bound sort)
  appendSortsParam(paramsProps, usage.sorts, usage.dynamicSort)

  // Add filters if present
  appendFiltersParam(paramsProps, usage.filters, buildFilterDestinationExpression)
  appendItemsPathParam(paramsProps, usage.itemsPath, 'itemsPath')

  // Build useMemo dependencies including filter state IDs and dynamic sort state IDs
  const memoDeps: types.Expression[] = [types.identifier(vars.pageStateVar)]
  const seenDeps = new Set<string>([vars.pageStateVar])
  pushStateIdsAsDeps(memoDeps, seenDeps, usage.filterStateIds)
  pushPropIdsAsDeps(memoDeps, seenDeps, usage.filterPropIds)
  if (usage.dynamicSort) {
    pushStateIdsAsDeps(memoDeps, seenDeps, usage.dynamicSort.depStateIds)
  }
  pushUrlSearchParamMemoDeps(memoDeps, usage)
  if (localized) {
    appendClientLocaleParam(paramsProps, memoDeps)
  }

  // Add params
  const seedInto = startsFromServerRows(usage) ? firstPageDeclarations : undefined
  const { paramsIdentifier, cachedIdentifier: cachedInitialData } = pushParamsAttribute(
    dp,
    usage,
    paramsProps,
    memoDeps,
    cacheDeclarations,
    seedInto
  )

  // Add initialData. See paginated+search updater for when a sort the visitor
  // picks may reuse the prefetch, and how an appending list takes its own. This
  // provider never remounts (no `key`), so its first page is frozen for the
  // page's lifetime.
  if (seedInto && paramsIdentifier) {
    pushInfiniteScrollFirstPage(dp, usage, vars, paramsIdentifier, seedInto, null, [])
  } else if (prefetchFollowsSort(usage) && !usage.infiniteScroll) {
    dp.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('initialData'),
        types.jsxExpressionContainer(
          types.conditionalExpression(
            wrapInitialDataWithUrlFilterGuard(
              withStartingSortGuard(
                types.binaryExpression(
                  '===',
                  types.identifier(vars.pageStateVar),
                  types.numericLiteral(1)
                ),
                usage
              ),
              usage
            ),
            types.optionalMemberExpression(
              types.identifier('props'),
              types.identifier(vars.propsPrefix),
              false,
              true
            ),
            cachedInitialData ? types.identifier(cachedInitialData) : types.identifier('undefined')
          )
        )
      )
    )
  }

  // Add key — sort is intentionally NOT included; see paginated+search updater,
  // which also explains why an appending list keys on nothing at all (there is
  // no query here to vary it by; a filter change restarts the accumulator
  // through its signature instead).
  if (!usage.infiniteScroll) {
    dp.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('key'),
        types.jsxExpressionContainer(
          types.templateLiteral(
            [
              types.templateElement({
                raw: `${usage.dataSourceIdentifier}-page-`,
                cooked: `${usage.dataSourceIdentifier}-page-`,
              }),
              types.templateElement({ raw: '', cooked: '' }),
            ],
            [types.identifier(vars.pageStateVar)]
          )
        )
      )
    )
  }

  // Add fetchData
  dp.openingElement.attributes.push(buildFetchDataForUsage(fileName, usage))

  dp.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('persistDataDuringLoading'),
      types.jsxExpressionContainer(types.booleanLiteral(true))
    )
  )
}

function updateDataProviderForSearchOnly(
  dp: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>,
  fileName: string,
  cacheDeclarations: types.Statement[],
  localized: boolean
): void {
  const attrs = dp.openingElement.attributes

  dp.openingElement.attributes = attrs.filter(
    (attr: any) =>
      !['params', 'key', 'initialData', 'fetchData', 'persistDataDuringLoading'].includes(
        attr.name?.name
      )
  )

  // Add params
  const paramsProps: types.ObjectProperty[] = [
    types.objectProperty(types.identifier('query'), types.identifier(vars.debouncedSearchQueryVar)),
  ]
  if (usage.queryColumns.length > 0) {
    paramsProps.push(
      types.objectProperty(
        types.identifier('queryColumns'),
        types.callExpression(
          types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
          [types.arrayExpression(usage.queryColumns.map((c) => types.stringLiteral(c)))]
        )
      )
    )
  }

  // Add sorts if present (legacy static array wins; otherwise dynamic state-bound sort)
  appendSortsParam(paramsProps, usage.sorts, usage.dynamicSort)

  // Add filters if present
  appendFiltersParam(paramsProps, usage.filters, buildFilterDestinationExpression)
  appendItemsPathParam(paramsProps, usage.itemsPath, 'itemsPath')

  // Build useMemo dependencies including filter state IDs and dynamic sort state IDs
  const memoDeps: types.Expression[] = [types.identifier(vars.debouncedSearchQueryVar)]
  const seenDeps = new Set<string>([vars.debouncedSearchQueryVar])
  pushStateIdsAsDeps(memoDeps, seenDeps, usage.filterStateIds)
  pushPropIdsAsDeps(memoDeps, seenDeps, usage.filterPropIds)
  if (usage.dynamicSort) {
    pushStateIdsAsDeps(memoDeps, seenDeps, usage.dynamicSort.depStateIds)
  }
  pushUrlSearchParamMemoDeps(memoDeps, usage)
  if (localized) {
    appendClientLocaleParam(paramsProps, memoDeps)
  }

  const { cachedIdentifier: cachedInitialData } = pushParamsAttribute(
    dp,
    usage,
    paramsProps,
    memoDeps,
    cacheDeclarations
  )

  // Add initialData. See paginated+search updater for when a sort the visitor
  // picks may reuse the prefetch.
  if (prefetchFollowsSort(usage)) {
    dp.openingElement.attributes.push(
      types.jsxAttribute(
        types.jsxIdentifier('initialData'),
        types.jsxExpressionContainer(
          types.conditionalExpression(
            wrapInitialDataWithUrlFilterGuard(
              withStartingSortGuard(
                types.unaryExpression('!', types.identifier(vars.debouncedSearchQueryVar), true),
                usage
              ),
              usage
            ),
            types.optionalMemberExpression(
              types.identifier('props'),
              types.identifier(vars.propsPrefix),
              false,
              true
            ),
            cachedInitialData ? types.identifier(cachedInitialData) : types.identifier('undefined')
          )
        )
      )
    )
  }

  // Add key — sort is intentionally NOT included; see paginated+search updater.
  dp.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('key'),
      types.jsxExpressionContainer(
        types.templateLiteral(
          [
            types.templateElement({ raw: 'search-', cooked: 'search-' }),
            types.templateElement({ raw: '', cooked: '' }),
          ],
          [types.identifier(vars.debouncedSearchQueryVar)]
        )
      )
    )
  )

  // Add fetchData
  dp.openingElement.attributes.push(
    createFetchDataAttribute(fileName, usage.cache?.client ? usage.cache : undefined)
  )

  dp.openingElement.attributes.push(
    types.jsxAttribute(
      types.jsxIdentifier('persistDataDuringLoading'),
      types.jsxExpressionContainer(types.booleanLiteral(true))
    )
  )
}

/**
 * A plain list on a page is seeded with the rows its `getStaticProps` fetched
 * (`extractDataSourceIntoGetStaticProps`), and a seeded provider skips its first
 * fetch. With a sort the visitor picks, those rows are the list's only while the
 * sort is where a visitor starts — the build fetched them by it:
 *
 *   initialData={sortBy === "name-asc" ? props.items_products : undefined}
 *
 * — and any other sort is fetched fresh, through the params it changes. When the
 * build cannot know where the sort starts (`prefetchFollowsSort`), it fetched
 * the rows unsorted, and the list is never seeded with them. A plain list has no
 * search, and is only seeded without a filter a visitor sets.
 */
function seedPlainListWhileSortStarts(dp: any, usage: DataSourceUsage): void {
  if (!usage.dynamicSort) {
    return
  }
  const attrs = dp.openingElement.attributes
  const index = attrs.findIndex(
    (attr: any) => attr.type === 'JSXAttribute' && attr.name?.name === 'initialData'
  )
  if (index === -1) {
    return
  }
  if (!prefetchFollowsSort(usage)) {
    attrs.splice(index, 1)
    return
  }
  const sortGuard = buildStartingSortGuard(usage)
  const seeded = (attrs[index] as types.JSXAttribute).value
  if (!sortGuard || seeded?.type !== 'JSXExpressionContainer') {
    return
  }
  attrs[index] = types.jsxAttribute(
    types.jsxIdentifier('initialData'),
    types.jsxExpressionContainer(
      types.conditionalExpression(
        sortGuard,
        seeded.expression as types.Expression,
        types.identifier('undefined')
      )
    )
  )
}

function updateDataProviderForPlain(
  dp: any,
  fileName: string,
  usage: DataSourceUsage,
  localized: boolean
): void {
  seedPlainListWhileSortStarts(dp, usage)

  const attrs = dp.openingElement.attributes

  const clientCache = usage.cache?.client ? usage.cache : undefined

  // Check if fetchData already exists
  const hasFetchData = attrs.some(
    (attr: any) => attr.type === 'JSXAttribute' && attr.name?.name === 'fetchData'
  )

  if (clientCache) {
    // A plain provider may already carry the UNMEMOIZED fetcher `utils.ts`
    // emits. Caching has to replace it rather than skip: the memoized form is
    // what both the cache peek and the in-flight tracking are attached to.
    dp.openingElement.attributes = attrs.filter(
      (attr: any) => !(attr.type === 'JSXAttribute' && attr.name?.name === 'fetchData')
    )
    dp.openingElement.attributes.push(createFetchDataAttribute(fileName, clientCache))
  } else if (!hasFetchData) {
    attrs.push(createFetchDataAttribute(fileName))
  }

  // Check if persistDataDuringLoading already exists
  const hasPersistData = attrs.some(
    (attr: any) => attr.type === 'JSXAttribute' && attr.name?.name === 'persistDataDuringLoading'
  )

  // If no persistDataDuringLoading, add it
  if (!hasPersistData) {
    attrs.push(
      types.jsxAttribute(
        types.jsxIdentifier('persistDataDuringLoading'),
        types.jsxExpressionContainer(types.booleanLiteral(true))
      )
    )
  }

  // Find the params attribute. A plain list may have none at all — but the
  // fetch it was just given sends `params` regardless, and in a localized
  // project those have to carry the locale, and a sorted list its sort, so the
  // attribute is created.
  let paramsAttrIndex = attrs.findIndex(
    (attr: any) => attr.type === 'JSXAttribute' && attr.name.name === 'params'
  )
  const isSorted = usage.sorts.length > 0 || !!usage.dynamicSort

  if (paramsAttrIndex === -1) {
    if (!localized && !isSorted) {
      return
    }
    attrs.push(
      types.jsxAttribute(
        types.jsxIdentifier('params'),
        types.jsxExpressionContainer(types.objectExpression([]))
      )
    )
    paramsAttrIndex = attrs.length - 1
  }

  const paramsAttr = attrs[paramsAttrIndex] as types.JSXAttribute

  // Check if params is already wrapped in useMemo
  if (
    paramsAttr.value?.type === 'JSXExpressionContainer' &&
    paramsAttr.value.expression.type === 'CallExpression' &&
    (paramsAttr.value.expression.callee as types.Identifier)?.name === 'useMemo'
  ) {
    return
  }

  // Get the current params value expression
  let paramsExpression: types.Expression | null = null

  if (paramsAttr.value?.type === 'JSXExpressionContainer') {
    paramsExpression = paramsAttr.value.expression as types.Expression
  }

  if (!paramsExpression) {
    return
  }

  // The repeater's sort, which the paginated and searchable lists add to the
  // params they rebuild: kept as they come, a plain list's params never
  // carried it, and the rows arrived in the table's own order.
  if (paramsExpression.type === 'ObjectExpression' && !hasObjectKey(paramsExpression, 'sorts')) {
    appendSortsParam(
      paramsExpression.properties as types.ObjectProperty[],
      usage.sorts,
      usage.dynamicSort
    )
  }

  // Build useMemo dependencies including filter state IDs and a dynamic sort's state
  const memoDeps: types.Expression[] = []
  const memoSeen = new Set<string>()
  pushStateIdsAsDeps(memoDeps, memoSeen, usage.filterStateIds)
  pushStateIdsAsDeps(memoDeps, memoSeen, usage.dynamicSort?.depStateIds ?? [])
  pushPropIdsAsDeps(memoDeps, memoSeen, usage.filterPropIds)
  pushUrlSearchParamMemoDeps(memoDeps, usage)
  if (localized && paramsExpression.type === 'ObjectExpression') {
    appendClientLocaleParam(paramsExpression.properties, memoDeps)
  }

  // Wrap params in useMemo with filter state dependencies
  const memoizedParams = types.callExpression(types.identifier('useMemo'), [
    types.arrowFunctionExpression([], paramsExpression),
    types.arrayExpression(memoDeps),
  ])

  // Replace the params attribute
  attrs[paramsAttrIndex] = types.jsxAttribute(
    types.jsxIdentifier('params'),
    types.jsxExpressionContainer(memoizedParams)
  )
}

const hasObjectKey = (object: types.ObjectExpression, key: string): boolean =>
  object.properties.some(
    (property) =>
      property.type === 'ObjectProperty' &&
      ((property.key.type === 'Identifier' && property.key.name === key) ||
        (property.key.type === 'StringLiteral' && property.key.value === key))
  )

function stabilizeDataProviderWithoutRepeater(dp: any): void {
  const attrs = dp.openingElement.attributes

  // Find the params attribute
  const paramsAttrIndex = attrs.findIndex(
    (attr: any) => attr.type === 'JSXAttribute' && attr.name.name === 'params'
  )

  if (paramsAttrIndex === -1) {
    return
  }

  const paramsAttr = attrs[paramsAttrIndex] as types.JSXAttribute

  // Check if params is already wrapped in useMemo
  if (
    paramsAttr.value?.type === 'JSXExpressionContainer' &&
    paramsAttr.value.expression.type === 'CallExpression' &&
    (paramsAttr.value.expression.callee as types.Identifier)?.name === 'useMemo'
  ) {
    return
  }

  // Get the current params value expression
  let paramsExpression: types.Expression | null = null

  if (paramsAttr.value?.type === 'JSXExpressionContainer') {
    paramsExpression = paramsAttr.value.expression as types.Expression
  }

  if (!paramsExpression) {
    return
  }

  // Wrap params in useMemo with an empty dependencies array so the object
  // reference stays stable across re-renders. The one thing that may vary is
  // the locale a client-fetched item carries (put there by the data-source
  // plugin): a locale switch must rebuild the params, or the item would keep
  // its previous language.
  const memoDeps: types.Expression[] = []
  if (paramsExpression.type === 'ObjectExpression' && hasLocaleParam(paramsExpression.properties)) {
    memoDeps.push(buildClientLocaleExpression())
  }
  const memoizedParams = types.callExpression(types.identifier('useMemo'), [
    types.arrowFunctionExpression([], paramsExpression),
    types.arrayExpression(memoDeps),
  ])

  // Replace the params attribute
  attrs[paramsAttrIndex] = types.jsxAttribute(
    types.jsxIdentifier('params'),
    types.jsxExpressionContainer(memoizedParams)
  )
}

function createFetchDataAttribute(
  fileName: string,
  cache?: ResolvedDataSourceCache,
  // When set, the resolved value is every page fetched so far rather than just
  // the page that was requested — see `infinite-scroll.ts`.
  accumulate?: { usage: DataSourceUsage }
): types.JSXAttribute {
  const fetchCall = types.callExpression(types.identifier('fetch'), [
    types.templateLiteral(
      [
        types.templateElement({
          raw: `/api/${fileName}?`,
          cooked: `/api/${fileName}?`,
        }),
        types.templateElement({ raw: '', cooked: '' }),
      ],
      [types.newExpression(types.identifier('URLSearchParams'), [types.identifier('params')])]
    ),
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
  ])

  const parsedJson = types.callExpression(
    types.memberExpression(fetchCall, types.identifier('then')),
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

  // The uncached tail is left exactly as it has always been emitted, so a
  // project that does not cache produces byte-identical output.
  const uncachedTail = types.arrowFunctionExpression(
    [types.identifier('response')],
    types.optionalMemberExpression(
      types.identifier('response'),
      types.identifier('data'),
      false,
      true
    )
  )

  // ⛔ Accumulation and the client cache are mutually exclusive: a cache hit
  // short-circuits the fetch and hands back one page's rows, which would drop
  // every page already accumulated. The caller suppresses the client cache for
  // an appending list, so this branch never sees both.
  const responseTail = accumulate
    ? buildAccumulatingResponseHandler(
        getInfiniteScrollVars(accumulate.usage.index),
        accumulate.usage.perPage,
        accumulate.usage.itemsPath
      )
    : cache
    ? buildCacheStoreThen(cache)
    : uncachedTail

  const networkChain = types.callExpression(
    types.memberExpression(parsedJson, types.identifier('then')),
    [responseTail]
  )

  // An appending list records the request it now stands on before making it
  // (see `buildAccumulatingRequestMark`).
  const arrow = cache
    ? types.arrowFunctionExpression(
        [types.identifier('params')],
        buildCachedFetchBody(networkChain, cache)
      )
    : accumulate
    ? types.arrowFunctionExpression(
        [types.identifier('params')],
        types.blockStatement([
          buildAccumulatingRequestMark(getInfiniteScrollVars(accumulate.usage.index)),
          types.returnStatement(networkChain),
        ])
      )
    : types.arrowFunctionExpression([types.identifier('params')], networkChain)

  return types.jsxAttribute(
    types.jsxIdentifier('fetchData'),
    types.jsxExpressionContainer(
      types.callExpression(types.identifier('useCallback'), [arrow, types.arrayExpression([])])
    )
  )
}

/**
 * The `fetchData` attribute for one paginated usage.
 *
 * ⛔ An appending list gets no CLIENT cache: a cache hit resolves with one
 * page's rows without going through the accumulator, which would silently
 * discard every page already loaded. The SERVER cache is untouched — it sits
 * behind the API route and returns the same page either way.
 */
function buildFetchDataForUsage(fileName: string, usage: DataSourceUsage): types.JSXAttribute {
  if (usage.infiniteScroll) {
    return createFetchDataAttribute(fileName, undefined, { usage })
  }
  return createFetchDataAttribute(fileName, usage.cache?.client ? usage.cache : undefined)
}

/** `const [ds_N_total, setDs_N_total] = useState(null)` — declared only beside a range control. */
function buildTotalDeclaration(vars: ReturnType<typeof getStateVarsForUsage>): types.Statement {
  return types.variableDeclaration('const', [
    types.variableDeclarator(
      types.arrayPattern([
        types.identifier(vars.totalStateVar),
        types.identifier(vars.setTotalStateVar),
      ]),
      types.callExpression(types.identifier('useState'), [types.nullLiteral()])
    ),
  ])
}

/**
 * Fills one `range` text with the live row range of `usage` (see
 * `range-control.ts`). A mapper that does not page has no count to show, so
 * its range text is left as drawn.
 */
function wireRangeControlFor(
  control: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): void {
  if (!usage.paginated) {
    return
  }
  const { currentPageExpr } = getPageAccessors(usage, vars)
  wireRangeControl(control, {
    totalVar: vars.totalStateVar,
    currentPageExpr: currentPageExpr(),
    maxPagesVar: vars.maxPagesStateVar,
    perPage: usage.perPage,
    infiniteScroll: usage.infiniteScroll,
  })
}

/**
 * Wires the authored Load More button of an appending list.
 *
 * Disabled — not hidden — when there is nothing left to load, so the author's
 * styling of the finished state is theirs to decide, and so the control does
 * not vanish from under the visitor's cursor mid-click.
 */
function wireLoadMoreButton(
  paginationNode: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>,
  hasLoadingState: boolean
): void {
  if (!usage.infiniteScrollLoadMore) {
    return
  }
  const button = findPaginationControl(paginationNode, 'load-more')
  if (!button) {
    return
  }
  const infiniteVars = getInfiniteScrollVars(usage.index)

  convertControlToButton(button)
  setJSXExpressionAttribute(
    button,
    'onClick',
    types.arrowFunctionExpression(
      [],
      // The advance statement is an expression statement; the handler needs the
      // expression itself.
      (buildAdvancePageStatement(usage, vars) as types.ExpressionStatement).expression
    )
  )
  // The in-flight term is only referenced when the provider declared it —
  // a mapper with no loading branch never gets `ds_N_isFetching`.
  const notHasMore = types.unaryExpression('!', types.identifier(infiniteVars.hasMoreVar), true)
  setJSXExpressionAttribute(
    button,
    'disabled',
    hasLoadingState
      ? types.logicalExpression(
          '||',
          notHasMore,
          types.identifier(getLoadingStateVars(usage.index).isFetchingVar)
        )
      : notHasMore
  )
}

/**
 * Wires one mapper's pagination container according to the mode it is in, and
 * removes the controls belonging to the other modes.
 *
 * The builder never deletes a control when the author switches mode — doing so
 * would throw away their styling — so the container can hold a superset of what
 * any one mode needs. Pruning here is what keeps a Previous/Next list from
 * rendering a dead numbered strip, and an infinite list from rendering page
 * buttons beside its Load More.
 */
function wirePaginationWidget(
  paginationNode: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>,
  hasLoadingState: boolean
): void {
  // A range text inside the container takes the container's owner, like the
  // buttons beside it; one naming its own mapper is wired in STEP 5b instead.
  findAllPaginationControls(paginationNode, 'range')
    .filter((control) => !readJSXAttributeString(control, PAGINATION_FOR_ATTR))
    .forEach((control) => wireRangeControlFor(control, usage, vars))

  if (usage.infiniteScroll) {
    // Only the Load More button survives; page controls make no sense for a
    // list the visitor never leaves.
    dropInactivePaginationControls(paginationNode, ['load-more'])
    wireLoadMoreButton(paginationNode, usage, vars, hasLoadingState)
    return
  }

  const activeKinds: PaginationControlKind[] =
    usage.paginationMode === 'numbered'
      ? ['first', 'previous', 'pages', 'page', 'ellipsis', 'next', 'last']
      : ['previous', 'next']
  dropInactivePaginationControls(paginationNode, activeKinds)

  wirePaginationButtons(paginationNode, usage, vars)

  if (usage.paginationMode === 'numbered') {
    const { currentPageExpr, buildSetPageStatement } = getPageAccessors(usage, vars)
    const numberedVars: NumberedPaginationVars = {
      index: usage.index,
      maxPagesVar: vars.maxPagesStateVar,
      currentPageExpr,
      buildSetPageStatement,
    }
    wireNumberedPagination(paginationNode, numberedVars)
  }
}

function wirePaginationButtons(
  paginationNode: any,
  usage: DataSourceUsage,
  vars: ReturnType<typeof getStateVarsForUsage>
): void {
  // Marker attribute first, class-name substring second — projects generated
  // before the marker existed carry only the class name.
  const prevButton = findPaginationControl(paginationNode, 'previous', 'previous')
  const nextButton = findPaginationControl(paginationNode, 'next', 'next')

  const isCombinedState = usage.category === 'paginated+search'

  if (prevButton) {
    convertControlToButton(prevButton)

    // Add onClick
    prevButton.openingElement.attributes = prevButton.openingElement.attributes.filter(
      (a: any) => a.name?.name !== 'onClick'
    )

    if (isCombinedState) {
      prevButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('onClick'),
          types.jsxExpressionContainer(
            types.arrowFunctionExpression(
              [],
              types.callExpression(types.identifier(vars.setCombinedStateVar), [
                types.arrowFunctionExpression(
                  [types.identifier('state')],
                  types.objectExpression([
                    types.spreadElement(types.identifier('state')),
                    types.objectProperty(
                      types.identifier('page'),
                      types.callExpression(
                        types.memberExpression(types.identifier('Math'), types.identifier('max')),
                        [
                          types.numericLiteral(1),
                          types.binaryExpression(
                            '-',
                            types.memberExpression(
                              types.identifier('state'),
                              types.identifier('page')
                            ),
                            types.numericLiteral(1)
                          ),
                        ]
                      )
                    ),
                  ])
                ),
              ])
            )
          )
        )
      )

      // Add disabled
      prevButton.openingElement.attributes = prevButton.openingElement.attributes.filter(
        (a: any) => a.name?.name !== 'disabled'
      )
      prevButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('disabled'),
          types.jsxExpressionContainer(
            types.binaryExpression(
              '<=',
              types.memberExpression(
                types.identifier(vars.combinedStateVar),
                types.identifier('page')
              ),
              types.numericLiteral(1)
            )
          )
        )
      )
    } else {
      prevButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('onClick'),
          types.jsxExpressionContainer(
            types.arrowFunctionExpression(
              [],
              types.callExpression(types.identifier(vars.setPageStateVar), [
                types.arrowFunctionExpression(
                  [types.identifier('page')],
                  types.callExpression(
                    types.memberExpression(types.identifier('Math'), types.identifier('max')),
                    [
                      types.numericLiteral(1),
                      types.binaryExpression(
                        '-',
                        types.identifier('page'),
                        types.numericLiteral(1)
                      ),
                    ]
                  )
                ),
              ])
            )
          )
        )
      )

      prevButton.openingElement.attributes = prevButton.openingElement.attributes.filter(
        (a: any) => a.name?.name !== 'disabled'
      )
      prevButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('disabled'),
          types.jsxExpressionContainer(
            types.binaryExpression(
              '<=',
              types.identifier(vars.pageStateVar),
              types.numericLiteral(1)
            )
          )
        )
      )
    }
  }

  if (nextButton) {
    convertControlToButton(nextButton)

    nextButton.openingElement.attributes = nextButton.openingElement.attributes.filter(
      (a: any) => a.name?.name !== 'onClick'
    )

    if (isCombinedState) {
      nextButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('onClick'),
          types.jsxExpressionContainer(
            types.arrowFunctionExpression(
              [],
              types.callExpression(types.identifier(vars.setCombinedStateVar), [
                types.arrowFunctionExpression(
                  [types.identifier('state')],
                  types.objectExpression([
                    types.spreadElement(types.identifier('state')),
                    types.objectProperty(
                      types.identifier('page'),
                      types.binaryExpression(
                        '+',
                        types.memberExpression(types.identifier('state'), types.identifier('page')),
                        types.numericLiteral(1)
                      )
                    ),
                  ])
                ),
              ])
            )
          )
        )
      )

      nextButton.openingElement.attributes = nextButton.openingElement.attributes.filter(
        (a: any) => a.name?.name !== 'disabled'
      )
      nextButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('disabled'),
          types.jsxExpressionContainer(
            types.binaryExpression(
              '>=',
              types.memberExpression(
                types.identifier(vars.combinedStateVar),
                types.identifier('page')
              ),
              types.identifier(vars.maxPagesStateVar)
            )
          )
        )
      )
    } else {
      nextButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('onClick'),
          types.jsxExpressionContainer(
            types.arrowFunctionExpression(
              [],
              types.callExpression(types.identifier(vars.setPageStateVar), [
                types.arrowFunctionExpression(
                  [types.identifier('page')],
                  types.binaryExpression('+', types.identifier('page'), types.numericLiteral(1))
                ),
              ])
            )
          )
        )
      )

      nextButton.openingElement.attributes = nextButton.openingElement.attributes.filter(
        (a: any) => a.name?.name !== 'disabled'
      )
      nextButton.openingElement.attributes.push(
        types.jsxAttribute(
          types.jsxIdentifier('disabled'),
          types.jsxExpressionContainer(
            types.binaryExpression(
              '>=',
              types.identifier(vars.pageStateVar),
              types.identifier(vars.maxPagesStateVar)
            )
          )
        )
      )
    }
  }
}

/**
 * Applies the SERVER cache to the generated data-source modules, once, after
 * every provider has been visited.
 *
 * A post-pass rather than a parameter to `ensureAPIRouteExists` because four
 * different places race to create `utils/data-sources/<file>.js` — the
 * getStaticProps path, the component path, the client-API path and this plugin —
 * and whichever wins would otherwise decide whether the file is cached. Since
 * the generator is deterministic, regenerating the winner with the cache options
 * is order-independent and cannot half-apply.
 *
 * The config is merged per FILE, not per mapper: one module serves every mapper
 * reading that `(type, table, dataSourceId)` triple, so two mappers on two pages
 * have to agree — and the fresher one wins (see `mergeServerCacheOptions`).
 */
function applyServerCacheToDataSourceModules(
  // tslint:disable-next-line:no-any
  extractedResources: any,
  registry: StateRegistry,
  // tslint:disable-next-line:no-any
  dataSources: Record<string, any>,
  transformOptions: EntityTransformOptions = {},
  // Accumulated across every page/component this generation has processed. The
  // module is shared project-wide, so merging only the CURRENT page's usages
  // would let page ORDER decide the TTL: a page asking for 300s processed after
  // one asking for 60s would widen the window the second page was configured
  // with. Carried on the shared options object so the merge stays global.
  accumulator?: Map<string, { usage: DataSourceUsage; entries: DataSourceServerCacheOptions[] }>
): void {
  const byFileName =
    accumulator ??
    new Map<string, { usage: DataSourceUsage; entries: DataSourceServerCacheOptions[] }>()

  registry.usages.forEach((usage) => {
    if (!usage.cache?.server) {
      return
    }
    const fileName = generateSafeFileName(
      usage.resourceDefinition.dataSourceType,
      usage.resourceDefinition.tableName,
      usage.resourceDefinition.dataSourceId
    )
    const bucket = byFileName.get(fileName) || { usage, entries: [] }
    bucket.entries.push({
      scope: usage.cache.scope,
      ttlSeconds: usage.cache.ttlSeconds,
      sMaxAge: usage.cache.sMaxAge,
      staleWhileRevalidate: usage.cache.staleWhileRevalidate,
    })
    byFileName.set(fileName, bucket)
  })

  byFileName.forEach((bucket, fileName) => {
    const cacheOptions = mergeServerCacheOptions(bucket.entries)
    if (!cacheOptions) {
      return
    }

    const dataSource = dataSources[bucket.usage.resourceDefinition.dataSourceId]
    if (!dataSource) {
      return
    }

    const tableName = bucket.usage.resourceDefinition.tableName || 'data'
    const utilsKey = `utils/${fileName}`
    const apiKey = `api/${fileName}`

    try {
      if (extractedResources[utilsKey]) {
        extractedResources[utilsKey].content = generateDataSourceFetcherWithCore(
          dataSource,
          tableName,
          false,
          transformOptions,
          cacheOptions
        )
        return
      }

      // The variant that inlines the whole fetcher straight into `pages/api`
      // instead of re-exporting a utils module. Detected by content rather than
      // by which code path produced it, so a future fifth emitter is covered too.
      const apiEntry = extractedResources[apiKey]
      if (
        apiEntry &&
        typeof apiEntry.content === 'string' &&
        apiEntry.content.includes('async function handler')
      ) {
        apiEntry.content = generateDataSourceFetcherWithCore(
          dataSource,
          tableName,
          true,
          transformOptions,
          cacheOptions
        )
      }
    } catch (error) {
      // Caching must never be the reason a project fails to generate; the
      // uncached module that is already in place stays exactly as it was.
    }
  })
}

function ensureAPIRouteExists(
  extractedResources: any,
  usage: DataSourceUsage,
  dataSources: Record<string, any>,
  transformOptions: EntityTransformOptions = {}
): void {
  // Generate file name for the API route
  const fileName = generateSafeFileName(
    usage.resourceDefinition.dataSourceType,
    usage.resourceDefinition.tableName,
    usage.resourceDefinition.dataSourceId
  )

  // Check if the utils data source file exists - if not, create it
  if (!extractedResources[`utils/${fileName}`]) {
    // Get the data source from dataSources
    const dataSource = dataSources[usage.resourceDefinition.dataSourceId]
    if (dataSource) {
      try {
        // Generate the utils file with fetchData, fetchCount, handler, and getCount
        const fetcherCode = generateDataSourceFetcherWithCore(
          dataSource,
          usage.resourceDefinition.tableName || 'data',
          false,
          transformOptions
        )

        extractedResources[`utils/${fileName}`] = {
          fileName,
          fileType: FileType.JS,
          path: ['utils', 'data-sources'],
          content: fetcherCode,
        }
      } catch (error) {
        // If generation fails, skip
        return
      }
    }
  }

  // Now create API routes that re-export from the utils file
  // Create main data API route if not exists
  if (!extractedResources[`api/${fileName}`]) {
    const apiRouteCode = `import dataSourceModule from '../../utils/data-sources/${fileName}'

export default dataSourceModule.handler
`
    extractedResources[`api/${fileName}`] = {
      fileName,
      fileType: FileType.JS,
      path: ['pages', 'api'],
      content: apiRouteCode,
    }
  }

  // Create count API route if not exists (needed for paginated+search cases)
  const countFileName = `${fileName}-count`
  if (!extractedResources[`api/${countFileName}`]) {
    const countApiRouteCode = `import dataSourceModule from '../../utils/data-sources/${fileName}'

export default dataSourceModule.getCount
`
    extractedResources[`api/${countFileName}`] = {
      fileName: countFileName,
      fileType: FileType.JS,
      path: ['pages', 'api'],
      content: countApiRouteCode,
    }
  }
}

// `fetchCount(<params>, <read arguments>)`: the params may be left out only
// when nothing follows them.
const countReadArguments = (
  countParams: types.ObjectProperty[],
  readArguments: types.Expression[]
): types.Expression[] =>
  countParams.length > 0 || readArguments.length > 0
    ? [types.objectExpression(countParams), ...readArguments]
    : []

function updateGetStaticProps(
  chunks: any[],
  registry: StateRegistry,
  dependencies: Record<string, any>,
  folderPath: string[] | undefined,
  localized: boolean,
  // The arguments every read hands the module after its params (fresh nodes per call).
  readArguments: () => types.Expression[]
): void {
  const getStaticPropsChunk = chunks.find((c) => c.name === 'getStaticProps')
  if (!getStaticPropsChunk || getStaticPropsChunk.type !== ChunkType.AST) {
    return
  }

  const content = getStaticPropsChunk.content as types.ExportNamedDeclaration
  if (!content.declaration || content.declaration.type !== 'FunctionDeclaration') {
    return
  }

  const funcBody = content.declaration.body
  const tryStmt = funcBody.body.find((s: any) => s.type === 'TryStatement') as
    | types.TryStatement
    | undefined
  if (!tryStmt) {
    return
  }

  const tryBlock = tryStmt.block

  // Find existing Promise.all
  const promiseAllDecl = tryBlock.body.find(
    (s: any) =>
      s.type === 'VariableDeclaration' &&
      s.declarations?.[0]?.init?.type === 'AwaitExpression' &&
      s.declarations?.[0]?.init?.argument?.type === 'CallExpression' &&
      s.declarations?.[0]?.init?.argument?.callee?.type === 'MemberExpression' &&
      s.declarations?.[0]?.init?.argument?.callee?.object?.name === 'Promise'
  ) as types.VariableDeclaration | undefined

  if (!promiseAllDecl) {
    return
  }

  const declarator = promiseAllDecl.declarations[0] as types.VariableDeclarator
  const awaitExpr = declarator.init as types.AwaitExpression
  const promiseAllCall = awaitExpr.argument as types.CallExpression
  const fetchesArray = promiseAllCall.arguments[0] as types.ArrayExpression

  // Find return statement
  const returnStmt = tryBlock.body.find((s: any) => s.type === 'ReturnStatement') as
    | types.ReturnStatement
    | undefined
  if (!returnStmt || returnStmt.argument?.type !== 'ObjectExpression') {
    return
  }

  const returnObj = returnStmt.argument as types.ObjectExpression
  const propsProperty = returnObj.properties.find(
    (p: any) => p.type === 'ObjectProperty' && p.key.type === 'Identifier' && p.key.name === 'props'
  ) as types.ObjectProperty | undefined

  if (!propsProperty || propsProperty.value.type !== 'ObjectExpression') {
    return
  }

  const propsObj = propsProperty.value as types.ObjectExpression
  const arrayPattern = declarator.id as types.ArrayPattern

  // Track unique data sources for count fetching
  const dataSourcesNeedingCount = new Set<string>()

  // Only process usages that need pagination or search functionality
  // Non-paginated, non-search usages are handled by the main plugin
  registry.usages
    .filter((u) => u.paginated || u.searchEnabled)
    .forEach((usage) => {
      const vars = getStateVarsForUsage(usage)
      const fileName = generateSafeFileName(
        usage.resourceDefinition.dataSourceType,
        usage.resourceDefinition.tableName,
        usage.resourceDefinition.dataSourceId
      )
      // Use consistent import name generation (matches extractDataSourceIntoGetStaticProps)
      const fetcherImportName = StringUtils.dashCaseToCamelCase(fileName)

      // Add fetch call
      const fetchParams: types.ObjectProperty[] = []

      if (usage.paginated) {
        // For paginated array mappers, add page and perPage
        fetchParams.push(types.objectProperty(types.identifier('page'), types.numericLiteral(1)))
        fetchParams.push(
          types.objectProperty(types.identifier('perPage'), types.numericLiteral(usage.perPage))
        )
      } else if (usage.perPage > 0) {
        // For non-paginated array mappers with a limit, add the limit as perPage
        // This ensures the initial data fetch respects the limit from the UIDL
        fetchParams.push(
          types.objectProperty(types.identifier('perPage'), types.numericLiteral(usage.perPage))
        )
      }
      if (usage.queryColumns.length > 0) {
        fetchParams.push(
          types.objectProperty(
            types.identifier('queryColumns'),
            types.callExpression(
              types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
              [types.arrayExpression(usage.queryColumns.map((c) => types.stringLiteral(c)))]
            )
          )
        )
      }

      // Add sorts if present
      if (usage.sorts && usage.sorts.length > 0) {
        fetchParams.push(
          types.objectProperty(
            types.identifier('sorts'),
            types.callExpression(
              types.memberExpression(types.identifier('JSON'), types.identifier('stringify')),
              [
                types.arrayExpression(
                  usage.sorts.map((sort: any) =>
                    types.objectExpression([
                      types.objectProperty(
                        types.identifier('field'),
                        types.stringLiteral(sort.field || '')
                      ),
                      types.objectProperty(
                        types.identifier('order'),
                        types.stringLiteral(sort.order || '')
                      ),
                    ])
                  )
                ),
              ]
            )
          )
        )
      } else if (usage.dynamicSort && usage.startingSort) {
        // A sort the visitor picks: page 1 by the sort they start with, sent
        // as the very string the browser sends for it, so page 2 continues
        // this page exactly (see `buildStartingSortsValue`).
        fetchParams.push(
          types.objectProperty(
            types.identifier('sorts'),
            buildStartingSortsValue(usage.dynamicSort, usage.startingSort)
          )
        )
      }

      // Add filters if present
      // Filter out dynamic destinations for getStaticProps (they can't be resolved at build time)
      const staticFilters = staticFiltersOf(usage)
      if (staticFilters.length > 0) {
        fetchParams.push(
          types.objectProperty(
            types.identifier('filters'),
            buildStaticFiltersStringifyCall(staticFilters)
          )
        )
      }

      appendItemsPathParam(fetchParams, usage.itemsPath, 'itemsPath')

      // The prefetch is per locale — getStaticProps runs once per language.
      if (localized) {
        fetchParams.push(buildServerLocaleParam())
      }

      // Check if this fetch already exists
      const existingFetchIndex = arrayPattern.elements.findIndex(
        (el: any) => el?.type === 'Identifier' && el.name === vars.propsPrefix
      )

      if (existingFetchIndex === -1) {
        arrayPattern.elements.push(types.identifier(vars.propsPrefix))

        fetchesArray.elements.push(
          types.callExpression(
            types.memberExpression(
              types.callExpression(
                types.memberExpression(
                  types.identifier(fetcherImportName),
                  types.identifier('fetchData')
                ),
                [types.objectExpression(fetchParams), ...readArguments()]
              ),
              types.identifier('catch')
            ),
            [
              types.arrowFunctionExpression(
                [types.identifier('error')],
                types.blockStatement([
                  types.expressionStatement(
                    types.callExpression(
                      types.memberExpression(
                        types.identifier('console'),
                        types.identifier('error')
                      ),
                      [
                        types.stringLiteral(`Error fetching ${vars.propsPrefix}:`),
                        types.identifier('error'),
                      ]
                    )
                  ),
                  types.returnStatement(types.arrayExpression([])),
                ])
              ),
            ]
          )
        )

        // Add import dependency for the fetcher
        if (!dependencies[fetcherImportName]) {
          const relativePrefix = GenericUtils.generatePageToRootPrefix({ folderPath })
          dependencies[fetcherImportName] = {
            type: 'local',
            path: `${relativePrefix}utils/data-sources/${fileName}`,
          }
        }

        // Add to props
        propsObj.properties.push(
          types.objectProperty(
            types.identifier(vars.propsPrefix),
            types.identifier(vars.propsPrefix)
          )
        )
      }

      // Track for count fetching
      if (usage.paginated) {
        dataSourcesNeedingCount.add(
          `${usage.resourceDefinition.dataSourceType}:${usage.resourceDefinition.tableName}:${usage.resourceDefinition.dataSourceId}`
        )
      }

      // Add maxPages calculation for paginated
      if (usage.paginated) {
        const maxPagesPropName = `${vars.propsPrefix}_maxPages`
        // Use filter-specific count variable if usage has static filters
        // (dynamic filters can't be resolved at build time)
        const staticFiltersForCount = staticFiltersOf(usage)
        // A count scoped to an inner array is a different number from the
        // whole-payload one, so it gets its own variable just like a filtered one.
        const hasScopedCount = staticFiltersForCount.length > 0 || !!usage.itemsPath
        const countVarName = hasScopedCount
          ? `${usage.dataSourceIdentifier}_ds_${usage.index}_count`
          : `${usage.dataSourceIdentifier}_count`

        // Check if maxPages calculation already exists
        const existingMaxPages = tryBlock.body.find(
          (s: any) =>
            s.type === 'VariableDeclaration' && s.declarations?.[0]?.id?.name === maxPagesPropName
        )

        if (!existingMaxPages) {
          // Insert maxPages calculation before return
          const returnIndex = tryBlock.body.indexOf(returnStmt)
          tryBlock.body.splice(
            returnIndex,
            0,
            types.variableDeclaration('const', [
              types.variableDeclarator(
                types.identifier(maxPagesPropName),
                types.callExpression(
                  types.memberExpression(types.identifier('Math'), types.identifier('ceil')),
                  [
                    types.binaryExpression(
                      '/',
                      types.logicalExpression(
                        '||',
                        types.identifier(countVarName),
                        types.numericLiteral(0)
                      ),
                      types.numericLiteral(usage.perPage)
                    ),
                  ]
                )
              ),
            ])
          )

          // Add maxPages to props
          propsObj.properties.push(
            types.objectProperty(
              types.identifier(maxPagesPropName),
              types.identifier(maxPagesPropName)
            )
          )
        }
      }
    })

  // Add count fetches for unique data sources
  // Group usages by filters to determine which need separate count fetches
  const processedCountKeys = new Set<string>()

  dataSourcesNeedingCount.forEach((key) => {
    const [dataSourceType, tableName, dataSourceId] = key.split(':')
    const fileName = generateSafeFileName(dataSourceType, tableName, dataSourceId)
    const fetcherImportName = StringUtils.dashCaseToCamelCase(fileName)

    // Find all paginated usages for this data source
    const usagesForDataSource = registry.usages.filter(
      (u) =>
        u.resourceDefinition.dataSourceId === dataSourceId &&
        u.resourceDefinition.tableName === tableName &&
        u.paginated
    )

    if (usagesForDataSource.length === 0) {
      return
    }

    // Group usages by their filters (stringify for comparison)
    const usagesByFilters = new Map<string, DataSourceUsage[]>()
    for (const usage of usagesForDataSource) {
      const filtersKey = JSON.stringify([usage.filters || [], usage.itemsPath || []])
      const existing = usagesByFilters.get(filtersKey) || []
      existing.push(usage)
      usagesByFilters.set(filtersKey, existing)
    }

    // Generate count fetches for each unique filter configuration
    usagesByFilters.forEach((usages, filtersKey) => {
      const firstUsage = usages[0]
      // Filter out dynamic destinations for getStaticProps (they can't be resolved at build time)
      const staticFiltersForCount = staticFiltersOf(firstUsage)
      const hasStaticFilters = staticFiltersForCount.length > 0

      // Create unique count variable name based on filters (and inner-array
      // scope — must match the naming at the maxPages site above)
      const countVarName =
        hasStaticFilters || firstUsage.itemsPath
          ? `${firstUsage.dataSourceIdentifier}_ds_${firstUsage.index}_count`
          : `${firstUsage.dataSourceIdentifier}_count`

      // Check if this count was already processed
      const countKey = `${key}:${filtersKey}`
      if (processedCountKeys.has(countKey)) {
        return
      }
      processedCountKeys.add(countKey)

      // Check if count fetch already exists
      const existingCount = arrayPattern.elements.findIndex(
        (el: any) => el?.type === 'Identifier' && el.name === countVarName
      )

      if (existingCount === -1) {
        arrayPattern.elements.push(types.identifier(countVarName))

        // Build count params if static filters exist
        const countParams: types.ObjectProperty[] = []
        if (hasStaticFilters) {
          countParams.push(
            types.objectProperty(
              types.identifier('filters'),
              buildStaticFiltersStringifyCall(staticFiltersForCount)
            )
          )
        }

        appendItemsPathParam(countParams, firstUsage.itemsPath, 'collectionPath')

        fetchesArray.elements.push(
          types.callExpression(
            types.memberExpression(
              types.callExpression(
                types.memberExpression(
                  types.identifier(fetcherImportName),
                  types.identifier('fetchCount')
                ),
                countReadArguments(countParams, readArguments())
              ),
              types.identifier('catch')
            ),
            [
              types.arrowFunctionExpression(
                [types.identifier('error')],
                types.blockStatement([
                  types.expressionStatement(
                    types.callExpression(
                      types.memberExpression(
                        types.identifier('console'),
                        types.identifier('error')
                      ),
                      [
                        types.stringLiteral(`Error fetching ${countVarName}:`),
                        types.identifier('error'),
                      ]
                    )
                  ),
                  types.returnStatement(types.numericLiteral(0)),
                ])
              ),
            ]
          )
        )

        // Store which usages use this count variable for maxPages calculation
        for (const usage of usages) {
          // tslint:disable-next-line:no-any
          ;(usage as any).countVarName = countVarName
        }

        // Add import dependency for the fetcher
        if (!dependencies[fetcherImportName]) {
          const relativePrefix = GenericUtils.generatePageToRootPrefix({ folderPath })
          dependencies[fetcherImportName] = {
            type: 'local',
            path: `${relativePrefix}utils/data-sources/${fileName}`,
          }
        }
      }
    })
  })
}
