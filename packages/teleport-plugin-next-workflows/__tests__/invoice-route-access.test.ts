import { createHmac } from 'crypto'
import type { UIDLInvoiceSettings } from '@teleporthq/teleport-types'
import {
  generateInvoiceGenerateRouteCode,
  generateInvoicePdfRouteCode,
} from '../src/invoice/api-routes-code'
import {
  INVOICE_LINK_VALID_DAYS,
  generateInvoiceAssemblyCode,
} from '../src/invoice/invoice-assembly-code'
import {
  INVOICE_TEST_APP_SECRET,
  createInvoiceRouteRequire,
  evaluateEmittedModule,
  serverCallHeaders,
} from './_helpers/load-invoice-route'
import { loadHandler } from './_helpers/load-handler'

/**
 * Who may issue an invoice, and who may download one — executed against the
 * emitted routes.
 *
 * `/api/invoices/generate` was open: anyone could print invoices on the
 * merchant's letterhead, burn invoice numbers, claim an order's invoice for
 * good (the order keeps the first invoice id it is given), and, naming another
 * buyer's order id, read their personal data back. It now issues only for the
 * store's own server code (the invoice node and the payment webhooks, which
 * present the app secret) or a signed-in admin.
 *
 * `/api/invoices/[id]/pdf` served any invoice to whoever knew its id. It now
 * serves the order's own buyer, an admin, or the server — and answers anyone
 * else exactly as it answers an invoice that does not exist. The link the
 * invoice email and the order carry holds a signed key that opens that one
 * invoice without a sign-in, so a buyer who checked out as a guest still
 * opens it.
 */

type Row = Record<string, unknown>

const SETTINGS = {
  enabled: true,
  invoicePrefix: 'INV-',
  emailDelivery: { enabled: false },
} as unknown as UIDLInvoiceSettings

interface Session {
  id: string
  role?: string
}

interface Response {
  status: number
  payload: Row | null
  headers: Record<string, unknown>
  sent: Buffer | null
}

const SESSION_COOKIE = 'next-auth.session-token=signed'

function fakeResponse(): { res: unknown; result: Response } {
  const result: Response = { status: 0, payload: null, headers: {}, sent: null }
  const res = {
    status(code: number) {
      result.status = code
      return res
    },
    json(value: Row) {
      result.payload = value
      return res
    },
    setHeader(name: string, value: unknown) {
      result.headers[name] = value
    },
    end(buffer: Buffer) {
      result.sent = buffer
    },
  }
  return { res, result }
}

const nextAuthJwt = (session: Session | null) => ({
  getToken: async () => (session ? { sub: session.id, id: session.id, role: session.role } : null),
})

