import { parse } from '@babel/parser'
import { FileType, ProjectPluginStructure, UIDLAdTracking } from '@teleporthq/teleport-types'
import { NextAnalyticsProjectPlugin } from '../src/analytics/project-plugin'
import { buildTrackerSource, TRACKER_SOURCE } from '../src/analytics/tracker-source'
import { buildTrackerComponentSource } from '../src/analytics/tracker-component'

/**
 * The analytics tracker feeds the ad pixels: every commerce step and outcome it
 * sees is mirrored to `window.tpAdPixels.track` — after its own dedupe, and
 * before its own "analytics off" and server-only guards, so the pixels get
 * events on a site without Teleport analytics and get `booking_made`.
 */

type Sent = Record<string, unknown>

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => (values.has(key) ? values.get(key) : null),
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
  }
}

function bootTracker(source: string, analyticsOn: boolean) {
  const batches: Sent[][] = []
  const mirrored: Array<[string, Record<string, unknown>]> = []
  const documentListeners: Record<string, () => void> = {}
  const fakeDocument = {
    visibilityState: 'visible',
    referrer: '',
    documentElement: { scrollHeight: 0 },
    addEventListener: (type: string, listener: () => void) => {
      documentListeners[type] = listener
    },
    querySelector: (): null => null,
  }
  const fakeWindow = {
    location: { hostname: 'shop.example.com', pathname: '/', search: '' },
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    screen: { width: 1440 },
    innerHeight: 900,
    scrollY: 0,
    addEventListener: (): void => undefined,
    tpAdPixels: {
      track: (name: string, detail: Record<string, unknown>) => mirrored.push([name, detail]),
    },
  }
  const fakeFetch = (url: string, init: { body: string }) => {
    if (!url.endsWith('/heartbeat')) {
      batches.push(JSON.parse(init.body).events)
    }
    return Promise.resolve({ status: 202 })
  }
  const body = source.replace(/^export\s+/gm, '')
  // tslint:disable-next-line:function-constructor
  const tracker = new Function(
    'process',
    'window',
    'document',
    'navigator',
    'fetch',
    'setInterval',
    `${body}\nreturn { initTeleportAnalytics, trackOutcome, trackCommerceEvent }`
  )(
    {
      env: analyticsOn
        ? {
            NEXT_PUBLIC_TELEPORT_ANALYTICS_URL: 'https://analytics.example.com',
            NEXT_PUBLIC_TELEPORT_ANALYTICS_KEY: 'public-key',
          }
        : {},
    },
    fakeWindow,
    fakeDocument,
    { webdriver: false },
    fakeFetch,
    () => 0
  )
  tracker.initTeleportAnalytics({})
  const flush = (): Sent[] => {
    fakeDocument.visibilityState = 'hidden'
    if (documentListeners.visibilitychange) {
      documentListeners.visibilitychange()
    }
    fakeDocument.visibilityState = 'visible'
    return batches.splice(0).flat()
  }
  return { tracker, mirrored, flush }
}

const ownOutcomes = (events: Sent[]) =>
  events.filter((event) => event.type === 'outcome').map((event) => event.name)

