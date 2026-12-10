/* tslint:disable:function-constructor */
import { generateDataSourceFetcherWithCore } from '../src/data-source-fetchers'
import { publicExposure } from './_helpers/exposure'

/**
 * An address (`slug = $1`) is matched in every language of a translatable
 * column, so a post whose SPANISH slug is "hola-mundo" and a post whose
 * ENGLISH slug is "hola-mundo" both answer `/blog/hola-mundo`. A details page
 * reads ONE row: the read ranks the row whose value in the request's language
 * is the one asked for first, so each language's address names its own post.
 * Verdicts come from the SQL the executed route sends.
 */

interface Captured {
  sql: string
  params: unknown[]
}

const TABLE = 'teleport_blog_posts'
const COLUMNS = ['id', 'title', 'slug', 'status', 'es_title', 'es_slug', 'ja_title', 'ja_slug']
const LOCALIZATION = { mainLocale: 'en', secondaryLocales: ['es', 'ja', 'fr'] }

const bootRoute = (localized = true) => {
  const dataSource = {
    id: 'ds-1',
    name: 'db',
    type: 'teleport',
    config: {
      host: 'teleporthq.secrets.TELEPORT_DB_HOST',
      port: 5432,
      user: 'teleporthq.secrets.TELEPORT_DB_USER',
      password: 'teleporthq.secrets.TELEPORT_DB_PASSWORD',
      database: 'teleporthq.secrets.TELEPORT_DB_NAME',
      selectedTables: { [TABLE]: { columns: COLUMNS.map((name) => ({ name })) } },
    },
  }
  const code = generateDataSourceFetcherWithCore(dataSource as never, TABLE, false, {
    ...publicExposure([TABLE]),
    ...(localized ? { localization: LOCALIZATION } : {}),
  })
    .replace(
      "import { Client, types as pgTypes } from 'pg'",
      "const { Client, types: pgTypes } = require('pg')"
    )
    .replace(/^export default async function handler/m, 'async function handler')
    .replace(/^export \{[^}]*\}\s*$/m, '')
    .replace(/^export default \{[^}]*\}\s*$/m, '')
    .concat('\nmodule.exports = { handler: handler }')

  const captured: Captured[] = []
  class FakeClient {
    public async connect(): Promise<void> {
      return
    }
    public async end(): Promise<void> {
      return
    }
    public async query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> {
      captured.push({ sql, params })
      return { rows: [] }
    }
  }
  const moduleObj: { exports: any } = { exports: {} }
  new Function('require', 'module', 'exports', 'process', 'console', code)(
    (name: string) => {
      if (name === 'pg') {
        return { Client: FakeClient }
      }
      throw new Error('unexpected require: ' + name)
    },
    moduleObj,
    moduleObj.exports,
    { env: {} },
    { error: () => undefined, warn: () => undefined, log: () => undefined }
  )

  return async (query: Record<string, unknown>): Promise<Captured> => {
    captured.length = 0
    let status = 0
    const res = {
      status(statusCode: number) {
        status = statusCode
        return this
      },
      json() {
        return this
      },
      setHeader() {
        return this
      },
    }
    await moduleObj.exports.handler({ method: 'GET', query, headers: {} }, res)
    expect(status).toBe(200)
    const select = captured.find((entry) =>
      new RegExp(`^SELECT \\* FROM ${TABLE}\\b`).test(entry.sql)
    )
    if (!select) {
      throw new Error('the route never read ' + TABLE)
    }
    return select
  }
}

const bySlug = (slug: string) =>
  JSON.stringify([
    { type: 'condition', source: 'slug', destination: slug, operand: '=' },
    { type: 'condition', source: 'status', destination: 'published', operand: '=' },
  ])

const SPANISH_RANK = `(CASE WHEN "es_slug" = $1 THEN 0 WHEN COALESCE("es_slug", '') = '' AND "slug" = $1 THEN 1 ELSE 2 END)`

describe('the teleport read route — an address in the request language', () => {
  const read = bootRoute()

  it('still finds the address in every language', async () => {
    const select = await read({ filters: bySlug('hola-mundo'), limit: '1', locale: 'es' })
    expect(select.sql).toContain('("slug" = $1 OR "es_slug" = $1 OR "ja_slug" = $1)')
    expect(select.params[0]).toBe('hola-mundo')
  })

  it("reads first the row the address names in a secondary language, then an untranslated row's own", async () => {
    const select = await read({ filters: bySlug('hola-mundo'), limit: '1', locale: 'es' })
    expect(select.sql).toContain(` ORDER BY ${SPANISH_RANK}`)
    expect(select.sql).toMatch(/ LIMIT 1$/)
  })

  it('reads first the row whose main-language value it is, under the main language', async () => {
    const select = await read({ filters: bySlug('hola-mundo'), limit: '1', locale: 'en' })
    expect(select.sql).toContain(' ORDER BY (CASE WHEN "slug" = $1 THEN 0 ELSE 2 END)')
  })

  it('reads a language with no copy of the column by the base column', async () => {
    // `fr` is a project language, but the table has no `fr_slug`: the row
    // transform shows the main slug under /fr, so that is the address there.
    const select = await read({ filters: bySlug('hello'), limit: '1', locale: 'fr' })
    expect(select.sql).toContain(' ORDER BY (CASE WHEN "slug" = $1 THEN 0 ELSE 2 END)')
  })

  it('leaves a read without a language exactly as it was', async () => {
    const select = await read({ filters: bySlug('hola-mundo'), limit: '1' })
    expect(select.sql).not.toContain('CASE WHEN')
    expect(select.sql).not.toContain('ORDER BY')
  })

  it('leaves a set of values (`in`) unranked', async () => {
    const filters = JSON.stringify([
      { type: 'condition', source: 'slug', destination: ['a', 'b'], operand: 'in' },
    ])
    const select = await read({ filters, locale: 'es' })
    expect(select.sql).not.toContain('CASE WHEN')
  })

  it('keeps a requested order first and only settles its ties by the match', async () => {
    const sorts = JSON.stringify([{ field: 'title', order: 'desc' }])
    const select = await read({ filters: bySlug('hola-mundo'), sorts, locale: 'es' })
    const orderBy = select.sql.slice(select.sql.indexOf(' ORDER BY '))
    expect(orderBy.indexOf('"es_title"')).toBeGreaterThan(-1)
    expect(orderBy.indexOf('"es_title"')).toBeLessThan(orderBy.indexOf(SPANISH_RANK))
  })

  it('ranks the same way with the legacy sortBy', async () => {
    const select = await read({
      filters: bySlug('hola-mundo'),
      sortBy: 'title',
      sortOrder: 'asc',
      locale: 'es',
    })
    const orderBy = select.sql.slice(select.sql.indexOf(' ORDER BY '))
    expect(orderBy.indexOf('"es_title"')).toBeLessThan(orderBy.indexOf(SPANISH_RANK))
  })
})

describe('the teleport read route — a single-language project', () => {
  it('matches the address on its one column and ranks nothing', async () => {
    const read = bootRoute(false)
    const select = await read({ filters: bySlug('hello'), limit: '1', locale: 'en' })
    expect(select.sql).toMatch(/WHERE \(?slug = \$1/)
    expect(select.sql).not.toContain('CASE WHEN')
  })
})
