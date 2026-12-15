import { SAME_ORIGIN_REQUEST_SOURCE } from '../src/same-origin-request'
import {
  generateCronAPIRoute,
  generateServerSegmentAPIRoute,
  generateStreamingServerSegmentAPIRoute,
  generateWebhookWorkflowAPIRoute,
} from '../src/api-route-generator'
import {
  generateRealtimeServerHelperCode,
  generateRealtimeMessageRoute,
} from '../src/realtime-generator'
import { runAccountDeleteRoute, storedHashOf } from './_helpers/run-account-delete-route'
import { loadServerRuntime } from './_helpers/load-server-runtime'
import { WorkflowSegment } from '../src/types'

/**
 * Published sites share a parent domain that is not a public suffix, so a page
 * on a sibling site is "same-site": the browser sends this site's session
 * cookie with a form that page posts here. Every route that changes something
 * for the visitor's session takes it only from this site's own pages.
 */

const SITE = 'shop.teleporthq.app'
const SIBLING = { host: SITE, origin: 'https://evil.teleporthq.app' }
const OWN_PAGE = { host: SITE, origin: `https://${SITE}`, 'sec-fetch-site': 'same-origin' }

const guard = (env: Record<string, string> = {}) =>
  // eslint-disable-next-line no-new-func
  new Function('process', `${SAME_ORIGIN_REQUEST_SOURCE}\nreturn __tqIsSameOriginRequest;`)({
    env,
  }) as (req: unknown) => boolean

describe('the same-origin check', () => {
  const isOwn = guard()

  it("takes a page of this site, by its Origin against the request's host", () => {
    expect(isOwn({ headers: { host: SITE, origin: `https://${SITE}` } })).toBe(true)
    expect(isOwn({ headers: { host: 'SHOP.teleporthq.app', origin: `https://${SITE}` } })).toBe(
      true
    )
    expect(isOwn({ headers: { host: `${SITE}:443`, origin: `https://${SITE}` } })).toBe(true)
    expect(isOwn({ headers: { host: 'localhost:3000', origin: 'http://localhost:3000' } })).toBe(
      true
    )
    // Behind a proxy: the public host is the forwarded one.
    expect(
      isOwn({
        headers: { host: 'localhost:3000', 'x-forwarded-host': SITE, origin: `https://${SITE}` },
      })
    ).toBe(true)
    // The configured address of the site.
    expect(
      guard({ NEXTAUTH_URL: `https://${SITE}` })({
        headers: { host: '10.0.0.5:3000', origin: `https://${SITE}` },
      })
    ).toBe(true)
  })

  it('refuses a sibling site, a look-alike host, an opaque origin and another port', () => {
    for (const origin of [
      'https://evil.teleporthq.app',
      `https://${SITE}.evil.example`,
      'null',
      'not a url',
      `https://${SITE}:8443`,
    ]) {
      expect(isOwn({ headers: { host: SITE, origin } })).toBe(false)
    }
    // A sibling's page, as a browser that sends Sec-Fetch-Site describes it.
    expect(
      isOwn({ headers: { host: SITE, origin: SIBLING.origin, 'sec-fetch-site': 'same-site' } })
    ).toBe(false)
  })

  it("without an Origin, follows the browser's Sec-Fetch-Site; with neither, a server call passes", () => {
    expect(isOwn({ headers: { host: SITE, 'sec-fetch-site': 'same-origin' } })).toBe(true)
    for (const site of ['same-site', 'cross-site', 'none']) {
      expect(isOwn({ headers: { host: SITE, 'sec-fetch-site': site } })).toBe(false)
    }
    expect(isOwn({ headers: { host: SITE, cookie: 'next-auth.session-token=x' } })).toBe(true)
    expect(isOwn({ headers: {} })).toBe(true)
    expect(isOwn({})).toBe(true)
  })
})

