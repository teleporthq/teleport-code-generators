import {
  displayTaxRate,
  generateStoreTaxHelperCode,
  resolveStoreTax,
  StoreTaxMode,
} from '../../src/utils/store-tax'
import {
  generateOrderLineTaxHelperCode,
  generateStorefrontTaxHelperCode,
  resolveStorefrontTaxRate,
} from '../../src/utils/storefront-tax'
import { UIDLInvoiceSettings } from '@teleporthq/teleport-types'

/**
 * The store tax rule — the ES5 copy the generated store runs
 * (`generateStoreTaxHelperCode`).
 *
 * ⚠️ The table below is SHARED with teleport-gui
 * `apps/gui/app/project-page/features/e-commerce/utils/store-tax/__tests__/store-tax-parity.spec.ts`,
 * which runs the same rows through the editor's TypeScript copy and through
 * `STORE_TAX_HELPERS`, the source baked into workflow scripts — the text this
 * copy carries verbatim. Three copies, one table: edit both tables or neither.
 */

interface BakedSettlement {
  goodsShown: number
  goodsDiscount: number
  goodsTax: number
  taxIncluded: number
  taxAdded: number
  taxTotal: number
  lineDiscounts: number[]
  lineTaxes: number[]
  buckets: Array<{ rate: number; included: boolean; base: number; tax: number }>
}

interface BakedStoreTaxApi {
  settle: (input: StoreTaxFixture['input']) => BakedSettlement
  shown: (
    storedUnit: number,
    rate: number,
    enteredWithTax: boolean,
    mode: StoreTaxMode,
    decimals?: number
  ) => { unit: number; included: boolean }
}

const loadBaked = (): BakedStoreTaxApi =>
  new Function(
    generateStoreTaxHelperCode() + '\nreturn { settle: __txSettle, shown: __txShownUnit };'
  )() as BakedStoreTaxApi

// ── SHARED PARITY TABLE (begin) ─────────────────────────────────────────────
// Byte-identical in teleport-gui `features/e-commerce/utils/store-tax/__tests__/store-tax-parity.spec.ts`
// and teleport-code-generators `packages/teleport-shared/__tests__/utils/store-tax.ts`.
// `shown` is the line total the shopper sees; `included` says that amount already
// contains its tax; `discount` is the discount engine's raw share of the order
// discounts for that line. Edit both tables or neither.
interface StoreTaxFixture {
  name: string
  input: {
    lines: Array<{ shown: number; rate: number; included: boolean; discount: number }>
    goodsDiscount: number
    shipping: { shown: number; rate: number; included: boolean } | null
    decimals?: number
  }
  expected: {
    goodsShown: number
    goodsDiscount: number
    goodsAfterDiscount: number
    goodsNet: number
    goodsNetAfterDiscount: number
    discountNet: number
    shippingShown: number
    shippingNet: number
    shippingTax: number
    goodsTax: number
    taxIncluded: number
    taxAdded: number
    taxTotal: number
    total: number
    lineDiscounts: number[]
    lineTaxes: number[]
    rateLabel: string
  }
}

interface ShownUnitFixture {
  name: string
  args: [number, number, boolean, StoreTaxMode, number?]
  expected: { unit: number; included: boolean }
}

