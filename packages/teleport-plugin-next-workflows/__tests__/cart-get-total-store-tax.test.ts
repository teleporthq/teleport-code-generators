/* tslint:disable:no-eval */
import { cartGetTotal } from '../src/nodes/cart/cart-get-total'
import { resolveHandlerEntryName } from '../src/nodes/types'

/**
 * Store taxes: tax is worked out AFTER discounts, in one of three price modes
 * (`included`, `shown`, `checkout`), with an optional taxed delivery fee. The
 * provider mirrors the mode into `workflow_cart_settings.taxConfig`, and
 * `cart-get-total` settles the order with the shared `__txSettle` rule twice:
 * `settlement` for a delivered order, `pickupSettlement` for a collected one.
 *
 * Every field the handler had before keeps its meaning, because baked
 * place-order scripts read them: `subtotal` stays NET, `tax` the added tax
 * before discounts, `total` the shown goods. The one figure that follows the
 * settlement is the delivery total the summary compares against
 * (`displayedAmountDue`), and only where the new settings change it.
 *
 * The baskets are the design's (§2, §6): one $10 product at 20%, a $5 or 100%
 * voucher, a $5 delivery fee.
 */

function evalHandler(code: string): any {
  return eval('(' + code + ')')
}

const runHandler = async () => evalHandler(cartGetTotal.generateHandler())()

function mount(storage: Record<string, unknown>, fields: Record<string, string> = {}): void {
  const store: Record<string, string> = {}
  for (const key of Object.keys(storage)) {
    const value = storage[key]
    store[key] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  ;(global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
  }
  ;(global as any).document = {
    querySelector: (selector: string) => {
      const match = /^\[name="([^"]+)"\]$/.exec(selector)
      const name = match ? match[1] : ''
      return name in fields ? { value: fields[name] } : null
    },
  }
}

afterEach(() => {
  delete (global as any).localStorage
  delete (global as any).document
})

type Mode = 'included' | 'shown' | 'checkout'
const MODES: Mode[] = ['included', 'shown', 'checkout']

// What the provider mirrors: the display rate as before, plus the store rate,
// the mode and the delivery switch.
const taxConfigFor = (mode: Mode, delivery = false) => ({
  storefrontTaxRate: mode === 'shown' ? 20 : 0,
  rate: 20,
  included: mode === 'included',
  mode,
  delivery,
})

const TEN = [{ id: 'l1', productId: 'p1', price: 10, quantity: 1 }]

const voucher = (type: 'fixed' | 'percentage', value: number) => ({
  id: 'v1',
  code: 'SAVE',
  discount_type: type,
  discount_value: value,
  applies_to_all_products: true,
  product_ids: [],
})

const DELIVERY_FIVE = {
  deliveryPrice: 5,
  freeDeliveryEnabled: false,
  freeDeliveryThreshold: 0,
  deliveryEnabled: true,
  storePickupEnabled: true,
}

const ENGINE = { enabled: true, automaticDiscounts: false, rows: null, customer: null }

const NO_SHIPPING = { shippingShown: 0, shippingNet: 0, shippingTax: 0 }

const MIXED_CART = [
  { id: 'l1', productId: 'p1', price: 19.99, quantity: 3 },
  { id: 'l2', productId: 'p2', price: 5.5, quantity: 1 },
]
const FIVE_OFF = {
  id: 'v5',
  code: 'FIVE',
  discount_type: 'fixed',
  discount_value: 5,
  applies_to_all_products: true,
  product_ids: [],
}
const TEN_OFF_PERCENT = { ...FIVE_OFF, discount_type: 'percentage', discount_value: 10 }
const TEN_PERCENT = {
  id: 'a-ten',
  name: 'Ten percent',
  status: 'active',
  discount_type: 'percentage',
  discount_value: '10.00',
  applies_to_all_products: 't',
  priority: 1,
  stackable: 't',
  starts_at: null,
  ends_at: null,
}
const DELIVERY_TEN = {
  deliveryPrice: 10,
  freeDeliveryEnabled: false,
  freeDeliveryThreshold: 0,
  deliveryEnabled: true,
  storePickupEnabled: true,
}
const FREE_OVER_30 = { ...DELIVERY_TEN, freeDeliveryEnabled: true, freeDeliveryThreshold: 30 }
const AUTOMATIC = { enabled: true, automaticDiscounts: true, rows: [TEN_PERCENT], customer: null }
const REGIONAL = {
  store: {
    deliveryEnabled: true,
    storePickupEnabled: true,
    deliveryPrice: 5,
    freeDeliveryEnabled: false,
    freeDeliveryThreshold: 0,
    defaultTaxRate: 20,
    defaultTaxIncluded: false,
  },
  currency: 'EUR',
  countryCodes: { germany: 'DE' },
  rows: {
    zones: [{ id: 'z1', name: 'Germany', countries: 'DE', cod_enabled: 'f', is_active: 't' }],
    rates: [{ id: 'r1', zone_id: 'z1', name: 'Standard', rate_type: 'flat', price: '10.00' }],
    taxRates: [{ id: 't1', country_code: 'DE', rate: '19', tax_mode: 'added', tax_shipping: true }],
  },
}

