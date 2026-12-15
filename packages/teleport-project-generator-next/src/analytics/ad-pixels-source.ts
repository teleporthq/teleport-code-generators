import { UIDLAdTracking } from '@teleporthq/teleport-types'

// Source of the generated `lib/teleport-ad-pixels.js`: the owner's ad pixels
// (Meta, Google Ads, TikTok, Pinterest, Snapchat, LinkedIn, X, Microsoft).
// It is shipped beside the analytics tracker, started by its component, and
// fed by the tracker: every commerce step and outcome the tracker sees is
// mirrored here (`window.tpAdPixels.track`).
//
// On every call, in this order: the address must be a production host (a
// staging or preview address never sends, whatever the visitor agreed to),
// the page must not be one kept out (admin pages, pages with analytics off),
// and on a site with a cookie banner the visitor must have accepted. Only then
// are the platforms' scripts loaded (once) and sent anything. Events from
// before consent are dropped, not replayed.
//
// ⛔ Ids are DATA: re-checked here against strict character sets (an id that
// fails is dropped, never emitted) and embedded as JSON, never pasted into
// script text. The runtime below is ONE TEMPLATE LITERAL with no
// interpolation: no backtick, no dollar-brace and no backslash may appear in it.

// Strict character sets: a copy of the rules the editor applies before it
// saves (teleport-gui `features/ads-tracking/model/parse-field.ts`,
// `ID_CHARSETS` + `PIXEL_ID_FORMATS`). Keep the two in step: an id the editor
// accepts and this refuses silently never ships. Strict on characters, lenient
// on length.
export const AD_PIXEL_ID_PATTERNS = {
  metaPixelId: /^[0-9]{8,20}$/,
  googleAdsId: /^AW-[0-9]{6,14}$/,
  googleAdsLabel: /^[A-Za-z0-9_-]{4,64}$/,
  tiktokPixelId: /^[A-Za-z0-9]{10,32}$/,
  pinterestTagId: /^[0-9]{6,20}$/,
  snapchatPixelId: /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/,
  linkedinPartnerId: /^[0-9]{3,12}$/,
  xPixelId: /^[A-Za-z0-9]{4,12}$/,
  microsoftUetTagId: /^[0-9]{4,12}$/,
}

const HOSTNAME_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

type PlatformRecord = Record<string, unknown>

const validId = (record: PlatformRecord, key: string, pattern: RegExp): string | null => {
  const value = record[key]
  return typeof value === 'string' && pattern.test(value) ? value : null
}

const recordOf = (value: unknown): PlatformRecord | null =>
  value && typeof value === 'object' ? (value as PlatformRecord) : null

// Control characters and the two line separators: never in a path pattern.
const hasUnsafeCharacter = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true
    }
  }
  return false
}

const isSkipPath = (path: unknown): path is string =>
  typeof path === 'string' &&
  path.charAt(0) === '/' &&
  path.length <= 2048 &&
  !hasUnsafeCharacter(path)

/**
 * The ad tracking block with every id re-checked: a platform whose id fails is
 * dropped, an invalid Google Ads label is dropped (its id stays). Null when no
 * platform is left, or when production hosts were given and none is a valid
 * hostname (an empty list would switch the pixels on everywhere).
 */
