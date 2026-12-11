import { generateCronAPIRoute, generateWebhookWorkflowAPIRoute } from '../src/api-route-generator'
import { loadServerRuntime } from './_helpers/load-server-runtime'

/**
 * A workflow's settings are text an editor collaborator, the in-product AI or
 * a cloned template wrote. Pasted raw into a generated route's source, a quote
 * in one ends the string and the rest runs as the site's server code, with
 * every secret the deployment holds. Every such value reaches the route as a
 * string literal it cannot leave. Executed where the route can run: the
 * injected code would set a global.
 */

const INJECTED = '__tqInjectedByConfig'
const escape = `'+(globalThis.${INJECTED}=1)+'`

const webhook = (webhookConfig: Record<string, unknown>, nodes: unknown[] = []) =>
  ({
    id: 'wf-1',
    name: 'Orders webhook',
    trigger: { type: 'event-webhook-triggered', nodeId: 't', scope: 'global', config: {} },
    nodes,
    edges: [],
    webhookConfig: { urlPath: 'webhooks/orders', httpMethod: 'POST', ...webhookConfig },
  } as any)

const loadRoute = (source: string) => {
  const runtime = loadServerRuntime()
  const requireShim = (id: string) => {
    if (id.endsWith('/utils/workflows/server-runtime')) {
      return runtime
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(id)
  }
  const module = { exports: null as any }
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', source)(module, {}, requireShim)
  return module.exports as (req: unknown, res: unknown) => Promise<void>
}

const call = async (
  handler: (req: unknown, res: unknown) => Promise<void>,
  headers: Record<string, string>
) => {
  const reply = { status: 0, body: null as any }
  const res = {
    setHeader: () => undefined,
    status(code: number) {
      reply.status = code
      return {
        json(payload: unknown) {
          reply.body = payload
        },
      }
    },
  }
  await handler({ method: 'POST', url: '/api/webhooks/orders', query: {}, headers, body: {} }, res)
  return reply
}

describe('workflow settings in a generated route stay text', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>)[INJECTED]
  })

  it("a webhook's expected header name is only ever the name in its answer", async () => {
    const key = `x-token${escape}`
    const handler = loadRoute(
      generateWebhookWorkflowAPIRoute(webhook({ expectedHeaders: [{ key, value: 'abc' }] }))
    )
    const missing = await call(handler, {})
    expect(missing.status).toBe(400)
    expect(missing.body).toEqual({ error: `Missing required header: ${key}` })
    const wrong = await call(handler, { [key.toLowerCase()]: 'nope' })
    expect(wrong.status).toBe(400)
    expect(wrong.body).toEqual({ error: `Invalid header value for: ${key}` })
    expect((globalThis as Record<string, unknown>)[INJECTED]).toBeUndefined()
  })

  it("a webhook's method is compared as text", async () => {
    const handler = loadRoute(
      generateWebhookWorkflowAPIRoute(webhook({ httpMethod: `POST${escape}` }))
    )
    expect((await call(handler, {})).status).toBe(405)
    expect((globalThis as Record<string, unknown>)[INJECTED]).toBeUndefined()
  })

  it("a cron's schedule is written as a string literal", () => {
    const schedule = `0 * * * *${escape}`
    const route = generateCronAPIRoute({
      id: 'wf-2',
      name: 'Nightly',
      trigger: { type: 'event-cron-triggered', nodeId: 't', scope: 'global', config: { schedule } },
      nodes: [],
      edges: [],
    } as any)
    expect(route).toContain(`schedule: ${JSON.stringify(schedule)} }`)
  })

  it('refuses a step type that is not a step name rather than writing it into code', () => {
    const typeOf = (type: string) =>
      generateWebhookWorkflowAPIRoute(
        webhook({}, [{ id: 'n1', type, config: {}, stepNumber: 1, label: 'Step' }])
      )
    expect(() => typeOf(`x(){};globalThis.${INJECTED}=1;function y`)).toThrow(/step type/)
    // An unknown plain name still gets its stub, as before.
    expect(typeOf('some-future-step')).toContain(
      'No implementation for node type: some-future-step'
    )
  })
})
