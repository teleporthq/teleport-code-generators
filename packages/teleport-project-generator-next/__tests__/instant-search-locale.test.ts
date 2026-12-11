/* tslint:disable:function-constructor */
import { buildSearchRouteSource, SearchRouteSection } from '../src/instant-search/search-route'
import { buildInstantSearchComponentSource } from '../src/instant-search/component-source'
import { resolveInstantSearchConfig } from '../src/instant-search/settings'

/**
 * A translated post has one address per language (`/blog/hello-world`,
 * `/es/blog/hola-mundo`). A search started on a Spanish page asks for the
 * rows in Spanish and links to the Spanish pages; a search in the main
 * language, or one naming a language the site does not have, links exactly as
 * before. Verdicts come from the executed route.
 */

const POSTS: SearchRouteSection = {
  key: 'posts',
  label: 'Posts',
  tableName: 'teleport_blog_posts',
  dataSourceId: 'ds-1',
  dataSourceType: 'teleport',
  route: { staticBase: '/blog', column: 'slug' },
  searchColumns: ['title'],
  titleColumns: ['title'],
  descriptionColumns: [],
  imageColumns: [],
  activeColumn: null,
  fetcherImport: '../../../utils/data-sources/posts',
}

const config = () => {
  const resolved = resolveInstantSearchConfig({
    plugins: { instantSearch: { settings: {} } },
  } as never)
  return { ...resolved, pages: [{ title: 'About us', route: '/about', text: '' }] }
}

type Row = Record<string, unknown>

const bootRoute = (i18n: { locales: string[]; defaultLocale: string } | null, rows: Row[]) => {
  const asked: Array<Record<string, unknown>> = []
  const fetcher = {
    handler: async (req: { query: Record<string, unknown> }, res: any) => {
      asked.push(req.query)
      res.status(200).json({ success: true, data: rows })
    },
  }
  const code = buildSearchRouteSource(config() as never, [POSTS], 'pages-index.json', i18n)
    .replace(/^import fetcher0 from .*$/m, "const fetcher0 = require('fetcher0')")
    .replace(/^import PAGES_INDEX from .*$/m, "const PAGES_INDEX = require('pages-index')")
    .replace(/^export default async function handler/m, 'async function handler')
    .concat('\nmodule.exports = handler')
  const moduleObj: { exports: any } = { exports: {} }
  new Function('require', 'module', 'console', code)(
    (name: string) => {
      if (name === 'fetcher0') {
        return fetcher
      }
      if (name === 'pages-index') {
        return { pages: [{ title: 'About us', route: '/about', text: '' }] }
      }
      throw new Error('unexpected require: ' + name)
    },
    moduleObj,
    { warn: (): undefined => undefined }
  )
  const handler = moduleObj.exports
  const search = async (query: Record<string, unknown>) => {
    asked.length = 0
    let body: any = null
    const res: Record<string, (...args: unknown[]) => unknown> = {
      status: (): unknown => res,
      setHeader: (): unknown => res,
      json: (data: unknown): unknown => {
        body = data
        return res
      },
    }
    await handler({ method: 'GET', query }, res)
    return {
      urls: (body.items as Array<{ url: string }>).map((item) => item.url),
      asked: asked.map((params) => params.locale),
    }
  }
  return search
}

const I18N = { locales: ['en', 'es', 'ja'], defaultLocale: 'en' }

describe('instant search in a language', () => {
  it('reads the rows in the language asked and links to its pages', async () => {
    const search = bootRoute(I18N, [{ title: 'Hola mundo', slug: 'hola-mundo' }])
    const answer = await search({ q: 'hola', locale: 'es' })
    expect(answer.asked).toEqual(['es'])
    expect(answer.urls).toEqual(['/es/blog/hola-mundo'])
    const pages = await search({ q: 'about', locale: 'es', section: 'pages' })
    expect(pages.urls).toEqual(['/es/about'])
  })

  it('takes the row’s own copy of the address column when the rows come untranslated', async () => {
    const search = bootRoute(I18N, [
      { title: 'Hello', slug: 'hello-world', ja_slug: 'konnichiwa sekai' },
    ])
    expect((await search({ q: 'hello', locale: 'ja' })).urls).toEqual([
      '/ja/blog/konnichiwa%20sekai',
    ])
    expect((await search({ q: 'hello', locale: 'es' })).urls).toEqual(['/es/blog/hello-world'])
  })

  it('links the main language without a prefix', async () => {
    const search = bootRoute(I18N, [{ title: 'Hello', slug: 'hello-world', es_slug: 'hola' }])
    const answer = await search({ q: 'hello', locale: 'en' })
    expect(answer.asked).toEqual(['en'])
    expect(answer.urls).toEqual(['/blog/hello-world'])
    expect((await search({ q: 'about', locale: 'en', section: 'pages' })).urls).toEqual(['/about'])
  })

  it('ignores a language the site does not have, and a search naming none', async () => {
    const search = bootRoute(I18N, [{ title: 'Hello', slug: 'hello-world', de_slug: 'hallo' }])
    for (const query of [{ q: 'hello', locale: 'de' }, { q: 'hello' }]) {
      const answer = await search(query)
      expect(answer.asked).toEqual([undefined])
      expect(answer.urls).toEqual(['/blog/hello-world'])
    }
  })

  it('leaves a site without internationalization as it was', async () => {
    const search = bootRoute(null, [{ title: 'Hello', slug: 'hello-world', es_slug: 'hola' }])
    const answer = await search({ q: 'hello', locale: 'es' })
    expect(answer.asked).toEqual([undefined])
    expect(answer.urls).toEqual(['/blog/hello-world'])
  })
})

describe('the search runtime', () => {
  it('asks in the language of the page the visitor is on', () => {
    const source = buildInstantSearchComponentSource(config() as never, ['posts'])
    expect(source).toContain('locale.current = (router && router.locale) || null')
    expect(source).toContain(
      "(locale.current ? '&locale=' + encodeURIComponent(locale.current) : '')"
    )
  })
})