describe('/api/invoices/generate — issued by the store only', () => {
  const savedSecret = process.env.NEXTAUTH_SECRET
  beforeEach(() => {
    process.env.NEXTAUTH_SECRET = INVOICE_TEST_APP_SECRET
  })
  afterEach(() => {
    if (savedSecret === undefined) {
      delete process.env.NEXTAUTH_SECRET
    } else {
      process.env.NEXTAUTH_SECRET = savedSecret
    }
  })

  const boot = (session: Session | null) => {
    const reads: string[] = []
    const dataAccess = {
      getOrderWithItems: async (orderId: string) => {
        reads.push(orderId)
        return null
      },
      reserveInvoice: async (invoiceData: Row) => ({ invoice: invoiceData, created: true }),
    }
    const handler = evaluateEmittedModule<(req: unknown, res: unknown) => Promise<void>>(
      generateInvoiceGenerateRouteCode(SETTINGS),
      createInvoiceRouteRequire(SETTINGS, {
        dataAccess,
        pdfGenerator: {},
        modules: { 'next-auth/jwt': nextAuthJwt(session) },
      })
    )
    return async (headers: Record<string, string>, body: Row = { orderId: 'order-1' }) => {
      const { res, result } = fakeResponse()
      await handler({ method: 'POST', headers, body }, res)
      return { ...result, reads: reads.slice() }
    }
  }

  it('refuses a visitor before it reads any order', async () => {
    const result = await boot(null)({ host: 'localhost:3000' })
    expect(result.status).toBe(401)
    expect(result.reads).toEqual([])
  })

  it('refuses a signed-in shopper, whoever the order belongs to', async () => {
    const result = await boot({ id: 'u1', role: 'user' })({
      host: 'localhost:3000',
      cookie: SESSION_COOKIE,
    })
    expect(result.status).toBe(403)
    expect(result.reads).toEqual([])
  })

  it('refuses a wrong or empty app secret', async () => {
    for (const secret of ['nope', '', INVOICE_TEST_APP_SECRET + 'x']) {
      const result = await boot(null)({ host: 'localhost:3000', 'x-internal-data-secret': secret })
      expect(result.status).toBe(401)
      expect(result.reads).toEqual([])
    }
  })

  it("serves the store's server code and a signed-in admin", async () => {
    // Past the gate, an order with no lines is a 400 — the answer of a request
    // that was let in.
    const server = await boot(null)(serverCallHeaders())
    expect(server.status).toBe(400)
    expect(server.reads).toEqual(['order-1'])

    const admin = await boot({ id: 'a1', role: 'admin' })({
      host: 'localhost:3000',
      cookie: SESSION_COOKIE,
    })
    expect(admin.status).toBe(400)
    expect(admin.reads).toEqual(['order-1'])
  })

  it('is called by the invoice node with the app secret', async () => {
    const handler = loadHandler('ecommerce-generate-invoice')
    const calls: Array<{ url: string; init: { headers: Record<string, string> } }> = []
    const savedFetch = (globalThis as any).fetch
    ;(globalThis as any).fetch = async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, init })
      return { ok: true, json: async () => ({ invoiceId: 'i1', invoiceNumber: 'INV-0001' }) }
    }
    try {
      const result = (await handler(
        { orderId: 'order-1' },
        {
          __baseUrl: 'https://shop.test',
          __internalHeaders: { 'x-vercel-protection-bypass': 'bypass' },
        }
      )) as Row
      expect(result.invoiceNumber).toBe('INV-0001')
    } finally {
      ;(globalThis as any).fetch = savedFetch
    }
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://shop.test/api/invoices/generate')
    expect(calls[0].init.headers['x-internal-data-secret']).toBe(INVOICE_TEST_APP_SECRET)
    expect(calls[0].init.headers['x-vercel-protection-bypass']).toBe('bypass')
  })

  it("hands the invoice's signed link on, and never logs its key", async () => {
    const handler = loadHandler('ecommerce-generate-invoice')
    const signed = '/api/invoices/i1/pdf?access=1828093413.' + 'k'.repeat(43)
    const savedFetch = (globalThis as any).fetch
    ;(globalThis as any).fetch = async () => ({
      ok: true,
      json: async () => ({
        invoiceId: 'i1',
        invoiceNumber: 'INV-0001',
        pdfUrl: signed,
        storageUrl: signed,
      }),
    })
    const logs: unknown[][] = []
    const spy = jest.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      logs.push(args)
    })
    let result: Row
    try {
      result = (await handler({ orderId: 'order-1' }, { __baseUrl: 'https://shop.test' })) as Row
    } finally {
      spy.mockRestore()
      ;(globalThis as any).fetch = savedFetch
    }
    expect(result).toMatchObject({ pdfUrl: signed, storageUrl: signed })
    expect(JSON.stringify(logs)).toContain('pdfUrl=/api/invoices/i1/pdf signedLink=yes')
    expect(JSON.stringify(logs)).not.toContain('access=')
  })
})