describe('tracker with ad pixels — the mirror', () => {
  const WITH_PIXELS = buildTrackerSource(true)

  it('a site without ad pixels gets the tracker byte for byte', () => {
    expect(buildTrackerSource(false)).toBe(TRACKER_SOURCE)
  })

  it('stays one plain module: no template syntax', () => {
    expect(WITH_PIXELS).not.toContain('`')
    expect(WITH_PIXELS).not.toContain('${')
    expect(WITH_PIXELS).toContain('function mirrorToAdPixels(name, detail)')
  })

  it('⛔ mirrors booking_made while Teleport analytics still refuses it from the browser', () => {
    const page = bootTracker(WITH_PIXELS, true)
    page.tracker.trackOutcome('booking_made', { value: 80, currency: 'EUR', id: 'b-1' })
    expect(page.mirrored).toEqual([['booking_made', { value: 80, currency: 'EUR', id: 'b-1' }]])
    expect(ownOutcomes(page.flush())).not.toContain('booking_made')
  })

  it('mirrors outcomes and commerce steps when Teleport analytics is off', () => {
    const page = bootTracker(WITH_PIXELS, false)
    page.tracker.trackOutcome('signup', {})
    page.tracker.trackCommerceEvent('add_to_cart', { value: 3, currency: 'EUR' })
    expect(page.mirrored.map(([name]) => name)).toEqual(['signup', 'add_to_cart'])
  })

  it('one submit is one lead, for the pixels and for our own counting', () => {
    const page = bootTracker(WITH_PIXELS, true)
    page.tracker.trackOutcome('lead', { recordId: 'contact-form' })
    page.tracker.trackOutcome('lead', { recordId: 'contact-form' })
    expect(page.mirrored).toEqual([['lead', { recordId: 'contact-form' }]])
    expect(ownOutcomes(page.flush())).toEqual(['lead'])
  })

  it('passes the feature-form flag through with the lead', () => {
    const page = bootTracker(WITH_PIXELS, false)
    page.tracker.trackOutcome('lead', { recordId: 'checkout-form', ads: false })
    expect(page.mirrored).toEqual([['lead', { recordId: 'checkout-form', ads: false }]])
  })

  it('mirrors a purchase once per order', () => {
    const page = bootTracker(WITH_PIXELS, false)
    const purchase = { orderId: 'order-1', value: 20, currency: 'EUR' }
    page.tracker.trackCommerceEvent('purchase', purchase)
    page.tracker.trackCommerceEvent('purchase', purchase)
    expect(page.mirrored).toEqual([['purchase', purchase]])
  })

  it('the tracker without ad pixels mirrors nothing and counts as before', () => {
    const page = bootTracker(TRACKER_SOURCE, true)
    page.tracker.trackOutcome('lead', { recordId: 'contact-form' })
    page.tracker.trackOutcome('booking_made', { id: 'b-1' })
    page.tracker.trackCommerceEvent('add_to_cart', { value: 3, currency: 'EUR' })
    expect(page.mirrored).toEqual([])
    expect(ownOutcomes(page.flush())).toEqual(['lead'])
  })
})

