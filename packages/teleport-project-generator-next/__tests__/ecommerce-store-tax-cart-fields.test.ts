/* tslint:disable:no-eval */
import { generateEcommerceContextFileContent } from '../src/ecommerce/ecommerce-context-generator'
import { UIDLEcommerceSettings, UIDLInvoiceSettings } from '@teleporthq/teleport-types'
import { DiscountEngine, RegionalPricing, StoreTax } from '@teleporthq/teleport-shared'
import * as DiscountEngineSource from '../../teleport-shared/src/utils/discount-engine'
import * as RegionalPricingSource from '../../teleport-shared/src/utils/regional-pricing'
import * as StoreTaxSource from '../../teleport-shared/src/utils/store-tax'

/**
 * The storefront provider settles tax after discounts with the shared rule
 * (`__txSettle`), and publishes it as `Cart` fields (spec 2026-12-17 §8):
 * `rawTax`, `rawTaxAdded`, `rawTaxIncluded`, `taxAddedVisible`,
 * `taxIncludedVisible`, `rawDiscountedSubtotal`, `discountedSubtotalVisible`,
 * each with a `…Pickup` twin, and `taxRateLabel`. `rawTotal`,
 * `totalWithShipping` and `rawSubtotalAfterDiscount` keep meaning "what is
 * owed", so they include the tax a 'checkout'-mode store adds on top.
 *
 * These run the EMITTED provider — its hooks on a minimal React — over a cart
 * in localStorage, so the numbers are the generated code's own.
 */

type Json = Record<string, unknown>

interface ProviderEnv {
  cart: Json[]
  voucher?: Json | null
  // Rows `/api/data/<id>/select` answers with, by table name. A table not
  // listed never answers, like a request still in flight.
  tables?: Record<string, Json[]>
}

/**
 * Just enough of React to run the emitted `EcommerceProvider` body: state,
 * refs, memos and effects, re-rendered until nothing changes.
 */
const createHookRuntime = () => {
  const slots: Json[] = []
  let index = 0
  let dirty = false
  let effects: Array<() => void> = []
  const changed = (prev: unknown[] | undefined, next: unknown[] | undefined) =>
    !prev || !next || prev.length !== next.length || prev.some((d, i) => !Object.is(d, next[i]))
  const react = {
    createContext: () => ({}),
    useState(initial: unknown) {
      const i = index++
      if (!slots[i]) {
        slots[i] = { value: typeof initial === 'function' ? (initial as () => unknown)() : initial }
      }
      const slot = slots[i]
      const set = (next: unknown) => {
        const value =
          typeof next === 'function' ? (next as (v: unknown) => unknown)(slot.value) : next
        if (!Object.is(value, slot.value)) {
          slot.value = value
          dirty = true
        }
      }
      return [slot.value, set]
    },
    useRef(initial: unknown) {
      const i = index++
      if (!slots[i]) {
        slots[i] = { current: initial }
      }
      return slots[i]
    },
    useMemo(factory: () => unknown, deps: unknown[]) {
      const i = index++
      if (!slots[i] || changed(slots[i].deps as unknown[], deps)) {
        slots[i] = { value: factory(), deps }
      }
      return slots[i].value
    },
    useCallback(fn: unknown, deps: unknown[]) {
      return react.useMemo(() => fn, deps)
    },
    useEffect(effect: () => void, deps: unknown[]) {
      const i = index++
      if (!slots[i] || changed(slots[i].deps as unknown[], deps)) {
        slots[i] = { deps }
        effects.push(effect)
      }
    },
  }
  const render = (provider: () => Json): Json => {
    for (let pass = 0; pass < 50; pass++) {
      index = 0
      dirty = false
      const value = provider()
      const pending = effects
      effects = []
      pending.forEach((effect) => effect())
      if (!dirty) {
        return value
      }
    }
    throw new Error('the provider never settled')
  }
  return { react, render }
}

const memoryStorage = (initial: Record<string, string>) => {
  const entries: Record<string, string> = { ...initial }
  return {
    getItem: (key: string) => (key in entries ? entries[key] : null),
    setItem: (key: string, value: string) => {
      entries[key] = String(value)
    },
    removeItem: (key: string) => {
      delete entries[key]
    },
  }
}

/**
 * Runs the emitted provider over a stored cart (and voucher), lets every
 * effect and every answered fetch settle, and returns what `Cart` publishes —
 * the real generated arithmetic, not a copy of it.
 */