const BASELINE_SETTINGS = {
  legacy: { maxQuantityPerProduct: null },
  shown: {
    maxQuantityPerProduct: null,
    deliveryConfig: DELIVERY_TEN,
    taxConfig: { storefrontTaxRate: 20 },
    vouchersEnabled: true,
    discounts: AUTOMATIC,
    giftCards: { enabled: true, currency: 'EUR' },
  },
  included: {
    maxQuantityPerProduct: null,
    deliveryConfig: FREE_OVER_30,
    taxConfig: { storefrontTaxRate: 0 },
    vouchersEnabled: true,
    discounts: { enabled: true, automaticDiscounts: false, rows: null, customer: null },
  },
  regional: {
    maxQuantityPerProduct: null,
    deliveryConfig: DELIVERY_TEN,
    taxConfig: { storefrontTaxRate: 20 },
    vouchersEnabled: true,
    regional: REGIONAL,
    discounts: AUTOMATIC,
  },
}

describe('cart-get-total — store tax settlement', () => {
  it('carries the store-tax helpers inside the one function expression', () => {
    const source = cartGetTotal.generateHandler()
    expect(source.trim().startsWith('async function cart_get_total()')).toBe(true)
    expect(resolveHandlerEntryName(source, 'cart-get-total')).toBe('cart_get_total')
    expect(source).toContain('var __txSettle = function')
    expect(source).toContain('var __txShownUnit = function')
  })

  describe('one $10 product at 20%, nothing off', () => {
    const expected: Record<Mode, Record<string, unknown>> = {
      included: {
        goodsShown: 10,
        goodsNet: 8.33,
        goodsTax: 1.67,
        taxIncluded: 1.67,
        taxAdded: 0,
        taxTotal: 1.67,
        total: 10,
        buckets: [{ rate: 20, included: true, base: 10, tax: 1.67 }],
      },
      shown: {
        goodsShown: 12,
        goodsNet: 10,
        goodsTax: 2,
        taxIncluded: 2,
        taxAdded: 0,
        taxTotal: 2,
        total: 12,
        buckets: [{ rate: 20, included: true, base: 12, tax: 2 }],
      },
      checkout: {
        goodsShown: 10,
        goodsNet: 10,
        goodsTax: 2,
        taxIncluded: 0,
        taxAdded: 2,
        taxTotal: 2,
        total: 12,
        buckets: [{ rate: 20, included: false, base: 10, tax: 2 }],
      },
    }

    it.each(MODES)('%s', async (mode) => {
      mount({ workflow_cart: TEN, workflow_cart_settings: { taxConfig: taxConfigFor(mode) } })
      const out = await runHandler()
      expect(out.settlement).toMatchObject({
        ...expected[mode],
        ...NO_SHIPPING,
        goodsDiscount: 0,
        discountNet: 0,
        lineDiscounts: [0],
        rateLabel: '20%',
      })
      // Nothing to deliver: the collected order costs the same.
      expect(out.pickupSettlement).toEqual(out.settlement)
    })
  })

  describe('one $10 product at 20%, a $5 voucher (tax after the discount)', () => {
    const expected: Record<Mode, Record<string, unknown>> = {
      included: {
        goodsShown: 10,
        goodsDiscount: 5,
        goodsAfterDiscount: 5,
        goodsNet: 8.33,
        goodsNetAfterDiscount: 4.17,
        discountNet: 4.16,
        ...NO_SHIPPING,
        goodsTax: 0.83,
        taxIncluded: 0.83,
        taxAdded: 0,
        taxTotal: 0.83,
        total: 5,
        lineDiscounts: [5],
        lineTaxes: [0.83],
        buckets: [{ rate: 20, included: true, base: 5, tax: 0.83 }],
        rateLabel: '20%',
      },
      shown: {
        goodsShown: 12,
        goodsDiscount: 5,
        goodsAfterDiscount: 7,
        goodsNet: 10,
        goodsNetAfterDiscount: 5.83,
        discountNet: 4.17,
        ...NO_SHIPPING,
        goodsTax: 1.17,
        taxIncluded: 1.17,
        taxAdded: 0,
        taxTotal: 1.17,
        total: 7,
        lineDiscounts: [5],
        lineTaxes: [1.17],
        buckets: [{ rate: 20, included: true, base: 7, tax: 1.17 }],
        rateLabel: '20%',
      },
      checkout: {
        goodsShown: 10,
        goodsDiscount: 5,
        goodsAfterDiscount: 5,
        goodsNet: 10,
        goodsNetAfterDiscount: 5,
        discountNet: 5,
        ...NO_SHIPPING,
        goodsTax: 1,
        taxIncluded: 0,
        taxAdded: 1,
        taxTotal: 1,
        total: 6,
        lineDiscounts: [5],
        lineTaxes: [1],
        buckets: [{ rate: 20, included: false, base: 5, tax: 1 }],
        rateLabel: '20%',
      },
    }

    it.each(MODES)('%s, on a store without the discount engine', async (mode) => {
      mount({
        workflow_cart: TEN,
        workflow_cart_settings: { taxConfig: taxConfigFor(mode) },
        workflow_voucher: voucher('fixed', 5),
      })
      const out = await runHandler()
      expect(out.settlement).toEqual(expected[mode])
      expect(out.pickupSettlement).toEqual(expected[mode])
      // The old fields: the shown goods before discounts, the added tax before
      // discounts, and no engine block on a store without the feature.
      expect(out.subtotal).toBe(10)
      expect(out.tax).toBe(mode === 'shown' ? 2 : 0)
      expect(out.total).toBe(mode === 'shown' ? 12 : 10)
      expect(out.discounts).toBeUndefined()
      expect(out.displayedAmountDue).toBeUndefined()
    })
  })

  it.each(MODES)('%s: a 100%% voucher leaves nothing to pay and no tax', async (mode) => {
    mount({
      workflow_cart: TEN,
      workflow_cart_settings: { taxConfig: taxConfigFor(mode), discounts: ENGINE },
      workflow_voucher: voucher('percentage', 100),
    })
    const out = await runHandler()
    expect(out.settlement).toMatchObject({
      goodsAfterDiscount: 0,
      goodsNetAfterDiscount: 0,
      discountNet: mode === 'included' ? 8.33 : 10,
      goodsTax: 0,
      taxTotal: 0,
      total: 0,
      lineTaxes: [0],
    })
    expect(out.displayedAmountDue).toBe(0)
  })

  it('prices-include-tax store, $12 product, $6 voucher: rows add up (design D10)', async () => {
    mount({
      workflow_cart: [{ id: 'l1', productId: 'p1', price: 12, quantity: 1 }],
      workflow_cart_settings: { taxConfig: taxConfigFor('included') },
      workflow_voucher: voucher('fixed', 6),
    })
    const out = await runHandler()
    expect(out.settlement).toMatchObject({
      goodsShown: 12,
      goodsDiscount: 6,
      goodsNet: 10,
      goodsNetAfterDiscount: 5,
      discountNet: 5,
      goodsTax: 1,
      total: 6,
    })
  })

  describe('$10 product, $5 voucher, $5 delivery with the delivery fee taxed', () => {
    const delivered: Record<Mode, Record<string, unknown>> = {
      // The fee is entered with its tax inside.
      included: {
        goodsAfterDiscount: 5,
        goodsTax: 0.83,
        shippingShown: 5,
        shippingNet: 4.17,
        shippingTax: 0.83,
        taxIncluded: 1.66,
        taxAdded: 0,
        taxTotal: 1.66,
        total: 10,
      },
      // The fee is shown with its tax added, like a price.
      shown: {
        goodsAfterDiscount: 7,
        goodsTax: 1.17,
        shippingShown: 6,
        shippingNet: 5,
        shippingTax: 1,
        taxIncluded: 2.17,
        taxAdded: 0,
        taxTotal: 2.17,
        total: 13,
      },
      // The fee is shown before tax; its tax joins the Tax row.
      checkout: {
        goodsAfterDiscount: 5,
        goodsTax: 1,
        shippingShown: 5,
        shippingNet: 5,
        shippingTax: 1,
        taxIncluded: 0,
        taxAdded: 2,
        taxTotal: 2,
        total: 12,
      },
    }
    const collected: Record<Mode, Record<string, unknown>> = {
      included: { ...NO_SHIPPING, taxTotal: 0.83, taxAdded: 0, total: 5 },
      shown: { ...NO_SHIPPING, taxTotal: 1.17, taxAdded: 0, total: 7 },
      checkout: { ...NO_SHIPPING, taxTotal: 1, taxAdded: 1, total: 6 },
    }

    it.each(MODES)('%s', async (mode) => {
      mount({
        workflow_cart: TEN,
        workflow_cart_settings: {
          deliveryConfig: DELIVERY_FIVE,
          taxConfig: taxConfigFor(mode, true),
          vouchersEnabled: true,
          discounts: ENGINE,
        },
        workflow_voucher: voucher('fixed', 5),
      })
      const out = await runHandler()
      expect(out.settlement).toMatchObject({ ...delivered[mode], rateLabel: '20%' })
      expect(out.pickupSettlement).toMatchObject(collected[mode])
      // What the summary showed for a delivered order is what it costs.
      expect(out.displayedAmountDue).toBe(delivered[mode].total)
      // The old fields keep their meaning.
      expect(out.subtotal).toBe(10)
      expect(out.total).toBe(mode === 'shown' ? 12 : 10)
      expect(out.discounts).toMatchObject({ goodsDiscount: 5, shippingDiscount: 0 })
    })

    it('leaves the fee untaxed while the switch is off', async () => {
      mount({
        workflow_cart: TEN,
        workflow_cart_settings: {
          deliveryConfig: DELIVERY_FIVE,
          taxConfig: taxConfigFor('checkout'),
          discounts: ENGINE,
        },
        workflow_voucher: voucher('fixed', 5),
      })
      const out = await runHandler()
      expect(out.settlement).toMatchObject({
        shippingShown: 5,
        shippingTax: 0,
        taxAdded: 1,
        total: 11,
      })
      expect(out.displayedAmountDue).toBe(11)
    })

    it('pays a gift card toward the total with the tax added at checkout', async () => {
      mount({
        workflow_cart: TEN,
        workflow_cart_settings: {
          deliveryConfig: DELIVERY_FIVE,
          taxConfig: taxConfigFor('checkout', true),
          vouchersEnabled: true,
          discounts: ENGINE,
          giftCards: { enabled: true, currency: 'EUR' },
        },
        workflow_voucher: voucher('fixed', 5),
        workflow_gift_card: { id: 'gc-1', last4: 'ABCD', balance: 5, currency: 'EUR' },
      })
      const out = await runHandler()
      // A card is tender: it never lowers the tax.
      expect(out.settlement).toMatchObject({ taxAdded: 2, total: 12 })
      expect(out.giftCard).toMatchObject({ amount: 5, amountDue: 7 })
      expect(out.displayedAmountDue).toBe(7)
    })
  })

  it('settles a regional order from the quote lines, in the destination tax', async () => {
    mount(
      {
        workflow_cart: MIXED_CART,
        workflow_cart_settings: BASELINE_SETTINGS.regional,
        workflow_voucher: FIVE_OFF,
      },
      { billingCountry: 'Germany', state: '' }
    )
    const out = await runHandler()
    // 77.92 goods − 12.79 discounts + 11.90 delivery; the 19% is inside both.
    expect(out.settlement).toMatchObject({
      goodsShown: 77.92,
      goodsDiscount: 12.79,
      goodsTax: 10.4,
      shippingShown: 11.9,
      shippingTax: 1.9,
      taxIncluded: 12.3,
      taxAdded: 0,
      total: 77.03,
      rateLabel: '19%',
    })
    expect(out.pickupSettlement).toMatchObject({ shippingShown: 0, total: 65.13 })
    expect(out.settlement.total).toBe(out.displayedAmountDue)
    // The place-order step settles from the prices the shopper read.
    expect(out.regional).toMatchObject({
      goodsShown: 77.92,
      shippingShown: 11.9,
      taxAddedAtCheckout: false,
    })
  })
})

