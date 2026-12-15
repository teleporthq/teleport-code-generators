import * as types from '@babel/types'
import generator from '@babel/generator'
import { parse } from '@babel/parser'
import {
  ChunkType,
  FileType,
  ComponentStructure,
  ChunkDefinition,
} from '@teleporthq/teleport-types'
import { createNextArrayMapperPaginationPlugin } from '../src/pagination-plugin'

/**
 * A paginated list under a tab panel — `{activeTabIndex === 0 && (…)}` — is a
 * DataProvider on the RIGHT of a logical expression. The plugin's JSX walkers
 * visited children, bodies, arguments and ternary branches, never `left` /
 * `right`, so the provider was never wired: no page params, no fetcher, and a
 * shop whose grid sat under its first tab rendered nothing.
 */
const GATED_PROVIDER = `
  <div className="panel">
    <DataProvider name={'items'} renderSuccess={(items) => (
      <Repeater items={items || []} renderItem={(product) => <div>{product.name}</div>} />
    )} />
  </div>`

const makeComponentChunk = (
  jsx = `<div>{activeTabIndex === 0 && (${GATED_PROVIDER})}</div>`
): ChunkDefinition => {
  const program = parse(
    `const TestComponent = (props) => {
      return (${jsx})
    }`,
    { sourceType: 'module', plugins: ['jsx'] }
  )
  return {
    name: 'jsx-component',
    type: ChunkType.AST,
    fileType: FileType.JS,
    linkAfter: [],
    content: program.program.body[0] as types.VariableDeclaration,
    meta: {},
  }
}

// tslint:disable-next-line:no-any
const makeUidlNode = (): any => ({
  type: 'data-source-list',
  content: {
    renderPropIdentifier: 'items',
    resourceDefinition: {
      dataSourceId: 'ds1',
      tableName: 'products',
      dataSourceType: 'postgresql',
    },
    resource: { params: { queryColumns: { content: ['name'] } } },
    nodes: {
      success: {
        type: 'cms-list-repeater',
        content: {
          renderPropIdentifier: 'product',
          paginated: true,
          perPage: 20,
          searchEnabled: false,
          nodes: { list: { type: 'element', content: { elementType: 'div' } } },
        },
      },
    },
  },
})

describe('pagination plugin — a provider gated by a logical expression', () => {
  it('wires the page params and the fetcher onto a DataProvider under `cond && (…)`', async () => {
    const chunk = makeComponentChunk()
    const structure: ComponentStructure = {
      uidl: { name: 'TestComponent', node: makeUidlNode() },
      chunks: [chunk],
      dependencies: {},
      options: { dataSources: {}, extractedResources: {} },
    } as never
    await createNextArrayMapperPaginationPlugin()(structure)
    const code = generator(chunk.content as types.Node).code.replace(/\s+/g, ' ')

    expect(code).toContain('page: ds_0_page')
    expect(code).toContain('perPage: 20')
    expect(code).toContain('fetchData={')
  })

  /**
   * React tells hooks apart by call order. The provider's `params={useMemo(…)}`
   * and `fetchData={useCallback(…)}` sat inside the panel, so they ran only
   * while it showed: picking a tab whose list had a different number of hooks
   * threw "Rendered fewer hooks than expected" (React #300) and blanked the page.
   */
  const run = async (jsx: string) => {
    const chunk = makeComponentChunk(jsx)
    const structure: ComponentStructure = {
      uidl: { name: 'TestComponent', node: makeUidlNode() },
      chunks: [chunk],
      dependencies: {},
      options: { dataSources: {}, extractedResources: {} },
    } as never
    await createNextArrayMapperPaginationPlugin()(structure)
    const declaration = chunk.content as types.VariableDeclaration
    const body = (declaration.declarations[0].init as types.ArrowFunctionExpression)
      .body as types.BlockStatement
    const returnIndex = body.body.findIndex((statement) => statement.type === 'ReturnStatement')
    const print = (nodes: types.Statement[]) =>
      nodes.map((node) => generator(node).code.replace(/\s+/g, ' ')).join('\n')
    return {
      beforeReturn: print(body.body.slice(0, returnIndex)),
      returned: print([body.body[returnIndex]]),
    }
  }

  it('calls a gated provider’s hooks on every render, before the return', async () => {
    const { beforeReturn, returned } = await run(
      `<div>{activeTabIndex === 0 && (${GATED_PROVIDER})}</div>`
    )

    expect(returned).not.toMatch(/\buse[A-Z]\w*\(/)
    expect(beforeReturn).toMatch(/const hoistedParams\d+ = useMemo\(\(\) => \(\{ page: ds_0_page/)
    expect(beforeReturn).toMatch(/const hoistedFetchData\d+ = useCallback\(/)
    expect(returned).toMatch(/params=\{hoistedParams\d+\}/)
    expect(returned).toMatch(/fetchData=\{hoistedFetchData\d+\}/)
  })

  it('moves the hooks of a provider in a ternary branch too', async () => {
    const { beforeReturn, returned } = await run(
      `<div>{activeTabIndex === 1 ? (${GATED_PROVIDER}) : null}</div>`
    )

    expect(returned).not.toMatch(/\buse[A-Z]\w*\(/)
    expect(beforeReturn).toMatch(/const hoistedParams\d+ = useMemo\(/)
    expect(beforeReturn).toMatch(/const hoistedFetchData\d+ = useCallback\(/)
  })

  it('leaves a provider rendered on every pass inline, as before', async () => {
    const { beforeReturn, returned } = await run(`<div>${GATED_PROVIDER}</div>`)

    expect(beforeReturn).not.toContain('hoisted')
    expect(returned).toContain('params={useMemo(() => ({ page: ds_0_page')
    expect(returned).toContain('fetchData={useCallback(')
  })
})
