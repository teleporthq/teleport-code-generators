import { parse } from '@babel/parser'
import { GeneratedFolder, ProjectUIDL } from '@teleporthq/teleport-types'
import uidlSample from '../../../examples/test-samples/project-sample.json'
import customPagesFixture from './__fixtures__/custom-pages-uidl.json'
import { createNextProjectGenerator } from '../src'
import NextTemplate from '../src/project-template'

// The JSX node handlers as they are in the source, not the last build.
jest.mock('@teleporthq/teleport-plugin-common', () =>
  jest.requireActual('../../teleport-plugin-common/src')
)

/**
 * Bound HTML the site's team wrote renders exactly as it always did; bound HTML
 * a site visitor may have written goes through the sanitizer.
 *
 * The team's: a Custom Page (the `teleport_pages` row of its details page,
 * handed to the block component and its rich text through props — the GUI's
 * own output, `__fixtures__/custom-pages-uidl.json`), and a list of a table
 * only the team writes. A visitor's: a list of the blog's comments, a table
 * visitors write.
 */

const template = JSON.parse(JSON.stringify(NextTemplate)) as GeneratedFolder

const DATA_SOURCE_ID = 'ds-custom-pages'

interface Fixture {
  route: Record<string, unknown>
  pageNode: Record<string, unknown>
  components: Record<string, Record<string, unknown>>
  resources: { items: Record<string, unknown> }
}

const fixture = customPagesFixture as unknown as Fixture

const boundHtml = (name: string, referenceType: string, id: string, refPath: string[]) => ({
  type: 'element',
  content: {
    elementType: 'html-node',
    name,
    children: [] as unknown[],
    attrs: {
      html: {
        type: 'raw',
        content: `<p>${name}</p>`,
        fallback: `<p>${name}</p>`,
        dynamic: { type: 'dynamic', content: { referenceType, id, refPath } },
      },
    },
  },
})

const list = (table: string, identifier: string, children: unknown[]) => ({
  type: 'data-source-list',
  content: {
    elementType: 'DataProvider',
    renderPropIdentifier: identifier,
    resourceDefinition: {
      type: 'external-data-source',
      dataSourceId: DATA_SOURCE_ID,
      tableName: table,
      dataSourceType: 'teleport',
    },
    dependency: {
      type: 'package',
      path: '@teleporthq/react-components',
      version: 'latest',
      meta: { namedImport: true },
    },
    nodes: {
      success: { type: 'element', content: { elementType: 'fragment', children } },
    },
  },
})

const column = (name: string, type = 'text') => ({ name, type })

const buildUidl = (): ProjectUIDL => {
  const uidl = JSON.parse(JSON.stringify(uidlSample)) as ProjectUIDL
  uidl.dataSources = {
    [DATA_SOURCE_ID]: {
      id: DATA_SOURCE_ID,
      name: 'Test DB',
      type: 'teleport',
      config: {
        selectedTables: {
          teleport_pages: {
            name: 'teleport_pages',
            columns: [column('id', 'uuid'), column('title'), column('slug'), column('blocks')],
          },
          teleport_blog_comments: {
            name: 'teleport_blog_comments',
            columns: [column('id', 'uuid'), column('content')],
          },
          team_members: {
            name: 'team_members',
            columns: [column('id', 'uuid'), column('bio')],
          },
        },
      },
    },
  } as never
  uidl.resources = {
    items: JSON.parse(JSON.stringify(fixture.resources.items)),
    resourceMappers: {},
  } as never
  uidl.components = {
    ...(uidl.components || {}),
    ...(JSON.parse(JSON.stringify(fixture.components)) as ProjectUIDL['components']),
  }
  uidl.root.stateDefinitions?.route.values?.push(JSON.parse(JSON.stringify(fixture.route)))

  // The Custom Page also shows its row's title as HTML.
  const pageNode = JSON.parse(JSON.stringify(fixture.pageNode))
  pageNode.content.node.content.children.push(
    boundHtml('PageTitle', 'prop', 'teleportPage', ['title'])
  )
  uidl.root.node.content.children?.push(pageNode)

  const indexPage = (uidl.root.node.content.children || []).find(
    (child) =>
      child.type === 'conditional' && (child.content as { value?: string }).value === 'index'
  ) as { content: { node: { content: { children: unknown[] } } } }
  indexPage.content.node.content.children.push(
    list('teleport_blog_comments', 'comments', [
      boundHtml('CommentBody', 'ctx', 'comments', ['content']),
    ]),
    list('team_members', 'members', [boundHtml('MemberBio', 'ctx', 'members', ['bio'])])
  )
  return uidl
}

const findFile = (folder: GeneratedFolder, path: string[]): string => {
  let current: GeneratedFolder | undefined = folder
  for (const segment of path.slice(0, -1)) {
    current = current?.subFolders.find((sub) => sub.name === segment)
  }
  return String(current?.files.find((entry) => entry.name === path[path.length - 1])?.content)
}

describe('Next generator: whose bound HTML is sanitized', () => {
  let output: GeneratedFolder

  beforeAll(async () => {
    output = await createNextProjectGenerator().generateProject(buildUidl(), template)
  })

  it("injects a Custom Page's own row as written, the page and its block components alike", () => {
    const page = findFile(output, ['pages', 'pages', '[slug]'])
    const block = findFile(output, ['components', 'custom-page-block'])
    expect(() => parse(page, { sourceType: 'module', plugins: ['jsx'] })).not.toThrow()

    expect(page).toMatch(/__html:\s*props\.teleportPage\?\.\['title'\] \|\|/)
    expect(block).toContain('dangerouslySetInnerHTML')
    for (const file of [page, block]) {
      expect(file).not.toContain('__sanitizeBoundHtml')
      expect(file).not.toContain('__boundMarkdownOptions')
    }
  })

  it("sanitizes a visitor's comment, and only that, on a page that lists both", () => {
    const index = findFile(output, ['pages', 'index'])
    expect(() => parse(index, { sourceType: 'module', plugins: ['jsx'] })).not.toThrow()

    expect(index.match(/const __sanitizeBoundHtml = /g)).toHaveLength(1)
    expect(index).toMatch(
      /__html:\s*__sanitizeBoundHtml\(comments\?\.(content|\['content'\])\) \|\|/
    )
    expect(index).toMatch(/__html:\s*members\?\.(bio|\['bio'\]) \|\|/)
  })
})
