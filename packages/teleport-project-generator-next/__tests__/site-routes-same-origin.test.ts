/* tslint:disable:function-constructor no-any */
import { SessionCookieResolver } from '@teleporthq/teleport-shared'
import { generateCartApiRoute } from '../src/ecommerce/cart-api-routes-generator'
import { buildForumNotificationsRouteSource } from '../src/forum/notifications-route'
import { FORUM_ROUTE_ROOT } from '../src/forum/replies-route'

/**
 * Published sites share a parent domain that is not a public suffix, so a page
 * of a sibling site counts as the same site: the browser sends this site's
 * SameSite=Lax cookies along with a request that page makes here. The cart and
 * the forum bell take a change only from one of this site's own pages (the
 * page's Origin names this site, on any host the site answers on); a read,
 * and this deployment's own server call, which names no page, still pass.
 */

const SIBLING = {
  origin: 'https://evil.teleporthq.app',
  host: 'shop.teleporthq.app',
  'sec-fetch-site': 'same-site',
}
const OWN_PAGE = {
  origin: 'https://shop.teleporthq.app',
  host: 'shop.teleporthq.app',
  'sec-fetch-site': 'same-origin',
}
// A custom domain on Vercel, from a browser that sends no Sec-Fetch-Site.
const CUSTOM_DOMAIN = {
  origin: 'https://www.shop.example',
  host: 'shop-x1.vercel.app',
  'x-forwarded-host': 'www.shop.example',
}
const SIGNED_IN = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const MINTED = 'internal-call-token'
const SESSION_COOKIES = 'next-auth.session-token=signed; __Host-next-auth.session-token=signed'

interface Answer {
  status: number
  json: any
}

const call = async (
  handler: (req: any, res: any) => Promise<unknown>,
  request: { method: string; headers: Record<string, string>; query?: object; body?: object },
  extra: object = {}
): Promise<Answer> => {
  const answer: Answer = { status: 200, json: null }
  const res = {
    setHeader: (): void => undefined,
    status(code: number) {
      answer.status = code
      return this
    },
    json(value: unknown) {
      answer.json = value
      return this
    },
  }
  await handler({ query: {}, body: {}, ...request, ...extra }, res)
  return answer
}

const bootCart = () => {
  const code = generateCartApiRoute('postgresql', {
    connectionString: 'env:DATABASE_URL',
  }) as string
  const queries: Array<{ sql: string; params: unknown[] }> = []
  const record = async (sql: string, params: unknown[] = []) => {
    queries.push({ sql, params })
    return { rows: [] as unknown[], rowCount: 1 }
  }
  class FakePool {
    public query = record
    public async connect() {
      return { query: record, release: (): void => undefined }
    }
  }
  const moduleObj: { exports: any } = { exports: {} }
  const fakeRequire = (name: string): any => {
    if (name === 'pg') {
      return { Pool: FakePool }
    }
    if (name === 'next-auth/jwt') {
      return { getToken: async () => ({ id: SIGNED_IN }) }
    }
    if (name === '../../../utils/email/email-locale') {
      return { normalizeEmailLocale: (): null => null }
    }
    if (name === '../../../utils/workflows/server-runtime') {
      return {
        isInternalCall: (req: { headers: Record<string, string> }) =>
          req.headers['x-teleport-internal'] === MINTED,
      }
    }
    throw new Error("Cannot find module '" + name + "'")
  }
  new Function('require', 'module', 'exports', 'process', code)(
    fakeRequire,
    moduleObj,
    moduleObj.exports,
    { env: { NEXTAUTH_SECRET: 'secret', DATABASE_URL: 'postgresql://x' } }
  )
  const cart = (
    op: string,
    method: string,
    headers: Record<string, string>,
    body: object = { sessionId: 'guest-1', items: [] }
  ) => {
    queries.length = 0
    return call(moduleObj.exports, {
      method,
      query: { op },
      headers: { cookie: SESSION_COOKIES, ...headers },
      body,
    })
  }
  return { cart, queries }
}