const runProvider = async (source: string, env: ProviderEnv): Promise<Json> =>
  (await runProviderWithStorage(source, env)).cart

const runProviderWithStorage = async (
  source: string,
  env: ProviderEnv
): Promise<{ cart: Json; storage: ReturnType<typeof memoryStorage> }> => {
  const moduleStart = source.indexOf('\nconst ATTRIBUTION_KEY')
  const providerStart = source.indexOf('export const EcommerceProvider = ({ children }) => {')
  const providerEnd = source.indexOf('  return (\n    <EcommerceContext.Provider')
  expect(moduleStart).toBeGreaterThan(-1)
  expect(providerStart).toBeGreaterThan(moduleStart)
  expect(providerEnd).toBeGreaterThan(providerStart)
  const moduleCode = source.slice(moduleStart, providerStart)
  const body = source.slice(
    providerStart + 'export const EcommerceProvider = ({ children }) => {'.length,
    providerEnd
  )

  const localStorage = memoryStorage({
    workflow_cart: JSON.stringify(env.cart),
    ...(env.voucher ? { workflow_voucher: JSON.stringify(env.voucher) } : {}),
  })
  const sessionStorage = memoryStorage({})
  const noop = () => undefined
  const window = {
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: noop,
    location: { search: '', pathname: '/', host: 'shop.test' },
    localStorage,
    sessionStorage,
  }
  const document = {
    addEventListener: noop,
    removeEventListener: noop,
    visibilityState: 'visible',
    referrer: '',
    querySelector: (): null => null,
    body: null as null,
  }
  const fetch = (url: string, init?: { body?: string }) => {
    const tableName = init && init.body ? JSON.parse(init.body).tableName : null
    const rows = tableName && env.tables ? env.tables[tableName] : undefined
    if (String(url).indexOf('/api/data/') === 0 && rows) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ rows }) })
    }
    return new Promise(noop)
  }

  const { react, render } = createHookRuntime()
  const factory = new Function(
    'React',
    'window',
    'document',
    'localStorage',
    'sessionStorage',
    'fetch',
    `const { createContext, useState, useEffect, useCallback, useMemo, useRef } = React
    const useRouter = () => ({ locale: undefined })
    ${moduleCode}
    return function Provider() {
      ${body}
      return value
    }`
  )
  const provider = factory(react, window, document, localStorage, sessionStorage, fetch)
  let value = render(provider)
  for (let tick = 0; tick < 5; tick++) {
    await new Promise((resolve) => setImmediate(resolve))
    value = render(provider)
  }
  const cart: Json = {}
  Object.keys(value.Cart as Json).forEach((key) => {
    const field = (value.Cart as Json)[key]
    if (typeof field !== 'function') {
      cart[key] = field
    }
  })
  return { cart, storage: localStorage }
}

const store = (overrides: Json = {}): UIDLEcommerceSettings =>
  ({
    cashOnDelivery: true,
    deliveryEnabled: true,
    storePickupEnabled: true,
    guestCheckout: true,
    stockManagement: false,
    orderNotifications: false,
    vouchersEnabled: true,
    deliveryConfig: {
      deliveryPrice: 5,
      freeDeliveryEnabled: false,
      freeDeliveryThreshold: 0,
      allowDeliveryNotes: true,
    },
    stockManagementConfig: null,
    orderNotificationConfig: null,
    paymentProviders: [],
    ...overrides,
  } as unknown as UIDLEcommerceSettings)

const invoices = (overrides: Json): UIDLInvoiceSettings =>
  ({
    enabled: true,
    invoicePrefix: 'INV-',
    defaultTaxRate: 20,
    taxIncludedInPrice: false,
    showDiscount: false,
    autoGenerateOnPayment: true,
    companyDetails: {},
    ...overrides,
  } as unknown as UIDLInvoiceSettings)

const voucher = (type: string, value: number) => ({
  id: 'v-' + type + value,
  code: 'CODE' + value,
  discount_type: type,
  discount_value: value,
  applies_to_all_products: true,
})

const ONE_TEN = [{ id: 'l1', productId: 'p1', price: 10, quantity: 1 }]