describe('/api/invoices/[id]/pdf — served to its buyer and the store', () => {
  const savedSecret = process.env.NEXTAUTH_SECRET
  beforeEach(() => {
    process.env.NEXTAUTH_SECRET = INVOICE_TEST_APP_SECRET
  })
  afterEach(() => {
    if (savedSecret === undefined) {
      delete process.env.NEXTAUTH_SECRET
    } else {
      process.env.NEXTAUTH_SECRET = savedSecret
    }
  })

  const INVOICE = {
    id: 'inv-1',
    order_id: 'order-1',
    invoice_number: 'INV-0001',
    pdf_data: Buffer.from('%PDF-1.4 invoice'),
  }

  const boot = (session: Session | null, options: { lookupError?: Error } = {}) => {
    const lookups: string[] = []
    const dataAccess = {
      getInvoiceById: async (id: string) => {
        lookups.push(id)
        if (options.lookupError) {
          throw options.lookupError
        }
        return id === INVOICE.id ? INVOICE : null
      },
      getOrderWithItems: async (orderId: string) =>
        orderId === 'order-1' ? { order: { id: 'order-1', user_id: 'buyer-1' }, items: [] } : null,
    }
    const handler = evaluateEmittedModule<(req: unknown, res: unknown) => Promise<void>>(
      generateInvoicePdfRouteCode(),
      createInvoiceRouteRequire(SETTINGS, {
        dataAccess,
        pdfGenerator: {},
        modules: { 'next-auth/jwt': nextAuthJwt(session) },
      })
    )
    return async (id: string, headers: Record<string, string> = {}, access?: unknown) => {
      const { res, result } = fakeResponse()
      const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined)
      const query = access === undefined ? { id } : { id, access }
      try {
        await handler({ method: 'GET', query, headers }, res)
      } finally {
        quiet.mockRestore()
      }
      return { ...result, lookups: lookups.slice() }
    }
  }

  const signedIn = { host: 'localhost:3000', cookie: SESSION_COOKIE }

  it('refuses a visitor before it looks the invoice up', async () => {
    const result = await boot(null)('inv-1', { host: 'localhost:3000' })
    expect(result.status).toBe(401)
    expect(result.lookups).toEqual([])
    expect(result.sent).toBeNull()
  })

  it("serves the order's own buyer, privately", async () => {
    const result = await boot({ id: 'buyer-1', role: 'user' })('inv-1', signedIn)
    expect(result.status).toBe(200)
    expect(String(result.sent)).toBe('%PDF-1.4 invoice')
    expect(result.headers['Cache-Control']).toBe('private, no-store')
  })

  it('answers another signed-in shopper exactly like a missing invoice', async () => {
    const other = await boot({ id: 'someone-else', role: 'user' })('inv-1', signedIn)
    const missing = await boot({ id: 'someone-else', role: 'user' })('inv-404', signedIn)
    expect(other.status).toBe(404)
    expect(other.sent).toBeNull()
    expect(other.payload).toEqual(missing.payload)
  })

  it('serves an admin and the store server code any invoice', async () => {
    expect((await boot({ id: 'a1', role: 'admin' })('inv-1', signedIn)).status).toBe(200)
    expect((await boot(null)('inv-1', serverCallHeaders())).status).toBe(200)
  })

  it('reads a malformed id as missing, and an outage as a generic 500', async () => {
    const malformed = Object.assign(new Error('invalid input syntax for type uuid'), {
      code: '22P02',
    })
    expect((await boot(null, { lookupError: malformed })('x', serverCallHeaders())).status).toBe(
      404
    )

    const outage = await boot(null, {
      lookupError: new Error('connect ECONNREFUSED 10.0.0.5:5432'),
    })('inv-1', serverCallHeaders())
    expect(outage.status).toBe(500)
    expect(JSON.stringify(outage.payload)).not.toContain('ECONNREFUSED')
  })

  describe('the signed link an invoice email and its order carry', () => {
    const visitor = { host: 'localhost:3000' }
    const nowSeconds = (): number => Math.floor(Date.now() / 1000)

    /** The key as the route documents it, computed here on its own. */
    const accessKey = (invoiceId: string, expires: number, secret: string): string => {
      const key = createHmac('sha256', secret).update('teleport-invoice-link:v1').digest()
      const signature = createHmac('sha256', key)
        .update(invoiceId + '|' + String(expires))
        .digest('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
      return String(expires) + '.' + signature
    }

    /** The link the emitted assembly signs for an invoice. */
    const signedPathOf = (invoiceId: string): string => {
      const assembly = evaluateEmittedModule<{ signedInvoicePath: (id: string) => string }>(
        generateInvoiceAssemblyCode(SETTINGS),
        createInvoiceRouteRequire(SETTINGS, { dataAccess: {}, pdfGenerator: {} })
      )
      return assembly.signedInvoicePath(invoiceId)
    }

    afterEach(() => {
      delete process.env.NEXTAUTH_SECRET_PREVIOUS
    })

    it('opens its invoice for a visitor with no session, privately', async () => {
      const path = signedPathOf('inv-1')
      const access = path.split('?access=')[1]
      expect(path).toBe('/api/invoices/inv-1/pdf?access=' + access)
      const result = await boot(null)('inv-1', visitor, access)
      expect(result.status).toBe(200)
      expect(String(result.sent)).toBe('%PDF-1.4 invoice')
      expect(result.headers['Cache-Control']).toBe('private, no-store')
    })

    it('is signed for ' + String(INVOICE_LINK_VALID_DAYS) + ' days', async () => {
      const before = nowSeconds()
      const expires = Number(signedPathOf('inv-1').split('?access=')[1].split('.')[0])
      const days = INVOICE_LINK_VALID_DAYS * 24 * 3600
      expect(expires).toBeGreaterThanOrEqual(before + days)
      expect(expires).toBeLessThanOrEqual(nowSeconds() + days)
    })

    it('opens no other invoice, and a missing one answers as missing', async () => {
      const access = accessKey('inv-1', nowSeconds() + 3600, INVOICE_TEST_APP_SECRET)
      const other = await boot(null)('inv-2', visitor, access)
      expect(other.status).toBe(401)
      expect(other.lookups).toEqual([])

      const missing = await boot(null)(
        'inv-404',
        visitor,
        accessKey('inv-404', nowSeconds() + 3600, INVOICE_TEST_APP_SECRET)
      )
      expect(missing.status).toBe(404)
      expect(missing.sent).toBeNull()
    })

    it('refuses an expired, altered or foreign key exactly like no key', async () => {
      const valid = accessKey('inv-1', nowSeconds() + 3600, INVOICE_TEST_APP_SECRET)
      const altered = valid.slice(0, -1) + (valid.endsWith('A') ? 'B' : 'A')
      const longer = accessKey('inv-1', nowSeconds() + 7200, INVOICE_TEST_APP_SECRET).split('.')
      for (const access of [
        accessKey('inv-1', nowSeconds() - 1, INVOICE_TEST_APP_SECRET),
        altered,
        // A later expiry under the signature of an earlier one.
        longer[0] + '.' + valid.split('.')[1],
        accessKey('inv-1', nowSeconds() + 3600, 'another-site-secret'),
        '',
        'abc',
        [valid],
      ]) {
        const result = await boot(null)('inv-1', visitor, access)
        expect(result.status).toBe(401)
        expect(result.lookups).toEqual([])
        expect(result.sent).toBeNull()
      }
    })

    it('still opens a link signed before the app secret was rotated', async () => {
      const access = accessKey('inv-1', nowSeconds() + 3600, INVOICE_TEST_APP_SECRET)
      process.env.NEXTAUTH_SECRET = 'the-rotated-secret'
      process.env.NEXTAUTH_SECRET_PREVIOUS = INVOICE_TEST_APP_SECRET
      expect((await boot(null)('inv-1', visitor, access)).status).toBe(200)
    })

    it('signs and opens nothing while the app secret is still a placeholder', async () => {
      const placeholder = 'teleporthq.secrets.NEXTAUTH_SECRET'
      process.env.NEXTAUTH_SECRET = placeholder
      expect(signedPathOf('inv-1')).toBe('')
      const access = accessKey('inv-1', nowSeconds() + 3600, placeholder)
      expect((await boot(null)('inv-1', visitor, access)).status).toBe(401)
    })
  })
})
