import { ProjectBoundHtmlTrust, ProjectUIDL } from '@teleporthq/teleport-types'
import {
  BoundHtmlScope,
  isTrustedHtml,
  resolveBoundHtmlTrust,
  resolveVisitorColumns,
  scopeForComponent,
  sourcesOfReference,
} from '../../src/utils/bound-html-trust'

/**
 * Bound HTML the site's team wrote renders as written; bound HTML a visitor
 * may have written is sanitized. Which is which is traced at export time from
 * the binding's source: a table (and the columns visitors write in it), a CMS
 * resource, a details page's row, a state, or a component's prop — through
 * every instance the project renders.
 */

const DS = 'ds-1'

const ref = (referenceType: string, id: string, refPath: string[] = []) => ({
  type: 'dynamic',
  content: { referenceType, id, refPath },
})

const list = (table: string, identifier: string, children: unknown[]) => ({
  type: 'data-source-list',
  content: {
    renderPropIdentifier: identifier,
    resourceDefinition: { dataSourceId: DS, tableName: table, dataSourceType: 'teleport' },
    children,
  },
})

const instance = (component: string, attrs: Record<string, unknown>) => ({
  type: 'element',
  content: {
    elementType: component,
    semanticType: component,
    dependency: { type: 'local' },
    attrs,
    children: [] as unknown[],
  },
})

const page = (value: string, children: unknown[]) => ({
  type: 'conditional',
  content: {
    reference: { type: 'dynamic', content: { referenceType: 'state', id: 'route' } },
    value,
    node: { type: 'element', content: { elementType: 'container', children } },
  },
})

const workflow = (nodes: unknown[], extra: Record<string, unknown> = {}) => ({
  id: 'w',
  name: 'w',
  trigger: { type: 'event-form-submit' },
  nodes,
  edges: [] as unknown[],
  ...extra,
})

const projectWith = (
  pages: unknown[],
  components: Record<string, unknown>,
  workflows?: Record<string, unknown>
): ProjectUIDL =>
  ({
    name: 'p',
    globals: { settings: { title: 't', language: 'en' }, assets: [], meta: [] },
    root: {
      name: 'App',
      stateDefinitions: {
        route: {
          type: 'string',
          defaultValue: 'home',
          values: [
            { value: 'home', pageOptions: { navLink: '/' } },
            {
              value: 'post',
              pageOptions: {
                navLink: '/blog/[slug]',
                initialPropsData: { exposeAs: { name: 'post' }, resource: { id: 'res-posts' } },
              },
            },
          ],
        },
      },
      node: { type: 'element', content: { elementType: 'container', children: pages } },
    },
    components,
    resources: {
      items: { 'res-posts': { params: { tableName: { type: 'static', content: 'blog_posts' } } } },
    },
    ...(workflows ? { workflows: { workflows } } : {}),
  } as unknown as ProjectUIDL)

const trustedIn = (scope: BoundHtmlScope, reference: unknown) =>
  isTrustedHtml(scope.trust, sourcesOfReference(scope, reference))

describe('which table columns a site visitor writes', () => {
  it('counts the customers’ own records and the forum, every column', () => {
    const columns = resolveVisitorColumns(undefined, null)
    expect(columns.teleport_product_reviews).toBe('*')
    expect(columns.teleport_blog_comments).toBe('*')
    expect(columns.teleport_forum_replies).toBe('*')
    expect(columns.users).toBe('*')
    // What the team writes: its newsletter, its assistant's knowledge base.
    expect(columns.teleport_newsletter_issues).toBeUndefined()
    expect(columns.teleport_ai_chat_knowledge_sources).toBeUndefined()
    expect(columns.teleport_blog_posts).toBeUndefined()
  })

  it('adds the columns a workflow a visitor can start writes, and only those', () => {
    const columns = resolveVisitorColumns(
      {
        workflows: {
          testimonial: workflow([
            {
              id: 'n1',
              type: 'data-create-item',
              config: {
                tableName: 'testimonials',
                columnMappings: [{ column: 'quote', value: '{{form.quote}}' }],
              },
            },
          ]),
          order: workflow([
            {
              id: 'n2',
              type: 'data-raw-query',
              config: {
                query:
                  'UPDATE teleport_products SET stock = stock - $1, updated_at = NOW() WHERE id = $2',
              },
            },
          ]),
          guestbook: workflow([
            {
              id: 'n3',
              type: 'data-raw-query',
              config: { query: 'INSERT INTO guestbook VALUES ($1)' },
            },
          ]),
          adminEdit: workflow(
            [
              {
                id: 'n4',
                type: 'data-update-item',
                config: { tableName: 'team_members', columnMappings: { bio: '{{bio}}' } },
              },
            ],
            { protection: { requiresAuth: true, allowedRoles: ['admin'] } }
          ),
          nightly: workflow(
            [
              {
                id: 'n5',
                type: 'data-update-item',
                config: { tableName: 'pages_cache', columnMappings: { html: '{{x}}' } },
              },
            ],
            { trigger: { type: 'event-cron-triggered' } }
          ),
          memberEdit: workflow(
            [
              {
                id: 'n6',
                type: 'data-update-item',
                config: { tableName: 'profiles_extra', columnMappings: { about: '{{about}}' } },
              },
            ],
            { protection: { requiresAuth: true, allowedRoles: ['member'] } }
          ),
        },
      } as never,
      null
    )
    expect(columns.testimonials).toEqual(['quote'])
    expect(columns.teleport_products).toEqual(['stock', 'updated_at'])
    expect(columns.guestbook).toBe('*')
    expect(columns.profiles_extra).toEqual(['about'])
    // A staff-only route and a cron are the team's.
    expect(columns.team_members).toBeUndefined()
    expect(columns.pages_cache).toBeUndefined()
  })
})