export function sanitizeAdTracking(
  adTracking: UIDLAdTracking | null | undefined
): UIDLAdTracking | null {
  const input = recordOf(adTracking)
  if (!input) {
    return null
  }
  const source = recordOf(input.platforms) || {}
  const platforms: UIDLAdTracking['platforms'] = {}
  const eventsOf = (record: PlatformRecord) => record.events !== false

  const meta = recordOf(source.meta)
  const metaPixelId = meta && validId(meta, 'pixelId', AD_PIXEL_ID_PATTERNS.metaPixelId)
  if (metaPixelId) {
    platforms.meta = { pixelId: metaPixelId, events: eventsOf(meta) }
  }

  const googleAds = recordOf(source.googleAds)
  const adsId = googleAds && validId(googleAds, 'adsId', AD_PIXEL_ID_PATTERNS.googleAdsId)
  if (adsId) {
    const purchaseLabel = validId(googleAds, 'purchaseLabel', AD_PIXEL_ID_PATTERNS.googleAdsLabel)
    const leadLabel = validId(googleAds, 'leadLabel', AD_PIXEL_ID_PATTERNS.googleAdsLabel)
    platforms.googleAds = {
      adsId,
      ...(purchaseLabel ? { purchaseLabel } : {}),
      ...(leadLabel ? { leadLabel } : {}),
      events: eventsOf(googleAds),
    }
  }

  const tiktok = recordOf(source.tiktok)
  const tiktokPixelId = tiktok && validId(tiktok, 'pixelId', AD_PIXEL_ID_PATTERNS.tiktokPixelId)
  if (tiktokPixelId) {
    platforms.tiktok = { pixelId: tiktokPixelId, events: eventsOf(tiktok) }
  }

  const pinterest = recordOf(source.pinterest)
  const tagId = pinterest && validId(pinterest, 'tagId', AD_PIXEL_ID_PATTERNS.pinterestTagId)
  if (tagId) {
    platforms.pinterest = { tagId, events: eventsOf(pinterest) }
  }

  const snapchat = recordOf(source.snapchat)
  const snapPixelId = snapchat && validId(snapchat, 'pixelId', AD_PIXEL_ID_PATTERNS.snapchatPixelId)
  if (snapPixelId) {
    platforms.snapchat = { pixelId: snapPixelId, events: eventsOf(snapchat) }
  }

  const linkedin = recordOf(source.linkedin)
  const partnerId =
    linkedin && validId(linkedin, 'partnerId', AD_PIXEL_ID_PATTERNS.linkedinPartnerId)
  if (partnerId) {
    platforms.linkedin = { partnerId }
  }

  const x = recordOf(source.x)
  const xPixelId = x && validId(x, 'pixelId', AD_PIXEL_ID_PATTERNS.xPixelId)
  if (xPixelId) {
    platforms.x = { pixelId: xPixelId }
  }

  const microsoft = recordOf(source.microsoft)
  const uetTagId =
    microsoft && validId(microsoft, 'uetTagId', AD_PIXEL_ID_PATTERNS.microsoftUetTagId)
  if (uetTagId) {
    platforms.microsoft = { uetTagId, events: eventsOf(microsoft) }
  }

  if (Object.keys(platforms).length === 0) {
    return null
  }

  const givenHosts = Array.isArray(input.productionHosts) ? input.productionHosts : []
  const productionHosts: string[] = []
  givenHosts.forEach((host) => {
    const hostname = typeof host === 'string' ? host.trim().toLowerCase() : ''
    if (
      hostname.length <= 253 &&
      HOSTNAME_PATTERN.test(hostname) &&
      productionHosts.indexOf(hostname) === -1
    ) {
      productionHosts.push(hostname)
    }
  })
  if (givenHosts.length > 0 && productionHosts.length === 0) {
    return null
  }

  const skipPaths = (Array.isArray(input.skipPaths) ? input.skipPaths : []).filter(isSkipPath)

  return {
    requiresConsent: input.requiresConsent === true,
    skipPaths,
    productionHosts,
    platforms,
  }
}

const EMPTY_AD_TRACKING: UIDLAdTracking = {
  requiresConsent: true,
  skipPaths: [],
  productionHosts: [],
  platforms: {},
}

/** The generated `lib/teleport-ad-pixels.js` for this (re-checked) configuration. */
export const buildAdPixelsSource = (adTracking: UIDLAdTracking): string =>
  AD_PIXELS_HEADER +
  'const AD_PIXELS = ' +
  JSON.stringify(sanitizeAdTracking(adTracking) || EMPTY_AD_TRACKING) +
  '\n' +
  AD_PIXELS_RUNTIME

const AD_PIXELS_HEADER = `/* TeleportHQ ad pixels: the site owner's ad platform tags, loaded only on the
   live site's own addresses, never on the pages kept out, and only after the
   visitor accepted the cookie banner when the site has one. */
`