const REGIONAL = {
  regionalPricing: {
    enabled: true,
    currency: 'EUR',
    countryCodes: { france: 'FR' },
    storeCountryCode: 'FR',
  },
}
const FRANCE_TABLES = {
  teleport_shipping_zones: [{ id: 'z1', name: 'France', countries: 'FR' }],
  teleport_shipping_rates: [{ id: 'r1', zone_id: 'z1', name: 'Standard', price: '5' }],
  teleport_tax_rates: [
    { id: 't1', country_code: 'FR', rate: 20, tax_mode: 'added', tax_shipping: true },
  ],
}

/**
 * Stores that never saw Settings → Taxes, each with a basket. Their values
 * below were recorded from the provider BEFORE the store-tax change.
 */
const LEGACY_SCENARIOS: Record<
  string,
  { settings: UIDLEcommerceSettings; invoice?: UIDLInvoiceSettings; env: ProviderEnv }
> = {
  'no tax, two lines, flat fee': {
    settings: store(),
    env: {
      cart: [
        { id: 'l1', productId: 'p1', price: 10, quantity: 1 },
        { id: 'l2', productId: 'p2', price: 25.5, quantity: 2 },
      ],
    },
  },
  'added on top, $5 voucher': {
    settings: store(),
    invoice: invoices({}),
    env: { cart: ONE_TEN, voucher: voucher('fixed', 5) },
  },
  'added on top, 100% voucher': {
    settings: store(),
    invoice: invoices({}),
    env: { cart: ONE_TEN, voucher: voucher('percentage', 100) },
  },
  'added on top 19%, 10% voucher, free delivery reached': {
    settings: store({
      deliveryConfig: {
        deliveryPrice: 7,
        freeDeliveryEnabled: true,
        freeDeliveryThreshold: 30,
        allowDeliveryNotes: true,
      },
    }),
    invoice: invoices({ defaultTaxRate: 19 }),
    env: {
      cart: [
        { id: 'l1', productId: 'p1', price: 19.99, quantity: 3 },
        { id: 'l2', productId: 'p2', price: 4.2, quantity: 1, originalPrice: 6 },
      ],
      voucher: voucher('percentage', 10),
    },
  },
  'added on top, free-shipping voucher': {
    settings: store(),
    invoice: invoices({}),
    env: { cart: ONE_TEN, voucher: voucher('free_shipping', 0) },
  },
  'included in price, $5 voucher': {
    settings: store(),
    invoice: invoices({ taxIncludedInPrice: true }),
    env: {
      cart: [{ id: 'l1', productId: 'p1', price: 12, quantity: 1 }],
      voucher: voucher('fixed', 5),
    },
  },
  'regional, France rows, $5 voucher': {
    settings: store(REGIONAL),
    invoice: invoices({}),
    env: { cart: ONE_TEN, voucher: voucher('fixed', 5), tables: FRANCE_TABLES },
  },
  'regional, rows not loaded yet': {
    settings: store(REGIONAL),
    invoice: invoices({ defaultTaxRate: 19 }),
    env: { cart: ONE_TEN },
  },
}

const ENGINE_SCENARIO = {
  settings: store({ discountEngine: { enabled: true, automaticDiscounts: true, currency: 'USD' } }),
  invoice: invoices({}),
  env: {
    cart: [
      { id: 'l1', productId: 'p1', price: 10, quantity: 1 },
      { id: 'l2', productId: 'p2', price: 20, quantity: 1 },
    ],
    voucher: voucher('fixed', 5),
    tables: {
      teleport_discounts: [
        {
          id: 'a-ten',
          name: 'Ten percent',
          status: 'active',
          discount_type: 'percentage',
          discount_value: '10',
          applies_to_all_products: 't',
          priority: 1,
          stackable: 't',
        },
      ],
    },
  },
}
LEGACY_SCENARIOS['added on top, automatic 10% + $5 voucher'] = ENGINE_SCENARIO