const STORE_TAX_FIXTURES: StoreTaxFixture[] = [
  {
    name: 'shown-100pct-voucher',
    input: {
      lines: [{ shown: 12, rate: 20, included: true, discount: 12 }],
      goodsDiscount: 12,
      shipping: null,
    },
    expected: {
      goodsShown: 12,
      goodsDiscount: 12,
      goodsAfterDiscount: 0,
      goodsNet: 10,
      goodsNetAfterDiscount: 0,
      discountNet: 10,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 0,
      taxIncluded: 0,
      taxAdded: 0,
      taxTotal: 0,
      total: 0,
      lineDiscounts: [12],
      lineTaxes: [0],
      rateLabel: '20%',
    },
  },
  {
    name: 'shown-fixed-5',
    input: {
      lines: [{ shown: 12, rate: 20, included: true, discount: 5 }],
      goodsDiscount: 5,
      shipping: null,
    },
    expected: {
      goodsShown: 12,
      goodsDiscount: 5,
      goodsAfterDiscount: 7,
      goodsNet: 10,
      goodsNetAfterDiscount: 5.83,
      discountNet: 4.17,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 1.17,
      taxIncluded: 1.17,
      taxAdded: 0,
      taxTotal: 1.17,
      total: 7,
      lineDiscounts: [5],
      lineTaxes: [1.17],
      rateLabel: '20%',
    },
  },
  {
    name: 'checkout-fixed-5',
    input: {
      lines: [{ shown: 10, rate: 20, included: false, discount: 5 }],
      goodsDiscount: 5,
      shipping: null,
    },
    expected: {
      goodsShown: 10,
      goodsDiscount: 5,
      goodsAfterDiscount: 5,
      goodsNet: 10,
      goodsNetAfterDiscount: 5,
      discountNet: 5,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 1,
      taxIncluded: 0,
      taxAdded: 1,
      taxTotal: 1,
      total: 6,
      lineDiscounts: [5],
      lineTaxes: [1],
      rateLabel: '20%',
    },
  },
  {
    name: 'included-half-voucher',
    input: {
      lines: [{ shown: 12, rate: 20, included: true, discount: 6 }],
      goodsDiscount: 6,
      shipping: null,
    },
    expected: {
      goodsShown: 12,
      goodsDiscount: 6,
      goodsAfterDiscount: 6,
      goodsNet: 10,
      goodsNetAfterDiscount: 5,
      discountNet: 5,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 1,
      taxIncluded: 1,
      taxAdded: 0,
      taxTotal: 1,
      total: 6,
      lineDiscounts: [6],
      lineTaxes: [1],
      rateLabel: '20%',
    },
  },
  {
    name: 'checkout-delivery-taxed',
    input: {
      lines: [{ shown: 10, rate: 20, included: false, discount: 5 }],
      goodsDiscount: 5,
      shipping: { shown: 5, rate: 20, included: false },
    },
    expected: {
      goodsShown: 10,
      goodsDiscount: 5,
      goodsAfterDiscount: 5,
      goodsNet: 10,
      goodsNetAfterDiscount: 5,
      discountNet: 5,
      shippingShown: 5,
      shippingNet: 5,
      shippingTax: 1,
      goodsTax: 1,
      taxIncluded: 0,
      taxAdded: 2,
      taxTotal: 2,
      total: 12,
      lineDiscounts: [5],
      lineTaxes: [1],
      rateLabel: '20%',
    },
  },
  {
    name: 'shown-delivery-taxed',
    input: {
      lines: [{ shown: 12, rate: 20, included: true, discount: 5 }],
      goodsDiscount: 5,
      shipping: { shown: 6, rate: 20, included: true },
    },
    expected: {
      goodsShown: 12,
      goodsDiscount: 5,
      goodsAfterDiscount: 7,
      goodsNet: 10,
      goodsNetAfterDiscount: 5.83,
      discountNet: 4.17,
      shippingShown: 6,
      shippingNet: 5,
      shippingTax: 1,
      goodsTax: 1.17,
      taxIncluded: 2.17,
      taxAdded: 0,
      taxTotal: 2.17,
      total: 13,
      lineDiscounts: [5],
      lineTaxes: [1.17],
      rateLabel: '20%',
    },
  },
  {
    name: 'checkout-fixed-voucher-mixed-rates',
    input: {
      lines: [
        { shown: 10, rate: 20, included: false, discount: 5 },
        { shown: 10, rate: 10, included: false, discount: 5 },
      ],
      goodsDiscount: 10,
      shipping: null,
    },
    expected: {
      goodsShown: 20,
      goodsDiscount: 10,
      goodsAfterDiscount: 10,
      goodsNet: 20,
      goodsNetAfterDiscount: 10,
      discountNet: 10,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 1.5,
      taxIncluded: 0,
      taxAdded: 1.5,
      taxTotal: 1.5,
      total: 11.5,
      lineDiscounts: [5, 5],
      lineTaxes: [1, 0.5],
      rateLabel: '',
    },
  },
  {
    name: 'largest-remainder',
    input: {
      lines: [
        { shown: 3.33, rate: 20, included: false, discount: 0 },
        { shown: 3.33, rate: 20, included: false, discount: 0 },
        { shown: 3.33, rate: 20, included: false, discount: 0 },
      ],
      goodsDiscount: 0,
      shipping: null,
    },
    expected: {
      goodsShown: 9.99,
      goodsDiscount: 0,
      goodsAfterDiscount: 9.99,
      goodsNet: 9.99,
      goodsNetAfterDiscount: 9.99,
      discountNet: 0,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 2,
      taxIncluded: 0,
      taxAdded: 2,
      taxTotal: 2,
      total: 11.99,
      lineDiscounts: [0, 0, 0],
      lineTaxes: [0.67, 0.67, 0.66],
      rateLabel: '20%',
    },
  },
  {
    name: 'zero-decimal-jpy',
    input: {
      lines: [{ shown: 1000, rate: 10, included: false, discount: 333 }],
      goodsDiscount: 333,
      shipping: null,
      decimals: 0,
    },
    expected: {
      goodsShown: 1000,
      goodsDiscount: 333,
      goodsAfterDiscount: 667,
      goodsNet: 1000,
      goodsNetAfterDiscount: 667,
      discountNet: 333,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 67,
      taxIncluded: 0,
      taxAdded: 67,
      taxTotal: 67,
      total: 734,
      lineDiscounts: [333],
      lineTaxes: [67],
      rateLabel: '10%',
    },
  },
  {
    name: 'checkout-mixed-included-and-added',
    input: {
      lines: [
        { shown: 12, rate: 20, included: true, discount: 0 },
        { shown: 10, rate: 20, included: false, discount: 0 },
      ],
      goodsDiscount: 0,
      shipping: null,
    },
    expected: {
      goodsShown: 22,
      goodsDiscount: 0,
      goodsAfterDiscount: 22,
      goodsNet: 20,
      goodsNetAfterDiscount: 20,
      discountNet: 0,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 4,
      taxIncluded: 2,
      taxAdded: 2,
      taxTotal: 4,
      total: 24,
      lineDiscounts: [0, 0],
      lineTaxes: [2, 2],
      rateLabel: '20%',
    },
  },
  {
    name: 'pickup-percent-voucher-shown',
    input: {
      lines: [{ shown: 24, rate: 20, included: true, discount: 2.4 }],
      goodsDiscount: 2.4,
      shipping: null,
    },
    expected: {
      goodsShown: 24,
      goodsDiscount: 2.4,
      goodsAfterDiscount: 21.6,
      goodsNet: 20,
      goodsNetAfterDiscount: 18,
      discountNet: 2,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 3.6,
      taxIncluded: 3.6,
      taxAdded: 0,
      taxTotal: 3.6,
      total: 21.6,
      lineDiscounts: [2.4],
      lineTaxes: [3.6],
      rateLabel: '20%',
    },
  },
  {
    name: 'untaxed-store',
    input: {
      lines: [{ shown: 10, rate: 0, included: true, discount: 3 }],
      goodsDiscount: 3,
      shipping: { shown: 5, rate: 0, included: true },
    },
    expected: {
      goodsShown: 10,
      goodsDiscount: 3,
      goodsAfterDiscount: 7,
      goodsNet: 10,
      goodsNetAfterDiscount: 7,
      discountNet: 3,
      shippingShown: 5,
      shippingNet: 5,
      shippingTax: 0,
      goodsTax: 0,
      taxIncluded: 0,
      taxAdded: 0,
      taxTotal: 0,
      total: 12,
      lineDiscounts: [3],
      lineTaxes: [0],
      rateLabel: '',
    },
  },
  {
    name: 'free-shipping-waived',
    input: {
      lines: [{ shown: 10, rate: 20, included: false, discount: 0 }],
      goodsDiscount: 0,
      shipping: { shown: 0, rate: 20, included: false },
    },
    expected: {
      goodsShown: 10,
      goodsDiscount: 0,
      goodsAfterDiscount: 10,
      goodsNet: 10,
      goodsNetAfterDiscount: 10,
      discountNet: 0,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 2,
      taxIncluded: 0,
      taxAdded: 2,
      taxTotal: 2,
      total: 12,
      lineDiscounts: [0],
      lineTaxes: [2],
      rateLabel: '20%',
    },
  },
  {
    name: 'zero-raw-shares-weighted',
    input: {
      lines: [
        { shown: 10, rate: 20, included: false, discount: 0 },
        { shown: 30, rate: 20, included: false, discount: 0 },
      ],
      goodsDiscount: 4,
      shipping: null,
    },
    expected: {
      goodsShown: 40,
      goodsDiscount: 4,
      goodsAfterDiscount: 36,
      goodsNet: 40,
      goodsNetAfterDiscount: 36,
      discountNet: 4,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 7.2,
      taxIncluded: 0,
      taxAdded: 7.2,
      taxTotal: 7.2,
      total: 43.2,
      lineDiscounts: [1, 3],
      lineTaxes: [1.8, 5.4],
      rateLabel: '20%',
    },
  },
  {
    name: 'share-capped-at-line',
    input: {
      lines: [
        { shown: 2, rate: 20, included: false, discount: 4 },
        { shown: 20, rate: 20, included: false, discount: 1 },
      ],
      goodsDiscount: 5,
      shipping: null,
    },
    expected: {
      goodsShown: 22,
      goodsDiscount: 5,
      goodsAfterDiscount: 17,
      goodsNet: 22,
      goodsNetAfterDiscount: 17,
      discountNet: 5,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 3.4,
      taxIncluded: 0,
      taxAdded: 3.4,
      taxTotal: 3.4,
      total: 20.4,
      lineDiscounts: [2, 3],
      lineTaxes: [0, 3.4],
      rateLabel: '20%',
    },
  },
  {
    name: 'checkout-100pct-voucher',
    input: {
      lines: [{ shown: 10, rate: 20, included: false, discount: 10 }],
      goodsDiscount: 10,
      shipping: null,
    },
    expected: {
      goodsShown: 10,
      goodsDiscount: 10,
      goodsAfterDiscount: 0,
      goodsNet: 10,
      goodsNetAfterDiscount: 0,
      discountNet: 10,
      shippingShown: 0,
      shippingNet: 0,
      shippingTax: 0,
      goodsTax: 0,
      taxIncluded: 0,
      taxAdded: 0,
      taxTotal: 0,
      total: 0,
      lineDiscounts: [10],
      lineTaxes: [0],
      rateLabel: '20%',
    },
  },
  {
    name: 'checkout-100pct-voucher-delivery-taxed',
    input: {
      lines: [{ shown: 10, rate: 20, included: false, discount: 10 }],
      goodsDiscount: 10,
      shipping: { shown: 5, rate: 20, included: false },
    },
    expected: {
      goodsShown: 10,
      goodsDiscount: 10,
      goodsAfterDiscount: 0,
      goodsNet: 10,
      goodsNetAfterDiscount: 0,
      discountNet: 10,
      shippingShown: 5,
      shippingNet: 5,
      shippingTax: 1,
      goodsTax: 0,
      taxIncluded: 0,
      taxAdded: 1,
      taxTotal: 1,
      total: 6,
      lineDiscounts: [10],
      lineTaxes: [0],
      rateLabel: '20%',
    },
  },
]