describe("the same-origin check on every host a site answers on, the browser's Sec-Fetch-Site first", () => {
  const isOwn = guard()
  const page = (host: string, origin: string, site?: string) => ({
    headers: { host, origin, ...(site ? { 'sec-fetch-site': site } : {}) },
  })

  it('takes its own pages on a custom domain, on www and on the apex, and on the Vercel domain', () => {
    for (const host of ['shop.example.com', 'www.example.com', 'example.com']) {
      // A modern browser, and one that sends no Sec-Fetch-Site.
      expect(isOwn(page(host, `https://${host}`, 'same-origin'))).toBe(true)
      expect(isOwn(page(host, `https://${host}`))).toBe(true)
    }
    // Vercel: the routed host, also as X-Forwarded-Host.
    const vercel = 'shop-git-main-team.vercel.app'
    expect(
      isOwn({
        headers: {
          host: vercel,
          'x-forwarded-host': vercel,
          origin: `https://${vercel}`,
          'sec-fetch-site': 'same-origin',
        },
      })
    ).toBe(true)
  })

  it('takes its own pages behind a proxy that rewrites Host (self-hosted nginx)', () => {
    // nginx `proxy_pass http://127.0.0.1:3000;` sends Host 127.0.0.1:3000 and no
    // X-Forwarded-Host. The browser's word holds whatever Host the proxy writes.
    for (const host of ['127.0.0.1:3000', 'localhost:3000', 'app:3000']) {
      expect(isOwn(page(host, 'https://shop.example.com', 'same-origin'))).toBe(true)
      expect(isOwn(page(host, 'https://shop.example.com', 'same-site'))).toBe(false)
      expect(isOwn(page(host, 'https://evil.example', 'cross-site'))).toBe(false)
    }
    // A browser without Sec-Fetch-Site: the configured site address names it.
    expect(isOwn(page('127.0.0.1:3000', 'https://shop.example.com'))).toBe(false)
    expect(
      guard({ NEXTAUTH_URL: 'https://shop.example.com' })(
        page('127.0.0.1:3000', 'https://shop.example.com')
      )
    ).toBe(true)
  })

  it("keeps the site's own server calls, which name no page", () => {
    expect(
      isOwn({ headers: { host: 'localhost:3000', cookie: 'next-auth.session-token=x' } })
    ).toBe(true)
    expect(
      isOwn({ headers: { host: 'shop.example.com', 'x-forwarded-host': 'shop.example.com' } })
    ).toBe(true)
  })

  it('refuses a real cross-site post and a sibling site, with or without Sec-Fetch-Site', () => {
    expect(isOwn(page(SITE, 'https://evil.example', 'cross-site'))).toBe(false)
    expect(isOwn(page(SITE, 'https://evil.example'))).toBe(false)
    expect(isOwn(page(SITE, SIBLING.origin, 'same-site'))).toBe(false)
    expect(isOwn(page(SITE, SIBLING.origin))).toBe(false)
    // A sandboxed frame or a redirect hides the page: Origin "null".
    expect(isOwn(page(SITE, 'null', 'same-site'))).toBe(false)
    expect(isOwn(page(SITE, 'null', 'cross-site'))).toBe(false)
    // The browser names a sibling, but no Origin.
    expect(isOwn({ headers: { host: SITE, 'sec-fetch-site': 'same-site' } })).toBe(false)
  })

  it('takes a page on one host of the site calling another only when that page is on its configured address', () => {
    // www calling the apex is same-site. Generated pages call their own routes
    // by relative address (and no route answers another origin's preflight), so
    // no generated page does this; a page on the configured address still may.
    const wwwToApex = page('example.com', 'https://www.example.com', 'same-site')
    expect(isOwn(wwwToApex)).toBe(false)
    expect(guard({ NEXTAUTH_URL: 'https://www.example.com' })(wwwToApex)).toBe(true)
  })

  it('never gates a webhook or a cron route: other servers call them, with their own check', () => {
    const workflow: any = {
      id: 'wf-1',
      name: 'Hook',
      trigger: { type: 'event-webhook-triggered', nodeId: 't', scope: 'global', config: {} },
      webhookConfig: { urlPath: 'hooks/x', httpMethod: 'POST', signatureSecret: '' },
      nodes: [],
      edges: [],
    }
    expect(generateWebhookWorkflowAPIRoute(workflow)).not.toContain('__tqIsSameOriginRequest')
    expect(
      generateCronAPIRoute({
        ...workflow,
        trigger: {
          type: 'event-cron-triggered',
          nodeId: 't',
          scope: 'global',
          config: { schedule: '0 * * * *', urlPath: 'cron_x' },
        },
      })
    ).not.toContain('__tqIsSameOriginRequest')
  })
})

describe('/api/account/delete-current takes a deletion only from the site', () => {
  const userRow = { id: 'u1', email: 'member@site.test', password: storedHashOf('Right#1') }

  it("refuses another site's page before it reads the session, deleting nothing", async () => {
    for (const headers of [SIBLING, { host: SITE, 'sec-fetch-site': 'same-site' }]) {
      const run = await runAccountDeleteRoute({
        userRow,
        tables: { users: ['id', 'email', 'password'] },
        requestBody: { currentPassword: 'Right#1' },
        headers,
      })
      expect(run.status).toBe(403)
      expect(run.statements).toEqual([])
    }
  })

  it("deletes from the site's own page as before", async () => {
    const run = await runAccountDeleteRoute({
      userRow,
      tables: { users: ['id', 'email', 'password'] },
      requestBody: { currentPassword: 'Right#1' },
      // A local http server: the plain session cookie is the one it reads.
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
    })
    expect(run.status).toBe(200)
    expect(run.statements.some((s) => /^UPDATE users|^DELETE FROM users/.test(s.sql))).toBe(true)
  })
})

