/* tslint:disable:function-constructor */
import generator from '@babel/generator'
import * as types from '@babel/types'
import { ComponentStructure } from '@teleporthq/teleport-types'
import { createStaticPropsPlugin } from '../src/index'
import { LOCALIZED_ROUTE_CODE } from '../src/utils'

/**
 * A details page whose address is a translatable column (`slug`, `es_slug`,
 * `ja_slug`) is read by the address in EVERY language, so before this
 * `/es/blog/<the Japanese slug>` rendered the Spanish post: a second Spanish
 * page of the post at a Japanese address. Each language of the site owns one
 * address per row — its own slug, or the main slug while the row has none in
 * that language — and any other address the row is found by answers with a
 * 301 to it. The page also hands every language's address to the language
 * switcher and the hreflang links (`tqLocaleParams`).
 *
 * The verdicts run the emitted getStaticProps.
 */

const RESOURCE_ID = 'fetch-blog-post'
const LANGUAGES = { en: 'English', es: 'Spanish', ja: 'Japanese' }
const FILTERS =
  'JSON.stringify([{"type":"condition","source":"slug","destination":params[\'slug\'],"operand":"="},{"type":"condition","source":"status","destination":"published","operand":"="}])'

interface PageOptions {
  columns?: string[]
  sourceType?: string
  filters?: string
  folderPath?: string[]
  fileName?: string
  languages?: Record<string, string> | null
  skipI18n?: boolean
}

const makeStructure = (page: PageOptions = {}): ComponentStructure => {
  const {
    columns = ['id', 'title', 'slug', 'status', 'es_title', 'es_slug', 'ja_title', 'ja_slug'],
    sourceType = 'teleport',
    filters = FILTERS,
    folderPath = ['blog'],
    fileName = '[slug]',
    languages = LANGUAGES,
    skipI18n = false,
  } = page
  return {
    uidl: {
      name: 'BlogPostDetails',
      node: { type: 'element', content: { elementType: 'container' } },
      outputOptions: {
        pageId: 'page-blog-post-details',
        folderPath,
        fileName,
        dynamicRouteAttribute: 'slug',
        initialPropsData: {
          exposeAs: { name: 'blogPost', valuePath: ['data', '0'] },
          resource: {
            id: RESOURCE_ID,
            params: {
              filters: { type: 'expr', content: filters },
              limit: { type: 'static', content: 1 },
            },
          },
          cache: { revalidate: 60 },
        },
      },
    },
    chunks: [],
    dependencies: {},
    options: {
      skipI18n,
      ...(languages
        ? { internationalization: { main: { name: 'English', locale: 'en' }, languages } }
        : {}),
      dataSources: {
        'ds-1': {
          id: 'ds-1',
          type: sourceType,
          config: {
            selectedTables: {
              teleport_blog_posts: { columns: columns.map((name) => ({ name })) },
            },
          },
        },
      },
      resources: {
        items: {
          [RESOURCE_ID]: {
            id: RESOURCE_ID,
            name: 'blog-post',
            params: {
              dataSourceId: { type: 'static', content: 'ds-1' },
              dataSourceType: { type: 'static', content: sourceType },
              tableName: { type: 'static', content: 'teleport_blog_posts' },
            },
          },
        },
        path: ['resources'],
      },
    },
  } as unknown as ComponentStructure
}

const run = async (structure: ComponentStructure) => {
  const result = await createStaticPropsPlugin()(structure)
  const props = result.chunks.find((chunk) => chunk.name === 'getStaticProps')
  const helper = result.chunks.find((chunk) => chunk.name === 'localized-route')
  return {
    code: generator(props?.content as types.Node).code,
    helper: helper?.content as string | undefined,
    resourceImportName: Object.keys(result.dependencies)[0],
  }
}

/** The emitted getStaticProps, run against one fetched row. */
const bootPage = async (structure: ComponentStructure, row: Record<string, unknown> | null) => {
  const { code, helper, resourceImportName } = await run(structure)
  const source = `${helper || ''}\n${code.replace(/^export /, '')}\nreturn getStaticProps`
  const getStaticProps = new Function(resourceImportName, 'process', 'console', source)(
    async () => ({ success: true, data: row ? [row] : [] }),
    { env: {} },
    { log: (): undefined => undefined }
  )
  return (locale: string, slug: string) =>
    getStaticProps({
      params: { slug },
      locale,
      locales: ['en', 'es', 'ja'],
      defaultLocale: 'en',
    })
}