describe('tracing a bound value to its source', () => {
  const visitorWritten = {
    workflows: {
      testimonial: workflow([
        {
          id: 'n1',
          type: 'data-create-item',
          config: { tableName: 'testimonials', columnMappings: [{ column: 'quote' }] },
        },
      ]),
    },
  }

  it('trusts a details page’s own row and the team’s columns; not a visitor’s', () => {
    const trust = resolveBoundHtmlTrust(projectWith([], {}, visitorWritten.workflows))
    const postPage = scopeForComponent(trust, {
      name: 'Post',
      outputOptions: {
        initialPropsData: { exposeAs: { name: 'post' }, resource: { id: 'res-posts' } },
      },
    })
    expect(trustedIn(postPage, ref('prop', 'post', ['content']))).toBe(true)
    expect(trustedIn(postPage, ref('local', 'x', ['content']))).toBe(true)
    // Not a prop the page's static props give it, nor a state, nor the URL.
    expect(trustedIn(postPage, ref('prop', 'other', ['content']))).toBe(false)
    expect(trustedIn(postPage, ref('state', 'draft'))).toBe(false)
    expect(trustedIn(postPage, ref('urlSearchParams', 'q'))).toBe(false)

    const listScope: BoundHtmlScope = {
      ...postPage,
      local: [{ table: 'testimonials', path: [] }],
    }
    expect(trustedIn(listScope, ref('local', 'x', ['quote']))).toBe(false)
    expect(trustedIn(listScope, ref('local', 'x', ['title']))).toBe(true)
    expect(trustedIn(listScope, ref('local', 'x', []))).toBe(false)
  })

  it('trusts a component’s prop only when every instance hands it the team’s content', () => {
    const card = {
      name: 'Card',
      propDefinitions: { body: { type: 'object', defaultValue: {} } },
      node: { type: 'element', content: { elementType: 'container', children: [] as unknown[] } },
    }
    const inner = {
      name: 'Inner',
      propDefinitions: { html: { type: 'string', defaultValue: '' } },
      node: { type: 'element', content: { elementType: 'container', children: [] as unknown[] } },
    }
    const wrapper = {
      name: 'Wrapper',
      propDefinitions: { row: { type: 'object', defaultValue: {} } },
      node: {
        type: 'element',
        content: {
          elementType: 'container',
          children: [instance('Inner', { html: ref('prop', 'row', ['content']) })],
        },
      },
    }
    const project = (rows: string) =>
      projectWith(
        [
          page('home', [
            list('blog_posts', 'posts', [instance('Card', { body: ref('ctx', 'c', []) })]),
            list(rows, 'rows', [instance('Wrapper', { row: ref('ctx', 'c', []) })]),
          ]),
        ],
        { Card: card, Inner: inner, Wrapper: wrapper },
        visitorWritten.workflows
      )

    const owners = resolveBoundHtmlTrust(project('blog_posts'))
    const ownersCard = scopeForComponent(owners, card)
    expect(trustedIn(ownersCard, ref('prop', 'body', ['content']))).toBe(true)
    // Traced through a component that renders a component.
    expect(trustedIn(scopeForComponent(owners, inner), ref('prop', 'html'))).toBe(true)

    // The same chain fed from a column visitors write: sanitized at the end.
    const visitors = resolveBoundHtmlTrust(project('teleport_blog_comments'))
    expect(trustedIn(scopeForComponent(visitors, inner), ref('prop', 'html'))).toBe(false)
    expect(trustedIn(scopeForComponent(visitors, card), ref('prop', 'body', ['content']))).toBe(
      true
    )
  })

  it('reads an untraced component’s prop as a visitor’s', () => {
    const lonely = {
      name: 'Lonely',
      propDefinitions: { html: { type: 'string', defaultValue: '' } },
      node: { type: 'element', content: { elementType: 'container', children: [] as unknown[] } },
    }
    const trust: ProjectBoundHtmlTrust = resolveBoundHtmlTrust(projectWith([], { Lonely: lonely }))
    expect(trustedIn(scopeForComponent(trust, lonely), ref('prop', 'html'))).toBe(false)
  })
})
