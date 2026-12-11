import type { UIDLInvoiceSettings } from '@teleporthq/teleport-types'
import {
  generateInvoiceGenerateRouteCode,
  generateInvoiceRegenerateRouteCode,
} from '../src/invoice/api-routes-code'
import {
  INVOICE_TEST_APP_SECRET,
  createInvoiceRouteRequire,
  evaluateEmittedModule,
  serverCallHeaders,
} from './_helpers/load-invoice-route'

/**
 * An invoice carries its buyer's name, address and what they bought. Its PDF
 * is kept in the store's database and, when runtime storage is set up, as a
 * PRIVATE copy there: the link an invoice keeps is the store's own
 * `/api/invoices/<id>/pdf`, which serves the buyer, an admin or the store's
 * server code only. The order links the same route with a signed key, which
 * opens this one invoice without a sign-in. No route writes, answers or logs a
 * storage address, and no log line carries the key.
 *
 * The routes that issue and rebuild invoices act only for the site's own pages
 * (or its server code): a sibling site's page cannot have a signed-in admin's
 * browser issue or rebuild one.
 *
 * Executed against the emitted routes and the real emitted assembly.
 */

type Row = Record<string, unknown>

const SETTINGS = {
  invoicePrefix: 'INV-',
  defaultTaxRate: 0,
  taxIncludedInPrice: false,
  companyDetails: {},
  template: { document: null as unknown },
  tables: { invoicesTable: 'teleport_invoices', invoiceItemsTable: 'teleport_invoice_items' },
  emailDelivery: { enabled: false },
} as unknown as UIDLInvoiceSettings

const ORDER: Row = {
  id: 'order-1',
  order_number: 'ORD-7',
  currency: 'EUR',
  total_amount: 100,
  billing_name: 'Buyer Name',
  billing_email: 'buyer@example.com',
  payment_method: 'stripe',
}
const ORDER_ITEMS: Row[] = [
  { product_id: 'p1', product_name: 'Lamp', quantity: 2, unit_price: 50, total_price: 100 },
]
const INVOICE: Row = {
  id: 'inv-1',
  invoice_number: 'INV-0004',
  status: 'issued',
  order_id: 'order-1',
  customer_name: 'Buyer Name',
  pdf_storage_key: 'old-file',
}

const PUBLIC_ADDRESS = 'https://storage.googleapis.com/runtime-storage-v1/proj/f/INV.pdf'

/** The invoice's route with its signed key: `<expiry seconds>.<base64url HMAC-SHA256>`. */
const signedLink = (invoiceId: unknown): RegExp =>
  new RegExp('^/api/invoices/' + String(invoiceId) + '/pdf\\?access=[0-9]+\\.[A-Za-z0-9_-]{43}$')
const ADMIN = { sub: 'u1', id: 'u1', role: 'admin' }
const SITE = 'shop.teleporthq.app'
const SIBLING = 'https://other.teleporthq.app'

interface Run {
  status: number
  payload: Row
  updates: Array<{ id: string; fields: Row }>
  stored: unknown[][]
  links: unknown[][]
  orderMirror: unknown[][]
  uploads: Array<Record<string, string>>
  deletes: string[]
  reads: string[]
  logs: string
}

const STORAGE_ENV: Record<string, string> = {
  RUNTIME_STORAGE_URL: 'https://storage.test',
  RUNTIME_STORAGE_API_KEY: 'key',
  RUNTIME_STORAGE_PROJECT_ID: 'proj',
  NEXTAUTH_SECRET: INVOICE_TEST_APP_SECRET,
  TELEPORT_DB_CONNECTION_STRING: 'postgres://db.test/store',
}

/** The fields of the multipart form the upload sends; the file part is named only. */
class RecordingFormData {
  public fields: Record<string, string> = {}
  public append(name: string, value: unknown): void {
    this.fields[name] = typeof value === 'string' ? value : '<file>'
  }
}