/** Every `Cart` field the provider published before Settings → Taxes existed. */
const LEGACY_CART_KEYS = [
  'items',
  'total',
  'itemCount',
  'shippingPrice',
  'shippingIsFree',
  'totalWithShipping',
  'freeDeliveryProgress',
  'freeDeliveryRemaining',
  'maxQuantityPerProduct',
  'rawSubtotal',
  'rawTotal',
  'rawSubtotalAfterDiscount',
  'rawShipping',
  'rawDiscount',
  'voucherApplied',
  'voucherCode',
  'voucherFreeShipping',
  'voucherDiscountVisible',
  'automaticDiscount',
  'automaticDiscountVisible',
  'automaticDiscountLabel',
  'discountTotal',
  'discountOptions',
  'discountOptionsVisible',
  'rawDiscountPickup',
  'voucherFreeShippingPickup',
  'voucherDiscountVisiblePickup',
  'automaticDiscountPickup',
  'automaticDiscountVisiblePickup',
  'automaticDiscountLabelPickup',
  'discountTotalPickup',
  'discountOptionsPickup',
  'discountOptionsVisiblePickup',
  'giftCardApplied',
  'giftCardLast4',
  'giftCardAmount',
  'giftCardAmountPickup',
  'amountDue',
  'amountDuePickup',
  'shippingOptions',
  'shippingOptionsVisible',
  'shippingStatus',
  'codAvailable',
  'hasRecurringLines',
  'hasRecurringTrial',
  'isDigitalOnly',
  'hasGiftCardLines',
  'recurringSummary',
  'recurringAmount',
  'currencySymbol',
  'isHydrated',
]

const pick = (cart: Json, keys: string[]): Json => {
  const out: Json = {}
  keys.forEach((key) => {
    out[key] = cart[key]
  })
  return out
}

/**
 * The provider as it ships with the shared helpers' CURRENT source. The
 * generator bakes their text from teleport-shared's built dist, which jest
 * resolves and which can lag the source; swapping the text in keeps these
 * tests on the rule that will ship (and is a no-op once the dist is rebuilt).
 */
const withSharedSource = (source: string): string => {
  const swaps: Array<[string, string]> = [
    [
      DiscountEngine.generateDiscountEngineHelperCode(),
      DiscountEngineSource.generateDiscountEngineHelperCode(),
    ],
    [
      RegionalPricing.generateRegionalPricingHelperCode(),
      RegionalPricingSource.generateRegionalPricingHelperCode(),
    ],
    [StoreTax.generateStoreTaxHelperCode(), StoreTaxSource.generateStoreTaxHelperCode()],
  ]
  return swaps.reduce((out, [built, current]) => {
    if (out.indexOf(built) === -1) {
      return out
    }
    return out.split(built).join(current)
  }, source)
}

const emit = (settings: UIDLEcommerceSettings, invoice?: UIDLInvoiceSettings) =>
  withSharedSource(generateEcommerceContextFileContent(settings, invoice, 'ds-1'))

describe('EcommerceProvider — a store without the new tax settings', () => {
  // The snapshot was recorded from the provider as it was BEFORE the
  // store-tax change: every field a page could already bind must keep its
  // value, cent for cent, until the merchant changes a setting.
  Object.keys(LEGACY_SCENARIOS).forEach((name) => {
    it(`publishes today's value for every existing Cart field: ${name}`, async () => {
      const scenario = LEGACY_SCENARIOS[name]
      const cart = await runProvider(emit(scenario.settings, scenario.invoice), scenario.env)
      expect(pick(cart, LEGACY_CART_KEYS)).toMatchSnapshot()
    })
  })
})

/** The new `Cart` fields, with the money and flags a page binds. */
const TAX_KEYS = [
  'rawTax',
  'rawTaxAdded',
  'rawTaxIncluded',
  'taxAddedVisible',
  'taxIncludedVisible',
  'rawDiscountedSubtotal',
  'discountedSubtotalVisible',
]
const TAX_CART_KEYS = [...TAX_KEYS, ...TAX_KEYS.map((key) => `${key}Pickup`), 'taxRateLabel']
const TOTAL_KEYS = [
  'rawSubtotal',
  'rawDiscount',
  'rawShipping',
  'rawTotal',
  'rawSubtotalAfterDiscount',
  'amountDue',
  'amountDuePickup',
]

const MODES: Record<string, Json> = {
  included: { taxIncludedInPrice: true },
  shown: {},
  checkout: { taxAddedAtCheckout: true },
}

// Spec §2's store: 20% tax, $5 delivery, one product.
const priceFor = (mode: string) => (mode === 'included' ? 12 : 10)
const basket = (mode: string) => [{ id: 'l1', productId: 'p1', price: priceFor(mode), quantity: 1 }]
const cartFor = (mode: string, env: Partial<ProviderEnv>, invoice: Json = {}) =>
  runProvider(emit(store(), invoices({ ...MODES[mode], ...invoice })), {
    cart: basket(mode),
    ...env,
  })