// A post as the blog transform hands it over, read under `es`.
const SPANISH_POST = {
  title: 'Hola Mundo',
  slug: 'hola-mundo',
  slugByLocale: { en: 'hello-world', es: 'hola-mundo', ja: 'konnichiwa-sekai' },
}

describe('a details page addressed by a translatable column', () => {
  it('renders the row at its own address in the page language', async () => {
    const page = await bootPage(makeStructure(), SPANISH_POST)
    const result = await page('es', 'hola-mundo')
    expect(result.redirect).toBeUndefined()
    expect(result.props.blogPost).toEqual(SPANISH_POST)
  })

  it("sends another language's address to the page language's own, with a 301", async () => {
    const page = await bootPage(makeStructure(), SPANISH_POST)
    expect(await page('es', 'konnichiwa-sekai')).toEqual({
      redirect: { destination: '/es/blog/hola-mundo', statusCode: 301 },
      revalidate: 60,
    })
    expect((await page('es', 'hello-world')).redirect.destination).toBe('/es/blog/hola-mundo')
  })

  it('prefixes nothing under the main language', async () => {
    const english = { ...SPANISH_POST, title: 'Hello World', slug: 'hello-world' }
    const page = await bootPage(makeStructure(), english)
    expect((await page('en', 'hola-mundo')).redirect).toEqual({
      destination: '/blog/hello-world',
      statusCode: 301,
    })
    expect((await page('en', 'hello-world')).redirect).toBeUndefined()
  })

  it("hands every language's address to the page", async () => {
    const page = await bootPage(makeStructure(), SPANISH_POST)
    expect((await page('es', 'hola-mundo')).props.tqLocaleParams).toEqual({
      en: { slug: 'hello-world' },
      es: { slug: 'hola-mundo' },
      ja: { slug: 'konnichiwa-sekai' },
    })
  })

  it('reads an untranslated language at the main address', async () => {
    // No Japanese slug: the blog transform's map falls back to the main one,
    // and so does a map that lacks the language altogether.
    const post = {
      slug: 'segunda-entrada',
      slugByLocale: { en: 'second-post', es: 'segunda-entrada' },
    }
    const page = await bootPage(makeStructure(), post)
    expect((await page('es', 'segunda-entrada')).props.tqLocaleParams.ja).toEqual({
      slug: 'second-post',
    })
    const japanese = await bootPage(makeStructure(), { ...post, slug: 'second-post' })
    expect((await japanese('ja', 'second-post')).redirect).toBeUndefined()
    expect((await japanese('ja', 'segunda-entrada')).redirect.destination).toBe(
      '/ja/blog/second-post'
    )
  })

  it("reads a row served as stored by its copies, the request language's first", async () => {
    // A table without a view model: the row keeps its columns.
    const stored = { slug: 'hello-world', es_slug: 'hola-mundo', ja_slug: '' }
    const page = await bootPage(makeStructure(), stored)
    const spanish = await page('es', 'hola-mundo')
    expect(spanish.redirect).toBeUndefined()
    expect(spanish.props.tqLocaleParams).toEqual({
      en: { slug: 'hello-world' },
      es: { slug: 'hola-mundo' },
      ja: { slug: 'hello-world' },
    })
    expect((await page('es', 'hello-world')).redirect.destination).toBe('/es/blog/hola-mundo')
  })

  it('leaves out a language it cannot work out rather than guess it', async () => {
    // A view model with no per-language map: only the request language is known.
    const page = await bootPage(makeStructure(), { slug: 'hola-mundo' })
    const result = await page('es', 'hola-mundo')
    expect(result.redirect).toBeUndefined()
    expect(result.props.tqLocaleParams).toEqual({ es: { slug: 'hola-mundo' } })
  })

  it('encodes the address and keeps the other route parameters', async () => {
    const structure = makeStructure({ folderPath: ['blog', '[category]'] })
    const { code, helper, resourceImportName } = await run(structure)
    const getStaticProps = new Function(
      resourceImportName,
      'process',
      'console',
      `${helper}\n${code.replace(/^export /, '')}\nreturn getStaticProps`
    )(
      async () => ({
        success: true,
        data: [{ slug: 'año nuevo', slugByLocale: { es: 'año nuevo' } }],
      }),
      { env: {} },
      { log: (): undefined => undefined }
    )
    const result = await getStaticProps({
      params: { slug: 'new-year', category: 'news & events' },
      locale: 'es',
      locales: ['en', 'es'],
      defaultLocale: 'en',
    })
    expect(result.redirect.destination).toBe('/es/blog/news%20%26%20events/a%C3%B1o%20nuevo')
  })

  it('never redirects while the site builds', async () => {
    const { code, helper, resourceImportName } = await run(makeStructure())
    const getStaticProps = new Function(
      resourceImportName,
      'process',
      'console',
      `${helper}\n${code.replace(/^export /, '')}\nreturn getStaticProps`
    )(
      async () => ({ success: true, data: [SPANISH_POST] }),
      { env: { NEXT_PHASE: 'phase-production-build' } },
      { log: (): undefined => undefined }
    )
    const result = await getStaticProps({
      params: { slug: 'konnichiwa-sekai' },
      locale: 'es',
      locales: ['en', 'es', 'ja'],
      defaultLocale: 'en',
    })
    expect(result.redirect).toBeUndefined()
    expect(result.props.blogPost).toEqual(SPANISH_POST)
  })

  it('still answers 404 for an address no row has', async () => {
    const page = await bootPage(makeStructure(), null)
    expect(await page('es', 'nothing-here')).toEqual({ notFound: true, revalidate: 60 })
  })

  it('emits the check as an if, keeping the props return the only top-level return', async () => {
    const { code } = await run(makeStructure())
    const tryBlock = code.slice(code.indexOf('try {'), code.indexOf('} catch'))
    expect(tryBlock.match(/^ {4}return /gm)).toHaveLength(1)
  })
})

