/* tslint:disable:function-constructor no-any */
import * as types from '@babel/types'
import generator from '@babel/generator'
import {
  ChunkDefinition,
  ChunkType,
  ComponentStructure,
  FileType,
} from '@teleporthq/teleport-types'
import { createNextPagesDataSourcePlugin } from '../src/index'
import { generateDataSourceFetcherWithCore } from '../src/data-source-fetchers'
import { DATA_SOURCE_ISR_REVALIDATE_SECONDS } from '../src/isr'

/*
  What a page's getStaticProps returns on a live rebuild (ISR) is cached in place
  of the page. Each list read keeps its own catch (one failing list renders empty
  and the page, rebuilt every second, heals on the next visit). Anything else that
  fails reached a catch answering `{ props: {} }` with NO revalidate: an empty page
  cached until the next deploy. It now throws on a live rebuild, so the last good
  page stays; while the site builds it answers the empty page, with the window.

  A details page tells a failed read from a row the source says is gone by the
  status on the reader's error, so the reader keeps the route's status there.
*/

const DS_ID = 'ds1'
const TABLE = 'teleport_products'

describe('the reader a page calls on the server (fetchData)', () => {
  const runFetchData = (answer: { status: number; body: unknown }) => {
    const code = generateDataSourceFetcherWithCore(
      { id: DS_ID, name: 'TeleportHQ database', type: 'teleport', config: {} } as never,
      TABLE
    )
    const start = code.indexOf('async function fetchData(')
    const end = code.indexOf('\n}\n', start) + 2
    const fetchData = code.slice(start, end)
    const handlerName = fetchData.match(/await (\w+)\(req, res\)/)?.[1] as string
    const handler = async (_req: unknown, res: any) => res.status(answer.status).json(answer.body)
    return new Function(handlerName, '__tqServerRequest', `${fetchData}\nreturn fetchData`)(
      handler,
      (params: unknown) => ({ query: params })
    )({})
  }

  it.each([404, 403, 429, 500])(
    'throws an error that carries the route status %s',
    async (status) => {
      await expect(
        runFetchData({ status, body: { success: false, error: 'no' } })
      ).rejects.toMatchObject({ message: 'no', status })
    }
  )

  it('returns the rows when the route answers them', async () => {
    await expect(
      runFetchData({ status: 200, body: { success: true, data: [{ id: 1 }] } })
    ).resolves.toEqual([{ id: 1 }])
  })
})

const jsx = (name: string, attrs: types.JSXAttribute[], children: types.JSXElement[] = []) =>
  types.jsxElement(
    types.jsxOpeningElement(types.jsxIdentifier(name), attrs, children.length === 0),
    children.length === 0 ? null : types.jsxClosingElement(types.jsxIdentifier(name)),
    children,
    children.length === 0
  )

const attr = (name: string, value: types.Expression) =>
  types.jsxAttribute(types.jsxIdentifier(name), types.jsxExpressionContainer(value))

const provider = () =>
  jsx('DataProvider', [
    attr('name', types.stringLiteral('items')),
    attr(
      'resourceDefinition',
      types.objectExpression([
        types.objectProperty(types.stringLiteral('dataSourceId'), types.stringLiteral(DS_ID)),
        types.objectProperty(types.stringLiteral('tableName'), types.stringLiteral(TABLE)),
        types.objectProperty(
          types.stringLiteral('dataSourceType'),
          types.stringLiteral('teleport')
        ),
      ])
    ),
    attr(
      'params',
      types.objectExpression([
        types.objectProperty(types.stringLiteral('limit'), types.numericLiteral(6)),
      ])
    ),
    attr(
      'renderSuccess',
      types.arrowFunctionExpression(
        [types.identifier('items')],
        jsx('Repeater', [
          attr('items', types.identifier('items')),
          attr(
            'renderItem',
            types.arrowFunctionExpression([types.identifier('product')], jsx('div', []))
          ),
        ])
      )
    ),
  ])

