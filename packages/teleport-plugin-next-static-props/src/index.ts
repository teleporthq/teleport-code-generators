import {
  ChunkType,
  ComponentPlugin,
  ComponentPluginFactory,
  ComponentUIDL,
  FileType,
  GeneratorOptions,
  TeleportError,
} from '@teleporthq/teleport-types'
import { StringUtils, GenericUtils, TableAccess } from '@teleporthq/teleport-shared'
import { RouteUtils } from '@teleporthq/teleport-plugin-common'
import { generateInitialPropsAST, LocalizedRoute, LOCALIZED_ROUTE_CODE } from './utils'

interface StaticPropsPluginConfig {
  componentChunkName?: string
}

/** The only identifiers the data layer quotes as columns (teleport-plugin-next-data-source `localized-columns.ts`). */
const SQL_IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/

/**
 * The page's `LocalizedRoute`, or null: a details page of a site in several
 * languages, read by its route parameter from a TeleportHQ database table that
 * keeps a per-language copy of that column (`es_slug` beside `slug`, named as
 * the editor's `getI18nColumnName` names it). Only the TeleportHQ read route
 * matches an address in every language (`localized-columns.ts`), and only an
 * ISR page reads its row in the visitor's language; any other page is left as
 * it was.
 */
const resolveLocalizedRoute = (
  uidl: ComponentUIDL,
  options: GeneratorOptions,
  resourceParams: Record<string, { content?: unknown }> | undefined
): LocalizedRoute | null => {
  const param = uidl.outputOptions?.dynamicRouteAttribute
  const main = options.internationalization?.main?.locale
  if (options.skipI18n || !param || !main || !SQL_IDENTIFIER_PATTERN.test(param)) {
    return null
  }
  const { folderPath = [], fileName = '' } = uidl.outputOptions || {}
  const segments = [...folderPath, fileName].filter((segment) => segment && segment !== 'index')
  const own = segments.filter((segment) => segment === `[${param}]`)
  if (own.length !== 1 || segments.some((segment) => /^\[\[|^\[\.\.\./.test(segment))) {
    return null
  }
  // The page looks its row up by the parameter (`"source":"slug"` … `params['slug']`).
  const filters = uidl.outputOptions?.initialPropsData?.resource?.params?.filters?.content
  if (
    typeof filters !== 'string' ||
    !filters.includes(`"source":"${param}"`) ||
    !new RegExp(`params(\\?\\.)?\\[['"]${param}['"]\\]`).test(filters)
  ) {
    return null
  }
  const dataSourceId = resourceParams?.dataSourceId?.content
  const tableName = resourceParams?.tableName?.content
  const sourceType = resourceParams?.dataSourceType?.content
  if (
    sourceType !== 'teleport' ||
    typeof dataSourceId !== 'string' ||
    typeof tableName !== 'string'
  ) {
    return null
  }
  const config = options.dataSources?.[dataSourceId]?.config as
    | { selectedTables?: Record<string, { columns?: Array<{ name?: unknown }> }> }
    | undefined
  const columns = new Set(
    (config?.selectedTables?.[tableName]?.columns || []).map((column) => column?.name)
  )
  const translated = Object.keys(options.internationalization?.languages || {}).some(
    (locale) => locale !== main && columns.has(`${locale}_${param}`)
  )
  return translated ? { param, segments } : null
}

const {
  isDynamicRoute,
  pageDataReadArguments,
  pageDataReadsAsStore,
  pageHasSameTableMutationWorkflow,
  pageReadsProtectedTable,
} = RouteUtils

// The data sources whose read routes guard their tables (see
// teleport-plugin-next-data-source `table-access-guard.ts`).
const GUARDED_SOURCE_TYPES = ['teleport', 'postgresql']

export const createStaticPropsPlugin: ComponentPluginFactory<StaticPropsPluginConfig> = (
  config
) => {
  const { componentChunkName = 'jsx-component' } = config || {}

  const staticPropsPlugin: ComponentPlugin = async (structure) => {
    const { uidl, chunks, options, dependencies } = structure
    const { resources } = options

    if (!uidl.outputOptions?.initialPropsData) {
      return structure
    }

    // Entity-bound dynamic-route pages (edit-item/[id], view-item/[id], ...)
    // that ALSO have a same-page workflow writing to the same table render
    // with getServerSideProps instead of getStaticProps+ISR — see
    // `pageHasSameTableMutationWorkflow`'s doc in
    // `teleport-plugin-common/src/utils/route-utils.ts` and
    // `generateInitialPropsAST`'s `useServerSideProps` doc for the rationale.
    // Pages with no such mutation (a read-only details page) or no dynamic
    // route (a static "Add Item" create form) keep getStaticProps: they
    // carry no per-row staleness risk. A page that reads a money table
    // renders per request whatever its route (see `pageReadsProtectedTable`).
    const useServerSideProps =
      (isDynamicRoute(uidl) && pageHasSameTableMutationWorkflow(uidl, options.workflows)) ||
      pageReadsProtectedTable(uidl)

    const { resource } = uidl?.outputOptions?.initialPropsData

    const isLocalResource = 'id' in resource
    const isExternalResource = 'name' in resource
    /*
      Name of the function that is being imported
    */
    let resourceImportName
    // The page's row is what it renders, so it is read as a visitor is served
    // it — unless only the store's trusted readers can open the page.
    const readsAsVisitor = !pageDataReadsAsStore(uidl, options.auth)
    let entityReadable = true
    let localizedRoute: LocalizedRoute | null = null

    if (isLocalResource) {
      const usedResource = resources.items?.[resource.id]
      if (!usedResource) {
        throw new TeleportError(
          `Resource ${resource.id} is being used, but missing from the project ressources. Check ${uidl.name} in UIDL for more information`
        )
      }

      resourceImportName = StringUtils.dashCaseToCamelCase(
        StringUtils.camelCaseToDashCase(usedResource.name + 'Resource')
      )

      // A visitor is served no row of an order or a gift card, so a page that
      // is not the admin's renders without one rather than carry a row read as
      // the store. A member's page reads their public profile only (see
      // `TableAccess.PUBLIC_PROFILE_COLUMNS`): read as the store, it put any
      // member's whole account in the page data of whoever opened `/profile/<id>`.
      const tableName = usedResource.params?.tableName?.content
      const sourceType = usedResource.params?.dataSourceType?.content
      entityReadable = !(
        readsAsVisitor &&
        typeof tableName === 'string' &&
        GUARDED_SOURCE_TYPES.indexOf(String(sourceType)) !== -1 &&
        TableAccess.pageDataReadsNoRowOf(tableName)
      )
      // A page that writes its row reads it as stored (no locale): its
      // address cannot be judged in the visitor's language.
      localizedRoute =
        isDynamicRoute(uidl) && !useServerSideProps
          ? resolveLocalizedRoute(uidl, options, usedResource.params)
          : null

      dependencies[resourceImportName] = {
        type: 'local',
        path: `${GenericUtils.generatePageDependenciesPrefix({
          toPath: resources.path,
          folderPath: uidl.outputOptions.folderPath,
          pagesPath: options.pagesPath,
        })}${StringUtils.camelCaseToDashCase(usedResource.name)}`,
      }
    }

    if (isExternalResource) {
      dependencies[resource.name] = resource.dependency
      resourceImportName = resource.name
    }

    const getStaticPropsAST = generateInitialPropsAST(
      uidl.outputOptions.initialPropsData,
      resourceImportName,
      resources.cache,
      options.skipI18n,
      useServerSideProps,
      // A resource the project generated forwards it to the data-source module;
      // another package's function takes its own arguments.
      () => (isLocalResource ? pageDataReadArguments(uidl, options.auth) : []),
      entityReadable,
      entityReadable ? localizedRoute : null
    )

    // NOTE: the chunk is always registered under the 'getStaticProps' name
    // (regardless of useServerSideProps) — several other page plugins that
    // run LATER in the pipeline (data-source, inline-fetch, pagination) look
    // up / merge additional fetches into this chunk by that literal name.
    // Only the emitted FUNCTION IDENTIFIER inside `getStaticPropsAST` differs
    // (getServerSideProps vs getStaticProps, see generateInitialPropsAST) —
    // renaming the chunk itself would make every later plugin's lookup miss
    // and spawn a second, conflicting getStaticProps function on the same
    // page. `entity-mutation-ssr-finalize-plugin.ts` (registered last in the
    // page pipeline) renames this chunk's name/identifier to
    // getServerSideProps and strips any revalidate the later plugins added,
    // once no further plugin needs to find it by its original name.
    chunks.push({
      name: 'getStaticProps',
      type: ChunkType.AST,
      fileType: FileType.JS,
      content: getStaticPropsAST,
      linkAfter: [componentChunkName],
      meta: useServerSideProps ? { useServerSideProps: true } : undefined,
    })

    if (localizedRoute && entityReadable) {
      chunks.push({
        name: 'localized-route',
        type: ChunkType.STRING,
        fileType: FileType.JS,
        content: LOCALIZED_ROUTE_CODE,
        linkAfter: [componentChunkName],
      })
    }

    return structure
  }

  return staticPropsPlugin
}

export default createStaticPropsPlugin()