const SHOWN_UNIT_FIXTURES: ShownUnitFixture[] = [
  {
    name: 'shown-grosses-up',
    args: [10, 20, false, 'shown'],
    expected: { unit: 12, included: true },
  },
  {
    name: 'checkout-stays-net',
    args: [10, 20, false, 'checkout'],
    expected: { unit: 10, included: false },
  },
  {
    name: 'entered-with-tax-kept',
    args: [12, 20, true, 'checkout'],
    expected: { unit: 12, included: true },
  },
  {
    name: 'per-unit-rounding',
    args: [19.99, 19, false, 'shown'],
    expected: { unit: 23.79, included: true },
  },
  {
    name: 'zero-decimal-gross',
    args: [1000, 10, false, 'shown', 0],
    expected: { unit: 1100, included: true },
  },
  {
    name: 'no-rate-unchanged',
    args: [10, 0, false, 'shown'],
    expected: { unit: 10, included: true },
  },
]
// ── SHARED PARITY TABLE (end) ───────────────────────────────────────────────

const project = (result: Record<string, unknown>, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((key) => [key, result[key]]))

describe('store tax settlement — generated store copy', () => {
  const baked = loadBaked()

  for (const fixture of STORE_TAX_FIXTURES) {
    it(fixture.name, () => {
      const result = baked.settle(fixture.input) as unknown as Record<string, unknown>
      expect(project(result, Object.keys(fixture.expected))).toEqual(fixture.expected)
    })
  }

  for (const fixture of SHOWN_UNIT_FIXTURES) {
    it(`shown unit: ${fixture.name}`, () => {
      expect(baked.shown(...fixture.args)).toEqual(fixture.expected)
    })
  }

  it('is bounded by the sentinels the GUI copy carries', () => {
    const lines = generateStoreTaxHelperCode().split('\n')
    expect(lines[0]).toBe('// store-tax helpers v1 (begin)')
    expect(lines[lines.length - 1]).toBe('// store-tax helpers (end)')
    expect(generateStoreTaxHelperCode()).not.toContain('`')
    expect(generateStoreTaxHelperCode()).not.toMatch(/=>/)
    expect(generateStoreTaxHelperCode()).not.toMatch(/\b(let|const)\s/)
  })
})

