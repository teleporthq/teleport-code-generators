import { UIDLAdTracking } from '@teleporthq/teleport-types'
import { buildAdPixelsSource, sanitizeAdTracking } from '../src/analytics/ad-pixels-source'

/**
 * The generated `lib/teleport-ad-pixels.js`, run against a stubbed browser
 * (node env: fake window, document and localStorage). What it appends to the
 * page and what it hands each platform's stub queue is what a real browser
 * would send to the ad platforms.
 */

type Args = unknown[]
interface FakeScript {
  src: string
  async: boolean
  onload?: (this: FakeScript) => void
}

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => (values.has(key) ? values.get(key) : null),
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
  }
}

const META_ID = '123456789012345'

function config(overrides: Partial<UIDLAdTracking> = {}): UIDLAdTracking {
  return {
    requiresConsent: false,
    skipPaths: [],
    productionHosts: [],
    platforms: { meta: { pixelId: META_ID, events: true } },
    ...overrides,
  }
}

function boot(
  adTracking: UIDLAdTracking,
  options: {
    hostname?: string
    pathname?: string
    storage?: ReturnType<typeof memoryStorage>
    locales?: string[]
  } = {}
) {
  const storage = options.storage || memoryStorage()
  const scripts: FakeScript[] = []
  const listeners: Record<string, Array<() => void>> = {}
  const fakeDocument = {
    createElement: (): FakeScript => ({ src: '', async: false }),
    getElementsByTagName: (): unknown[] => [],
    head: {
      appendChild: (script: FakeScript) => {
        scripts.push(script)
        return script
      },
    },
  }
  const fakeWindow: Record<string, any> = {
    location: {
      hostname: options.hostname || 'shop.example.com',
      pathname: options.pathname || '/',
    },
    localStorage: storage,
    addEventListener: (type: string, listener: () => void) => {
      listeners[type] = (listeners[type] || []).concat([listener])
    },
  }
  const body = buildAdPixelsSource(adTracking).replace(/^export\s+/gm, '')
  // tslint:disable-next-line:function-constructor
  const runtime = new Function(
    'window',
    'document',
    `${body}\nreturn { startAdPixels, adPixelsPageView, adPixelsTrack }`
  )(fakeWindow, fakeDocument)

  const queued = (queue: unknown[] | undefined): Args[] =>
    (queue || []).map((entry) => Array.prototype.slice.call(entry))
  return {
    runtime,
    window: fakeWindow,
    storage,
    scripts,
    srcs: () => scripts.map((script) => script.src),
    start: () => runtime.startAdPixels({ locales: options.locales || [] }),
    navigate: (pathname: string) => {
      fakeWindow.location.pathname = pathname
      runtime.adPixelsPageView(pathname)
    },
    // What the visitor's banner Accept / Decline does: write, then announce.
    answerBanner: (answer: 'accepted' | 'declined') => {
      storage.setItem('cookieConsent', answer)
      ;(listeners['teleport:local-storage'] || []).forEach((listener) => listener())
    },
    fbq: () => queued(fakeWindow.fbq && fakeWindow.fbq.queue),
    // The TikTok stub queues [method, ...args] arrays on the `ttq` array itself.
    ttq: () => (fakeWindow.ttq ? Array.from(fakeWindow.ttq as Args[]) : []),
    pintrk: () => queued(fakeWindow.pintrk && fakeWindow.pintrk.queue),
    snaptr: () => queued(fakeWindow.snaptr && fakeWindow.snaptr.queue),
    lintrk: () => (fakeWindow.lintrk ? (fakeWindow.lintrk.q as Args[]) : []),
    twq: () => queued(fakeWindow.twq && fakeWindow.twq.queue),
    dataLayer: () => queued(fakeWindow.dataLayer),
  }
}

const META_SCRIPT = 'https://connect.facebook.net/en_US/fbevents.js'
const tracked = (calls: Args[], event: string) =>
  calls.filter((call) => call[0] === 'track' && call[1] === event)