describe('tracker component with ad pixels', () => {
  it('starts the pixels once and reports each navigation', () => {
    const source = buildTrackerComponentSource(['/admin-panel'], true)
    expect(source).toContain(
      "import { adPixelsPageView, startAdPixels } from '../../lib/teleport-ad-pixels'"
    )
    expect(source.split('startAdPixels({ locales: router.locales || [] })')).toHaveLength(2)
    expect(source).toMatch(
      /const handleRouteChangeComplete = \(url\) => \{\s*trackRouteChange\(url\)\s*adPixelsPageView\(url\)/
    )
    // Started before the page's funnel step is reported, so the pixels hear it.
    expect(source.indexOf('startAdPixels(')).toBeLessThan(source.indexOf('reportCommerceView()'))
    expect(() => parse(source, { sourceType: 'module', plugins: ['jsx'] })).not.toThrow()
  })

  it('is unchanged without ad pixels', () => {
    expect(buildTrackerComponentSource(['/a'], false)).toBe(buildTrackerComponentSource(['/a']))
    expect(buildTrackerComponentSource(['/a'])).not.toContain('AdPixels')
  })
})

const APP_CONTENT = `import { GlobalProvider } from '../global-context'

const MyApp = ({ Component, pageProps }) => {
  return (
    <GlobalProvider>
      <Component {...pageProps} />
    </GlobalProvider>
  )
}

export default MyApp
`

const AD_TRACKING: UIDLAdTracking = {
  requiresConsent: false,
  skipPaths: ['/admin-panel', '/admin-panel/*'],
  productionHosts: ['example.com', 'www.example.com'],
  platforms: { meta: { pixelId: '123456789012345', events: true } },
}

function makeStructure(extra: Record<string, unknown>): ProjectPluginStructure {
  const files = new Map()
  files.set('_app', {
    path: ['pages'],
    files: [{ name: '_app', fileType: FileType.JS, content: APP_CONTENT }],
  })
  return {
    uidl: {
      name: 'test-project',
      globals: { settings: { title: 'Test', language: 'en' }, assets: [] },
      root: {} as never,
      ...extra,
    },
    files,
    dependencies: {},
    devDependencies: {},
    template: { files: [], subFolders: [] },
  } as unknown as ProjectPluginStructure
}

const BANNER_WORKFLOWS = {
  workflows: {
    accept: {
      id: 'accept',
      trigger: { type: 'event-element-clicked', config: {} },
      nodes: [
        {
          id: 'n1',
          type: 'storage-local-set',
          config: { key: 'cookieConsent', value: 'accepted' },
        },
      ],
      edges: [] as unknown[],
    },
  },
}

const adPixelsLib = (structure: ProjectPluginStructure): string =>
  structure.files.get('teleport-ad-pixels-lib').files[0].content

describe('NextAnalyticsProjectPlugin with ad pixels', () => {
  it('ships the tracker, its component and the pixels when only pixels are set', async () => {
    const structure = makeStructure({ adTracking: AD_TRACKING })
    await new NextAnalyticsProjectPlugin().runAfter(structure)

    const lib = structure.files.get('teleport-analytics-lib')
    expect(lib.files[0].content).toBe(buildTrackerSource(true))
    const component = structure.files.get('teleport-analytics-tracker').files[0].content
    expect(component).toContain('startAdPixels')
    const pixels = structure.files.get('teleport-ad-pixels-lib')
    expect(pixels.path).toEqual(['lib'])
    expect(pixels.files[0].name).toBe('teleport-ad-pixels')
    expect(pixels.files[0].fileType).toBe(FileType.JS)
    expect(adPixelsLib(structure)).toContain('"pixelId":"123456789012345"')
    expect(structure.files.get('_app').files[0].content).toContain('<AnalyticsTracker />')

    // Our own analytics stays off: no env placeholders are written.
    expect((structure.uidl.globals as { env?: unknown }).env).toBeUndefined()
  })

  it('sets requiresConsent from the cookie banner, whatever the editor sent', async () => {
    const withBanner = makeStructure({ adTracking: AD_TRACKING, workflows: BANNER_WORKFLOWS })
    await new NextAnalyticsProjectPlugin().runAfter(withBanner)
    expect(adPixelsLib(withBanner)).toContain('const AD_PIXELS = {"requiresConsent":true')

    const withoutBanner = makeStructure({
      adTracking: { ...AD_TRACKING, requiresConsent: true },
    })
    await new NextAnalyticsProjectPlugin().runAfter(withoutBanner)
    expect(adPixelsLib(withoutBanner)).toContain('const AD_PIXELS = {"requiresConsent":false')
  })

  it('ships nothing for pixels whose ids are all invalid', async () => {
    const structure = makeStructure({
      adTracking: {
        ...AD_TRACKING,
        platforms: { meta: { pixelId: '1"); alert(1);//', events: true } },
      },
    })
    await new NextAnalyticsProjectPlugin().runAfter(structure)
    expect(structure.files.has('teleport-ad-pixels-lib')).toBe(false)
    expect(structure.files.has('teleport-analytics-lib')).toBe(false)
    expect(structure.files.get('_app').files[0].content).not.toContain('AnalyticsTracker')
  })

  it('adds the pixels beside Teleport analytics, keeping its env placeholders', async () => {
    const structure = makeStructure({ adTracking: AD_TRACKING, analytics: { enabled: true } })
    await new NextAnalyticsProjectPlugin().runAfter(structure)
    expect(structure.files.has('teleport-ad-pixels-lib')).toBe(true)
    expect(structure.files.get('teleport-analytics-lib').files[0].content).toContain(
      'mirrorToAdPixels'
    )
    expect(
      (structure.uidl.globals as { env?: Record<string, string> }).env
        .NEXT_PUBLIC_TELEPORT_ANALYTICS_URL
    ).toBe('teleporthq.secrets.NEXT_PUBLIC_TELEPORT_ANALYTICS_URL')
  })
})
