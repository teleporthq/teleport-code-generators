import { NodeHandlerGenerator, handlerToString } from '../types'

async function ecommerce_generate_invoice(config: any, context: any) {
  const baseUrl = (context && context.__baseUrl) || ''
  const orderId = config.orderId

  if (!orderId) {
    console.warn('[invoice-node] Refusing to call /api/invoices/generate: orderId is empty')
    return {
      invoiceId: '',
      invoiceNumber: '',
      pdfUrl: '',
      total: 0,
      status: 'failed',
      error: 'orderId is required',
    }
  }

  try {
    const payload: any = { orderId }
    if (config.sendEmail !== undefined) {
      payload.sendEmail = !!config.sendEmail
    }
    if (config.overrideCurrency) {
      payload.overrideCurrency = config.overrideCurrency
    }
    if (config.overrideTaxRate !== undefined && config.overrideTaxRate !== null) {
      payload.overrideTaxRate = Number(config.overrideTaxRate)
    }
    // The language of the storefront this run started on. The route prefers
    // the locale stamped on the order and only reads this when there is none.
    const runLocale = context && context.__locale
    if (typeof runLocale === 'string' && runLocale) {
      payload.locale = runLocale
    }

    const targetUrl = baseUrl + '/api/invoices/generate'
    console.info('[invoice-node] POST ' + targetUrl + ' payload=' + JSON.stringify(payload))

    // The route issues invoices only for the store itself: this node presents
    // the app secret, which only server code can read. The internal headers
    // carry the deployment-protection bypass for a self-call (see
    // internalRequestHeaders in runtime-utils).
    const __internalHeaders = (context && context.__internalHeaders) || {}
    const __env = (globalThis as any).process && (globalThis as any).process.env
    const response = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-data-secret': (__env && __env.NEXTAUTH_SECRET) || '',
        ...__internalHeaders,
      },
      body: JSON.stringify(payload),
    })

    if (!response.ok) {
      let errBody: any
      try {
        errBody = await response.json()
      } catch (_e) {
        errBody = {}
      }
      console.warn(
        '[invoice-node] /api/invoices/generate FAILED status=' +
          response.status +
          ' body=' +
          JSON.stringify(errBody)
      )
      return {
        invoiceId: '',
        invoiceNumber: '',
        pdfUrl: '',
        storageUrl: '',
        total: 0,
        status: 'failed',
        error: errBody.error || 'Invoice generation failed',
      }
    }

    const data = await response.json()
    // The invoice's link without its query: a signed link's key opens the
    // invoice, and a log line never carries it.
    console.info(
      '[invoice-node] /api/invoices/generate OK invoiceId=' +
        (data.invoiceId || '(missing)') +
        ' number=' +
        (data.invoiceNumber || '(missing)') +
        ' pdfUrl=' +
        (String(data.pdfUrl || '').split('?')[0] || '(missing)') +
        ' signedLink=' +
        (data.storageUrl ? 'yes' : 'no')
    )
    return {
      invoiceId: data.invoiceId || data.id || '',
      invoiceNumber: data.invoiceNumber || '',
      pdfUrl: data.pdfUrl || '',
      // The invoice's signed link, which opens it without a sign-in — empty
      // when the site has no app secret. Downstream nodes (e.g. the payment
      // webhook) should gate on a non-empty value before writing it onto the
      // order record.
      storageUrl: data.storageUrl || '',
      total: data.total || 0,
      status: data.status || 'generated',
    }
  } catch (err: unknown) {
    console.warn('[invoice-node] /api/invoices/generate threw: ' + ((err as Error).message || err))
    return {
      invoiceId: '',
      invoiceNumber: '',
      pdfUrl: '',
      storageUrl: '',
      total: 0,
      status: 'failed',
      error: (err as Error).message,
    }
  }
}

export const ecommerceGenerateInvoice: NodeHandlerGenerator = {
  nodeType: 'ecommerce-generate-invoice',
  executionEnv: 'server',
  generateHandler(): string {
    return handlerToString(ecommerce_generate_invoice)
  },
}