describe('/api/cart/[op] takes a change only from the site’s own pages', () => {
  it('lets a sibling site’s page fill, replace, claim or retire no cart', async () => {
    const { cart, queries } = bootCart()
    for (const op of ['sync', 'merge', 'mark-ordered', 'load']) {
      const answer = await cart(op, 'POST', SIBLING)
      expect([op, answer.status, answer.json]).toEqual([op, 403, { ok: false, error: 'Forbidden' }])
      expect(queries).toEqual([])
    }
  })

  it('keeps the site’s own pages, on its own host or a custom domain, and its server call', async () => {
    const { cart, queries } = bootCart()
    for (const headers of [OWN_PAGE, CUSTOM_DOMAIN]) {
      const answer = await cart('mark-ordered', 'POST', headers)
      expect(answer).toEqual({ status: 200, json: { ok: true, updated: 1 } })
      expect(queries.map((query) => query.params)).toEqual([[SIGNED_IN, 'guest-1']])
    }
    // The order write retiring the buyer's cart: a server call, no page.
    const server = await cart(
      'mark-ordered',
      'POST',
      { 'x-teleport-internal': MINTED, cookie: '' },
      { anonymousUserId: SIGNED_IN }
    )
    expect(server).toEqual({ status: 200, json: { ok: true, updated: 1 } })
    expect(queries.map((query) => query.params)).toEqual([[SIGNED_IN]])
  })

  it('keeps a read open', async () => {
    const { cart } = bootCart()
    const answer = await cart('load', 'GET', SIBLING, {})
    expect(answer.status).toBe(200)
    expect(answer.json.ok).toBe(true)
  })
})

const bootBell = () => {
  const marked: unknown[] = []
  const forum = {
    loadNotifications: async () => ({ items: [{ id: 'n1' }], unreadCount: 1 }),
    markNotificationsRead: async (_session: unknown, ids: unknown) => {
      marked.push(ids)
      return 1
    },
  }
  const security = { rateLimitRequest: async () => true }
  const resolver = SessionCookieResolver.generateCommonJsSessionTokenResolverCode(
    FORUM_ROUTE_ROOT,
    { withRevocation: false }
  )
  const source = buildForumNotificationsRouteSource({ withSessionRevocation: false })
  expect(source).toContain(resolver)
  const body = source
    .replace(resolver, 'async function __tqSessionToken(req) { return req.session; }')
    .replace('export default async function handler', 'module.exports = async function handler')
  const moduleObj: { exports: any } = { exports: {} }
  new Function('require', 'module', 'exports', 'process', body)(
    (name: string) => (name.includes('security') ? security : forum),
    moduleObj,
    moduleObj.exports,
    { env: {} }
  )
  const bell = (method: string, headers: Record<string, string>) =>
    call(
      moduleObj.exports,
      { method, headers, body: { ids: ['n1'] } },
      {
        session: { id: 'member-1' },
      }
    )
  return { bell, marked }
}

describe('/api/plugins/forum/notifications marks read only from the site’s own pages', () => {
  it('refuses a sibling site’s page and keeps the bell readable', async () => {
    const { bell, marked } = bootBell()
    expect((await bell('POST', SIBLING)).status).toBe(403)
    expect(marked).toEqual([])
    const read = await bell('GET', SIBLING)
    expect(read).toEqual({
      status: 200,
      json: { success: true, items: [{ id: 'n1' }], unreadCount: 1 },
    })
  })

  it('takes the site’s own pages on its own host and on a custom domain', async () => {
    const { bell, marked } = bootBell()
    expect((await bell('POST', OWN_PAGE)).json).toEqual({ success: true, marked: 1 })
    expect((await bell('POST', CUSTOM_DOMAIN)).json).toEqual({ success: true, marked: 1 })
    expect(marked).toEqual([['n1'], ['n1']])
  })
})