describe('store tax settlement — invariants over every row', () => {
  const baked = loadBaked()

  for (const fixture of STORE_TAX_FIXTURES) {
    it(`${fixture.name}: shares and line taxes add up`, () => {
      const result = baked.settle(fixture.input)
      const cents = (values: number[]) =>
        values.reduce((sum, value) => sum + Math.round(value * 100), 0)
      expect(cents(result.lineDiscounts)).toBe(Math.round(result.goodsDiscount * 100))
      expect(cents(result.lineTaxes)).toBe(Math.round(result.goodsTax * 100))
      expect(Math.round(result.taxTotal * 100)).toBe(
        Math.round(result.taxIncluded * 100) + Math.round(result.taxAdded * 100)
      )
      result.lineDiscounts.forEach((share, index) => {
        expect(share).toBeLessThanOrEqual(fixture.input.lines[index].shown)
      })
    })
  }
})

const settings = (fields: Partial<UIDLInvoiceSettings>): UIDLInvoiceSettings =>
  fields as unknown as UIDLInvoiceSettings

describe('resolveStoreTax', () => {
  it('reads a missing document as an untaxed store showing prices with their tax', () => {
    expect(resolveStoreTax(null)).toEqual({ rate: 0, mode: 'shown', taxDelivery: false })
    expect(resolveStoreTax(undefined)).toEqual({ rate: 0, mode: 'shown', taxDelivery: false })
  })

  it('reads a document written before the new fields as today', () => {
    expect(resolveStoreTax(settings({ defaultTaxRate: 20, taxIncludedInPrice: false }))).toEqual({
      rate: 20,
      mode: 'shown',
      taxDelivery: false,
    })
  })

  it('lets prices that include tax win over adding it at checkout', () => {
    expect(
      resolveStoreTax(
        settings({ defaultTaxRate: 20, taxIncludedInPrice: true, taxAddedAtCheckout: true })
      ).mode
    ).toBe('included')
  })

  it('reads the checkout mode and the delivery switch', () => {
    expect(
      resolveStoreTax(
        settings({ defaultTaxRate: 8.25, taxAddedAtCheckout: true, taxDeliveryFee: true })
      )
    ).toEqual({ rate: 8.25, mode: 'checkout', taxDelivery: true })
  })

  it('never returns a negative or non-numeric rate', () => {
    expect(resolveStoreTax(settings({ defaultTaxRate: -5 })).rate).toBe(0)
    expect(resolveStoreTax(settings({ defaultTaxRate: Number.NaN })).rate).toBe(0)
  })
})

