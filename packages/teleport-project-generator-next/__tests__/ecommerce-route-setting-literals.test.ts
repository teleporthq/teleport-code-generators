import { parse } from '@babel/parser'
import { UIDLEcommerceSettings } from '@teleporthq/teleport-types'
import {
  generateDeliveryPriceApiRoute,
  generateLowStockAlertApiRoute,
  generateStockCheckApiRoute,
} from '../src/ecommerce/ecommerce-api-routes-generator'

/**
 * Store settings pasted into a generated route become a number, a boolean or
 * null there: a value saved as text can never run as code on the server.
 */

const HOSTILE = '0; require("child_process").execSync("id")'

const settingsWith = (values: Record<string, unknown>): UIDLEcommerceSettings =>
  ({
    cashOnDelivery: true,
    deliveryEnabled: true,
    storePickupEnabled: false,
    guestCheckout: true,
    stockManagement: true,
    orderNotifications: false,
    deliveryConfig: {
      deliveryPrice: values.deliveryPrice,
      freeDeliveryEnabled: values.freeDeliveryEnabled,
      freeDeliveryThreshold: values.freeDeliveryThreshold,
      estimatedDeliveryDays: values.estimatedDeliveryDays,
      allowDeliveryNotes: true,
    },
    stockManagementConfig: {
      allowBackorders: values.allowBackorders,
      lowStockThreshold: values.lowStockThreshold,
      lowStockAlerts: true,
      outOfStockVisibility: 'visible',
      maxQuantityPerProduct: values.maxQuantityPerProduct,
      lowStockAlertConfig: {
        provider: 'resend',
        notificationEmails: ['owner@example.com'],
      },
    },
    orderNotificationConfig: null,
    paymentProviders: [],
  } as unknown as UIDLEcommerceSettings)

/** The plain function calls in a route: a pasted value must add none. */
const freeCalls = (code: string): string[] => {
  const calls: string[] = []
  const visit = (node: any) => {
    if (!node || typeof node.type !== 'string') {
      return
    }
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
      calls.push(node.callee.name)
    }
    for (const key of Object.keys(node)) {
      const child = node[key]
      if (Array.isArray(child)) {
        child.forEach(visit)
      } else if (child && typeof child === 'object' && key !== 'loc') {
        visit(child)
      }
    }
  }
  visit(parse(code, { sourceType: 'module' }).program)
  return calls
}

/** The source text a `const|var NAME = …` starts with, or of a property `NAME: …`. */
const valueOf = (code: string, name: string): string => {
  const match = new RegExp(`(?:const|var)\\s+${name}\\s*=\\s*([^\\n]+)`).exec(code)
  return match ? match[1].trim() : ''
}

const ROUTES = (settings: UIDLEcommerceSettings) => [
  generateDeliveryPriceApiRoute(settings),
  generateStockCheckApiRoute(settings, 'postgresql', { connectionString: 'env:DATABASE_URL' }),
  generateStockCheckApiRoute(settings, null, null),
  generateLowStockAlertApiRoute(settings),
]

describe('store settings pasted into generated routes', () => {
  it('turn text into a number, a boolean or null, never into code', () => {
    const hostile = settingsWith({
      deliveryPrice: HOSTILE,
      freeDeliveryEnabled: HOSTILE,
      freeDeliveryThreshold: HOSTILE,
      estimatedDeliveryDays: HOSTILE,
      allowBackorders: HOSTILE,
      lowStockThreshold: HOSTILE,
      maxQuantityPerProduct: HOSTILE,
    })
    const plain = ROUTES(settingsWith({}))
    ROUTES(hostile).forEach((code, index) => {
      expect(code).not.toContain('child_process')
      expect(freeCalls(code)).toEqual(freeCalls(plain[index]))
    })
    const delivery = generateDeliveryPriceApiRoute(hostile)
    expect(valueOf(delivery, 'basePrice')).toBe('0')
    expect(valueOf(delivery, 'freeDeliveryEnabled')).toBe('false')
    expect(valueOf(delivery, 'freeDeliveryThreshold')).toBe('0')
    expect(delivery).toContain('estimatedDays: null,')
  })

  it('keeps the values a merchant saves today', () => {
    const settings = settingsWith({
      deliveryPrice: 4.5,
      freeDeliveryEnabled: true,
      freeDeliveryThreshold: 50,
      estimatedDeliveryDays: 3,
      allowBackorders: true,
      lowStockThreshold: 2,
      maxQuantityPerProduct: 7,
    })
    const delivery = generateDeliveryPriceApiRoute(settings)
    expect(valueOf(delivery, 'basePrice')).toBe('4.5')
    expect(valueOf(delivery, 'freeDeliveryEnabled')).toBe('true')
    expect(valueOf(delivery, 'freeDeliveryThreshold')).toBe('50')
    expect(delivery).toContain('estimatedDays: 3,')

    const stock = generateStockCheckApiRoute(settings, 'postgresql', {
      connectionString: 'env:DATABASE_URL',
    })
    expect(valueOf(stock, 'maxQtyPerProduct')).toBe('7')
    expect(valueOf(stock, 'allowBackorders')).toBe('true')
    expect(generateStockCheckApiRoute(settings, null, null)).toContain(
      'maxQuantityPerProduct: 7 })'
    )
    expect(generateLowStockAlertApiRoute(settings)).toMatch(/providedThreshold : 2\n/)

    const numericText = settingsWith({
      deliveryPrice: '4.5',
      freeDeliveryEnabled: 'true',
      freeDeliveryThreshold: '50',
      estimatedDeliveryDays: null,
      allowBackorders: false,
      lowStockThreshold: undefined,
      maxQuantityPerProduct: null,
    })
    const fromText = generateDeliveryPriceApiRoute(numericText)
    expect(valueOf(fromText, 'basePrice')).toBe('4.5')
    expect(valueOf(fromText, 'freeDeliveryEnabled')).toBe('true')
    expect(valueOf(fromText, 'freeDeliveryThreshold')).toBe('50')
    expect(fromText).toContain('estimatedDays: null,')
    expect(generateLowStockAlertApiRoute(numericText)).toMatch(/providedThreshold : 5\n/)
    const stockFromText = generateStockCheckApiRoute(numericText, 'postgresql', {
      connectionString: 'env:DATABASE_URL',
    })
    expect(valueOf(stockFromText, 'maxQtyPerProduct')).toBe('null')
    expect(valueOf(stockFromText, 'allowBackorders')).toBe('false')
  })
})