const AD_PIXELS_RUNTIME = `
const CONSENT_KEY = 'cookieConsent'
const CONSENT_ACCEPTED = 'accepted'
// Dispatched by the cookie banner's Accept (a storage-local-set workflow step):
// a write in the visitor's own tab fires no "storage" event.
const LOCAL_STORAGE_WRITE_EVENT = 'teleport:local-storage'
const PURCHASE_LEDGER_KEY = 'tp_ad_purchases'
const PURCHASE_LEDGER_MAX = 50
// The site events the platforms are told about; anything else is ignored.
const MAPPED_EVENTS = [
  'view_item',
  'add_to_cart',
  'begin_checkout',
  'purchase',
  'lead',
  'signup',
  'newsletter',
  'booking_made',
  'search',
]

let started = false
let loaded = false
// The visitor declined after the pixels had loaded: the platforms that can
// stop were told to, and are told to go on if they accept again.
let consentWithdrawn = false
// One submit of a form is one lead for the ad platforms, however many handlers
// report it: the platform's own form handler and each workflow bound to the
// form report it under different keys, seconds apart. The first report of a
// submit opens this window; a feature's own form says so on its report.
const LEAD_WINDOW_MS = 10000
let leadWindowStartedAt = 0
let lastPagePath = null
let siteLocales = []
let heldPurchases = []

// ── Where and when the pixels may run ────────────────────────────────────────
function onProductionHost() {
  const hosts = AD_PIXELS.productionHosts
  if (hosts.length === 0) {
    return true
  }
  return hosts.indexOf(String(window.location.hostname || '').toLowerCase()) !== -1
}

function pathnameOf(url) {
  if (typeof url !== 'string' || !url) {
    return null
  }
  return url.split('?')[0].split('#')[0] || '/'
}

// As the analytics tracker judges a page: without query, fragment, trailing
// slash or locale prefix, so "/fr/admin-panel/" is "/admin-panel".
function normalizePath(path) {
  let clean = pathnameOf(path) || '/'
  while (clean.length > 1 && clean.charAt(clean.length - 1) === '/') {
    clean = clean.slice(0, -1)
  }
  const firstSegment = clean.split('/')[1]
  if (firstSegment && siteLocales.indexOf(firstSegment) !== -1) {
    clean = clean.slice(firstSegment.length + 1) || '/'
  }
  return clean
}

// A pattern ending in "*" matches by prefix; any other pattern matches exactly.
function pathMatchesPattern(path, pattern) {
  if (pattern.charAt(pattern.length - 1) === '*') {
    return path.indexOf(pattern.slice(0, -1)) === 0
  }
  return path === normalizePath(pattern)
}

function isSkippedPath(path) {
  const normalized = normalizePath(path)
  for (let i = 0; i < AD_PIXELS.skipPaths.length; i++) {
    if (pathMatchesPattern(normalized, AD_PIXELS.skipPaths[i])) {
      return true
    }
  }
  return false
}

function consentGiven() {
  if (!AD_PIXELS.requiresConsent) {
    return true
  }
  try {
    return window.localStorage.getItem(CONSENT_KEY) === CONSENT_ACCEPTED
  } catch (e) {
    return false
  }
}

function mayRun(path) {
  return onProductionHost() && !isSkippedPath(path) && consentGiven()
}

// ── Loaders ──────────────────────────────────────────────────────────────────
// Each is the platform's own base code, rewritten as a function that takes the
// id as an argument. The stubs queue every call until the platform's script
// arrives, and swallow them when an ad blocker stops it.
function injectScript(src, onLoad) {
  const script = document.createElement('script')
  script.async = true
  if (onLoad) {
    script.onload = onLoad
  }
  script.src = src
  const first = document.getElementsByTagName('script')[0]
  if (first && first.parentNode) {
    first.parentNode.insertBefore(script, first)
  } else {
    const parent = document.head || document.body
    parent.appendChild(script)
  }
  return script
}

// Meta Pixel base code.
function loadMeta(pixelId) {
  if (!window.fbq) {
    const fbq = function () {
      if (fbq.callMethod) {
        fbq.callMethod.apply(fbq, arguments)
      } else {
        fbq.queue.push(arguments)
      }
    }
    window.fbq = fbq
    if (!window._fbq) {
      window._fbq = fbq
    }
    fbq.push = fbq
    fbq.loaded = true
    fbq.version = '2.0'
    fbq.queue = []
    injectScript('https://connect.facebook.net/en_US/fbevents.js')
  }
  // This runtime reports every page itself, and only where the pixels may run:
  // Meta's own history tracking would count each navigation twice, and its
  // automatic button events would fire on the pages kept out (the admin).
  window.fbq.disablePushState = true
  window.fbq('set', 'autoConfig', false, pixelId)
  window.fbq('init', pixelId)
}

// Google tag (gtag.js) for a Google Ads id. A site that already loads the
// Google tag (its Analytics id) keeps it: the Ads id is configured on it.
function loadGoogleAds(adsId) {
  if (typeof window.gtag !== 'function') {
    window.dataLayer = window.dataLayer || []
    window.gtag = function gtag() {
      window.dataLayer.push(arguments)
    }
    window.gtag('js', new Date())
    injectScript('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(adsId))
  }
  window.gtag('config', adsId)
}

// TikTok Pixel base code.
function loadTikTok(pixelId) {
  const name = 'ttq'
  window.TiktokAnalyticsObject = name
  const ttq = (window[name] = window[name] || [])
  ttq.methods = [
    'page',
    'track',
    'identify',
    'instances',
    'debug',
    'on',
    'off',
    'once',
    'ready',
    'alias',
    'group',
    'enableCookie',
    'disableCookie',
    'holdConsent',
    'revokeConsent',
    'grantConsent',
  ]
  ttq.setAndDefer = function (target, method) {
    target[method] = function () {
      target.push([method].concat(Array.prototype.slice.call(arguments, 0)))
    }
  }
  for (let i = 0; i < ttq.methods.length; i++) {
    ttq.setAndDefer(ttq, ttq.methods[i])
  }
  ttq.instance = function (id) {
    const instance = ttq._i[id] || []
    for (let i = 0; i < ttq.methods.length; i++) {
      ttq.setAndDefer(instance, ttq.methods[i])
    }
    return instance
  }
  ttq.load = function (id, options) {
    const src = 'https://analytics.tiktok.com/i18n/pixel/events.js'
    ttq._i = ttq._i || {}
    ttq._i[id] = []
    ttq._i[id]._u = src
    ttq._t = ttq._t || {}
    ttq._t[id] = +new Date()
    ttq._o = ttq._o || {}
    ttq._o[id] = options || {}
    injectScript(src + '?sdkid=' + encodeURIComponent(id) + '&lib=' + name)
  }
  ttq.load(pixelId)
}

// Pinterest tag base code.
function loadPinterest(tagId) {
  if (!window.pintrk) {
    window.pintrk = function () {
      window.pintrk.queue.push(Array.prototype.slice.call(arguments))
    }
    window.pintrk.queue = []
    window.pintrk.version = '3.0'
    injectScript('https://s.pinimg.com/ct/core.js')
  }
  window.pintrk('load', tagId)
}

// Snap Pixel base code.
function loadSnapchat(pixelId) {
  if (!window.snaptr) {
    const snaptr = function () {
      if (snaptr.handleRequest) {
        snaptr.handleRequest.apply(snaptr, arguments)
      } else {
        snaptr.queue.push(arguments)
      }
    }
    window.snaptr = snaptr
    snaptr.queue = []
    injectScript('https://sc-static.net/scevent.min.js')
  }
  window.snaptr('init', pixelId, {})
}

// LinkedIn Insight Tag base code. The tag counts the page it loads on itself.
function loadLinkedIn(partnerId) {
  window._linkedin_partner_id = partnerId
  window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || []
  window._linkedin_data_partner_ids.push(partnerId)
  if (!window.lintrk) {
    window.lintrk = function (a, b) {
      window.lintrk.q.push([a, b])
    }
    window.lintrk.q = []
  }
  injectScript('https://snap.licdn.com/li.lms-analytics/insight.min.js')
}

// X Pixel base code. "config" counts the page it runs on.
function loadX(pixelId) {
  if (!window.twq) {
    const twq = function () {
      if (twq.exe) {
        twq.exe.apply(twq, arguments)
      } else {
        twq.queue.push(arguments)
      }
    }
    window.twq = twq
    twq.version = '1.1'
    twq.queue = []
    injectScript('https://static.ads-twitter.com/uwt.js')
  }
  window.twq('config', pixelId)
}

// Microsoft UET tag base code. Its own single-page tracking stays off: this
// runtime reports each page itself, so a page kept out never reports one.
function loadMicrosoft(uetTagId) {
  window.uetq = window.uetq || []
  const script = injectScript('https://bat.bing.com/bat.js', function () {
    script.onload = null
    const options = { ti: uetTagId, enableAutoSpaTracking: false }
    options.q = window.uetq
    window.uetq = new window.UET(options)
    window.uetq.push('pageLoad')
  })
}

// ── What each platform hears ─────────────────────────────────────────────────
function numberOf(value) {
  const number = typeof value === 'string' && value !== '' ? Number(value) : value
  return typeof number === 'number' && isFinite(number) ? number : null
}

function currencyOf(value) {
  return typeof value === 'string' && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : null
}

// What the tracker hands over, in one shape: a commerce step carries GA4 items
// (or a record id) and, for a purchase, the order id; an outcome a value, an
// id or the searched words.
function factsOf(info) {
  const items = Array.isArray(info.items) ? info.items : []
  const ids = []
  let quantity = 0
  items.forEach(function (item) {
    if (!item || typeof item !== 'object') {
      return
    }
    if (item.item_id != null) {
      ids.push(String(item.item_id))
    }
    const itemQuantity = numberOf(item.quantity)
    quantity += itemQuantity != null ? itemQuantity : 1
  })
  if (ids.length === 0 && info.recordId != null) {
    ids.push(String(info.recordId))
  }
  const orderId =
    info.orderId != null ? info.orderId : info.outcomeId != null ? info.outcomeId : info.id
  const query = info.query != null ? info.query : info.q
  return {
    ids: ids,
    quantity: items.length > 0 ? quantity : null,
    value: numberOf(info.value),
    currency: currencyOf(info.currency),
    orderId: orderId != null && orderId !== '' ? String(orderId) : null,
    query: query != null && query !== '' ? String(query).slice(0, 100) : null,
  }
}

// The same object without its empty fields.
function compact(fields) {
  const out = {}
  Object.keys(fields).forEach(function (key) {
    if (fields[key] != null) {
      out[key] = fields[key]
    }
  })
  return out
}

const PLATFORMS = {
  meta: {
    load: function (config) {
      loadMeta(config.pixelId)
    },
    consent: function (granted) {
      window.fbq('consent', granted ? 'grant' : 'revoke')
    },
    pageView: function () {
      window.fbq('track', 'PageView')
    },
    event: function (config, name, facts) {
      const hasIds = facts.ids.length > 0
      const product = compact({
        content_ids: hasIds ? facts.ids : null,
        content_type: hasIds ? 'product' : null,
        value: facts.value,
        currency: facts.currency,
        num_items: facts.quantity,
      })
      const send = function (event, params) {
        window.fbq('track', event, params)
      }
      if (name === 'view_item') {
        send('ViewContent', product)
      } else if (name === 'add_to_cart') {
        send('AddToCart', product)
      } else if (name === 'begin_checkout') {
        send('InitiateCheckout', product)
      } else if (name === 'purchase') {
        // The order id is the event id Meta drops a browser/server duplicate by.
        if (facts.orderId) {
          window.fbq('track', 'Purchase', product, { eventID: facts.orderId })
        } else {
          send('Purchase', product)
        }
      } else if (name === 'lead') {
        send('Lead', {})
      } else if (name === 'signup') {
        send('CompleteRegistration', {})
      } else if (name === 'newsletter') {
        // Meta's "Subscribe" is a paid subscription; a newsletter sign-up is a lead.
        send('Lead', { content_category: 'newsletter' })
      } else if (name === 'booking_made') {
        send('Schedule', compact({ value: facts.value, currency: facts.currency }))
      } else if (name === 'search') {
        send('Search', compact({ search_string: facts.query }))
      }
    },
  },
  googleAds: {
    load: function (config) {
      loadGoogleAds(config.adsId)
    },
    consent: function (granted) {
      const value = granted ? 'granted' : 'denied'
      window.gtag('consent', 'update', {
        ad_storage: value,
        ad_user_data: value,
        ad_personalization: value,
      })
    },
    pageView: function (config, path, first) {
      // "config" reported the page the tag started on.
      if (!first) {
        window.gtag('event', 'page_view', { send_to: config.adsId })
      }
    },
    // Conversions only, each to the label the owner created for it.
    event: function (config, name, facts) {
      let label = null
      if (name === 'purchase') {
        label = config.purchaseLabel
      } else if (name === 'lead' || name === 'newsletter') {
        label = config.leadLabel
      }
      if (!label) {
        return
      }
      const params =
        name === 'purchase'
          ? compact({ value: facts.value, currency: facts.currency, transaction_id: facts.orderId })
          : {}
      window.gtag(
        'event',
        'conversion',
        Object.assign({ send_to: config.adsId + '/' + label }, params)
      )
    },
  },
  tiktok: {
    load: function (config) {
      loadTikTok(config.pixelId)
    },
    consent: function (granted) {
      if (granted) {
        window.ttq.grantConsent()
      } else {
        window.ttq.revokeConsent()
      }
    },
    pageView: function () {
      window.ttq.page()
    },
    event: function (config, name, facts) {
      const hasIds = facts.ids.length > 0
      const product = compact({
        content_ids: hasIds ? facts.ids : null,
        content_type: hasIds ? 'product' : null,
        value: facts.value,
        currency: facts.currency,
        quantity: facts.quantity,
      })
      const send = function (event, params) {
        window.ttq.track(event, params)
      }
      if (name === 'view_item') {
        send('ViewContent', product)
      } else if (name === 'add_to_cart') {
        send('AddToCart', product)
      } else if (name === 'begin_checkout') {
        send('InitiateCheckout', product)
      } else if (name === 'purchase') {
        // "Purchase" and "Lead" are TikTok's current names for the legacy
        // CompletePayment and SubmitForm.
        if (facts.orderId) {
          window.ttq.track('Purchase', product, { event_id: facts.orderId })
        } else {
          send('Purchase', product)
        }
      } else if (name === 'lead') {
        send('Lead', {})
      } else if (name === 'signup') {
        send('CompleteRegistration', {})
      } else if (name === 'newsletter') {
        send('Subscribe', {})
      } else if (name === 'booking_made') {
        send('Schedule', compact({ value: facts.value, currency: facts.currency }))
      } else if (name === 'search') {
        send('Search', compact({ search_string: facts.query }))
      }
    },
  },
  pinterest: {
    load: function (config) {
      loadPinterest(config.tagId)
    },
    pageView: function () {
      window.pintrk('page')
    },
    event: function (config, name, facts) {
      const lineItems =
        facts.ids.length > 0
          ? facts.ids.map(function (id) {
              return { product_id: id }
            })
          : null
      const send = function (event, params) {
        window.pintrk('track', event, params)
      }
      if (name === 'view_item') {
        send('pagevisit', compact({ line_items: lineItems }))
      } else if (name === 'add_to_cart') {
        send(
          'addtocart',
          compact({
            value: facts.value,
            currency: facts.currency,
            order_quantity: facts.quantity,
            line_items: lineItems,
          })
        )
      } else if (name === 'purchase') {
        send(
          'checkout',
          compact({
            value: facts.value,
            currency: facts.currency,
            order_quantity: facts.quantity,
            order_id: facts.orderId,
            event_id: facts.orderId,
            line_items: lineItems,
          })
        )
      } else if (name === 'lead') {
        send('lead', { lead_type: 'Form' })
      } else if (name === 'signup') {
        send('signup', {})
      } else if (name === 'newsletter') {
        send('lead', { lead_type: 'Newsletter' })
      } else if (name === 'booking_made') {
        send('lead', { lead_type: 'Booking' })
      } else if (name === 'search') {
        send('search', compact({ search_query: facts.query }))
      }
    },
  },
  snapchat: {
    load: function (config) {
      loadSnapchat(config.pixelId)
    },
    pageView: function () {
      window.snaptr('track', 'PAGE_VIEW')
    },
    event: function (config, name, facts) {
      const product = compact({
        item_ids: facts.ids.length > 0 ? facts.ids : null,
        price: facts.value,
        currency: facts.currency,
        number_items: facts.quantity,
      })
      const send = function (event, params) {
        window.snaptr('track', event, params)
      }
      if (name === 'view_item') {
        send('VIEW_CONTENT', product)
      } else if (name === 'add_to_cart') {
        send('ADD_CART', product)
      } else if (name === 'begin_checkout') {
        send('START_CHECKOUT', product)
      } else if (name === 'purchase') {
        send(
          'PURCHASE',
          Object.assign(
            product,
            compact({ transaction_id: facts.orderId, client_dedup_id: facts.orderId })
          )
        )
      } else if (name === 'lead') {
        // Snap has no lead event; a form sent is its sign-up.
        send('SIGN_UP', { sign_up_method: 'form' })
      } else if (name === 'signup') {
        send('SIGN_UP', {})
      } else if (name === 'newsletter') {
        send('SUBSCRIBE', {})
      } else if (name === 'booking_made') {
        send('RESERVE', compact({ price: facts.value, currency: facts.currency }))
      } else if (name === 'search') {
        send('SEARCH', compact({ search_string: facts.query }))
      }
    },
  },
  linkedin: {
    load: function (config) {
      loadLinkedIn(config.partnerId)
    },
    pageView: function (config, path, first) {
      if (!first) {
        window.lintrk('track')
      }
    },
  },
  x: {
    load: function (config) {
      loadX(config.pixelId)
    },
    pageView: function (config, path, first) {
      if (!first) {
        window.twq('config', config.pixelId)
      }
    },
  },
  microsoft: {
    load: function (config) {
      loadMicrosoft(config.uetTagId)
    },
    consent: function (granted) {
      window.uetq.push('consent', 'update', { ad_storage: granted ? 'granted' : 'denied' })
    },
    pageView: function (config, path, first) {
      // The tag's own "pageLoad" reports the page it starts on.
      if (!first) {
        window.uetq.push('event', 'page_view', { page_path: path })
      }
    },
    event: function (config, name, facts) {
      const productIds = facts.ids.length > 0 ? facts.ids : null
      const send = function (action, params) {
        window.uetq.push('event', action, params)
      }
      if (name === 'view_item') {
        send('view_item', compact({ ecomm_prodid: productIds, ecomm_pagetype: 'product' }))
      } else if (name === 'add_to_cart') {
        send('add_to_cart', compact({ ecomm_prodid: productIds, ecomm_pagetype: 'cart' }))
      } else if (name === 'begin_checkout') {
        send('begin_checkout', compact({ ecomm_prodid: productIds, ecomm_pagetype: 'cart' }))
      } else if (name === 'purchase') {
        send(
          'purchase',
          compact({
            revenue_value: facts.value,
            currency: facts.currency,
            transaction_id: facts.orderId,
            ecomm_prodid: productIds,
            ecomm_pagetype: 'purchase',
          })
        )
      } else if (name === 'lead') {
        send('generate_lead', {})
      } else if (name === 'signup') {
        send('sign_up', {})
      } else if (name === 'newsletter') {
        send('subscribe', {})
      } else if (name === 'booking_made') {
        send('book_appointment', compact({ revenue_value: facts.value, currency: facts.currency }))
      } else if (name === 'search') {
        send('search', compact({ search_term: facts.query }))
      }
    },
  },
}

// One platform failing (a blocked script, a stub replaced by an extension)
// never stops the others, and never reaches the host page.
function eachPlatform(visit) {
  Object.keys(AD_PIXELS.platforms).forEach(function (key) {
    const platform = PLATFORMS[key]
    if (!platform) {
      return
    }
    try {
      visit(platform, AD_PIXELS.platforms[key])
    } catch (e) {
      /* never break the host page */
    }
  })
}

function sendPageView(path, first) {
  eachPlatform(function (platform, config) {
    platform.pageView(config, path, first)
  })
}

// Loads every platform once and reports the page the visitor is on.
function activate(path) {
  if (loaded) {
    return
  }
  loaded = true
  eachPlatform(function (platform, config) {
    platform.load(config)
  })
  sendPageView(path, true)
}

// ── Purchases sent once ──────────────────────────────────────────────────────
// A refreshed confirmation page must not report a second sale. The tracker's
// own ledger is stored only after the banner's Accept, so a site without a
// banner would send it again; this ledger is written only while the pixels may
// run (when the platforms' own scripts set their cookies too).
function readPurchaseLedger() {
  try {
    const raw = window.localStorage.getItem(PURCHASE_LEDGER_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch (e) {
    return []
  }
}

function claimPurchase(orderId) {
  if (!orderId) {
    // Nothing to dedupe on: counted, as the tracker counts it.
    return true
  }
  const stored = readPurchaseLedger()
  if (heldPurchases.indexOf(orderId) !== -1 || stored.indexOf(orderId) !== -1) {
    return false
  }
  heldPurchases = heldPurchases.concat([orderId]).slice(-PURCHASE_LEDGER_MAX)
  try {
    window.localStorage.setItem(
      PURCHASE_LEDGER_KEY,
      JSON.stringify(stored.concat([orderId]).slice(-PURCHASE_LEDGER_MAX))
    )
  } catch (e) {
    /* the held copy still dedupes this page load */
  }
  return true
}

function forgetStoredPurchases() {
  try {
    window.localStorage.removeItem(PURCHASE_LEDGER_KEY)
  } catch (e) {
    /* nothing stored either */
  }
}

// Tells the loaded platforms that can stop (Meta, Google Ads, TikTok,
// Microsoft) whether they may go on; the others are never called again
// without consent.
function setPlatformsConsent(granted) {
  eachPlatform(function (platform) {
    if (platform.consent) {
      platform.consent(granted)
    }
  })
}

// The banner was answered, here or in another tab.
function onConsentChange() {
  try {
    if (!consentGiven()) {
      forgetStoredPurchases()
      if (loaded && !consentWithdrawn) {
        consentWithdrawn = true
        setPlatformsConsent(false)
      }
      return
    }
    if (consentWithdrawn) {
      consentWithdrawn = false
      setPlatformsConsent(true)
    }
    const path = window.location.pathname
    if (!loaded && mayRun(path)) {
      activate(path)
    }
  } catch (e) {
    /* never break the host page */
  }
}

// ── Entry points (the analytics tracker component calls these) ───────────────
export function startAdPixels(options) {
  try {
    if (started || typeof window === 'undefined') {
      return
    }
    started = true
    if (options && Array.isArray(options.locales)) {
      siteLocales = options.locales
    }
    // The tracker mirrors its commerce steps and outcomes through this.
    window.tpAdPixels = { track: adPixelsTrack }
    if (AD_PIXELS.requiresConsent) {
      window.addEventListener(LOCAL_STORAGE_WRITE_EVENT, onConsentChange)
      window.addEventListener('storage', onConsentChange)
    }
    const path = pathnameOf(window.location.pathname) || '/'
    lastPagePath = path
    if (mayRun(path)) {
      activate(path)
    }
  } catch (e) {
    /* never break the host page */
  }
}

// After every client-side navigation: the base codes only count the first
// load of a single-page app.
export function adPixelsPageView(url) {
  try {
    if (!started) {
      return
    }
    const path = pathnameOf(url) || pathnameOf(window.location.pathname) || '/'
    // The pages-router announces the landing page again while hydrating.
    if (path === lastPagePath) {
      return
    }
    lastPagePath = path
    if (!mayRun(path)) {
      return
    }
    if (!loaded) {
      activate(path)
      return
    }
    sendPageView(path, false)
  } catch (e) {
    /* never break the host page */
  }
}

export function adPixelsTrack(name, detail) {
  try {
    if (!started || MAPPED_EVENTS.indexOf(name) === -1) {
      return
    }
    const info = detail && typeof detail === 'object' ? detail : {}
    const path = window.location.pathname
    if (!mayRun(path)) {
      return
    }
    if (name === 'lead') {
      const now = Date.now()
      if (now - leadWindowStartedAt < LEAD_WINDOW_MS) {
        return
      }
      leadWindowStartedAt = now
      // A form a feature owns (checkout, sign-up, newsletter, booking, search,
      // a review, the admin) is not a lead for the ad platforms.
      if (info.ads === false) {
        return
      }
    }
    activate(path)
    const facts = factsOf(info)
    if (name === 'purchase' && !claimPurchase(facts.orderId)) {
      return
    }
    eachPlatform(function (platform, config) {
      if (platform.event && config.events !== false) {
        platform.event(config, name, facts)
      }
    })
  } catch (e) {
    /* never break a checkout */
  }
}
`