async function call(
  route: 'generate' | 'regenerate',
  headers: Record<string, string>,
  token: Row | null = ADMIN
): Promise<Run> {
  const run: Run = {
    status: 0,
    payload: {},
    updates: [],
    stored: [],
    links: [],
    orderMirror: [],
    uploads: [],
    deletes: [],
    reads: [],
    logs: '',
  }
  const dataAccess = {
    getInvoiceById: async (id: string) => {
      run.reads.push('invoice:' + id)
      return id === INVOICE.id ? INVOICE : null
    },
    getOrderWithItems: async (orderId: string) => {
      run.reads.push('order:' + orderId)
      return orderId === ORDER.id ? { order: ORDER, items: ORDER_ITEMS } : null
    },
    reserveInvoice: async (invoiceData: Row) => {
      invoiceData.invoiceNumber = 'INV-0009'
      return { invoice: invoiceData, created: true }
    },
    storeInvoicePdf: async (...args: unknown[]) => {
      run.stored.push(args)
      return { firstPdf: true }
    },
    replaceInvoice: async (_id: string, invoiceData: Row) => invoiceData,
    updateInvoice: async (id: string, fields: Row) => {
      run.updates.push({ id, fields })
      return fields
    },
    linkOrderToInvoice: async (...args: unknown[]) => {
      run.links.push(args)
      return true
    },
  }
  const pdfGenerator = {
    generateInvoicePdf: async () => Buffer.from('%PDF-1.4 invoice'),
    COMPANY_DETAILS: {},
  }
  const pg = {
    Client: class {
      public async connect(): Promise<void> {
        return
      }
      public async query(_sql: string, params: unknown[]): Promise<void> {
        run.orderMirror.push(params)
      }
      public async end(): Promise<void> {
        return
      }
    },
  }
  const source =
    route === 'generate'
      ? generateInvoiceGenerateRouteCode(SETTINGS)
      : generateInvoiceRegenerateRouteCode(SETTINGS)
  const handler = evaluateEmittedModule<(req: unknown, res: unknown) => Promise<void>>(
    source,
    createInvoiceRouteRequire(SETTINGS, {
      dataAccess,
      pdfGenerator,
      modules: { pg, 'next-auth/jwt': { getToken: async () => token } },
    })
  )

  const runtime = globalThis as unknown as Record<string, unknown>
  const saved = { fetch: runtime.fetch, Blob: runtime.Blob, FormData: runtime.FormData }
  const savedEnv: Record<string, string | undefined> = {}
  Object.keys(STORAGE_ENV).forEach((key) => {
    savedEnv[key] = process.env[key]
    process.env[key] = STORAGE_ENV[key]
  })
  runtime.Blob = saved.Blob || class {}
  runtime.FormData = RecordingFormData
  runtime.fetch = async (url: string, init: { method?: string; body?: RecordingFormData }) => {
    if (String(url).endsWith('/api/runtime-storage/upload')) {
      run.uploads.push({ ...(init.body as RecordingFormData).fields })
      return {
        ok: true,
        status: 200,
        json: async () => ({ files: [{ id: 'new-file', url: PUBLIC_ADDRESS }] }),
      }
    }
    if (init.method === 'DELETE') {
      run.deletes.push(String(url))
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  const lines: unknown[][] = []
  const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args)
    })
  )
  const res = {
    status(code: number) {
      run.status = code
      return res
    },
    json(value: Row) {
      run.payload = value
      return res
    },
    setHeader() {
      return res
    },
  }
  try {
    await handler(
      {
        method: 'POST',
        query: { id: 'inv-1' },
        headers,
        body: { orderId: 'order-1' },
      },
      res
    )
  } finally {
    spies.forEach((spy) => spy.mockRestore())
    runtime.fetch = saved.fetch
    runtime.Blob = saved.Blob
    runtime.FormData = saved.FormData
    Object.keys(savedEnv).forEach((key) => {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    })
  }
  run.logs = JSON.stringify(lines)
  return run
}

const fromTheSite = (): Record<string, string> => ({
  host: SITE,
  origin: 'https://' + SITE,
  cookie: '__Host-next-auth.session-token=signed',
})

describe('a new invoice is stored privately and linked through the store', () => {
  it('issues it with a private copy; the invoice keeps the protected route, its order the signed link', async () => {
    const run = await call('generate', serverCallHeaders(), null)
    expect(run.status).toBe(200)
    const route = '/api/invoices/' + String(run.payload.invoiceId) + '/pdf'

    expect(run.uploads).toEqual([{ file: '<file>', folder: 'invoices', private: 'true' }])
    expect(run.stored[0][2]).toBe(route)
    expect(run.updates).toEqual([
      { id: run.payload.invoiceId, fields: { pdf_storage_key: 'new-file' } },
    ])
    expect(run.orderMirror).toHaveLength(1)
    expect(run.orderMirror[0][2]).toEqual(expect.stringMatching(signedLink(run.payload.invoiceId)))
    // The payment webhook writes the answer onto the order: the signed link.
    expect(run.payload.pdfUrl).toEqual(expect.stringMatching(signedLink(run.payload.invoiceId)))
    expect(run.payload.storageUrl).toBe(run.payload.pdfUrl)
    expect(run.logs).not.toContain(PUBLIC_ADDRESS)
    expect(run.logs).not.toContain('access=')
  })

  it('rebuilds it with a private copy, links the signed route and keeps the copy it supersedes', async () => {
    const run = await call('regenerate', fromTheSite())
    expect(run.status).toBe(200)

    expect(run.uploads).toEqual([{ file: '<file>', folder: 'invoices', private: 'true' }])
    expect(run.links).toEqual([
      ['order-1', 'inv-1', 'INV-0004', expect.stringMatching(signedLink('inv-1'))],
    ])
    expect(run.updates).toEqual([{ id: 'inv-1', fields: { pdf_storage_key: 'new-file' } }])
    // An older invoice's copy is public and its address is in emails already
    // sent: a regeneration never deletes it.
    expect(run.deletes).toEqual([])
    expect(run.payload.pdfUrl).toBe('/api/invoices/inv-1/pdf')
    expect(run.logs).not.toContain(PUBLIC_ADDRESS)
    expect(run.logs).not.toContain('access=')
  })
})

describe('invoices are issued and rebuilt only from the site itself', () => {
  const sibling = (extra: Record<string, string> = {}): Record<string, string> => ({
    host: SITE,
    origin: SIBLING,
    cookie: '__Host-next-auth.session-token=signed',
    ...extra,
  })

  it.each(['generate', 'regenerate'] as const)(
    "%s refuses a signed-in admin's browser sent by another site, before reading anything",
    async (route) => {
      for (const headers of [
        sibling(),
        { host: SITE, 'sec-fetch-site': 'same-site', cookie: 'x=1' },
        { host: SITE, origin: 'null', cookie: 'x=1' },
      ]) {
        const run = await call(route, headers)
        expect(run.status).toBe(403)
        expect(run.reads).toEqual([])
        expect(run.uploads).toEqual([])
      }
    }
  )

  it.each(['generate', 'regenerate'] as const)(
    "%s still serves the site's own admin page",
    async (route) => {
      const run = await call(route, fromTheSite())
      expect(run.status).toBe(200)
      expect(run.payload.success).toBe(true)
    }
  )

  it("still issues for the store's own server code, which names no page", async () => {
    const run = await call('generate', serverCallHeaders(), null)
    expect(run.status).toBe(200)
  })
})