// ---------------------------------------------------------------------------
// A storefront exported before store taxes mirrors `taxConfig` with the display
// rate only. Every field the handler returned then is returned unchanged — the
// figures below were captured from the handler before the settlement existed —
// and the settlement beside them agrees with the old delivery total.

const COMMON = { itemCount: 4, currency: '', productDiscountTotal: 0 }
const NO_LINES = { hasRecurringLines: false, isDigitalOnly: false }
const applied = (automatic: number, fromVoucher: number) => [
  {
    id: 'a-ten',
    source: 'automatic',
    code: '',
    name: 'Ten percent',
    goodsDiscount: automatic,
    shippingDiscount: 0,
    eligibleProductIds: ['p1', 'p2'],
  },
  {
    id: 'v5',
    source: 'voucher',
    code: 'FIVE',
    name: 'FIVE',
    goodsDiscount: fromVoucher,
    shippingDiscount: 0,
    eligibleProductIds: ['p1', 'p2'],
  },
]

const BASELINE_CASES: Array<{
  name: string
  storage: Record<string, unknown>
  fields?: Record<string, string>
  expected: Record<string, unknown>
  deliveryTotal: number
}> = [
  {
    name: 'untaxed legacy store with a legacy voucher',
    storage: {
      workflow_cart: MIXED_CART,
      workflow_cart_settings: BASELINE_SETTINGS.legacy,
      workflow_voucher: FIVE_OFF,
    },
    expected: {
      subtotal: 65.47,
      tax: 0,
      total: 65.47,
      ...COMMON,
      deliveryConfig: null,
      taxConfig: { storefrontTaxRate: 0 },
      voucher: FIVE_OFF,
      ...NO_LINES,
    },
    // No delivery fee configured; the legacy voucher still comes off.
    deliveryTotal: 60.47,
  },
  {
    name: 'tax shown in prices, discounts, delivery and a gift card',
    storage: {
      workflow_cart: MIXED_CART,
      workflow_cart_settings: BASELINE_SETTINGS.shown,
      workflow_voucher: FIVE_OFF,
      workflow_gift_card: { id: 'gc-1', last4: 'ABCD', balance: 40, currency: 'EUR' },
    },
    expected: {
      subtotal: 65.47,
      tax: 13.1,
      total: 78.57,
      ...COMMON,
      deliveryConfig: DELIVERY_TEN,
      taxConfig: { storefrontTaxRate: 20 },
      voucher: FIVE_OFF,
      ...NO_LINES,
      discounts: {
        ...AUTOMATIC,
        applied: applied(7.86, 5),
        goodsDiscount: 12.86,
        shippingDiscount: 0,
        automaticDiscount: 7.86,
        voucherDiscount: 5,
        appliedIds: ['a-ten', 'v5'],
        options: [],
        choice: '',
      },
      giftCard: { id: 'gc-1', last4: 'ABCD', balance: 40, amount: 40, amountDue: 35.71 },
      displayedAmountDue: 35.71,
    },
    deliveryTotal: 75.71,
  },
  {
    name: 'prices include tax, free delivery over the threshold',
    storage: {
      workflow_cart: MIXED_CART,
      workflow_cart_settings: BASELINE_SETTINGS.included,
      workflow_voucher: TEN_OFF_PERCENT,
    },
    expected: {
      subtotal: 65.47,
      tax: 0,
      total: 65.47,
      ...COMMON,
      deliveryConfig: FREE_OVER_30,
      taxConfig: { storefrontTaxRate: 0 },
      voucher: TEN_OFF_PERCENT,
      ...NO_LINES,
      discounts: {
        enabled: true,
        automaticDiscounts: false,
        rows: null,
        customer: null,
        applied: [applied(0, 6.55)[1]],
        goodsDiscount: 6.55,
        shippingDiscount: 0,
        automaticDiscount: 0,
        voucherDiscount: 6.55,
        appliedIds: ['v5'],
        options: [],
        choice: '',
      },
      displayedAmountDue: 58.92,
    },
    deliveryTotal: 58.92,
  },
  {
    name: 'regional store with discounts',
    storage: {
      workflow_cart: MIXED_CART,
      workflow_cart_settings: BASELINE_SETTINGS.regional,
      workflow_voucher: FIVE_OFF,
    },
    fields: { billingCountry: 'Germany', state: '' },
    expected: {
      subtotal: 65.47,
      tax: 12.45,
      total: 77.92,
      ...COMMON,
      deliveryConfig: DELIVERY_TEN,
      taxConfig: { storefrontTaxRate: 20 },
      voucher: FIVE_OFF,
      ...NO_LINES,
      discounts: {
        ...AUTOMATIC,
        applied: applied(7.79, 5),
        goodsDiscount: 12.79,
        shippingDiscount: 0,
        automaticDiscount: 7.79,
        voucherDiscount: 5,
        appliedIds: ['a-ten', 'v5'],
        options: [],
        choice: '',
      },
      displayedAmountDue: 77.03,
    },
    deliveryTotal: 77.03,
  },
]