describe('EcommerceProvider — store tax, the spec §2 baskets', () => {
  it('publishes every tax field, with its pickup twin, on every store', async () => {
    const cart = await runProvider(emit(store()), { cart: ONE_TEN })
    expect(Object.keys(cart)).toEqual(expect.arrayContaining(TAX_CART_KEYS))
    expect(pick(cart, TAX_CART_KEYS)).toEqual({
      rawTax: '0.00',
      rawTaxAdded: '0.00',
      rawTaxIncluded: '0.00',
      taxAddedVisible: 'false',
      taxIncludedVisible: 'false',
      rawDiscountedSubtotal: '10.00',
      discountedSubtotalVisible: 'false',
      rawTaxPickup: '0.00',
      rawTaxAddedPickup: '0.00',
      rawTaxIncludedPickup: '0.00',
      taxAddedVisiblePickup: 'false',
      taxIncludedVisiblePickup: 'false',
      rawDiscountedSubtotalPickup: '10.00',
      discountedSubtotalVisiblePickup: 'false',
      taxRateLabel: '',
    })
  })

  it('$5 voucher, prices include tax: 0.83 inside the 5.00 paid for the goods', async () => {
    const cart = await cartFor('included', {
      cart: [{ id: 'l1', productId: 'p1', price: 10, quantity: 1 }],
      voucher: voucher('fixed', 5),
    })
    expect(pick(cart, [...TOTAL_KEYS, ...TAX_CART_KEYS])).toEqual({
      rawSubtotal: '10.00',
      rawDiscount: '5.00',
      rawShipping: '5.00',
      rawTotal: '10.00',
      rawSubtotalAfterDiscount: '5.00',
      amountDue: '10.00',
      amountDuePickup: '5.00',
      rawTax: '0.83',
      rawTaxAdded: '0.00',
      rawTaxIncluded: '0.83',
      taxAddedVisible: 'false',
      taxIncludedVisible: 'true',
      rawDiscountedSubtotal: '5.00',
      discountedSubtotalVisible: 'false',
      rawTaxPickup: '0.83',
      rawTaxAddedPickup: '0.00',
      rawTaxIncludedPickup: '0.83',
      taxAddedVisiblePickup: 'false',
      taxIncludedVisiblePickup: 'true',
      rawDiscountedSubtotalPickup: '5.00',
      discountedSubtotalVisiblePickup: 'false',
      taxRateLabel: '20%',
    })
  })

  it('$5 voucher, tax shown in prices: 12.00 shown, the tax worked out on the 7.00 paid', async () => {
    const cart = await cartFor('shown', { voucher: voucher('fixed', 5) })
    expect((cart.items as Json[])[0].price).toBe('12.00')
    expect(pick(cart, [...TOTAL_KEYS, ...TAX_CART_KEYS])).toEqual({
      rawSubtotal: '12.00',
      rawDiscount: '5.00',
      rawShipping: '5.00',
      rawTotal: '12.00',
      rawSubtotalAfterDiscount: '7.00',
      amountDue: '12.00',
      amountDuePickup: '7.00',
      // Not 2.00: the voucher is not taxed.
      rawTax: '1.17',
      rawTaxAdded: '0.00',
      rawTaxIncluded: '1.17',
      taxAddedVisible: 'false',
      taxIncludedVisible: 'true',
      rawDiscountedSubtotal: '7.00',
      discountedSubtotalVisible: 'false',
      rawTaxPickup: '1.17',
      rawTaxAddedPickup: '0.00',
      rawTaxIncludedPickup: '1.17',
      taxAddedVisiblePickup: 'false',
      taxIncludedVisiblePickup: 'true',
      rawDiscountedSubtotalPickup: '7.00',
      discountedSubtotalVisiblePickup: 'false',
      taxRateLabel: '20%',
    })
  })

  it('$5 voucher, tax added at checkout: 10.00 − 5.00 = 5.00, Tax 1.00, owed 6.00 plus delivery', async () => {
    const cart = await cartFor('checkout', { voucher: voucher('fixed', 5) })
    expect((cart.items as Json[])[0].price).toBe('10.00')
    expect((cart.items as Json[])[0].unitPrice).toBe('10.00')
    expect(pick(cart, [...TOTAL_KEYS, 'totalWithShipping', ...TAX_CART_KEYS])).toEqual({
      rawSubtotal: '10.00',
      rawDiscount: '5.00',
      rawShipping: '5.00',
      // What is owed includes the added tax, so a page without a Tax row
      // still prints the amount charged.
      rawTotal: '11.00',
      rawSubtotalAfterDiscount: '6.00',
      amountDue: '11.00',
      amountDuePickup: '6.00',
      totalWithShipping: 11,
      rawTax: '1.00',
      rawTaxAdded: '1.00',
      rawTaxIncluded: '0.00',
      taxAddedVisible: 'true',
      taxIncludedVisible: 'false',
      rawDiscountedSubtotal: '5.00',
      discountedSubtotalVisible: 'true',
      rawTaxPickup: '1.00',
      rawTaxAddedPickup: '1.00',
      rawTaxIncludedPickup: '0.00',
      taxAddedVisiblePickup: 'true',
      taxIncludedVisiblePickup: 'false',
      rawDiscountedSubtotalPickup: '5.00',
      discountedSubtotalVisiblePickup: 'true',
      taxRateLabel: '20%',
    })
  })

  it.each(['included', 'shown', 'checkout'])(
    'a 100%%-off voucher leaves no tax and owes only the delivery (%s)',
    async (mode) => {
      const cart = await cartFor(mode, { voucher: voucher('percentage', 100) })
      expect(
        pick(cart, ['rawTotal', 'rawSubtotalAfterDiscount', 'rawTax', 'rawTaxPickup'])
      ).toEqual({
        rawTotal: '5.00',
        rawSubtotalAfterDiscount: '0.00',
        rawTax: '0.00',
        rawTaxPickup: '0.00',
      })
      expect(cart.rawDiscountedSubtotal).toBe('0.00')
      expect(cart.taxIncludedVisible).toBe('false')
      // The Tax row of a 'checkout' store stays, at 0.00.
      expect(cart.taxAddedVisible).toBe(mode === 'checkout' ? 'true' : 'false')
    }
  )

  it('without a discount, the subtotal after discounts is the subtotal and its row stays hidden', async () => {
    const cart = await cartFor('checkout', {})
    expect(
      pick(cart, [
        'rawSubtotal',
        'rawDiscountedSubtotal',
        'discountedSubtotalVisible',
        'rawTaxAdded',
        'rawTotal',
      ])
    ).toEqual({
      rawSubtotal: '10.00',
      rawDiscountedSubtotal: '10.00',
      discountedSubtotalVisible: 'false',
      rawTaxAdded: '2.00',
      rawTotal: '17.00',
    })
  })
})

