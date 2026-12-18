/* tslint:disable:function-constructor */
import { generateInvoiceAssemblyCode } from '../src/invoice/invoice-assembly-code'
import { generatePdfGeneratorCode } from '../src/invoice/pdf-generator-code'
import type { UIDLInvoiceSettings } from '@teleporthq/teleport-types'
import { evaluateEmittedModule } from './_helpers/load-invoice-route'

/**
 * The invoice is shown in NET terms in every price mode, and its rows add up:
 *
 *   Subtotal (net, before discounts) − Discount (net) = Subtotal after discounts
 *   Subtotal after discounts + Tax + Delivery = Total
 *
 * Tax is worked out AFTER discounts. An order placed before checkout recorded
 * its tax (no `tax_mode`) takes the corrected legacy path: on a store showing
 * prices with tax, the stored discount is in GROSS terms, so the taxable gross
 * is `Σ gross lines − discount` and net and tax are extracted from it. An order
 * that recorded its tax (`tax_mode`, `tax_total`, the line's tax after its
 * `order_discount_share`) is printed from that record.
 *
 * Every figure below comes from the EMITTED assembly and renderer, run.
 */

type Row = Record<string, unknown>

const settingsWith = (over: Partial<UIDLInvoiceSettings>): UIDLInvoiceSettings =>
  ({
    invoicePrefix: 'INV-',
    defaultTaxRate: 0,
    showDiscount: false,
    taxIncludedInPrice: false,
    companyDetails: {},
    template: { document: null as unknown },
    tables: { invoicesTable: 'teleport_invoices', invoiceItemsTable: 'teleport_invoice_items' },
    emailDelivery: { enabled: false },
    ...over,
  } as unknown as UIDLInvoiceSettings)

// "Tax shown in prices" (formerly "Added on top"), 20%.
const SHOWN = settingsWith({ defaultTaxRate: 20 })
// "Prices include tax", 20%.
const INCLUDED = settingsWith({ defaultTaxRate: 20, taxIncludedInPrice: true })
// "Tax added at checkout", 20%.
const CHECKOUT = settingsWith({ defaultTaxRate: 20, taxAddedAtCheckout: true })

interface AssemblyModule {
  assembleInvoiceData: (body: Row, order: Row | null, items: Row[]) => Row
}