const listNode = {
  type: 'data-source-list',
  content: {
    renderPropIdentifier: 'items',
    resourceDefinition: { dataSourceId: DS_ID, tableName: TABLE, dataSourceType: 'teleport' },
    resource: { id: 'TQ_products', params: { limit: { type: 'static', content: 6 } } },
    nodes: {
      success: {
        type: 'cms-list-repeater',
        content: {
          renderPropIdentifier: 'product',
          paginated: false,
          searchEnabled: false,
          nodes: { list: { type: 'element', content: { elementType: 'div' } } },
        },
      },
    },
  },
}

/** The products list page's getStaticProps, run with `fetchData` standing in for its reader. */
const listPage = async () => {
  const listProvider = provider()
  const chunk: ChunkDefinition = {
    name: 'jsx-component',
    type: ChunkType.AST,
    fileType: FileType.JS,
    linkAfter: [],
    content: types.variableDeclaration('const', [
      types.variableDeclarator(
        types.identifier('ProductsList'),
        types.arrowFunctionExpression(
          [types.identifier('props')],
          types.blockStatement([types.returnStatement(jsx('div', [], [listProvider]))])
        )
      ),
    ]),
    meta: { nodesLookup: { provider0: listProvider } },
  }
  const structure = {
    uidl: {
      name: 'ProductsList',
      node: { type: 'element', content: { elementType: 'container', children: [listNode] } },
      outputOptions: { folderPath: [], fileName: 'products' },
    },
    chunks: [chunk],
    dependencies: {},
    options: {
      dataSources: {
        [DS_ID]: {
          id: DS_ID,
          name: 'TeleportHQ database',
          type: 'teleport',
          config: { selectedTables: { [TABLE]: { columns: [{ name: 'id' }, { name: 'name' }] } } },
        },
      },
      extractedResources: {},
    },
  } as unknown as ComponentStructure
  await createNextPagesDataSourcePlugin()(structure)
  const staticProps = structure.chunks.find((c) => c.name === 'getStaticProps')
  const code = generator(
    (staticProps?.content as types.ExportNamedDeclaration).declaration as types.Node
  ).code
  const readerName = code.match(/(\w+)\.fetchData\(/)?.[1] as string
  return (fetchData: () => Promise<unknown>) =>
    new Function(readerName, `${code}\nreturn getStaticProps`)({ fetchData })
}

describe('a list page whose getStaticProps fails', () => {
  const phase = process.env.NEXT_PHASE
  let errorLog: jest.SpyInstance

  beforeEach(() => {
    errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    errorLog.mockRestore()
    if (phase === undefined) {
      delete process.env.NEXT_PHASE
    } else {
      process.env.NEXT_PHASE = phase
    }
  })

  // Thrown before a promise exists, so it passes the list's own catch.
  const broken = () => {
    throw new Error('page failed')
  }

  it('throws on a live rebuild, so the last good page stays', async () => {
    delete process.env.NEXT_PHASE
    const getStaticProps = (await listPage())(broken as never)

    await expect(getStaticProps({})).rejects.toThrow('page failed')
  })

  it('answers an empty page while the site builds, with the window so it does not stay empty', async () => {
    process.env.NEXT_PHASE = 'phase-production-build'
    const getStaticProps = (await listPage())(broken as never)

    await expect(getStaticProps({})).resolves.toEqual({
      props: {},
      revalidate: DATA_SOURCE_ISR_REVALIDATE_SECONDS,
    })
  })

  it('renders an empty list when that list alone cannot be read, as before', async () => {
    delete process.env.NEXT_PHASE
    const getStaticProps = (await listPage())(async () => {
      throw new Error('read failed')
    })

    await expect(getStaticProps({})).resolves.toEqual({
      props: { items_products: [] },
      revalidate: DATA_SOURCE_ISR_REVALIDATE_SECONDS,
    })
  })
})
