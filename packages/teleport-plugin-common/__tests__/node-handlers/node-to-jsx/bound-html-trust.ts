import generator from '@babel/generator'
import * as types from '@babel/types'
import { BoundHtmlTrust } from '@teleporthq/teleport-shared'
import { ProjectBoundHtmlTrust, UIDLNode } from '@teleporthq/teleport-types'
import generateJSXSyntax from '../../../src/node-handlers/node-to-jsx'
import {
  BOUND_HTML_SANITIZER_NAME,
  BOUND_MARKDOWN_OPTIONS_NAME,
} from '../../../src/node-handlers/node-to-jsx/bound-html-sanitizer'
import {
  JSXGenerationParams,
  JSXGenerationOptions,
} from '../../../src/node-handlers/node-to-jsx/types'

/**
 * Bound HTML the site's team wrote is injected exactly as before the
 * sanitizer existed; bound HTML a visitor may have written, or whose origin
 * nothing traces, goes through it. The project's picture
 * (`BoundHtmlTrust` in teleport-shared) says which is which.
 */

const TRUST: ProjectBoundHtmlTrust = {
  visitorColumns: { teleport_product_reviews: '*', testimonials: ['quote'] },
  componentProps: {
    Card: { body: [{ table: 'blog_posts', path: [] }], note: ['untrusted'] },
  },
  resourceTables: { 'res-posts': 'blog_posts' },
}

const POST_PAGE = BoundHtmlTrust.scopeForComponent(TRUST, {
  name: 'Post',
  outputOptions: {
    initialPropsData: { exposeAs: { name: 'post' }, resource: { id: 'res-posts' } },
  },
})

const params = (): JSXGenerationParams => ({
  dependencies: {},
  propDefinitions: {},
  stateDefinitions: {},
  globalStateDefinitions: {},
  nodesLookup: {},
  windowImports: {},
  localeReferences: [],
  localeAttributeReferences: [],
  globalReferences: [],
  globalStateReferences: [],
  hoistedConstants: [],
})

const ref = (referenceType: string, id: string, refPath: string[]) => ({
  type: 'dynamic',
  content: { referenceType, id, refPath },
})

const bound = (elementType: string, reference: unknown): UIDLNode =>
  ({
    type: 'element',
    content: {
      key: 'content',
      elementType,
      name: 'Content',
      attrs: {
        [elementType === 'markdown-node' ? 'raw' : 'html']: {
          type: 'raw',
          content: '<p>f</p>',
          fallback: '<p>f</p>',
          dynamic: reference,
        },
      },
      children: [],
    },
  } as never)

/** A data provider listing `table`, in a container as a page places it. */
const provider = (table: string, children: UIDLNode[]): UIDLNode =>
  ({
    type: 'element',
    content: {
      key: 'list',
      elementType: 'container',
      children: [
        {
          type: 'data-source-list',
          content: {
            elementType: 'DataProvider',
            renderPropIdentifier: 'rows',
            resourceDefinition: {
              dataSourceId: 'ds',
              tableName: table,
              dataSourceType: 'teleport',
            },
            nodes: {
              success: { type: 'element', content: { elementType: 'fragment', children } },
            },
          },
        },
      ],
    },
  } as never)

const render = (node: UIDLNode, scope?: BoundHtmlTrust.BoundHtmlScope) => {
  const jsxParams = params()
  const options: JSXGenerationOptions = {
    dynamicReferencePrefixMap: { prop: 'props', state: '', local: '' },
    detailsPageExposeAsName: 'post',
    ...(scope ? { boundHtml: scope } : {}),
  }
  const code = generator(generateJSXSyntax(node as never, jsxParams, options) as types.Node).code
  return {
    code: code.replace(/\s+/g, ' '),
    hoisted: jsxParams.hoistedConstants.map((constant) => constant.name),
    jsxParams,
  }
}

describe('whose bound HTML goes through the sanitizer', () => {
  it("injects a details page's own row as written: HTML and Markdown exactly as before", () => {
    const html = render(bound('html-node', ref('prop', 'post', ['content'])), POST_PAGE)
    expect(html.code).toContain(`__html: props.post?.['content'] || "<p>f</p>"`)
    expect(html.hoisted).toEqual([])

    const markdown = render(bound('markdown-node', ref('prop', 'post', ['body'])), POST_PAGE)
    expect(markdown.code).toContain(`<Markdown>{props.post?.['body'] || "<p>f</p>"}</Markdown>`)
    expect(markdown.hoisted).toEqual([])
    expect(markdown.jsxParams.dependencies.__createBoundMarkdownElement).toBeUndefined()
  })

  it('sanitizes what a state, a URL parameter or an untraced prop holds', () => {
    for (const reference of [
      ref('state', 'draft', []),
      ref('urlSearchParams', 'q', []),
      ref('prop', 'other', ['content']),
    ]) {
      const html = render(bound('html-node', reference), POST_PAGE)
      expect(html.code).toContain(`__html: ${BOUND_HTML_SANITIZER_NAME}(`)
      expect(html.hoisted).toEqual([BOUND_HTML_SANITIZER_NAME])
    }
    const markdown = render(bound('markdown-node', ref('state', 'draft', [])), POST_PAGE)
    expect(markdown.code).toContain(`options={${BOUND_MARKDOWN_OPTIONS_NAME}}`)
  })

  it('sanitizes the columns visitors write in a listed table, and only those', () => {
    const reviews = render(
      provider('teleport_product_reviews', [bound('html-node', ref('ctx', 'rows', ['title']))]),
      POST_PAGE
    )
    expect(reviews.code).toContain(`__html: ${BOUND_HTML_SANITIZER_NAME}(rows?.title)`)

    const testimonials = render(
      provider('testimonials', [
        bound('html-node', ref('ctx', 'rows', ['quote'])),
        bound('rich-text-editor-node', ref('local', 'rows', ['title'])),
      ]),
      POST_PAGE
    )
    expect(testimonials.code).toContain(`__html: ${BOUND_HTML_SANITIZER_NAME}(rows?.quote)`)
    expect(testimonials.code).toContain(`__html: rows?.title || "<p>f</p>"`)
  })

  it("traces a component's prop through what its instances hand it", () => {
    const card = BoundHtmlTrust.scopeForComponent(TRUST, { name: 'Card' })
    expect(render(bound('html-node', ref('prop', 'body', ['content'])), card).code).toContain(
      `__html: props.body?.['content'] || "<p>f</p>"`
    )
    for (const prop of ['note', 'never-handed']) {
      expect(render(bound('html-node', ref('prop', prop, ['content'])), card).hoisted).toEqual([
        BOUND_HTML_SANITIZER_NAME,
      ])
    }
  })

  it('reads a repeater over a column of the row as that column', () => {
    const gallery = {
      type: 'element',
      content: {
        key: 'gallery',
        elementType: 'container',
        children: [
          {
            type: 'repeat',
            content: {
              node: bound('html-node', ref('local', 'image', ['caption'])),
              dataSource: ref('prop', 'post', ['gallery']),
              meta: { iteratorName: 'image' },
            },
          },
        ],
      },
    } as never
    const rendered = render(gallery, POST_PAGE)
    expect(rendered.code).toContain(`__html: image?.caption || "<p>f</p>"`)
    expect(rendered.hoisted).toEqual([])
  })

  it('sanitizes every bound value of a component generated outside a project', () => {
    const html = render(bound('html-node', ref('prop', 'post', ['content'])))
    expect(html.code).toContain(`__html: ${BOUND_HTML_SANITIZER_NAME}(props.post?.['content'])`)
  })
})