describe('ad pixels runtime — consent', () => {
  it('loads nothing on a site with a banner until the visitor accepts', () => {
    const page = boot(config({ requiresConsent: true }))
    page.start()
    expect(page.scripts).toHaveLength(0)
    expect(page.window.fbq).toBeUndefined()
    expect(page.window.tpAdPixels).toBeDefined()

    // Events before consent are dropped, not replayed later.
    page.window.tpAdPixels.track('add_to_cart', { value: 10, currency: 'EUR' })
    expect(page.window.fbq).toBeUndefined()

    page.answerBanner('accepted')
    expect(page.srcs()).toEqual([META_SCRIPT])
    expect(page.fbq()).toEqual([
      ['set', 'autoConfig', false, META_ID],
      ['init', META_ID],
      ['track', 'PageView'],
    ])
  })

  it('keeps Meta from counting pages and buttons on its own (no double page views, nothing on skipped pages)', () => {
    const page = boot(config())
    page.start()
    expect(page.window.fbq.disablePushState).toBe(true)
    expect(page.fbq()[0]).toEqual(['set', 'autoConfig', false, META_ID])
  })

  it('tells the loaded platforms to stop on Decline, and to go on when the visitor accepts again', () => {
    const page = boot(
      config({
        requiresConsent: true,
        platforms: {
          meta: { pixelId: META_ID, events: true },
          googleAds: { adsId: 'AW-123456789', events: true },
          tiktok: { pixelId: 'C4ABCDEFGHIJ1234567K', events: true },
          microsoft: { uetTagId: '187654321', events: true },
        },
      }),
      { storage: memoryStorage({ cookieConsent: 'accepted' }) }
    )
    page.start()
    page.answerBanner('declined')
    page.answerBanner('declined')
    expect(page.fbq().filter((call) => call[0] === 'consent')).toEqual([['consent', 'revoke']])
    expect(page.ttq().filter((call) => call[0] === 'revokeConsent')).toHaveLength(1)
    // UET's queue takes a command's parts one after another (Microsoft's own snippet).
    expect(page.window.uetq.slice(-3)).toEqual(['consent', 'update', { ad_storage: 'denied' }])
    expect(
      page.dataLayer().filter((call) => call[0] === 'consent' && call[1] === 'update')
    ).toEqual([
      [
        'consent',
        'update',
        { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' },
      ],
    ])

    page.answerBanner('accepted')
    expect(page.fbq().filter((call) => call[0] === 'consent')).toEqual([
      ['consent', 'revoke'],
      ['consent', 'grant'],
    ])
    expect(page.ttq().filter((call) => call[0] === 'grantConsent')).toHaveLength(1)
    page.navigate('/next')
    expect(tracked(page.fbq(), 'PageView')).toHaveLength(2)
  })

  it('never loads after Decline, and loads when the visitor accepts later', () => {
    const page = boot(config({ requiresConsent: true }))
    page.start()
    page.answerBanner('declined')
    page.navigate('/pricing')
    page.window.tpAdPixels.track('lead', {})
    expect(page.scripts).toHaveLength(0)

    page.answerBanner('accepted')
    expect(page.srcs()).toEqual([META_SCRIPT])
  })

  it('starts at once for a visitor who accepted on an earlier visit', () => {
    const page = boot(config({ requiresConsent: true }), {
      storage: memoryStorage({ cookieConsent: 'accepted' }),
    })
    page.start()
    expect(page.srcs()).toEqual([META_SCRIPT])
  })

  it('loads at start on a site without a banner', () => {
    const page = boot(config())
    page.start()
    expect(page.srcs()).toEqual([META_SCRIPT])
    expect(tracked(page.fbq(), 'PageView')).toHaveLength(1)
  })

  it('stops sending once consent is withdrawn', () => {
    const page = boot(config({ requiresConsent: true }), {
      storage: memoryStorage({ cookieConsent: 'accepted' }),
    })
    page.start()
    page.answerBanner('declined')
    page.navigate('/next')
    page.window.tpAdPixels.track('add_to_cart', {})
    expect(tracked(page.fbq(), 'PageView')).toHaveLength(1)
    expect(tracked(page.fbq(), 'AddToCart')).toHaveLength(0)
  })
})

describe('ad pixels runtime — where they run', () => {
  it('⛔ a staging address sends nothing, even with consent given', () => {
    const page = boot(
      config({ requiresConsent: true, productionHosts: ['example.com', 'www.example.com'] }),
      {
        hostname: 'my-site-staging.teleporthq.app',
        storage: memoryStorage({ cookieConsent: 'accepted' }),
      }
    )
    page.start()
    page.answerBanner('accepted')
    page.navigate('/products')
    page.window.tpAdPixels.track('purchase', { orderId: 'o-1', value: 5, currency: 'USD' })
    expect(page.scripts).toHaveLength(0)
    expect(page.window.fbq).toBeUndefined()
  })

  it('runs on a production host, in any letter case', () => {
    const page = boot(config({ productionHosts: ['www.example.com'] }), {
      hostname: 'WWW.Example.com',
    })
    page.start()
    expect(page.srcs()).toEqual([META_SCRIPT])
  })

  it('stays silent on a skipped page, with its locale prefix, and its children', () => {
    const page = boot(config({ skipPaths: ['/admin-panel', '/admin-panel/*'] }), {
      pathname: '/fr/admin-panel',
      locales: ['fr'],
    })
    page.start()
    page.window.tpAdPixels.track('add_to_cart', {})
    page.navigate('/fr/admin-panel/orders/')
    expect(page.scripts).toHaveLength(0)

    // Leaving the admin for a public page starts the pixels there.
    page.navigate('/fr/shop')
    expect(page.srcs()).toEqual([META_SCRIPT])
    expect(tracked(page.fbq(), 'PageView')).toHaveLength(1)
  })
})

describe('ad pixels runtime — page views', () => {
  it('sends one page view per in-site navigation, none for the same path again', () => {
    const page = boot(config())
    page.start()
    // The pages-router announces the landing page again while hydrating.
    page.runtime.adPixelsPageView('/')
    page.navigate('/about')
    page.navigate('/about')
    page.navigate('/')
    expect(tracked(page.fbq(), 'PageView')).toHaveLength(3)
    expect(page.srcs()).toEqual([META_SCRIPT])
  })

  it('does not count the page coming back after a skipped page as a repeat', () => {
    const page = boot(config({ skipPaths: ['/admin-panel'] }))
    page.start()
    page.navigate('/admin-panel')
    page.navigate('/')
    expect(tracked(page.fbq(), 'PageView')).toHaveLength(2)
  })
})

describe('ad pixels runtime — Meta events', () => {
  const items = [
    { item_id: 'p1', item_name: 'Mug', price: 10, quantity: 2 },
    { item_id: 'p2', item_name: 'Cup', price: 5, quantity: 1 },
  ]

  it('maps the commerce funnel and the outcomes', () => {
    const page = boot(config())
    page.start()
    const track = page.window.tpAdPixels.track
    track('view_item', { recordId: 'p1', value: 10, currency: 'eur' })
    track('add_to_cart', { items, value: 25, currency: 'EUR' })
    track('remove_from_cart', { items })
    track('begin_checkout', { items, value: 25, currency: 'EUR' })
    track('lead', { recordId: 'contact-form' })
    track('signup', {})
    track('newsletter', {})
    track('booking_made', { value: 80, currency: 'EUR', id: 'b-1' })
    track('search', { query: 'blue mug', results: 3 })
    track('popup_shown', {})

    expect(page.fbq().slice(3)).toEqual([
      [
        'track',
        'ViewContent',
        { content_ids: ['p1'], content_type: 'product', value: 10, currency: 'EUR' },
      ],
      [
        'track',
        'AddToCart',
        {
          content_ids: ['p1', 'p2'],
          content_type: 'product',
          value: 25,
          currency: 'EUR',
          num_items: 3,
        },
      ],
      [
        'track',
        'InitiateCheckout',
        {
          content_ids: ['p1', 'p2'],
          content_type: 'product',
          value: 25,
          currency: 'EUR',
          num_items: 3,
        },
      ],
      ['track', 'Lead', {}],
      ['track', 'CompleteRegistration', {}],
      ['track', 'Lead', { content_category: 'newsletter' }],
      ['track', 'Schedule', { value: 80, currency: 'EUR' }],
      ['track', 'Search', { search_string: 'blue mug' }],
    ])
  })

  it('sends one Purchase per order, with the order id as its event id, across reloads', () => {
    const storage = memoryStorage()
    const page = boot(config(), { storage })
    page.start()
    const purchase = { orderId: 'order-7', value: 25, currency: 'EUR', items }
    page.window.tpAdPixels.track('purchase', purchase)
    page.window.tpAdPixels.track('purchase', purchase)
    expect(tracked(page.fbq(), 'Purchase')).toEqual([
      [
        'track',
        'Purchase',
        {
          content_ids: ['p1', 'p2'],
          content_type: 'product',
          value: 25,
          currency: 'EUR',
          num_items: 3,
        },
        { eventID: 'order-7' },
      ],
    ])
    expect(JSON.parse(storage.getItem('tp_ad_purchases') as string)).toEqual(['order-7'])

    // The shopper refreshes the confirmation page: a new page load, same storage.
    const reloaded = boot(config(), { storage })
    reloaded.start()
    reloaded.window.tpAdPixels.track('purchase', purchase)
    expect(tracked(reloaded.fbq(), 'Purchase')).toHaveLength(0)
  })

  it('⛔ stores no purchase ledger before consent', () => {
    const storage = memoryStorage()
    const page = boot(config({ requiresConsent: true }), { storage })
    page.start()
    page.window.tpAdPixels.track('purchase', { orderId: 'order-8', value: 5, currency: 'EUR' })
    expect(storage.getItem('tp_ad_purchases')).toBeNull()
  })

  it('skips a lead from a form a feature owns', () => {
    const page = boot(config())
    page.start()
    page.window.tpAdPixels.track('lead', { recordId: 'checkout-form', ads: false })
    expect(tracked(page.fbq(), 'Lead')).toHaveLength(0)
  })

  describe('one submit, one lead', () => {
    let now = 1_000_000
    let dateNow: jest.SpyInstance
    beforeEach(() => {
      dateNow = jest.spyOn(Date, 'now').mockImplementation(() => now)
    })
    afterEach(() => dateNow.mockRestore())

    it('sends one Lead when the form handler and a workflow both report the submit', () => {
      const page = boot(config())
      page.start()
      page.window.tpAdPixels.track('lead', { recordId: 'form-settings-id' })
      now += 3000
      page.window.tpAdPixels.track('lead', { recordId: 'contact-form' })
      expect(tracked(page.fbq(), 'Lead')).toHaveLength(1)

      now += 10_000
      page.window.tpAdPixels.track('lead', { recordId: 'contact-form' })
      expect(tracked(page.fbq(), 'Lead')).toHaveLength(2)
    })

    it('keeps out the other reports of a submit a feature form flagged first', () => {
      const page = boot(config())
      page.start()
      page.window.tpAdPixels.track('lead', { recordId: 'checkout-form', ads: false })
      now += 1000
      page.window.tpAdPixels.track('lead', { recordId: 'form-settings-id' })
      expect(tracked(page.fbq(), 'Lead')).toHaveLength(0)
    })
  })

  it('sends page views only when the platform has events off', () => {
    const page = boot(config({ platforms: { meta: { pixelId: META_ID, events: false } } }))
    page.start()
    page.window.tpAdPixels.track('add_to_cart', { value: 1, currency: 'EUR' })
    page.navigate('/next')
    expect(page.fbq().map((call) => call[1])).toEqual([
      'autoConfig',
      META_ID,
      'PageView',
      'PageView',
    ])
  })
})

describe('ad pixels runtime — ids are data, never code', () => {
  it('⛔ drops an id that is not a pixel id, and loads nothing for it', () => {
    const evil = '1"); alert(1);//'
    const adTracking = config({ platforms: { meta: { pixelId: evil, events: true } } })
    expect(buildAdPixelsSource(adTracking)).not.toContain('alert(1)')
    const page = boot(adTracking)
    page.start()
    expect(page.scripts).toHaveLength(0)
    expect(page.window.fbq).toBeUndefined()
  })

  it('emits one plain module: no template syntax, the config as JSON', () => {
    const source = buildAdPixelsSource(config())
    expect(source).not.toContain('`')
    expect(source).not.toContain('${')
    expect(source).toContain(
      'const AD_PIXELS = {"requiresConsent":false,"skipPaths":[],"productionHosts":[],"platforms":{"meta":{"pixelId":"123456789012345","events":true}}}'
    )
    expect(source).toMatch(/export function startAdPixels\(/)
    expect(source).toMatch(/export function adPixelsPageView\(/)
    expect(source).toMatch(/export function adPixelsTrack\(/)
  })
})

describe('ad pixels runtime — the other platforms', () => {
  const ALL: UIDLAdTracking['platforms'] = {
    googleAds: {
      adsId: 'AW-123456789',
      purchaseLabel: 'AbC-D_efG',
      leadLabel: 'LeAd_1',
      events: true,
    },
    tiktok: { pixelId: 'C4ABCDEFGHIJ1234567K', events: true },
    pinterest: { tagId: '2612345678901', events: true },
    snapchat: { pixelId: '0c1d2e3f-4a5b-4c6d-8e7f-a1b2c3d4e5f6', events: true },
    linkedin: { partnerId: '1234567' },
    x: { pixelId: 'o1abc' },
    microsoft: { uetTagId: '187654321', events: true },
  }

  function bootAll() {
    const page = boot(config({ platforms: ALL }))
    page.start()
    return page
  }

  it('loads each platform once, from its own host', () => {
    const page = bootAll()
    page.navigate('/a')
    page.navigate('/b')
    expect(page.srcs()).toEqual([
      'https://www.googletagmanager.com/gtag/js?id=AW-123456789',
      'https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=C4ABCDEFGHIJ1234567K&lib=ttq',
      'https://s.pinimg.com/ct/core.js',
      'https://sc-static.net/scevent.min.js',
      'https://snap.licdn.com/li.lms-analytics/insight.min.js',
      'https://static.ads-twitter.com/uwt.js',
      'https://bat.bing.com/bat.js',
    ])
    expect(page.window._linkedin_data_partner_ids).toEqual(['1234567'])
  })

  it('Google Ads: config on load, page views after, conversions with their labels', () => {
    const page = bootAll()
    page.navigate('/a')
    page.window.tpAdPixels.track('add_to_cart', { value: 3, currency: 'USD' })
    page.window.tpAdPixels.track('purchase', { orderId: 'o-1', value: 30, currency: 'USD' })
    page.window.tpAdPixels.track('lead', { recordId: 'contact' })
    page.window.tpAdPixels.track('newsletter', {})
    const calls = page.dataLayer()
    expect(calls[0][0]).toBe('js')
    expect(calls.slice(1)).toEqual([
      ['config', 'AW-123456789'],
      ['event', 'page_view', { send_to: 'AW-123456789' }],
      [
        'event',
        'conversion',
        { send_to: 'AW-123456789/AbC-D_efG', value: 30, currency: 'USD', transaction_id: 'o-1' },
      ],
      ['event', 'conversion', { send_to: 'AW-123456789/LeAd_1' }],
      ['event', 'conversion', { send_to: 'AW-123456789/LeAd_1' }],
    ])
  })

  it('Google Ads: reuses the Google tag the site already loads', () => {
    const page = boot(config({ platforms: { googleAds: ALL.googleAds } }))
    const calls: Args[] = []
    page.window.gtag = (...args: Args) => calls.push(args)
    page.start()
    expect(page.scripts).toHaveLength(0)
    expect(calls).toEqual([['config', 'AW-123456789']])
  })

  it('TikTok: page(), standard events, the order id as event_id', () => {
    const page = bootAll()
    page.navigate('/a')
    const track = page.window.tpAdPixels.track
    track('view_item', { recordId: 'p1', value: 4, currency: 'USD' })
    track('purchase', { orderId: 'o-2', value: 9, currency: 'USD' })
    track('lead', {})
    track('signup', {})
    track('newsletter', {})
    track('booking_made', {})
    track('search', { query: 'mug' })
    expect(page.ttq()).toEqual([
      ['page'],
      ['page'],
      [
        'track',
        'ViewContent',
        { content_ids: ['p1'], content_type: 'product', value: 4, currency: 'USD' },
      ],
      ['track', 'Purchase', { value: 9, currency: 'USD' }, { event_id: 'o-2' }],
      ['track', 'Lead', {}],
      ['track', 'CompleteRegistration', {}],
      ['track', 'Subscribe', {}],
      ['track', 'Schedule', {}],
      ['track', 'Search', { search_string: 'mug' }],
    ])
  })

  it('Pinterest: page, its own event names, the order id for dedupe', () => {
    const page = bootAll()
    const track = page.window.tpAdPixels.track
    track('add_to_cart', { items: [{ item_id: 'p1', quantity: 2 }], value: 8, currency: 'USD' })
    track('begin_checkout', {})
    track('purchase', { orderId: 'o-3', value: 8, currency: 'USD' })
    track('newsletter', {})
    track('search', { query: 'mug' })
    expect(page.pintrk()).toEqual([
      ['load', '2612345678901'],
      ['page'],
      [
        'track',
        'addtocart',
        { value: 8, currency: 'USD', order_quantity: 2, line_items: [{ product_id: 'p1' }] },
      ],
      ['track', 'checkout', { value: 8, currency: 'USD', order_id: 'o-3', event_id: 'o-3' }],
      ['track', 'lead', { lead_type: 'Newsletter' }],
      ['track', 'search', { search_query: 'mug' }],
    ])
  })

  it('Snapchat: PAGE_VIEW, its upper-case events, transaction and dedup ids', () => {
    const page = bootAll()
    const track = page.window.tpAdPixels.track
    track('add_to_cart', { recordId: 'p1', value: 8, currency: 'USD' })
    track('purchase', { orderId: 'o-4', value: 8, currency: 'USD' })
    track('booking_made', {})
    expect(page.snaptr()).toEqual([
      ['init', '0c1d2e3f-4a5b-4c6d-8e7f-a1b2c3d4e5f6', {}],
      ['track', 'PAGE_VIEW'],
      ['track', 'ADD_CART', { item_ids: ['p1'], price: 8, currency: 'USD' }],
      [
        'track',
        'PURCHASE',
        { price: 8, currency: 'USD', transaction_id: 'o-4', client_dedup_id: 'o-4' },
      ],
      ['track', 'RESERVE', {}],
    ])
  })

  it('Microsoft UET: its own page load first, then page_view per navigation and events', () => {
    const page = bootAll()
    const bat = page.scripts.find((script) => script.src === 'https://bat.bing.com/bat.js')
    // bat.js arrives: the base code hands the queue to the UET object.
    const pushed: Args[] = []
    page.window.UET = function (
      this: { push: (...args: Args) => void },
      options: Record<string, unknown>
    ) {
      expect(options.ti).toBe('187654321')
      expect(options.enableAutoSpaTracking).toBe(false)
      this.push = (...args: Args) => pushed.push(args)
    }
    bat.onload.call(bat)
    page.navigate('/a')
    page.window.tpAdPixels.track('purchase', { orderId: 'o-5', value: 8, currency: 'USD' })
    page.window.tpAdPixels.track('lead', {})
    expect(pushed).toEqual([
      ['pageLoad'],
      ['event', 'page_view', { page_path: '/a' }],
      [
        'event',
        'purchase',
        { revenue_value: 8, currency: 'USD', transaction_id: 'o-5', ecomm_pagetype: 'purchase' },
      ],
      ['event', 'generate_lead', {}],
    ])
  })

  it('LinkedIn and X: page views only', () => {
    const page = bootAll()
    page.navigate('/a')
    page.window.tpAdPixels.track('purchase', { orderId: 'o-6', value: 8, currency: 'USD' })
    page.window.tpAdPixels.track('lead', {})
    // The base codes count the first page themselves.
    expect(page.lintrk()).toEqual([['track', undefined]])
    expect(page.twq()).toEqual([
      ['config', 'o1abc'],
      ['config', 'o1abc'],
    ])
  })
})

describe('sanitizeAdTracking', () => {
  it('keeps valid ids and drops the rest, platform by platform', () => {
    const clean = sanitizeAdTracking({
      requiresConsent: true,
      skipPaths: ['/admin-panel', 42 as unknown as string, 'no-slash'],
      productionHosts: ['Example.com', 'www.example.com', 'bad host', 'evil.com/"'],
      platforms: {
        meta: { pixelId: '12345678901234', events: true },
        googleAds: {
          adsId: 'AW-123456789',
          purchaseLabel: 'bad label!',
          leadLabel: 'ok_label',
          events: true,
        },
        tiktok: { pixelId: "C4AB'); x()", events: true },
        x: { pixelId: 'o1abc' },
      },
    })
    expect(clean).toEqual({
      requiresConsent: true,
      skipPaths: ['/admin-panel'],
      productionHosts: ['example.com', 'www.example.com'],
      platforms: {
        meta: { pixelId: '12345678901234', events: true },
        googleAds: { adsId: 'AW-123456789', leadLabel: 'ok_label', events: true },
        x: { pixelId: 'o1abc' },
      },
    })
  })

  it('is null when no platform has a valid id', () => {
    expect(sanitizeAdTracking(undefined)).toBeNull()
    expect(
      sanitizeAdTracking(config({ platforms: { meta: { pixelId: 'abc', events: true } } }))
    ).toBeNull()
  })

  it('⛔ fails closed when every production host is invalid', () => {
    expect(sanitizeAdTracking(config({ productionHosts: ['bad host'] }))).toBeNull()
  })

  it('defaults events to on', () => {
    const clean = sanitizeAdTracking(
      config({ platforms: { meta: { pixelId: META_ID } as { pixelId: string; events: boolean } } })
    )
    expect(clean.platforms.meta).toEqual({ pixelId: META_ID, events: true })
  })
})