function loadAssembly(settings: UIDLInvoiceSettings): AssemblyModule {
  const stubRequire = ((id: string) => {
    if (id.indexOf('data-access') !== -1) {
      return {}
    }
    if (id.indexOf('pdf-generator') !== -1) {
      return { COMPANY_DETAILS: {} }
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(id)
  }) as unknown as NodeRequire
  return evaluateEmittedModule<AssemblyModule>(generateInvoiceAssemblyCode(settings), stubRequire)
}

interface PdfGeneratorModule {
  buildInvoiceDataScope: (invoiceData: Row) => {
    invoiceData: { Invoice: Record<string, string>; Products: Array<Record<string, string>> }
  }
  buildInvoiceHtml: (invoiceData: Row) => string
  replacePlaceholders: (template: string, data: Row) => string
  buildDataContext: (invoiceData: Row) => Row
}

function loadPdfGenerator(settings: UIDLInvoiceSettings): PdfGeneratorModule {
  const code = generatePdfGeneratorCode(settings, null, null)
  const moduleObject = { exports: {} as Record<string, unknown> }
  new Function('require', 'module', 'exports', `${code}; return module.exports;`)(
    require,
    moduleObject,
    moduleObject.exports
  )
  return moduleObject.exports as unknown as PdfGeneratorModule
}

const ORDER_ID = 'order-1'

const assemble = (settings: UIDLInvoiceSettings, order: Row, items: Row[]): Row =>
  loadAssembly(settings).assembleInvoiceData(
    { orderId: ORDER_ID },
    { id: ORDER_ID, currency: 'USD', ...order },
    items
  )

const cents = (n: unknown) => Math.round(Number(n) * 100)

/** The five summary rows as the invoice prints them, and that they add up. */
function expectRows(
  invoice: Row,
  rows: { subtotal: number; discount: number; after: number; tax: number; total: number }
) {
  expect(invoice.subtotal).toBe(rows.subtotal)
  expect(invoice.discountAmount).toBe(rows.discount)
  expect(invoice.subtotalAfterDiscount).toBe(rows.after)
  expect(invoice.taxAmount).toBe(rows.tax)
  expect(invoice.total).toBe(rows.total)
  // Subtotal − Discount = Subtotal after discounts; + Tax + Delivery = Total.
  expect(cents(invoice.subtotal) - cents(invoice.discountAmount)).toBe(
    cents(invoice.subtotalAfterDiscount)
  )
  expect(
    cents(invoice.subtotalAfterDiscount) + cents(invoice.taxAmount) + cents(invoice.shippingAmount)
  ).toBe(cents(invoice.total))
  for (const key of ['subtotal', 'discountAmount', 'subtotalAfterDiscount', 'taxAmount', 'total']) {
    expect(Number(invoice[key])).toBeGreaterThanOrEqual(0)
  }
}

// One $10 (net) product on a store taxing 20%: shoppers saw $12.00.
const MUG_LEGACY: Row = {
  product_id: 'p1',
  product_name: 'Mug',
  quantity: 1,
  unit_price: 10,
  total_price: 10,
}

describe('invoice — legacy order on a store that shows prices with tax (D1)', () => {
  it('voucher-100pct-added-on-top: a free order prints 0.00 everywhere, never a negative row', () => {
    const invoice = assemble(SHOWN, { discount_amount: 12, total_amount: 0 }, [MUG_LEGACY])
    expectRows(invoice, { subtotal: 10, discount: 10, after: 0, tax: 0, total: 0 })
    expect(invoice.hasDiscount).toBe(true)
    expect(invoice.hasSubtotalAfterDiscount).toBe(true)
    expect(invoice.amountDue).toBe(0)
    // The line's VAT is the tax after its share of the voucher.
    expect((invoice.items as Row[])[0].taxAmount).toBe(0)
  })

  it('fixed-5-added-on-top: tax comes off the 7.00 that was charged', () => {
    const invoice = assemble(SHOWN, { discount_amount: 5, total_amount: 7 }, [MUG_LEGACY])
    expectRows(invoice, { subtotal: 10, discount: 4.17, after: 5.83, tax: 1.17, total: 7 })
    expect((invoice.items as Row[])[0].taxAmount).toBe(1.17)
  })

  it('reads the price a line recorded it was paid, at the rate it recorded', () => {
    // The store has since moved to 25%: the record of the line still says 20%.
    const invoice = assemble(
      settingsWith({ defaultTaxRate: 25 }),
      { discount_amount: 5, total_amount: 7 },
      [{ ...MUG_LEGACY, unit_price_paid: '12.00', total_price_paid: '12.00', tax_rate: '20' }]
    )
    expectRows(invoice, { subtotal: 10, discount: 4.17, after: 5.83, tax: 1.17, total: 7 })
  })

  it('leaves an order without a discount as it was', () => {
    const invoice = assemble(SHOWN, { total_amount: 12 }, [MUG_LEGACY])
    expectRows(invoice, { subtotal: 10, discount: 0, after: 10, tax: 2, total: 12 })
    expect(invoice.hasDiscount).toBe(false)
    expect(invoice.hasSubtotalAfterDiscount).toBe(false)
  })

  it('prices a line at its shown unit price times the quantity, as it was charged', () => {
    // 19.99 net at 19% is shown at 23.79; three cost 71.37, not 59.97 × 1.19.
    const invoice = assemble(settingsWith({ defaultTaxRate: 19 }), { total_amount: 71.37 }, [
      {
        product_id: 'p2',
        product_name: 'Beans',
        quantity: 3,
        unit_price: 19.99,
        total_price: 59.97,
      },
    ])
    expect(invoice.total).toBe(71.37)
    expect(cents(invoice.subtotal) + cents(invoice.taxAmount)).toBe(7137)
  })

  it('keeps the delivery fee untaxed and on top, as a legacy order charged it', () => {
    const invoice = assemble(
      SHOWN,
      { discount_amount: 5, shipping_amount: 4.5, total_amount: 11.5 },
      [MUG_LEGACY]
    )
    expectRows(invoice, { subtotal: 10, discount: 4.17, after: 5.83, tax: 1.17, total: 11.5 })
    expect(invoice.shippingAmount).toBe(4.5)
  })
})

describe('invoice — legacy order on a store whose prices include tax (D10)', () => {
  it('a $12 product with a $6 voucher prints 10.00, −5.00, 5.00, 1.00, 6.00', () => {
    const invoice = assemble(INCLUDED, { discount_amount: 6, total_amount: 6 }, [
      { product_id: 'p1', product_name: 'Mug', quantity: 1, unit_price: 12, total_price: 12 },
    ])
    expectRows(invoice, { subtotal: 10, discount: 5, after: 5, tax: 1, total: 6 })
  })

  it('splits the voucher and the automatic share in the same net terms', () => {
    const invoice = assemble(
      INCLUDED,
      { discount_amount: 6, automatic_discount_amount: 1.2, voucher_code: 'SAVE', total_amount: 6 },
      [{ product_id: 'p1', product_name: 'Mug', quantity: 1, unit_price: 12, total_price: 12 }]
    )
    expect(invoice.discountAmount).toBe(5)
    expect(invoice.voucherDiscountAmount).toBe(4)
    expect(invoice.automaticDiscountAmount).toBe(1)
  })
})

describe('invoice — an order that recorded its tax', () => {
  it('a checkout order prints 10, −5, 5, 1, 6', () => {
    const invoice = assemble(
      CHECKOUT,
      {
        tax_mode: 'checkout',
        discount_amount: '5.00',
        tax_amount: '1.00',
        tax_total: '1.00',
        shipping_amount: '0.00',
        shipping_tax_amount: '0.00',
        total_amount: '6.00',
      },
      [
        {
          ...MUG_LEGACY,
          unit_price_paid: '10.00',
          total_price_paid: '10.00',
          tax_rate: '20',
          tax_included: false,
          tax_amount: '1.00',
          order_discount_share: '5.00',
        },
      ]
    )
    expectRows(invoice, { subtotal: 10, discount: 5, after: 5, tax: 1, total: 6 })
    expect(invoice.taxRate).toBe(20)
    expect(invoice.taxIncludedInPrice).toBe(false)
    expect((invoice.items as Row[])[0].taxAmount).toBe(1)
  })

  it('a checkout order with taxed delivery shows the delivery before tax and its tax in Tax', () => {
    const invoice = assemble(
      CHECKOUT,
      {
        tax_mode: 'checkout',
        discount_amount: 5,
        tax_amount: 2,
        tax_total: 2,
        shipping_amount: 5,
        shipping_tax_amount: 1,
        total_amount: 12,
      },
      [
        {
          ...MUG_LEGACY,
          unit_price_paid: 10,
          total_price_paid: 10,
          tax_rate: 20,
          tax_amount: 1,
          order_discount_share: 5,
        },
      ]
    )
    expectRows(invoice, { subtotal: 10, discount: 5, after: 5, tax: 2, total: 12 })
    expect(invoice.shippingAmount).toBe(5)
  })

  it('a shown-prices order with taxed delivery prints the delivery net', () => {
    // 12.00 shown, $5 voucher, delivery 6.00 with 1.00 tax inside.
    const invoice = assemble(
      SHOWN,
      {
        tax_mode: 'shown',
        discount_amount: 5,
        tax_amount: 1.17,
        tax_total: 2.17,
        shipping_amount: 6,
        shipping_tax_amount: 1,
        total_amount: 13,
      },
      [
        {
          ...MUG_LEGACY,
          unit_price_paid: 12,
          total_price_paid: 12,
          tax_rate: 20,
          tax_amount: 1.17,
          order_discount_share: 5,
        },
      ]
    )
    expectRows(invoice, { subtotal: 10, discount: 4.17, after: 5.83, tax: 2.17, total: 13 })
    expect(invoice.shippingAmount).toBe(5)
  })

  it('takes each line VAT from the record, so the column adds up to the Tax row', () => {
    // A fixed 10 voucher over two lines at 20% and 10%, added at checkout.
    const invoice = assemble(
      CHECKOUT,
      {
        tax_mode: 'checkout',
        discount_amount: 10,
        tax_amount: 1.5,
        tax_total: 1.5,
        total_amount: 11.5,
      },
      [
        {
          product_id: 'a',
          product_name: 'A',
          quantity: 1,
          unit_price: 10,
          total_price: 10,
          total_price_paid: 10,
          tax_rate: 20,
          tax_amount: 1,
          order_discount_share: 5,
        },
        {
          product_id: 'b',
          product_name: 'B',
          quantity: 1,
          unit_price: 10,
          total_price: 10,
          total_price_paid: 10,
          tax_rate: 10,
          tax_amount: 0.5,
          order_discount_share: 5,
        },
      ]
    )
    expectRows(invoice, { subtotal: 20, discount: 10, after: 10, tax: 1.5, total: 11.5 })
    const items = invoice.items as Row[]
    expect(items.map((item) => item.taxAmount)).toEqual([1, 0.5])
    expect(items.map((item) => item.taxRate)).toEqual([20, 10])
  })

  it('a free order in every mode prints 0.00 and no negative row', () => {
    const line = {
      ...MUG_LEGACY,
      total_price_paid: 12,
      tax_rate: 20,
      tax_amount: 0,
      order_discount_share: 12,
    }
    for (const mode of ['included', 'shown']) {
      const invoice = assemble(
        mode === 'included' ? INCLUDED : SHOWN,
        { tax_mode: mode, discount_amount: 12, tax_amount: 0, tax_total: 0, total_amount: 0 },
        [mode === 'included' ? { ...line, unit_price: 12, total_price: 12 } : line]
      )
      expectRows(invoice, { subtotal: 10, discount: 10, after: 0, tax: 0, total: 0 })
    }
  })
})

describe('invoice template data — the rows the template binds', () => {
  const pdfGenerator = loadPdfGenerator(SHOWN)

  it('publishes Subtotal after discounts and the flag its row is gated on', () => {
    const invoice = assemble(SHOWN, { discount_amount: 5, total_amount: 7 }, [MUG_LEGACY])
    const { Invoice, Products } = pdfGenerator.buildInvoiceDataScope(invoice).invoiceData
    expect(Invoice.subtotal).toBe('$10.00')
    expect(Invoice.discountAmount).toBe('$4.17')
    expect(Invoice.subtotalAfterDiscount).toBe('$5.83')
    expect(Invoice.hasSubtotalAfterDiscount).toBe('true')
    expect(Invoice.taxAmount).toBe('$1.17')
    expect(Invoice.hasTax).toBe('true')
    expect(Invoice.total).toBe('$7.00')
    // The VAT column is the line's tax after its share of the voucher.
    expect(Products[0].lineVatAmount).toBe('$1.17')
    expect(Products[0].unitPriceNet).toBe('$10.00')
  })

  it('hides the row of an invoice without a discount', () => {
    const invoice = assemble(SHOWN, { total_amount: 12 }, [MUG_LEGACY])
    const { Invoice } = pdfGenerator.buildInvoiceDataScope(invoice).invoiceData
    expect(Invoice.hasSubtotalAfterDiscount).toBe('false')
    expect(Invoice.subtotalAfterDiscount).toBe('$10.00')
  })

  it('falls back to Subtotal − Discount for an invoice assembled before the row existed', () => {
    const { Invoice } = pdfGenerator.buildInvoiceDataScope({
      subtotal: 100,
      discountAmount: 25,
      taxAmount: 0,
      total: 75,
      items: [],
    }).invoiceData
    expect(Invoice.subtotalAfterDiscount).toBe('$75.00')
    expect(Invoice.hasSubtotalAfterDiscount).toBe('true')
  })

  it('prints the rows in order on the fallback invoice', () => {
    const invoice = assemble(
      SHOWN,
      { discount_amount: 5, shipping_amount: 4.5, total_amount: 11.5 },
      [MUG_LEGACY]
    )
    const html = pdfGenerator.buildInvoiceHtml(invoice)
    const order = [
      '<span>Subtotal</span><span>$10.00</span>',
      '<span>Discount</span><span>−$4.17</span>',
      '<span>Subtotal after discounts</span><span>$5.83</span>',
      '<span>VAT</span><span>$1.17</span>',
      '<span>Delivery</span><span>$4.50</span>',
      '<span>Total</span><span>$11.50</span>',
    ].map((row) => html.indexOf(row))
    expect(order.every((position) => position !== -1)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('fills {{subtotalAfterDiscount}} in the email and drops its line without a discount', () => {
    const discounted = assemble(SHOWN, { discount_amount: 5, total_amount: 7 }, [MUG_LEGACY])
    const body = '<p>After discounts {{subtotalAfterDiscount}}</p><p>Total {{totalAmount}}</p>'
    expect(pdfGenerator.replacePlaceholders(body, pdfGenerator.buildDataContext(discounted))).toBe(
      '<p>After discounts $5.83</p><p>Total $7.00</p>'
    )

    const full = assemble(SHOWN, { total_amount: 12 }, [MUG_LEGACY])
    expect(pdfGenerator.replacePlaceholders(body, pdfGenerator.buildDataContext(full))).toBe(
      '<p>Total $12.00</p>'
    )
  })
})