// The regional block copies the quote's lines whole, so it is compared as a
// subset: the quote may describe its lines further without this handler
// changing anything.
const REGIONAL_BASELINE = {
  status: 'ok',
  destination: { countryCode: 'DE', countryName: 'Germany', region: '' },
  zoneName: 'Germany',
  rateName: 'Standard',
  selectedRateId: 'r1',
  codAvailable: false,
  goodsNet: 65.47,
  goodsTax: 12.45,
  goodsGross: 77.92,
  shippingNet: 10,
  shippingTax: 1.9,
  shippingGross: 11.9,
  taxRate: 19,
  taxIncluded: false,
  taxDecimals: 2,
  breakdown: [{ rate: 19, included: false, gross: 77.92, tax: 12.45 }],
  lines: [
    { key: 'l1', productId: 'p1', variantId: '', unitGross: 23.79, lineGross: 71.37 },
    { key: 'l2', productId: 'p2', variantId: '', unitGross: 6.55, lineGross: 6.55 },
  ],
}

describe('cart-get-total — a storefront that mirrors no tax mode', () => {
  it.each(BASELINE_CASES.map((entry) => [entry.name, entry]))(
    '%s: every old field is unchanged',
    async (_name, entry: any) => {
      mount(entry.storage, entry.fields || {})
      const out = await runHandler()
      const { settlement, pickupSettlement, regional, ...rest } = out
      expect(rest).toEqual(entry.expected)
      if (entry.fields) {
        expect(regional).toMatchObject(REGIONAL_BASELINE)
      } else {
        expect(regional).toBeUndefined()
      }
      // The settlement beside them prices the same delivered order.
      expect(settlement.total).toBe(entry.deliveryTotal)
      expect(pickupSettlement).toBeDefined()
    }
  )

  it('reads "tax added on top" as prices shown with their tax', async () => {
    mount({
      workflow_cart: TEN,
      workflow_cart_settings: { taxConfig: { storefrontTaxRate: 20 } },
      workflow_voucher: voucher('fixed', 5),
    })
    const out = await runHandler()
    expect(out.settlement).toMatchObject({ goodsShown: 12, goodsTax: 1.17, taxAdded: 0, total: 7 })
  })

  it('reads a store that only names "included" as prices including tax', async () => {
    mount({
      workflow_cart: TEN,
      workflow_cart_settings: { taxConfig: { storefrontTaxRate: 0, rate: 20, included: true } },
    })
    const out = await runHandler()
    expect(out.settlement).toMatchObject({ goodsShown: 10, goodsTax: 1.67, total: 10 })
  })
})
