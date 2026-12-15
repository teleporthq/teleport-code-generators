import { parse } from '@babel/parser'
import { GeneratedFolder, ProjectUIDL } from '@teleporthq/teleport-types'
import uidlSample from '../../../examples/test-samples/project-sample.json'
import { createNextProjectGenerator } from '../src'
import NextTemplate from '../src/project-template'

// The JSX node handlers as they are in the source, not the last build.
jest.mock('@teleporthq/teleport-plugin-common', () =>
  jest.requireActual('../../teleport-plugin-common/src')
)

/**
 * A page that binds HTML (a blog post body, a forum post, a review) carries
 * the sanitizer as a module constant and passes the bound value through it;
 * the generated site needs no new package for it.
 */

const template = JSON.parse(JSON.stringify(NextTemplate)) as GeneratedFolder

const BOUND_HTML_NODE = {
  type: 'element',
  content: {
    elementType: 'html-node',
    name: 'Content',
    children: [],
    attrs: {
      html: {
        type: 'raw',
        content: '<p>Post</p>',
        fallback: '<p>Post</p>',
        dynamic: {
          type: 'dynamic',
          content: { referenceType: 'prop', id: 'post', refPath: ['content'] },
        },
      },
    },
  },
}

const buildUidl = (nodes: unknown[]): ProjectUIDL => {
  const uidl = JSON.parse(JSON.stringify(uidlSample)) as ProjectUIDL
  const indexPage = (uidl.root.node.content.children || []).find(
    (child) =>
      child.type === 'conditional' && (child.content as { value?: string }).value === 'index'
  )
  const pageElement = (indexPage as { content: { node: { content: { children: unknown[] } } } })
    .content.node.content
  pageElement.children.push(...nodes)
  return uidl
}

describe('Next generator with bound HTML', () => {
  it('declares the sanitizer once, before the page, and injects the value through it', async () => {
    const outputFolder = await createNextProjectGenerator().generateProject(
      buildUidl([BOUND_HTML_NODE, BOUND_HTML_NODE]),
      template
    )
    const page = outputFolder.subFolders
      .find((folder) => folder.name === 'pages')
      ?.files.find((file) => file.name === 'index')?.content as string

    expect(() => parse(page, { sourceType: 'module', plugins: ['jsx'] })).not.toThrow()
    expect(page.match(/const __sanitizeBoundHtml = /g)).toHaveLength(1)
    expect(page.indexOf('const __sanitizeBoundHtml = ')).toBeLessThan(page.indexOf('const Home'))
    expect(page).toMatch(/__html:\s*__sanitizeBoundHtml\(props\.post\?\.\['content'\]\) \|\|/)

    const dependencies = (folder: GeneratedFolder) =>
      JSON.parse(folder.files.find((file) => file.name === 'package')?.content || '{}').dependencies
    const withoutBinding = await createNextProjectGenerator().generateProject(
      buildUidl([]),
      template
    )
    expect(dependencies(outputFolder)).toEqual(dependencies(withoutBinding))
  })
})