describe('pages left as they were', () => {
  const emitsCheck = async (page: PageOptions) => {
    const { code, helper } = await run(makeStructure(page))
    return code.includes('tqLocalizedRouteValues') || helper !== undefined
  }

  it('a single-language site', async () => {
    expect(await emitsCheck({ languages: null })).toBe(false)
    expect(await emitsCheck({ skipI18n: true })).toBe(false)
  })

  it('a table without a copy of the address column', async () => {
    expect(await emitsCheck({ columns: ['id', 'slug', 'es_title', 'ja_title'] })).toBe(false)
  })

  it('a source whose read matches only the column itself', async () => {
    expect(await emitsCheck({ sourceType: 'postgresql' })).toBe(false)
  })

  it('a page that does not look its row up by the parameter', async () => {
    expect(
      await emitsCheck({
        filters:
          'JSON.stringify([{"type":"condition","source":"id","destination":params[\'id\'],"operand":"="}])',
      })
    ).toBe(false)
  })

  it('a catch-all route', async () => {
    expect(await emitsCheck({ folderPath: ['docs', '[...path]'] })).toBe(false)
  })
})

describe('LOCALIZED_ROUTE_CODE', () => {
  const load = () =>
    new Function(`${LOCALIZED_ROUTE_CODE}\nreturn { tqLocalizedRouteValues, tqLocaleParamsOf }`)()

  it('answers nothing without a row', () => {
    const { tqLocalizedRouteValues } = load()
    expect(tqLocalizedRouteValues(null, 'slug', { locale: 'es', locales: ['en', 'es'] })).toEqual(
      {}
    )
  })

  it('reads the per-language map only for the slug', () => {
    const { tqLocalizedRouteValues } = load()
    const row = { handle: 'h-es', slugByLocale: { en: 'x', es: 'y' } }
    expect(
      tqLocalizedRouteValues(row, 'handle', {
        locale: 'es',
        defaultLocale: 'en',
        locales: ['en', 'es'],
      })
    ).toEqual({ es: 'h-es' })
  })
})