describe('EcommerceProvider — store tax on the delivery fee', () => {
  const taxed = { taxDeliveryFee: true }

  it('prices include tax: the fee is paid as entered, its tax inside', async () => {
    const cart = await cartFor(
      'included',
      {
        cart: [{ id: 'l1', productId: 'p1', price: 10, quantity: 1 }],
        voucher: voucher('fixed', 5),
      },
      taxed
    )
    expect(
      pick(cart, ['rawShipping', 'rawTotal', 'rawTax', 'rawTaxIncluded', 'rawTaxPickup'])
    ).toEqual({
      rawShipping: '5.00',
      rawTotal: '10.00',
      // 0.83 in the goods, 0.83 in the fee.
      rawTax: '1.66',
      rawTaxIncluded: '1.66',
      rawTaxPickup: '0.83',
    })
  })

  it('tax shown in prices: the fee is grossed up like a price', async () => {
    const cart = await cartFor('shown', { voucher: voucher('fixed', 5) }, taxed)
    expect(
      pick(cart, [
        'rawShipping',
        'shippingPrice',
        'rawTotal',
        'rawTax',
        'rawTaxIncluded',
        'rawTaxAdded',
        'rawSubtotalAfterDiscount',
      ])
    ).toEqual({
      rawShipping: '6.00',
      shippingPrice: 6,
      rawTotal: '13.00',
      rawTax: '2.17',
      rawTaxIncluded: '2.17',
      rawTaxAdded: '0.00',
      rawSubtotalAfterDiscount: '7.00',
    })
  })

  it('tax added at checkout: the fee shows as entered and its tax joins the Tax row', async () => {
    const cart = await cartFor('checkout', { voucher: voucher('fixed', 5) }, taxed)
    expect(
      pick(cart, [
        'rawShipping',
        'rawTotal',
        'rawTaxAdded',
        'rawTax',
        'rawTaxAddedPickup',
        'rawSubtotalAfterDiscount',
        'amountDue',
      ])
    ).toEqual({
      rawShipping: '5.00',
      rawTotal: '12.00',
      rawTaxAdded: '2.00',
      rawTax: '2.00',
      // A collected order pays no fee, so none of its tax.
      rawTaxAddedPickup: '1.00',
      rawSubtotalAfterDiscount: '6.00',
      amountDue: '12.00',
    })
  })

  it('a waived fee carries no tax', async () => {
    const cart = await cartFor('checkout', { voucher: voucher('free_shipping', 0) }, taxed)
    expect(pick(cart, ['rawShipping', 'rawTaxAdded', 'rawTotal'])).toEqual({
      rawShipping: '0.00',
      rawTaxAdded: '2.00',
      rawTotal: '12.00',
    })
  })

  it('stays untaxed while the switch is off, in every mode', async () => {
    for (const mode of Object.keys(MODES)) {
      const cart = await cartFor(mode, {})
      expect(cart.rawShipping).toBe('5.00')
      // 2.00 on the goods in every mode, none on the fee.
      expect(cart.rawTax).toBe('2.00')
    }
  })
})