describe('a workflow segment runs only for the site', () => {
  const segment: WorkflowSegment = {
    id: 'server-1',
    env: 'server',
    nodeIds: [],
    nodes: [],
    edges: [],
  } as any

  const boot = (source: string) => {
    const runtime = loadServerRuntime()
    const calls: string[] = []
    const watched = new Proxy(runtime, {
      get(target, key) {
        calls.push(String(key))
        return target[key as string]
      },
    })
    const route: { exports: any } = { exports: {} }
    // eslint-disable-next-line no-new-func
    new Function('module', 'exports', 'require', 'console', source)(
      route,
      route.exports,
      (id: string) => (id.endsWith('server-runtime') ? watched : {}),
      { warn: () => undefined, error: () => undefined, log: () => undefined }
    )
    calls.length = 0
    return async (headers: Record<string, string>) => {
      const reply = { status: 0, body: null as unknown }
      const res = {
        headersSent: false,
        setHeader: () => undefined,
        status(code: number) {
          reply.status = code
          return res
        },
        json(payload: unknown) {
          reply.body = payload
          return res
        },
        writeHead(code: number) {
          reply.status = code
        },
        write: () => undefined,
        end: () => undefined,
        flushHeaders: () => undefined,
      }
      await route.exports(
        {
          method: 'POST',
          body: { context: {} },
          headers: { cookie: 'next-auth.session-token=x', ...headers },
          socket: { remoteAddress: '203.0.113.7' },
        },
        res
      )
      return { ...reply, calls: calls.splice(0) }
    }
  }

  for (const [name, source] of [
    ['server segment', generateServerSegmentAPIRoute(segment, 'Checkout')],
    ['streaming segment', generateStreamingServerSegmentAPIRoute(segment, 'Assistant')],
  ]) {
    it(`the ${name} refuses another site's page before it runs a step`, async () => {
      const call = boot(source)
      const refused = await call(SIBLING)
      expect(refused.status).toBe(403)
      expect(refused.calls).toEqual([])
      expect((await call({ host: SITE, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    })

    it(`the ${name} runs for the site's own page and for this deployment's own call`, async () => {
      const call = boot(source)
      const own = await call(OWN_PAGE)
      expect(own.status).not.toBe(403)
      expect(own.calls.length).toBeGreaterThan(0)
      // A custom node's or a job's call forwards the cookie, never an Origin.
      expect((await call({ host: 'localhost:3000' })).status).not.toBe(403)
      // The site's own page behind a proxy that rewrites Host.
      const proxied = await call({
        host: '127.0.0.1:3000',
        origin: 'https://shop.example.com',
        'sec-fetch-site': 'same-origin',
      })
      expect(proxied.status).not.toBe(403)
      expect(proxied.calls.length).toBeGreaterThan(0)
    })
  }
})

describe('the realtime routes act for the visitor only from the site', () => {
  it("refuses another site's message before it asks the realtime worker", async () => {
    const upstream: string[] = []
    const helper: { exports: any } = { exports: {} }
    // eslint-disable-next-line no-new-func
    new Function(
      'require',
      'module',
      'exports',
      'process',
      'fetch',
      'Buffer',
      generateRealtimeServerHelperCode()
    )(
      (name: string) => {
        if (name === 'crypto') {
          return require('crypto')
        }
        if (name === '../security-runtime') {
          return {
            rateLimitRequest: async () => true,
            sendClientError: (res: any, status: number) => res.status(status).json({}),
            safeEqual: (a: string, b: string) => a === b,
          }
        }
        if (name === 'next-auth/jwt') {
          return { getToken: async () => ({ id: 'u1', name: 'Member' }) }
        }
        throw new Error('unexpected require: ' + name)
      },
      helper,
      helper.exports,
      {
        env: {
          NEXTAUTH_SECRET: 'secret',
          REALTIME_SERVER_URL: 'https://rt.test',
          REALTIME_SERVER_API_KEY: 'key',
        },
      },
      async (url: string) => {
        upstream.push(url)
        return { ok: true, status: 200, json: async () => ({}) }
      },
      Buffer
    )
    const route: { exports: any } = { exports: {} }
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', 'exports', generateRealtimeMessageRoute())(
      () => helper.exports,
      route,
      route.exports
    )
    const send = async (headers: Record<string, string>) => {
      const reply = { status: 0 }
      const res: any = {
        status(code: number) {
          reply.status = code
          return res
        },
        json: () => res,
        setHeader: () => undefined,
        getHeader: (): undefined => undefined,
      }
      await route.exports(
        { method: 'POST', body: { channelName: 'chat', message: 'hi' }, headers },
        res
      )
      return reply.status
    }
    expect(await send({ ...SIBLING, cookie: 'next-auth.session-token=x' })).toBe(403)
    expect(upstream).toEqual([])
    expect(await send({ ...OWN_PAGE, cookie: 'next-auth.session-token=x' })).toBe(200)
    expect(upstream).toEqual(['https://rt.test/api/realtime/channels/message'])
  })
})