describe('displayTaxRate', () => {
  it('adds the rate for display only when prices are shown with their tax', () => {
    expect(displayTaxRate({ rate: 20, mode: 'shown', taxDelivery: false })).toBe(20)
    expect(displayTaxRate({ rate: 20, mode: 'included', taxDelivery: false })).toBe(0)
    expect(displayTaxRate({ rate: 20, mode: 'checkout', taxDelivery: false })).toBe(0)
    expect(displayTaxRate({ rate: 0, mode: 'shown', taxDelivery: false })).toBe(0)
  })
})

describe('resolveStorefrontTaxRate', () => {
  it('is the display rate: 0 when the tax is added at checkout', () => {
    expect(
      resolveStorefrontTaxRate(settings({ defaultTaxRate: 19, taxAddedAtCheckout: true }))
    ).toBe(0)
  })

  it("keeps today's answer for every document without the new fields", () => {
    expect(resolveStorefrontTaxRate(settings({ defaultTaxRate: 19 }))).toBe(19)
    expect(
      resolveStorefrontTaxRate(settings({ defaultTaxRate: 19, taxIncludedInPrice: true }))
    ).toBe(0)
    expect(resolveStorefrontTaxRate(settings({ defaultTaxRate: -1 }))).toBe(0)
    expect(resolveStorefrontTaxRate(null)).toBe(0)
    expect(resolveStorefrontTaxRate(undefined)).toBe(0)
  })
})

describe('order-line helpers — a tax carrying the new snapshot keys', () => {
  const api = new Function(
    generateStorefrontTaxHelperCode(19) +
      generateOrderLineTaxHelperCode() +
      '\nreturn { grossAmountAt: grossAmountAt, paidAmountAt: paidAmountAt };'
  )() as {
    grossAmountAt: (amount: unknown, tax: unknown) => number
    paidAmountAt: (paid: unknown, net: unknown, tax: unknown) => number
  }

  it('ignores `mode` and `delivery`', () => {
    const plain = { rate: 19, included: false, decimals: 2 }
    const extended = { ...plain, mode: 'checkout', delivery: true }
    expect(api.grossAmountAt(19.99, extended)).toBe(api.grossAmountAt(19.99, plain))
    expect(api.grossAmountAt(19.99, extended)).toBe(23.79)
    expect(api.paidAmountAt(null, 100, extended)).toBe(api.paidAmountAt(null, 100, plain))
    expect(api.paidAmountAt('120.00', 100, extended)).toBe(120)
  })
})