describe('EcommerceProvider — store tax on a regional store', () => {
  const regionalCart = (invoice: Json, env: Partial<ProviderEnv>) =>
    runProvider(emit(store(REGIONAL), invoices(invoice)), {
      cart: ONE_TEN,
      tables: FRANCE_TABLES,
      ...env,
    })

  it("settles the destination's added rate after the voucher, delivery included, in 'checkout' mode", async () => {
    const cart = await regionalCart({ taxAddedAtCheckout: true }, { voucher: voucher('fixed', 5) })
    expect((cart.items as Json[])[0].price).toBe('10.00')
    expect(
      pick(cart, [
        ...TOTAL_KEYS,
        'rawTaxAdded',
        'rawTaxIncluded',
        'taxAddedVisible',
        'rawDiscountedSubtotal',
        'discountedSubtotalVisible',
        'taxRateLabel',
      ])
    ).toEqual({
      rawSubtotal: '10.00',
      rawDiscount: '5.00',
      rawShipping: '5.00',
      rawTotal: '12.00',
      rawSubtotalAfterDiscount: '6.00',
      amountDue: '12.00',
      amountDuePickup: '6.00',
      rawTaxAdded: '2.00',
      rawTaxIncluded: '0.00',
      taxAddedVisible: 'true',
      rawDiscountedSubtotal: '5.00',
      discountedSubtotalVisible: 'true',
      taxRateLabel: '20%',
    })
    // The shipping method is listed before the tax it is charged at checkout.
    expect((cart.shippingOptions as Json[])[0].price).toBe('5.00')
  })

  it("keeps the shown store's figures and reports the tax inside them", async () => {
    const cart = await regionalCart({}, { voucher: voucher('fixed', 5) })
    expect(
      pick(cart, [
        'rawSubtotal',
        'rawShipping',
        'rawTotal',
        'rawTax',
        'rawTaxIncluded',
        'rawTaxAdded',
      ])
    ).toEqual({
      rawSubtotal: '12.00',
      rawShipping: '6.00',
      rawTotal: '13.00',
      // 7.00 of goods and 6.00 of delivery, each with 20% inside.
      rawTax: '2.17',
      rawTaxIncluded: '2.17',
      rawTaxAdded: '0.00',
    })
    expect((cart.shippingOptions as Json[])[0].price).toBe('6.00')
  })

  it('spreads a fixed voucher over mixed rates by line and labels no single rate', async () => {
    const cart = await regionalCart(
      { taxAddedAtCheckout: true },
      {
        cart: [
          { id: 'l1', productId: 'p1', price: 10, quantity: 1 },
          { id: 'l2', productId: 'p2', price: 10, quantity: 1, categoryIds: ['books'] },
        ],
        voucher: voucher('fixed', 10),
        tables: {
          ...FRANCE_TABLES,
          teleport_tax_rates: [
            ...FRANCE_TABLES.teleport_tax_rates,
            { id: 't2', country_code: 'FR', category_id: 'books', rate: 10, tax_mode: 'added' },
          ],
        },
      }
    )
    expect(
      pick(cart, [
        'rawDiscountedSubtotal',
        'rawTaxAdded',
        'rawTaxAddedPickup',
        'rawTotal',
        'taxRateLabel',
      ])
    ).toEqual({
      rawDiscountedSubtotal: '10.00',
      // 5.00 at 20% and 5.00 at 10%, plus 1.00 on the 5.00 delivery.
      rawTaxAdded: '2.50',
      rawTaxAddedPickup: '1.50',
      rawTotal: '17.50',
      taxRateLabel: '',
    })
  })
})

