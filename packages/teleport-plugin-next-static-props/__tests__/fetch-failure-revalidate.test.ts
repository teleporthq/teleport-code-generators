import generator from '@babel/generator'
import * as types from '@babel/types'
import { ComponentStructure } from '@teleporthq/teleport-types'
import { createStaticPropsPlugin } from '../src/index'
import { generateInitialPropsAST } from '../src/utils'

/*
  A details page whose read FAILED must not answer as if its row were gone.

  On a live rebuild (ISR) whatever getStaticProps returns is cached in place of
  the page, so a failed read throws: Next.js keeps serving the last good
  version and retries on a later visit. Answering 404 there let a burst of
  rebuilds that ran out of database connections cache a 404 over hundreds of
  good help-center articles.

  During `next build` a throw fails the whole build, so the page answers 404
  with its revalidate window (without one Next.js caches the 404 for good),
  and the next visit retries. A 4xx the source gave (other than 408 and 429)
  is an answer about the row itself, and stays a 404 everywhere.
*/

const RESOURCE_ID = 'fetch-template-detail'

const makeStructure = (revalidate?: number): ComponentStructure =>
  ({
    uidl: {
      name: 'TemplateDetails',
      node: { type: 'element', content: { elementType: 'container' } },
      outputOptions: {
        pageId: 'page-template-details',
        folderPath: ['templates'],
        fileName: '[slug]',
        initialPropsData: {
          exposeAs: { name: 'template', valuePath: ['data', '0'] },
          resource: { id: RESOURCE_ID, params: {} },
          ...(revalidate ? { cache: { revalidate } } : {}),
        },
      },
    },
    chunks: [],
    dependencies: {},
    options: {
      skipI18n: true,
      resources: {
        items: { [RESOURCE_ID]: { id: RESOURCE_ID, name: 'template-detail' } },
        path: ['utils', 'data-sources'],
      },
    },
  } as unknown as ComponentStructure)

type PageData = (context: unknown) => Promise<Record<string, unknown>>
type Read = () => Promise<unknown>

/** The emitted function, run with `read` standing in for the page's resource. */
const runnable =
  (declaration: types.FunctionDeclaration) =>
  (read: Read): PageData => {
    const code = generator(declaration).code
    const resourceName = code.match(/await (\w+)\(/)?.[1] as string
    const name = declaration.id?.name as string
    // tslint:disable-next-line function-constructor
    return new Function(resourceName, `${code}\nreturn ${name}`)(read)
  }

const staticPage = async (revalidate?: number) => {
  const result = await createStaticPropsPlugin()(makeStructure(revalidate))
  const chunk = result.chunks.find((c) => c.name === 'getStaticProps')
  return runnable(
    (chunk?.content as types.ExportNamedDeclaration).declaration as types.FunctionDeclaration
  )
}

const failingWith =
  (status?: number): Read =>
  async () => {
    const error = new Error('read failed') as Error & { status?: number }
    if (status !== undefined) {
      error.status = status
    }
    throw error
  }

const context = { params: { slug: 'a-template' } }
const notFound = { notFound: true, revalidate: 60 }

describe('teleport-plugin-next-static-props: a details page whose read fails', () => {
  const phase = process.env.NEXT_PHASE
  let log: jest.SpyInstance

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    log.mockRestore()
    if (phase === undefined) {
      delete process.env.NEXT_PHASE
    } else {
      process.env.NEXT_PHASE = phase
    }
  })

  describe('on a live rebuild', () => {
    beforeEach(() => {
      delete process.env.NEXT_PHASE
    })

    it.each([
      ['no status (connection refused)', undefined],
      ['a 500', 500],
      ['a rate limit', 429],
      ['a timeout', 408],
    ])('throws on %s, so the last good page stays', async (_label, status) => {
      const getStaticProps = (await staticPage(60))(failingWith(status))

      await expect(getStaticProps(context)).rejects.toThrow('read failed')
    })

    it.each([
      ['gone', 404],
      ['refused', 403],
    ])('answers 404 when the source says the row is %s', async (_label, status) => {
      const getStaticProps = (await staticPage(60))(failingWith(status))

      await expect(getStaticProps(context)).resolves.toEqual(notFound)
    })

    it('answers 404 for a row that does not exist, and renders one that does', async () => {
      const page = await staticPage(60)

      await expect(page(async () => ({ data: [] }))(context)).resolves.toEqual(notFound)
      await expect(
        page(async () => ({ data: [{ title: 'Kept' }] }))(context)
      ).resolves.toMatchObject({ props: { template: { title: 'Kept' } }, revalidate: 60 })
    })
  })

  describe('while the site builds', () => {
    beforeEach(() => {
      process.env.NEXT_PHASE = 'phase-production-build'
    })

    it.each([
      ['no status', undefined],
      ['a 500', 500],
    ])('answers 404 on %s, with the window so the next visit retries', async (_label, status) => {
      const getStaticProps = (await staticPage(60))(failingWith(status))

      await expect(getStaticProps(context)).resolves.toEqual(notFound)
    })

    it('carries no revalidate when the page has no window', async () => {
      const getStaticProps = (await staticPage())(failingWith(500))

      await expect(getStaticProps(context)).resolves.toEqual({ notFound: true })
    })
  })

  it('a per-request page (getServerSideProps) caches nothing and still answers 404', async () => {
    delete process.env.NEXT_PHASE
    const declaration = (
      generateInitialPropsAST(
        makeStructure().uidl.outputOptions?.initialPropsData as never,
        'fetchTemplateDetail',
        undefined,
        true,
        true
      ) as types.ExportNamedDeclaration
    ).declaration as types.FunctionDeclaration

    await expect(runnable(declaration)(failingWith(500))(context)).resolves.toMatchObject({
      notFound: true,
    })
  })
})
