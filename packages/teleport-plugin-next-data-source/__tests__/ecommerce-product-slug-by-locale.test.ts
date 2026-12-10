import { generateEcommerceProductTransformationCode } from '../src/transformations/ecommerce-product'
import { generateSharedTransformationCode } from '../src/transformations/shared-utils'

/**
 * A product's address in every language (`slugByLocale`), for the details
 * page's links to itself in the other languages (hreflang, the language
 * switcher): the translated slug, or the main slug for a language the product
 * is not translated into. A single-language store gets nothing new.
 */

type BuildProduct = (record: unknown, options?: unknown) => Record<string, unknown>

const evalBuildProduct = (localized: boolean): BuildProduct => {
  const code =
    generateSharedTransformationCode() +
    '\n' +
    generateEcommerceProductTransformationCode(
      localized ? { localization: { mainLocale: 'en', secondaryLocales: ['es', 'ja'] } } : {}
    )
  return new Function(code + '\nreturn buildEcommerceProduct;')() as BuildProduct
}

const PRODUCT = { id: '7', name: 'Mug', slug: 'mug', price: 12, currency: 'USD' }

describe('ecommerce product transform — slug per language', () => {
  it('names each language’s slug, the main slug where a language has none', () => {
    const product = evalBuildProduct(true)(
      { ...PRODUCT, es_slug: 'taza', ja_slug: '' },
      { currentLanguage: 'es', mainLanguage: 'en' }
    )
    expect(product.slug).toBe('taza')
    expect(product.slugByLocale).toEqual({ en: 'mug', es: 'taza', ja: 'mug' })
  })

  it('adds nothing to a single-language store', () => {
    const code = generateEcommerceProductTransformationCode({})
    expect(code).not.toContain('PRODUCT_LOCALES')
    expect(evalBuildProduct(false)(PRODUCT)).not.toHaveProperty('slugByLocale')
  })
})