describe('EcommerceProvider — store tax follows the discount to its lines', () => {
  it('taxes a product-scoped voucher at the rate of the line it came off, never beyond that line', async () => {
    // A 15.00 voucher on the 10% line: the engine takes at most that line's
    // 10.00, so the 20% line keeps its whole tax. Spread by value instead, the
    // two lines would each lose 5.00 and the tax would read 1.50.
    const cart = await runProvider(emit(store(REGIONAL), invoices({ taxAddedAtCheckout: true })), {
      cart: [
        { id: 'l1', productId: 'p1', price: 10, quantity: 1 },
        { id: 'l2', productId: 'p2', price: 10, quantity: 1, categoryIds: ['books'] },
      ],
      voucher: { ...voucher('fixed', 15), applies_to_all_products: false, product_ids: '["p2"]' },
      tables: {
        ...FRANCE_TABLES,
        teleport_tax_rates: [
          ...FRANCE_TABLES.teleport_tax_rates,
          { id: 't2', country_code: 'FR', category_id: 'books', rate: 10, tax_mode: 'added' },
        ],
      },
    })
    expect(
      pick(cart, [
        'rawDiscount',
        'rawDiscountedSubtotal',
        'rawTaxAddedPickup',
        'rawSubtotalAfterDiscount',
      ])
    ).toEqual({
      rawDiscount: '10.00',
      rawDiscountedSubtotal: '10.00',
      rawTaxAddedPickup: '2.00',
      rawSubtotalAfterDiscount: '12.00',
    })
  })
})

describe('EcommerceProvider — store tax plumbing', () => {
  it('mirrors the store tax into workflow_cart_settings for the standalone handlers', async () => {
    const { storage } = await runProviderWithStorage(
      emit(store(), invoices({ taxAddedAtCheckout: true, taxDeliveryFee: true })),
      { cart: ONE_TEN }
    )
    expect(JSON.parse(storage.getItem('workflow_cart_settings') as string).taxConfig).toEqual({
      storefrontTaxRate: 0,
      rate: 20,
      mode: 'checkout',
      delivery: true,
    })
  })

  it('emits the shared tax helpers exactly once', () => {
    const source = generateEcommerceContextFileContent(store(REGIONAL), invoices({}), 'ds-1')
    expect(source.split(StoreTax.generateStoreTaxHelperCode()).length).toBe(2)
    expect(source).toContain('const STORE_TAX = {"rate":20,"mode":"shown","delivery":false}')
  })

  it('shows a line price by the shared shown rule (__txShownUnit) in every mode', () => {
    const shownUnit = new Function(
      `${StoreTaxSource.generateStoreTaxHelperCode()}\nreturn __txShownUnit`
    )() as (
      stored: number,
      rate: number,
      withTax: boolean,
      mode: string,
      decimals: number
    ) => { unit: number }
    const grab = (source: string, name: string): string => {
      const start = source.indexOf(`function ${name}(`)
      return source.slice(start, source.indexOf('\n}', start) + 2)
    }
    for (const mode of Object.keys(MODES)) {
      const source = generateEcommerceContextFileContent(
        store(),
        invoices({ defaultTaxRate: 19, ...MODES[mode] }),
        'ds-1'
      )
      const rate = Number(
        (source.match(/const STOREFRONT_TAX_RATE = ([\d.]+)/) as RegExpMatchArray)[1]
      )
      const display = new Function(
        `const STOREFRONT_TAX_RATE = ${rate}\n${grab(source, 'roundMoney')}\n${grab(
          source,
          'applyStorefrontTax'
        )}\nreturn applyStorefrontTax`
      )() as (amount: number) => number
      for (const price of [0, 10, 19.99, 0.05, 1234.56, 33.333]) {
        expect(display(price)).toBe(shownUnit(price, 19, mode === 'included', mode, 2).unit)
      }
    }
  })
})
