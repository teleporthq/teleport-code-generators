import { Modify } from './helper'

export type UIDLRootComponent = Modify<
  ComponentUIDL,
  {
    stateDefinitions: {
      route: UIDLRouteDefinitions
      [x: string]: UIDLStateDefinition
    }
  }
>

export interface UIDLRouteDefinitions {
  type: string
  defaultValue: string
  values: UIDLStateValueDetails[]
}

export interface ContextUIDLItem {
  name: string
  fileName?: string
}

export interface UIDLENVValue {
  type: 'env'
  content: string
}

export interface UIDLPropValue {
  type: 'dynamic'
  content: {
    referenceType: 'prop'
    refPath?: string[]
    id: string
  }
}

export interface UIDLStateValue {
  type: 'dynamic'
  content: {
    referenceType: 'state'
    refPath?: string[]
    id: string
  }
}

export interface UIDLResourceItem {
  name: string
  headers?: Record<string, UIDLStaticValue | UIDLENVValue>
  path: {
    baseUrl: UIDLStaticValue | UIDLENVValue
    route: UIDLStaticValue
  }
  method?: 'GET' | 'POST'
  body?: Record<string, UIDLStaticValue | UIDLExpressionValue>
  params?: Record<string, UIDLStaticValue | UIDLPropValue | UIDLStateValue | UIDLExpressionValue>
  mappers?: string[]
  response?: {
    type: 'headers' | 'text' | 'json' | 'none'
  }
}

/**
 * Common headers like Authorization and etc can be moved here.
 * Instead of re-repeating them in every call.
 * Eg: `Content-Type`
 */

export interface UIDLResourceMapper {
  params: string[]
  dependency: UIDLDependency
}

export interface UIDLResources {
  resourceMappers?: Record<string, UIDLResourceMapper>
  items?: Record<string, UIDLResourceItem>
  cache?: {
    revalidate?: number
    webhook?: {
      name: string
      dependency: UIDLDependency
    }
  }
}

export type DataSourceType =
  | 'rest-api'
  | 'teleport'
  | 'postgresql'
  | 'mysql'
  | 'mariadb'
  | 'amazon-redshift'
  | 'mongodb'
  | 'cockroachdb'
  | 'tidb'
  | 'redis'
  | 'firestore'
  | 'clickhouse'
  | 'airtable'
  | 'supabase'
  | 'turso'
  | 'javascript'
  | 'google-sheets'
  | 'csv-file'

export interface UIDLDataSource {
  id: string
  name: string
  type: DataSourceType
  config: Record<string, unknown>
}

export interface UIDLDataSourceResourceDefinition {
  type: 'external-data-source'
  dataSourceId: string
  tableName: string
  dataSourceType: DataSourceType
}

/**
 * Caching for a data-source-backed list.
 *
 * Keyed by the WHOLE request shape (filters + sort + search + page), which the
 * generated `params` object already is, so a repeated combination costs no
 * database query. `versionScope` is what one invalidation clears: every entry
 * for that table, across every mapper, page, filter and page number.
 *
 * ⛔ `server: true` means one cached entry is served to EVERY visitor. It must
 * never be set for a list whose rows are scoped to the signed-in visitor. The
 * GUI decides that (page auth + user-ownership filter columns) and the code
 * generator independently re-checks that the emitted handler is a pure function
 * of the URL before it may share anything.
 */
export interface UIDLDataCacheConfig {
  enabled: boolean
  /** One user-facing duration, in seconds, applied to both layers. */
  ttlSeconds?: number
  /** Per-visitor cache in the browser. */
  client?: boolean
  /** In-process cache on the server, shared between visitors. */
  server?: boolean
  /** `Cache-Control: s-maxage`. Opt-in, and refusable at generation time. */
  cdnSMaxAge?: number
  cdnStaleWhileRevalidate?: number
  /** `<dataSourceId>:<tableName>` — the unit of invalidation. */
  versionScope?: string
}

export interface UIDLAuthProvider {
  id: string
  name: string
  credentials: Record<string, string>
}

export interface UIDLAuthTableColumn {
  name: string
  type: string
  nullable: boolean
  isPrimaryKey?: boolean
  defaultValue?: string
}

export interface UIDLAuthPageProtection {
  requiresAuth: boolean
  allowedRoles: string[]
  pageName: string
  // The STATIC route prefix the page is served from: `/about` for a plain
  // page, `/orders` for a details page emitted as `/orders/[order_number]`.
  // The generated middleware treats a match on this value — exact or as a
  // `<route>/…` prefix — as "protected".
  route: string
  // Full route INCLUDING the dynamic segment (`/orders/[order_number]`).
  // Emitted only for details pages. `generateMiddlewareFile` uses it to know
  // exactly which requests a row-owned self-guarded page serves, so a sibling
  // listing page's protection on the shared static base (`/orders`) cannot
  // bounce a guest buyer away from `/orders/ORD-42`. Optional: UIDLs produced
  // before this field existed fall back to `route` + `rowOwnerDifferentiator`.
  routePattern?: string
  // Row-level ownership metadata for self-guarding details pages.
  // When set, the page's page-load SQL fetch enforces ownership
  // per-row (typically matching both the logged-in user_id and the
  // persistent anonymous-localStorage UUID, mirroring the
  // `Resolve User Or Guest Session` custom node), so the
  // framework-level middleware does not need to block unauthenticated
  // visitors at the route level — the SQL is the guard. The same
  // signal is consumed by the workflow emitter to neutralise the
  // redundant `isLoggedIn === true` page-load gate that would
  // otherwise redirect guest buyers away from the order they just
  // paid for under their anonymous UUID.
  rowOwnerColumn?: string
  rowOwnerTable?: string
  rowOwnerDataSourceId?: string
  rowOwnerDifferentiator?: string
  // Subscriber-only page: besides a session (implied — the mapper sets
  // `requiresAuth` whenever this is set), the visitor needs an entitled
  // subscription row (`teleport_subscriptions`, a status in
  // SUBSCRIPTION_ENTITLED_STATUSES) — to one of `subscriptionProductIds`, or to
  // ANY product when the list is empty or absent. The generated middleware asks
  // `/api/auth/subscriber-access`; workflow routes derived from the page run the
  // same check server-side.
  requiresSubscription?: boolean
  subscriptionProductIds?: string[]
}

export interface UIDLAuthFolderProtection {
  requiresAuth: boolean
  allowedRoles: string[]
  folderName: string
  parentId: string | null
  children: Record<string, 'page' | 'folder'>
}

export interface UIDLAuthPage {
  pageId: string
  pageName: string
  route: string
}

export interface UIDLCustomUserProperty {
  key: string
  label: string
  columnType: string
  attributeType: 'string' | 'number' | 'datetime' | 'boolean'
}

export interface UIDLAuthentication {
  enabled: boolean
  dataSourceId: string | null
  dataSourceType: DataSourceType | null
  passwordAuthEnabled: boolean
  providers: UIDLAuthProvider[]
  roles: string[]
  tables: Record<string, UIDLAuthTableColumn[]>
  pageProtection: Record<string, UIDLAuthPageProtection>
  folderProtection: Record<string, UIDLAuthFolderProtection>
  authPages: {
    signIn?: UIDLAuthPage
    signUp?: UIDLAuthPage
  }
  callbackBaseUrl: string
  envKeys: Record<string, string>
  customUserProperties: UIDLCustomUserProperty[]
  // Where the project's own redirects send a visitor of `/` (a same-site path)
  // — applied before the generated middleware runs, so a role denial must not
  // send a visitor home when home leads back into a page that refuses them.
  // Absent when `/` is not redirected. See `generateMiddlewareFile`.
  homeRedirect?: string
}

export interface UIDLSortConfigEntry {
  field: string
  order: 'asc' | 'desc'
}

export interface UIDLDynamicFilterRef {
  referenceType: 'global' | 'globalState'
  id: string
  refPath: string[]
}

export interface UIDLFilterConfigEntry {
  source: string
  destination: unknown
  operand: string
  isDynamic?: boolean
  dynamicRef?: UIDLDynamicFilterRef
}

export interface UIDLGlobalStateDefinition {
  id: string
  type: 'string' | 'number' | 'boolean' | 'object' | 'array'
  defaultValue: string | number | boolean | Record<string, unknown> | unknown[]
  name: string
  dataSourceBinding?: UIDLStateDataSourceBinding
  mappingFunction?: string
  sortConfig?: UIDLSortConfigEntry[]
  filterConfig?: UIDLFilterConfigEntry[]
  query?: string
}

/** What a language switcher can show of a language, besides its code and English name. */
export interface UIDLLanguageDetails {
  /** The language's name in itself: "Français". */
  nativeName?: string
  /** The language's name in each of the project's languages, by language code. */
  names?: Record<string, string>
  /** The URL of a flag image for the language. */
  flag?: string
}

export interface ProjectUIDL {
  name: string
  globals: UIDLGlobalProjectValues
  root: UIDLRootComponent
  components?: Record<string, ComponentUIDL>
  resources?: UIDLResources
  forms?: UIDLForms
  dataSources?: Record<string, UIDLDataSource>
  authentication?: UIDLAuthentication
  internationalization?: {
    main: {
      name: string
      locale: string
    }
    languages: Record<string, string>
    translations: Record<string, Record<string, UIDLElementNode | UIDLStaticValue>>
    ignoreBrowserLanguage?: boolean
    /** More about each language of `languages`, by language code. */
    languageDetails?: Record<string, UIDLLanguageDetails>
  }
  workflows?: UIDLWorkflows
  globalStateDefinitions?: Record<string, UIDLGlobalStateDefinition>
  /**
   * Company details from Project settings. Present even when invoicing is off,
   * so a `company` global binding resolves on a site with no store. The invoice
   * template does not read this: it reads the company baked into invoice data.
   */
  companyDetails?: UIDLCompanyDetails
  invoiceSettings?: UIDLInvoiceSettings
  ecommerceSettings?: UIDLEcommerceSettings
  // A site that takes online payments without a store (its bookings): the
  // providers it is paid through. Absent whenever `ecommerceSettings` carries them.
  paymentSettings?: UIDLPaymentSettings
  blogSettings?: UIDLBlogSettings
  /** The Help Center's — same shape as the Blog's; present for a project that activated it. */
  helpCenterSettings?: UIDLBlogSettings
  /** The newsletter: how people join and leave it. Absent when Newsletter is off. */
  newsletterSettings?: UIDLNewsletterSettings
  /** The live llms files; absent when the site serves none, or only the editor's static llms.txt. */
  llms?: UIDLLlmsFiles
  aiAssistantChat?: UIDLAIAssistantChat
  analytics?: UIDLAnalytics
  /**
   * The owner's ad pixels (Meta, Google Ads, TikTok, …): what the published
   * `lib/teleport-ad-pixels.js` loads and where it may. Absent on a site
   * without pixels — and then nothing about the generated site changes.
   */
  adTracking?: UIDLAdTracking
  /**
   * The popups the owner switched on, with the rules the published runtime
   * opens them by. Each is also drawn, hidden, at the end of every page.
   * Absent when none is on.
   */
  popups?: UIDLPopupConfig
  pwa?: UIDLProgressiveWebApp
  webPush?: UIDLWebPush
  // The bookings' calendar links, which Airbnb, Booking.com, Vrbo or Google
  // Calendar import to block the booked dates. Absent when the site has none.
  bookingCalendars?: UIDLBookingCalendars
  // The booking items' category taxonomy. Absent without Bookings.
  bookingSettings?: UIDLBookingSettings
  /**
   * The editor's registry plugins that are on, by key — the age gate & geo
   * block, instant search, … — each with its settings as the editor stores
   * them (every field) and the routes of the pages it built. Each plugin's own
   * project plugin reads its key; absent when none is on.
   */
  plugins?: UIDLPlugins
  /**
   * Where the automations' tables (the event ledger and the queue) live: the
   * data source that holds `teleport_automations`. The in-app event bus opens
   * the same database. Absent without automations, or when the project has no
   * TeleportHQ database for them — no bus is generated then.
   */
  automations?: UIDLAutomationsSettings
}

/**
 * The data source the automations' queue runs on: the TeleportHQ-managed
 * database only (v1) — the one the platform fills `TELEPORT_DB_*` for, and the
 * one the data API every event writer goes through opens.
 */
export type UIDLAutomationsDataSourceType = 'teleport'

export interface UIDLAutomationsSettings {
  dataSourceId: string
  dataSourceType: UIDLAutomationsDataSourceType
}

export type UIDLPluginSettingValue = string | number | boolean | string[]

export interface UIDLPluginRecord {
  settings: Record<string, UIDLPluginSettingValue>
  /** The plugin's pages by the role it gave them, as routes: `{ search: '/search' }`. */
  pages?: Record<string, string>
  /** What the plugin's runtime needs computed from the document: the search's pages index. */
  data?: Record<string, unknown>
}

export type UIDLPlugins = Record<string, UIDLPluginRecord>

export interface UIDLAnalytics {
  enabled: boolean
  /**
   * Runtime path patterns the published tracker stays silent on: the admin
   * panel's pages by default, plus any the owner unticked under Tracked pages.
   * A trailing `*` matches by prefix (`/products/*` for `/products/[id]`);
   * anything else matches exactly. Absent or empty: every page is tracked.
   */
  disabledPaths?: string[]
}

/**
 * The ad platforms a published site sends page views and events to. Every id
 * is checked against its platform's strict character set again by the
 * generator; one that fails is dropped, never emitted.
 */
export interface UIDLAdTracking {
  /** Set by the generator (the site has a cookie banner Accept), not by the editor. */
  requiresConsent: boolean
  /**
   * Pages the pixels stay silent on: the admin pages and the pages with
   * analytics switched off. Patterns as `UIDLAnalytics.disabledPaths`.
   */
  skipPaths: string[]
  /** Hostnames the pixels switch on at; empty = everywhere (an exported site). */
  productionHosts: string[]
  platforms: {
    meta?: { pixelId: string; events: boolean }
    googleAds?: { adsId: string; purchaseLabel?: string; leadLabel?: string; events: boolean }
    tiktok?: { pixelId: string; events: boolean }
    pinterest?: { tagId: string; events: boolean }
    snapchat?: { pixelId: string; events: boolean }
    linkedin?: { partnerId: string }
    x?: { pixelId: string }
    microsoft?: { uetTagId: string; events: boolean }
  }
}

export type UIDLPopupPurpose = 'newsletter' | 'discount' | 'promote' | 'announcement' | 'custom'

export type UIDLPopupLayout = 'center' | 'corner' | 'bottom'

export interface UIDLPopup {
  /**
   * The popup component's id: the runtime opens it with the custom event
   * `workflow:custom:tq-popup-open-<id>`, and its card carries
   * `data-tq-popup-root="<id>"`.
   */
  id: string
  /** The component's key in `components`. */
  componentName: string
  purpose: UIDLPopupPurpose
  layout: UIDLPopupLayout
  trigger: {
    desktop: 'exit-intent' | 'delay' | 'scroll' | 'load'
    phone: 'delay' | 'scroll' | 'load'
    delaySeconds: number
    scrollPercent: number
  }
  /** At most once every `days` days, once ever, or once per browser session. */
  frequency: { kind: 'days' | 'once' | 'session'; days: number }
  /**
   * Where it may open: on every page, only on `paths`, or everywhere but
   * `paths`. Path patterns as `UIDLAnalytics.disabledPaths` (a trailing `*`
   * matches by prefix), in every language the site is served in.
   */
  pages: { mode: 'all' | 'only' | 'except'; paths: string[] }
  /** Returning = the visitor's browser has loaded a page of the site before. */
  audience: 'everyone' | 'new' | 'returning'
  /** The code a discount popup's "Copy code" button copies. */
  voucherCode?: string
}

export interface UIDLPopupConfig {
  /** Oldest first: of two popups with equally specific page rules, the later one is newer. */
  popups: UIDLPopup[]
  /**
   * Path patterns no popup ever opens on, in every language: the store's cart,
   * checkout, orders and account pages, a customer's bookings, the sign-in,
   * sign-up and account pages, and the admin panel.
   */
  excludedPaths: string[]
}

/**
 * What the generated `/api/bookings/ical/<key>.ics` route serves. The editor
 * builds the statement; the generated app only runs it, so the feed's tables
 * and columns stay the editor's business.
 */
export interface UIDLBookingCalendars {
  /**
   * One parameterised statement (`$1` = the calendar link's key) returning one
   * `kind = 'calendar'` row (`calendar_name`) and one `kind = 'event'` row per
   * blocked period (`uid`, `summary`, `all_day`, `start_value`, `end_value`:
   * 'YYYYMMDD' when all day, else 'YYYYMMDDTHHMMSSZ' in UTC; the end exclusive).
   * No calendar row means the key names no calendar.
   */
  feedStatement: string
}

/**
 * The project as an installable app, as the editor stored it at publish time.
 * `installable: false` does not describe an app: it asks for the service worker
 * an earlier publish shipped to be retired, so visitors who installed the app
 * stop being served by it.
 */
export type UIDLProgressiveWebApp = UIDLInstallableWebApp | UIDLRetiredWebApp

export interface UIDLInstallableWebApp {
  installable: true
  /** Manifest `name`, also shown by the install banner. */
  name: string
  /** Manifest `short_name`: the label under the home-screen icon. */
  shortName: string
  description?: string
  /** Hex colours, resolved from the design tokens by the editor. */
  themeColor: string
  backgroundColor: string
  /** Whether visitors are offered an install banner. */
  installBanner: boolean
  /**
   * False when the live site is password protected: nothing of its content may
   * outlive the visitor's session, so no page, image or script is cached.
   */
  cacheContent: boolean
  /**
   * Route patterns (`/checkout`, `/orders/*`) that are never answered from the
   * cache, on top of the API routes and the pages the authentication settings
   * protect.
   */
  networkOnlyPaths: string[]
  icons?: UIDLWebAppIcons
  /** Pictures of the app for the browser's larger install dialog. */
  screenshots?: UIDLWebAppScreenshot[]
}

/**
 * One screenshot for the manifest, hosted with the project's assets. `narrow`
 * is shown on phones, `wide` on computers; the editor crops each form factor
 * to one size, since a browser drops screenshots whose shapes differ.
 */
export interface UIDLWebAppScreenshot {
  src: string
  width: number
  height: number
  type: string
  formFactor: 'narrow' | 'wide'
}

export interface UIDLRetiredWebApp {
  installable: false
}

/** Base64 PNGs the editor renders from the favicon, or from a monogram when there is none. */
export interface UIDLWebAppIcons {
  any192: string
  any512: string
  maskable512: string
  appleTouch180: string
}

/**
 * Web Push for the published app. The private key never travels in the UIDL:
 * it is a project secret that reaches the app's environment at deploy time.
 */
export interface UIDLWebPush {
  /** Uncompressed P-256 public key, base64url — the browser's `applicationServerKey`. */
  vapidPublicKey: string
}

export interface UIDLAIAssistantChatAuthProtection {
  requiresAuth: boolean
  allowedRoles: string[]
}

/**
 * The languages the generated project has to serve the chat in.
 *
 * Absent on a single-language project — every locale-resolution branch in the
 * generated code is gated on this, so a project without it emits exactly the
 * code it emitted before localized chat copy existed.
 */
export interface UIDLAIAssistantChatLocalization {
  /** Locale whose copy lives in the flat `chatSettings` fields. */
  mainLocale: string
  /** Every locale, main first, in project order. */
  locales: string[]
}

/** One locale's fully resolved chat copy — neither field can be missing. */
export interface UIDLAIAssistantChatMessages {
  welcomeMessage: string
  unknownInformationMessage: string
}

export interface UIDLAIAssistantChat {
  enabled: boolean
  dataSourceId: string | null
  authProtection?: UIDLAIAssistantChatAuthProtection
  aiProvider: {
    provider: string
    model: string
    secretKeyReference: string | null
    /**
     * Project-secret name holding the OpenAI key used for query embeddings.
     * Always OpenAI regardless of `provider`: the knowledge base is indexed
     * with OpenAI `text-embedding-3-small`, so a query vector from any other
     * model cannot be compared against it. Optional so a UIDL produced before
     * this field existed still validates.
     */
    embeddingSecretKeyReference?: string | null
  } | null
  localization?: UIDLAIAssistantChatLocalization
  chatSettings: {
    chatName: string
    welcomeMessage: string
    unknownInformationMessage: string
    /**
     * The copy of EVERY locale, main locale included, already resolved: the GUI
     * applies the "falls back to the main language" rule before export, because
     * the generated project has no notion of an unset translation.
     *
     * Absent on a single-language project.
     */
    translations?: Record<string, UIDLAIAssistantChatMessages>
    agentIconAssetId: string | null
    bubblePosition: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'
    bubbleStyles: Record<string, string>
    bubbleClosedIconAssetId: string | null
    bubbleOpenedIconAssetId: string | null
    window: {
      windowStyles: Record<string, string>
      headerStyles: Record<string, string>
      messagesContainerStyles: Record<string, string>
      botMessageStyles: Record<string, string>
      userMessageStyles: Record<string, string>
      welcomeMessageStyles: Record<string, string>
      inputContainerStyles: Record<string, string>
      inputStyles: Record<string, string>
      sendButtonStyles: Record<string, string>
    }
    custom: {
      styles: string
      scripts: string
    }
  }
  ragConfig: {
    embeddingModel: string
    searchTopK: number
    conversationHistoryLimit: number
    rephrase: {
      temperature: number
      maxTokens: number
      systemMessage: string
    }
    answer: {
      temperature: number
      maxTokens: number
      streaming: boolean
      systemMessage: string
    }
  }
  tables: {
    settingsTable: string
    knowledgeSourcesTable: string
    documentsTable: string
    conversationsTable: string
    messagesTable: string
    topicsTable: string
  }
}

export interface UIDLWorkflows {
  workflows: Record<string, UIDLWorkflow>
  customNodes?: Record<string, UIDLCustomWorkflowNode>
}

export interface UIDLWorkflow {
  id: string
  name: string
  description?: string
  trigger: UIDLWorkflowTrigger
  webhookConfig?: UIDLWebhookConfig
  nodes: UIDLWorkflowNode[]
  edges: UIDLWorkflowEdge[]
  errorHandler?: UIDLWorkflowErrorHandler
  usedInNodes: Record<string, boolean | number>
  // The auth requirement of this workflow's generated API route(s), computed by
  // the GUI mapper from the protection of the page(s) that trigger it plus a
  // scan of the workflow graph for user-owned writes. The code generators emit
  // a stateless (getToken-based) in-handler guard from it. Absent = no guard
  // (a purely public workflow, or auth is disabled). See UIDLWorkflowProtection.
  protection?: UIDLWorkflowProtection
}

/**
 * The auth policy the generated workflow API route enforces, baked at build
 * time so the runtime check is a single stateless JWT decode (no DB, no fetch).
 *
 * Two orthogonal concerns:
 *  - `requiresAuth` / `allowedRoles` — coarse "who may call this route", derived
 *    from the protection of the page(s) that trigger the workflow (most-
 *    restrictive union across them). `allowedRoles: []` with `requiresAuth`
 *    means "any authenticated user".
 *  - `userScoped` — row-level "this call may only act on the caller's own rows".
 *    Derived from the workflow graph (a resolve-current-user node feeding a
 *    user-owned column on a data write). The route overrides that column with
 *    the session user id, which closes the "act as another user" hole WITHOUT
 *    forcing a login — so a guest-capable public page (favourites/cart) keeps
 *    working while nobody can forge another user's id.
 */
export interface UIDLWorkflowProtection {
  requiresAuth: boolean
  allowedRoles: string[]
  userScoped?: UIDLWorkflowUserScope
  // Every page that can trigger the route is subscriber-only: the guard also
  // requires an entitled subscription to one of `subscriptionProductIds` (any
  // product when the list is empty). Mirrors UIDLAuthPageProtection.
  requiresSubscription?: boolean
  subscriptionProductIds?: string[]
  // Only this deployment's own server code calls the route (a custom node every
  // caller of which is a webhook, a cron or another such node): the guard
  // answers 401 to any request without the internal-call token.
  serverOnly?: boolean
  // Provenance, for debuggability and codegen decisions (never a security input):
  //  - 'page'           — exactly one triggering page supplied the requirement
  //  - 'multiple-pages' — union across several triggering pages
  //  - 'graph'          — no page requirement applied; userScoped came from the graph
  //  - 'default'        — fail-closed default for an unresolved data-mutating workflow
  //  - 'server-callers' — every caller runs on the server (see serverOnly)
  derivedFrom: 'page' | 'multiple-pages' | 'graph' | 'default' | 'server-callers'
}

export interface UIDLWorkflowUserScope {
  // The user-owned column the write targets (e.g. `user_id`, `follower_id`),
  // representative for logging/debug when several are bound.
  ownerColumn: string
  // Exact context locations the route overwrites with the authenticated session
  // user id before executing the write, so a user-owned column can never be
  // forged. Each is `context[nodeId]` drilled down `path` (e.g. ['userId'] or
  // ['user','id']) — the same reference the write's column mapping/filter reads.
  bindings: UIDLWorkflowUserScopeBinding[]
}

export interface UIDLWorkflowUserScopeBinding {
  nodeId: string
  path: string[]
  // What the route writes there:
  //  - absent: the session user id; a guest keeps the id their browser sent
  //    (their anonymous identity), so only a signed-in caller is bound.
  //  - 'role': the session role, '' for a guest or a session without one (a
  //    raw query's admin check).
  //  - 'signedInUserId': the session user id, '' for a guest (a raw query that
  //    must only ever touch a signed-in caller's own row).
  claim?: 'role' | 'signedInUserId'
}

export interface UIDLWebhookConfig {
  urlPath: string
  httpMethod: 'POST' | 'GET' | 'PUT' | 'DELETE'
  verifySignature: boolean
  signatureHeader?: string
  signatureSecret?: string
  // `payment-driver`: a store's payment webhook, verified by the payment
  // driver of `paymentProvider` (a signature, or the event read back from the
  // provider) — always, whatever `verifySignature` says.
  signatureAlgorithm?:
    | 'hmac-sha256'
    | 'hmac-sha1'
    | 'stripe-v1'
    | 'paypal-v1'
    | 'custom'
    | 'payment-driver'
  paymentProvider?: string
  expectedHeaders?: Array<{ key: string; value?: string }>
}

export interface UIDLWorkflowNode {
  id: string
  type: string
  label: string
  name?: string
  // The editor builder's stable key for the step (its `data.label`), exported
  // only when the step was renamed so it no longer equals `name`.
  builderLabel?: string
  config: Record<string, unknown>
  executionEnv: 'client' | 'server' | 'universal'
  stepNumber: number
}

export interface UIDLWorkflowEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string
  targetHandle?: string
  data?: Record<string, unknown>
}

export interface UIDLWorkflowTrigger {
  nodeId: string
  type: string
  config: Record<string, unknown>
  scope: 'global' | 'page' | 'element' | 'component'
}

export interface UIDLWorkflowErrorHandler {
  nodeId: string
  type: string
  config: Record<string, unknown>
  executionEnv: 'client' | 'server' | 'universal'
}

export interface UIDLCustomWorkflowNode {
  id: string
  name: string
  description?: string
  nodes: UIDLWorkflowNode[]
  edges: UIDLWorkflowEdge[]
  parameters: Array<{ key: string; defaultValue?: unknown }>
  // A custom node's server segment is emitted as its own API route, shared by
  // every workflow that invokes it. Its policy is the most-restrictive union of
  // the protection of those workflows, plus identity binding from the custom
  // node's own graph. Same shape/enforcement as UIDLWorkflow.protection.
  protection?: UIDLWorkflowProtection
  // 'admin': a node only the admin pages call. It is emitted into
  // `utils/workflows/custom-nodes-admin.js`, which only the pages and
  // components that call it import, instead of the shared `custom-nodes.js`
  // (see teleport-plugin-next-workflows/src/custom-node-modules.ts).
  clientModule?: 'admin'
}

export interface WorkflowContextValue {
  type: 'workflowContext'
  nodeId: string
  path: string[]
}

export interface UIDLGlobalProjectValues {
  settings: {
    title: string
    language: string
    /**
     * Writing direction for the project's DEFAULT language, when it is not
     * internationalized. Next.js sets `lang` on `<html>` from the route locale
     * for an i18n project but never sets `dir`, so both cases are answered here
     * and in `rtlLocales` below.
     */
    dir?: 'ltr' | 'rtl'
    /**
     * The RIGHT-TO-LEFT subset of an internationalized project's locales.
     *
     * Absent or empty means the project has none, and `<html>` is then emitted
     * exactly as before — an LTR project's output is byte-identical. The list
     * comes from the editor rather than being derived here so the language
     * table lives in one place.
     */
    rtlLocales?: string[]
    /**
     * The site-wide route transition, already resolved by the editor: which
     * preset, how many seconds, which easing name. Absent means pages switch
     * instantly and `_app` is emitted exactly as before.
     */
    pageTransition?: {
      /** 'fade' | 'slide' | 'wipe' today; a generator ignores names it does not know. */
      preset: string
      duration: number
      easing: string
      /** Routes that appear instantly (leaving them still plays); `[param]` segments match any value. */
      skipRoutes?: string[]
      /** The preset's own choices, in words (e.g. { color: 'dark' }); the generator fills defaults. */
      options?: Record<string, string>
      /** "Design your own": how the page arrives and leaves (opacity, x, y, scale, blur); duration/easing above. */
      custom?: {
        arrive: Record<string, number>
        leave: Record<string, number>
      }
      /** False when the author turned the flying pictures off; absent means a linked picture flies into its twin. */
      flyingPictures?: boolean
    }
    /**
     * The site's password page (the wall the platform raises on a workspace
     * without paid hosting, or the one a paying workspace enables). The page
     * shows TeleportHQ's logo unless a paying workspace set its own.
     */
    passwordWall?: {
      logo?: string
    }
  }
  customCode?: {
    head?: string
    body?: string
  }
  env?: Record<string, string>
  meta: Array<Record<string, string>>
  assets: UIDLGlobalAsset[]
  manifest?: WebManifest
  variables?: Record<string, string>
}

export interface UIDLAssetBase {
  options?: {
    async?: boolean
    defer?: boolean
    target?: string
  }
}

export interface UIDLScriptInlineAsset extends UIDLAssetBase {
  type: 'script'
  content: string
}
export interface UIDLScriptExternalAsset extends UIDLAssetBase {
  type: 'script'
  path: string
}

export type UIDLScriptAsset = UIDLScriptExternalAsset | UIDLScriptInlineAsset

export interface UIDLStyleInlineAsset {
  type: 'style'
  content: string
  attrs?: Record<string, UIDLStaticValue>
}
export interface UIDLStyleExternalAsset {
  type: 'style'
  path: string
}

export type UIDLStyleAsset = UIDLStyleExternalAsset | UIDLStyleInlineAsset

export interface UIDLFontAsset {
  type: 'font'
  path: string
  attrs?: Record<string, UIDLStaticValue>
}

export interface UIDLLocalFontAsset {
  type: 'local-font'
  path: string
  properties: Record<string, UIDLStaticValue>
}

export interface UIDLCanonicalAsset {
  type: 'canonical'
  path: string
  /**
   * A prop reference whose runtime value, when truthy, replaces the canonical
   * href (and the mirrored og:url). Used by details pages whose entity rows
   * carry their own canonical URL (e.g. a blog post's `canonical_url` column);
   * `path` remains the fallback for rows without one.
   */
  dynamicOverride?: UIDLDynamicReference
  /**
   * Per route parameter, a prop reference to a `{ [locale]: value }` map on
   * the entity row (a post's slug per language). Each locale's hreflang link
   * then reads the locale's own value and falls back to the route parameter —
   * instead of pointing every locale at the current locale's slug.
   */
  localizedParams?: Record<string, UIDLDynamicReference>
  /**
   * The query parameter that pages a listing (`?page=2`): from the second
   * page on, the canonical and the og:url carry it, so each page is its own.
   */
  pageParam?: string
}

export interface UIDLIconAsset {
  type: 'icon'
  path: string
  options?: {
    iconType?: string
    iconSizes?: string
  }
}

export type UIDLGlobalAsset =
  | UIDLScriptAsset
  | UIDLStyleInlineAsset
  | UIDLStyleExternalAsset
  | UIDLFontAsset
  | UIDLCanonicalAsset
  | UIDLIconAsset
  | UIDLLocalFontAsset

export interface ComponentUIDL {
  name: string
  node: UIDLElementNode
  styleSetDefinitions?: Record<string, UIDLStyleSetDefinition>
  propDefinitions?: Record<string, UIDLPropDefinition>
  importDefinitions?: Record<string, UIDLExternalDependency>
  peerDefinitions?: Record<string, UIDLPeerDependency>
  stateDefinitions?: Record<string, UIDLStateDefinition>
  searchParams?: UIDLSearchParamsDefinition
  outputOptions?: UIDLComponentOutputOptions
  designLanguage?: {
    tokens?: UIDLDesignTokens
  }
  seo?: UIDLComponentSEO
}

export type UIDLSearchParamType = 'string' | 'number' | 'boolean'

export interface UIDLSearchParamDefinition {
  key: string
  type?: UIDLSearchParamType
  defaultValue?: string
  description?: string
}

export type UIDLSearchParamsDefinition = UIDLSearchParamDefinition[]

export type UIDLDesignTokens = Record<string, UIDLStaticValue>

export interface UIDLInitialPropsData {
  exposeAs: {
    name: string
    valuePath: string[]
  }
  resource:
    | {
        id: string
        params?: Record<string, UIDLStaticValue | UIDLExpressionValue>
      }
    | {
        name: string
        /** A package's function, or a module the generator emits itself (the category pages' resolver). */
        dependency: UIDLDependency
        params?: Record<string, UIDLStaticValue | UIDLExpressionValue>
      }
  /*
    We allow the configuration of cache strategy globally for the whole project under
    uidl.resources.cache
    But in the case of using a using a webhook. The cache for routes like
    /blog-post/page/pageNumber can't be handled. Since the page number of the
    entity changed can't be known in advance.

    This allows to set custom cache revalidation for those pages which overrides the cache that
    is configured globally at uidl.resources.cache.revalidate
  */
  cache?: {
    revalidate: number
  }
  /*
    Entity-level redirect support for details pages. When set, the generated
    getStaticProps/getServerSideProps returns a redirect whenever the fetched
    row's `destinationField` (a field on the transformed entity, e.g.
    `redirectUrl`) holds a non-empty value. `typeField` names the field holding
    '301' | '302'; anything other than '302' redirects with statusCode 301.
  */
  redirect?: {
    destinationField: string
    typeField?: string
    /**
     * Redirect only while the row's `field` differs from `value` — how a page
     * that shows a SUBSET of a table's rows (a custom product page shows the
     * products assigned to it) sends every other row to its own page while
     * rendering its own. The destination is still `destinationField`.
     */
    unlessFieldEquals?: {
      field: string
      value: string
    }
    /**
     * With `unlessFieldEquals`: the data-source filter conditions that select
     * the page's OWN rows (the ones its paths list). Two rows can share an
     * address (two products with one slug on different product pages); when
     * the row found belongs to another page, the page fetches an own row at
     * the same address first, and redirects only when it has none.
     */
    ownRowsFilter?: unknown[]
    /**
     * The status to answer with when there is no `typeField`. Default 301; a
     * page whose rows can move between pages uses 302, because browsers keep a
     * permanent redirect forever.
     */
    statusCode?: 301 | 302 | 307 | 308
    /**
     * A row the address no longer names (its slug changed) is looked up by
     * `column`, the JSON list of its former slugs, with the route's `param`,
     * and answered with a 301 to `urlPrefix/<currentField>` — before the 404.
     */
    previousSlugs?: {
      column: string
      param: string
      currentField: string
      urlPrefix: string
    }
  }
}

export interface UIDLInitialPathsData {
  exposeAs: {
    name: string
    valuePath?: string[]
    itemValuePath?: string[]
  }
  resource:
    | {
        id: string
        params?: Record<string, UIDLStaticValue | UIDLExpressionValue>
      }
    | {
        name: string
        dependency: UIDLDependency
        params?: Record<string, UIDLStaticValue | UIDLExpressionValue>
      }
}

export interface UIDLComponentOutputOptions {
  componentClassName?: string // needs to be a valid class name
  fileName?: string // needs to be a valid file name
  styleFileName?: string
  templateFileName?: string
  moduleName?: string
  folderPath?: string[]
  dynamicRouteAttribute?: string
  pagination?: PagePaginationOptions
  initialPropsData?: UIDLInitialPropsData
  initialPathsData?: UIDLInitialPathsData
  detailsPageInfo?: UIDLDetailsPageInfo
  pageId?: string
}

export interface UIDLComponentSEO {
  title?: string | UIDLStaticValue | UIDLDynamicReference
  metaTags?: UIDLMetaTag[]
  assets?: UIDLGlobalAsset[]
  /**
   * JSON-LD (`application/ld+json`) structured-data blocks rendered into the
   * page <head>. Each entry is either a pre-serialized JSON string (fully
   * static, emitted verbatim) or a node tree whose leaves may be dynamic
   * prop/locale references or small computed expressions resolved at render
   * time. See `teleport-plugin-jsx-head-config/src/structured-data-ast.ts`.
   */
  structuredData?: UIDLStructuredDataEntry[]
}

export type UIDLMetaTag = Record<string, string | UIDLStaticValue | UIDLDynamicReference>

/**
 * One JSON-LD document of the page: pre-serialized JSON, a node tree, or a
 * computed WHOLE document (`faqPage`, `breadcrumbTrail`) that may resolve to
 * `undefined` at render time and then leaves the page's array altogether.
 */
export type UIDLStructuredDataEntry = string | UIDLStructuredDataObject | UIDLStructuredDataComputed

export interface UIDLStructuredDataObject {
  [key: string]: UIDLStructuredDataNode
}

export type UIDLStructuredDataNode =
  | string
  | number
  | boolean
  | null
  | UIDLStaticValue
  | UIDLDynamicReference
  | UIDLStructuredDataComputed
  | UIDLStructuredDataObject
  | UIDLStructuredDataNode[]

/**
 * A small set of runtime-computed JSON-LD leaves the head-config plugin knows
 * how to emit. `refPath` is the prop path to the entity record (e.g.
 * `['ecommerceProduct']`), `column` the field beneath it the computation uses.
 * - `availability`: `<entity>.<column> === 0 ? OutOfStock : InStock`
 * - `itemCondition`: maps `<entity>.<column>` (new/refurbished/used) to the
 *   matching schema.org condition URL, defaulting to NewCondition.
 * - `concatUrl`: `` `${urlPrefix}${<entity>.<column>}` `` (e.g. product URL).
 * - `aggregateRating`: the whole `AggregateRating` object when
 *   `<entity>.<column>` (the review COUNT) is above zero, and `undefined`
 *   otherwise — which `JSON.stringify` then drops. A rating block is only valid
 *   schema.org when it has at least one review, so "no reviews" has to remove
 *   the property rather than emit it empty or zeroed.
 * - `namedEntity`: `{ '@type': <schemaType>, name: <entity>.<column> }`, or
 *   `undefined` when the field is empty. Same reason as above: a `Brand` or a
 *   `Person` with no `name` is a missing-required-field error on every page
 *   that emits it, so an absent value has to remove the whole object.
 * - `reviewList`: `<entity>.<column>` (an array of `{ author, rating, body,
 *   datePublished }`) mapped into schema.org `Review` objects, or `undefined`
 *   when the array is missing or empty.
 * - `isoDate`: `<entity>.<column>` (milliseconds, an ISO string or a Date; or
 *   `fallbackColumn` when it is empty) as the ISO 8601 string schema.org dates
 *   take, or `undefined` when both are empty.
 * - `faqPage`: a WHOLE `FAQPage` document from `<entity>.<column>` (an array
 *   of `{ question, answer }`), or `undefined` with fewer than two pairs — a
 *   top-level entry that then leaves the page's array.
 * - `breadcrumbTrail`: a WHOLE `BreadcrumbList`: the static `crumbs`, then the
 *   entity's category (`categoryNameColumn` / `categorySlugColumn` under
 *   `categoryUrlPrefix`, skipped when the row has none), then the entity
 *   itself (`column` as the name, `slugColumn` under `urlPrefix`); positions
 *   numbered at render time so they stay sequential.
 */
export interface UIDLStructuredDataComputed {
  type: 'computed'
  kind:
    | 'availability'
    | 'itemCondition'
    | 'concatUrl'
    | 'aggregateRating'
    | 'namedEntity'
    | 'reviewList'
    | 'isoDate'
    | 'faqPage'
    | 'breadcrumbTrail'
  refPath: string[]
  column: string
  urlPrefix?: string
  /** `breadcrumbTrail` only: the crumbs before the entity's, in order. */
  crumbs?: Array<{ name: string; item: string }>
  /** `breadcrumbTrail` only: the field holding the entity's own URL segment; `slug` when absent. */
  slugColumn?: string
  /** `breadcrumbTrail` only: the entity's category crumb, when the row names one. */
  categoryNameColumn?: string
  categorySlugColumn?: string
  categoryUrlPrefix?: string
  /** `isoDate` only: the field read when `column` is empty. */
  fallbackColumn?: string
  /** `aggregateRating` only: the field holding the average score. */
  ratingValueColumn?: string
  /** `namedEntity` only: the schema.org type of the emitted object. */
  schemaType?: string
}

export type PropDefaultValueTypes =
  | string
  | number
  | boolean
  | unknown[]
  | object
  | (() => void)
  | UIDLElementNode

export type StateDefaultValueTypes = string | number | boolean | unknown[] | object | (() => void)

export interface UIDLPropDefinition {
  type: string
  defaultValue?: PropDefaultValueTypes
  isRequired?: boolean
  id?: string
  meta?: {
    target: 'style'
  }
}

export interface UIDLStateDataSourceBinding {
  dataSourceId: string
  refPath: Array<string | number>
}

export interface UIDLStateUrlSearchParamBinding {
  key: string
  /**
   * Adopt the URL value AFTER hydration (through the router read-back effect)
   * instead of seeding `useState` from `window.location.search` on the client.
   * For a state whose value changes how server-rendered markup looks — the
   * products list's grid/list toggle, whose two variants are same-tag siblings
   * differing only in attributes. A statically generated page renders the
   * default; a client seeded from the URL then hydrates a different value onto
   * the same elements, and React 17 does not patch attribute mismatches, so
   * the toggle would keep the server's "pressed" state until the next change.
   * Seeding the default on both sides and switching after mount is a real
   * state update, which re-renders correctly. Off by default: a state that
   * drives a fetch (filters) must be seeded synchronously so the first client
   * fetch already carries the deep link.
   */
  hydrateAfterMount?: boolean
}

export interface UIDLStateDefinition {
  type: string
  defaultValue: StateDefaultValueTypes
  id?: string
  dataSourceBinding?: UIDLStateDataSourceBinding
  urlSearchParamBinding?: UIDLStateUrlSearchParamBinding
  mappingFunction?: string
  sortConfig?: UIDLSortConfigEntry[]
  filterConfig?: UIDLFilterConfigEntry[]
  query?: string
}

export interface UIDLStateValueDetails {
  value: string | number | boolean
  pageId?: string
  pageOptions?: UIDLPageOptions // Used when the StateDefinition is used as the router
  seo?: UIDLComponentSEO
}

export interface PagePaginationOptions {
  attribute: string
  pageSize: number
  // We're using this property in order to get the total count of items for
  // a given entity. In order to get the total count, we might need to fetch at least
  // one item and get the actual count from the meta that is sent together with
  // the response
  totalCountPath: { type: 'headers' | 'body'; path: Array<string | number> }
}

export interface UIDLDetailsPageInfo {
  dataSourceId: string
  dataSourceName: string
  dataSourceType: string
  tableName: string
  differentiatorColumn: string
  featureIdentifier: string
  /**
   * Where the array of records sits inside the payload the data source returns,
   * for a source that wraps its list (`{ "results": [...] }` -> `['results']`).
   *
   * Absent when the payload IS the list, which is the case for every database
   * table — so an absent value must keep meaning "use the payload as-is".
   *
   * Carried per details page and sent to the fetcher as a request param, never
   * baked into the data source's own fetcher: the same source still serves list
   * bindings that are authored against the unwrapped response shape.
   */
  collectionPath?: string[]
}

export interface UIDLPageOptions {
  componentName?: string
  navLink?: string
  fileName?: string
  fallback?: boolean
  dynamicRouteAttribute?: string
  lastmod?: string
  pagination?: PagePaginationOptions
  initialPropsData?: UIDLInitialPropsData
  initialPathsData?: UIDLInitialPathsData
  detailsPageInfo?: UIDLDetailsPageInfo
  propDefinitions?: Record<string, UIDLPropDefinition>
  stateDefinitions?: Record<string, UIDLStateDefinition>
}

export type ReferenceType =
  | 'prop'
  | 'state'
  | 'local'
  | 'attr'
  | 'children'
  | 'token'
  | 'expr'
  | 'locale'
  | 'ctx'
  | 'urlSearchParams'

export type UIDLDynamicReference =
  | UIDLReferenValues
  | UIDLGlobalReference
  | UIDLGlobalStateReference

interface UIDLReferenValues {
  type: 'dynamic'
  content: {
    referenceType: ReferenceType
    refPath?: string[]
    id: string
    fallback?: string | number | boolean
    /**
     * Optional JavaScript source string of the form
     * `function mapValue(value) { return String(...) }`. When present, the
     * resolved dynamic value is run through this function before being
     * rendered. Code generators and runtime renderers must wrap the base
     * expression in a sandboxed try/catch and fall back to the raw value
     * on error. See `packages/teleport-plugin-common/src/node-handlers/node-to-jsx/utils.ts`.
     */
    valueMapper?: string
  }
}

/*
  The id value refers to the global values that needs to be represented.
  These values are fixed and each framework can make its own decision of how to import and pass these values.
  Eg: link can come from router, locale can come from i18 etc
 */
export interface UIDLGlobalReference {
  type: 'dynamic'
  content: {
    referenceType: 'global'
    id:
      | 'locale'
      | 'locales'
      | 'company'
      | 'currentUser'
      | 'userIsLoggedIn'
      | 'ecommerce'
      // The blog's baked category taxonomy, resolved through the generated
      // `@/blog-context` module's `useBlogCategories()` hook.
      | 'blogCategories'
      // The Help Center's, through the same module's `useHelpCategories()`.
      | 'helpCategories'
      // The booking items' taxonomy, through `@/booking-context`'s `useBookingCategories()`.
      | 'bookingCategories'
      | 'cart'
    refPath?: string[]
  }
}

export interface UIDLGlobalStateReference {
  type: 'dynamic'
  content: {
    referenceType: 'globalState'
    id: string
    refPath?: string[]
  }
}

export interface UIDLExpressionValue {
  type: 'expr'
  content: string
}

export interface UIDLStaticValue {
  type: 'static'
  content: string | number | boolean | Record<string, unknown> | unknown[] // unknown[] for data sources
}

export interface UIDLRawValue {
  type: 'raw'
  content: string
  dynamic?: UIDLDynamicReference
  fallback?: string
}

export interface UIDLInjectValue {
  type: 'inject'
  content: string
  dependency?: UIDLExternalDependency
}

export interface UIDLSlotNode {
  type: 'slot'
  content: {
    name?: string
    fallback?: UIDLElementNode | UIDLStaticValue | UIDLDynamicReference | UIDLExpressionValue
  }
}

export interface UIDLCMSListNode {
  type: 'cms-list'
  content: UIDLCMSListNodeContent
}

export interface UIDLCMSItemNode {
  type: 'cms-item'
  content: UIDLCMSItemNodeContent
}

export interface UIDLObjectValue {
  type: 'object'
  content: unknown
}

export interface UIDLCMSMixedTypeNode {
  type: 'cms-mixed-type'
  content: {
    elementType: string
    name: string
    key: string
    dependency?: UIDLDependency
    attrs: Record<string, UIDLAttributeValue>
    renderPropIdentifier: string
    nodes: {
      fallback?: UIDLElementNode
      error?: UIDLElementNode
    }
    mappings?: Record<string, UIDLElementNode>
  }
}

export interface UIDLCMSListRepeaterNode {
  type: 'cms-list-repeater'
  content: UIDLCMSListRepeaterNodeContent
}

/*
  A cms-list node can fetch data from the remote resouce
  or it can refer to a `prop` value for page list.
  It can have either remote resource or prop but not both.
*/

export type UIDLResourceLink = UIDLLocalResource | UIDLExternalResource

export interface UIDLLocalResource {
  id: string
  params?: Record<string, UIDLStaticValue | UIDLPropValue | UIDLExpressionValue | UIDLStateValue>
}

export interface UIDLExternalResource {
  name: string
  dependency: UIDLExternalDependency
  params?: Record<string, UIDLStaticValue | UIDLPropValue | UIDLExpressionValue | UIDLStateValue>
}

export interface UIDLCMSListNodeContent {
  elementType: string
  name?: string
  key: string // internal usage
  attrs?: Record<string, UIDLAttributeValue>
  dependency?: UIDLDependency
  router?: UIDLDependency
  nodes: {
    success: UIDLElementNode
    error?: UIDLElementNode
    loading?: UIDLElementNode
  }
  renderPropIdentifier: string
  valuePath: string[]
  paginationQueryParam?: UIDLStaticValue | UIDLPropValue | UIDLExpressionValue
  resource?: UIDLResourceLink
  initialData?: UIDLPropValue
}

export interface UIDLCMSItemNodeContent {
  elementType: string
  name: string
  key: string // internal usage
  attrs?: Record<string, UIDLAttributeValue>
  renderPropIdentifier: string
  router?: UIDLDependency
  dependency?: UIDLDependency
  nodes: {
    success: UIDLElementNode
    error?: UIDLElementNode
    loading?: UIDLElementNode
  }
  valuePath: string[]
  resource?: UIDLResourceLink
  initialData?: UIDLPropValue
  entityKeyProperty?: string
}

export interface UIDLCMSListRepeaterNodeContent {
  elementType: string
  name: string
  key: string // internal usage
  /**
   * The array mapper's editor node id. A pagination `range` text placed
   * outside the mapper's pagination container names its mapper with it
   * (`data-tq-pagination-for`), so the generator needs it verbatim — unlike
   * `key`, which the resolver reassigns.
   */
  nodeId?: string
  attrs?: Record<string, UIDLAttributeValue>
  dependency?: UIDLDependency
  nodes: {
    list: UIDLElementNode
    empty?: UIDLElementNode
    loading?: UIDLElementNode
  }
  renderPropIdentifier: string
  source?: string
  paginated?: boolean
  perPage?: number
  searchEnabled?: boolean
  searchDebounce?: number
  // Initial value seeded into the generated search input's `useState`.
  // Static values are emitted verbatim; dynamic values are expected to
  // reference props / state / URL params and are emitted as expressions.
  searchDefaultValue?: UIDLStaticValue | UIDLExpressionValue
  // URL query-param key the search input is two-way bound to (e.g.
  // `'searchKeyword'`). When set, the code generator seeds the query from
  // `window.location.search`, keeps it in sync on browser navigation
  // (read-back), and pushes the debounced value back onto the URL
  // (write-back) — see `URLSearchParamSync` in `teleport-plugin-common`.
  searchUrlParamKey?: string
  sort?: UIDLStaticValue | UIDLExpressionValue
  sortDirection?: UIDLStaticValue | UIDLExpressionValue
  /**
   * Whether the rows this repeater draws are still being fetched.
   *
   * A repeater whose `source` is a data source is wrapped in a `DataProvider`,
   * which owns that question and answers it through `renderLoading`. A repeater
   * fed by a plain STATE has no provider at all, so nothing could tell it that a
   * fetch was in flight and its `nodes.loading` branch was unreachable in the
   * generated code. This is that signal: when it resolves to `true` (or the
   * string `'true'`, which is what a generated string state holds), the `loading`
   * branch renders INSTEAD of the repeater.
   *
   * ⛔ Never set this on a data-source-backed repeater: its loading branch is
   * hoisted onto the `DataProvider` (`hoistLoadingFromRepeaterToDataSource`), so
   * the two would render the same branch twice.
   */
  isLoading?: UIDLStaticValue | UIDLExpressionValue
  /** Per-mapper caching. Overrides the data-source-level default below. */
  cache?: UIDLDataCacheConfig
  /**
   * Which pagination controls the generated list draws.
   *
   * `'buttons'` (the default when absent) wires only the Previous/Next pair.
   * `'numbered'` additionally wires First/Last and repeats the authored
   * page-number template button once per visible page.
   *
   * Ignored when `infiniteScroll` is set — an accumulating list has no pages
   * to jump between.
   */
  paginationMode?: 'buttons' | 'numbered'
  /**
   * Append rows to the list instead of replacing them page by page.
   *
   * Suppresses every pagination control except an authored Load More button,
   * and — because a partially loaded list must not be served from a client
   * cache peek — disables `cache.client` for this repeater.
   */
  infiniteScroll?: boolean
  /**
   * With `infiniteScroll`: append on a click of the authored Load More button
   * rather than automatically when the visitor scrolls to the end of the list.
   */
  infiniteScrollLoadMore?: boolean
  /**
   * URL query-param key the current page is two-way bound to (e.g. `'page'`),
   * the pagination counterpart of `searchUrlParamKey`. Page 1 is written as
   * the ABSENCE of the key, so an unpaginated visit keeps a clean URL.
   *
   * Ignored when `infiniteScroll` is set.
   */
  pageUrlParamKey?: string
}

export interface UIDLDataSourceItemNode {
  type: 'data-source-item'
  content: UIDLDataSourceItemNodeContent
}

export interface UIDLDataSourceListNode {
  type: 'data-source-list'
  content: UIDLDataSourceListNodeContent
}

export interface UIDLDataSourceItemNodeContent {
  elementType: string
  name?: string
  key?: string
  attrs?: Record<string, UIDLAttributeValue>
  dependency?: UIDLDependency
  resourceDefinition: UIDLDataSourceResourceDefinition
  renderPropIdentifier: string
  nodes?: {
    success: UIDLElementNode
    error?: UIDLElementNode
    loading?: UIDLElementNode
  }
  children?: UIDLNode[]
  valuePath?: string[]
  resource?: UIDLResourceLink
  initialData?: UIDLPropValue
}

export interface UIDLDataSourceListNodeContent {
  elementType: string
  name?: string
  key?: string
  attrs?: Record<string, UIDLAttributeValue>
  dependency?: UIDLDependency
  resourceDefinition: UIDLDataSourceResourceDefinition
  renderPropIdentifier: string
  nodes?: {
    success: UIDLElementNode
    error?: UIDLElementNode
    loading?: UIDLElementNode
  }
  children?: UIDLNode[]
  valuePath?: string[]
  resource?: UIDLResourceLink
  initialData?: UIDLPropValue
}

export interface UIDLNestedStyleDeclaration {
  type: 'nested-style'
  content: UIDLStyleDefinitions
}

export interface UIDLRepeatNode {
  type: 'repeat'
  content: UIDLRepeatContent
}

export interface UIDLRepeatContent {
  node: UIDLElementNode
  dataSource:
    | UIDLExpressionValue
    | UIDLDynamicReference
    | UIDLStaticValue
    | UIDLImportReference
    | UIDLComponentStyleReference
    | UIDLRawValue
  meta?: UIDLRepeatMeta
}

export interface UIDLRepeatMeta {
  useIndex?: boolean
  iteratorName?: string
  dataSourceIdentifier?: string
  iteratorKey?: string
}

export interface UIDLDynamicCondition {
  reference: UIDLDynamicReference
  importDefinitions?: Record<string, UIDLExternalDependency>
  value?: string | number | boolean
  expression?: UIDLConditionalExpression
}

export interface UIDLConditionalNode {
  type: 'conditional'
  content: {
    node: UIDLNode
    reference: UIDLDynamicReference | UIDLExpressionValue
    importDefinitions?: Record<string, UIDLExternalDependency>
    value?: string | number | boolean
    condition?: UIDLConditionalExpression
  }
}

export interface UIDLConditionExpressionEntry {
  operation: string
  operand?: string | boolean | number | UIDLDynamicReference | UIDLExpressionValue
  containsField?: string
  // Left side of THIS entry. Absent = inherit the expression's top-level reference.
  reference?: UIDLDynamicReference | UIDLExpressionValue
}

// A parenthesized sub-chain: its conditions combine under its own
// matchingCriteria and the result joins the parent chain as ONE entry.
// Distinguished from a leaf entry by the presence of `conditions`.
export interface UIDLConditionExpressionGroup {
  conditions: Array<UIDLConditionExpressionEntry | UIDLConditionExpressionGroup>
  matchingCriteria?: string
}

export interface UIDLConditionalExpression {
  conditions: Array<UIDLConditionExpressionEntry | UIDLConditionExpressionGroup>
  // In the code generation phase, we are only supporting 'all' or '||'
  // Maybe the type checking for this can be improved.
  matchingCriteria?: string
}

export interface UIDLElementNode {
  type: 'element'
  content: UIDLElement
}

export interface UIDLDateTimeNode {
  type: 'date-time-node'
  content: UIDLElement
}

export interface UIDLDynamicStyleBinding {
  referenceType: 'state' | 'ctx'
  stateKey: string
  contextName?: string
  defaultValue: string
  stateDefinitionId?: string
}

export interface UIDLElementRenderingConditions {
  reference: UIDLDynamicReference | UIDLExpressionValue
  condition: UIDLConditionalExpression
}

export interface UIDLElement {
  elementType: string
  semanticType?: string
  name?: string
  key?: string // internal usage
  dependency?: UIDLDependency
  style?: UIDLStyleDefinitions
  attrs?: Record<string, UIDLAttributeValue>
  events?: UIDLEventDefinitions
  abilities?: {
    link?: UIDLLinkNode
    // In the future more element abilities can be added here
  }
  referencedStyles?: UIDLReferencedStyles
  children?: UIDLNode[]
  selfClosing?: boolean
  dynamicStyleBindings?: Record<string, UIDLDynamicStyleBinding>
  renderingConditions?: UIDLElementRenderingConditions
}

export type UIDLNode =
  | UIDLExpressionValue
  | UIDLDynamicReference
  | UIDLStaticValue
  | UIDLRawValue
  | UIDLInjectValue
  | UIDLRepeatNode
  | UIDLElementNode
  | UIDLConditionalNode
  | UIDLSlotNode
  | UIDLImportReference
  | UIDLCMSListNode
  | UIDLCMSItemNode
  | UIDLDateTimeNode
  | UIDLCMSListRepeaterNode
  | UIDLCMSMixedTypeNode
  | UIDLDataSourceItemNode
  | UIDLDataSourceListNode

export interface UIDLComponentStyleReference {
  type: 'comp-style'
  content: string
}

export type UIDLAttributeValue =
  | UIDLExpressionValue
  | UIDLDynamicReference
  | UIDLStaticValue
  | UIDLImportReference
  | UIDLComponentStyleReference
  | UIDLRawValue
  | UIDLElementNode
  | UIDLObjectValue

export type UIDLStyleValue = UIDLDynamicReference | UIDLStaticValue

export type UIDLStyleDefinitions = Record<string, UIDLStyleValue>

export type UIDLEventDefinitions = Record<string, UIDLEventHandlerStatement[]>

export interface UIDLImportReference {
  type: 'import'
  content: {
    id: string
  }
}

export interface UIDLURLLinkNode {
  type: 'url'
  content: {
    url:
      | UIDLExpressionValue
      | UIDLDynamicReference
      | UIDLStaticValue
      | UIDLImportReference
      | UIDLComponentStyleReference
      | UIDLRawValue
    newTab: boolean
  }
}

// for now only links will have this express
// type for dynamic content, but in the future
// all dynamic content will be handled this way
export type UIDLDynamicLinkNode = UIDLDynamicReference

export interface UIDLSectionLinkNode {
  type: 'section'
  content: { section: UIDLStaticValue | UIDLExpressionValue }
}

export interface UIDLNavLinkNode {
  type: 'navlink'
  content: {
    routeName:
      | UIDLExpressionValue
      | UIDLDynamicReference
      | UIDLStaticValue
      | UIDLImportReference
      | UIDLComponentStyleReference
      | UIDLRawValue
    differentiatorValue?: UIDLDynamicReference | UIDLStaticValue | UIDLExpressionValue
    /**
     * The record's own canonical address, when it has one — e.g. a product's
     * `productPageUrl`, which names the product page it opens on (the standard
     * one or a custom product page). Used instead of `routeName` +
     * `differentiatorValue` whenever it resolves to a non-empty value; those two
     * remain the fallback for rows that carry no canonical address.
     */
    canonicalValue?: UIDLDynamicReference | UIDLExpressionValue
  }
}

export interface UIDLMailLinkNode {
  type: 'mail'
  content: {
    mail: string
    subject?: string
    body?: string
  }
}
export interface UIDLPhoneLinkNode {
  type: 'phone'
  content: { phone: string }
}

export type UIDLLinkNode =
  | UIDLURLLinkNode
  | UIDLSectionLinkNode
  | UIDLNavLinkNode
  | UIDLMailLinkNode
  | UIDLPhoneLinkNode
  | UIDLDynamicLinkNode

export interface UIDLPropCallEvent {
  type: 'propCall'
  calls: string
  args?: Array<string | number | boolean>
  includeEventObject?: boolean
}

/**
 * Type-aware state modifiers introduced in plan v14 to fix the broken
 * multi-step form output (`setCurrentStep(!currentStep)` on a number,
 * `setQuizAnswers('oily')` replacing an object). The bare literal forms
 * still work for `boolean` (`true` / `false` / `$toggle`), `string`, and
 * `number` state — but for numeric increments, object key patches, and
 * array appends the previous shape silently corrupted state. The four
 * new modifier variants below make the intent explicit and the codegen
 * can emit a functional setter (`setX(prev => ...)`) so the AI never has
 * to write arithmetic.
 *
 *   { type: '$increment'; delta?: number }
 *       Numeric state only. Emits `setX(prev => prev + (delta ?? 1))`.
 *   { type: '$decrement'; delta?: number }
 *       Numeric state only. Emits `setX(prev => prev - (delta ?? 1))`.
 *   { type: '$patch'; path: string; value: UIDLStateNewValuePrimitive }
 *       Object state only. Emits `setX(prev => ({ ...prev, [path]: value }))`.
 *   { type: '$append'; value: UIDLStateNewValuePrimitive }
 *       Array state only. Emits `setX(prev => [...prev, value])`.
 *
 * The codegen safety net (`createStateChangeStatement` in
 * teleport-plugin-common) is type-aware: `$toggle` / primitive replacements
 * against the wrong declared type now fail safe (skip the IIFE statement
 * + log a warn) instead of fail dirty (corrupt the React state).
 */
export type UIDLStateNewValuePrimitive =
  | string
  | number
  | boolean
  | UIDLDynamicReference
  | UIDLExpressionValue

export interface UIDLStateIncrementModifier {
  type: '$increment'
  /** Defaults to `1` when omitted. May be negative for decrement-by-step (use $decrement for clarity). */
  delta?: number
}

export interface UIDLStateDecrementModifier {
  type: '$decrement'
  delta?: number
}

export interface UIDLStatePatchModifier {
  type: '$patch'
  /** Object property name to patch. Single-level only; nested paths are not supported. */
  path: string
  value: UIDLStateNewValuePrimitive
}

export interface UIDLStateAppendModifier {
  type: '$append'
  value: UIDLStateNewValuePrimitive
}

export type UIDLStateNewValueModifier =
  | UIDLStateIncrementModifier
  | UIDLStateDecrementModifier
  | UIDLStatePatchModifier
  | UIDLStateAppendModifier

export type UIDLStateNewValue =
  | string
  | number
  | boolean
  | UIDLDynamicReference
  | UIDLExpressionValue
  | UIDLStateNewValueModifier

export interface UIDLStateModifierEvent {
  type: 'stateChange'
  modifies: string
  newState: UIDLStateNewValue
  includeEventObject?: boolean
}

export type UIDLEventHandlerStatement = UIDLPropCallEvent | UIDLStateModifierEvent

export type UIDLDependency = UIDLLocalDependency | UIDLExternalDependency

export interface UIDLPeerDependency {
  type: 'package'
  path: string
  version: string
}

export interface UIDLLocalDependency {
  type: 'local'
  path?: string
  meta?: {
    namedImport?: boolean
    originalName?: string
    importJustPath?: boolean
    importAlias?: string
  }
}

export interface UIDLExternalDependency {
  type: 'library' | 'package'
  path: string
  version: string
  meta?: {
    namedImport?: boolean
    originalName?: string
    importJustPath?: boolean
    useAsReference?: boolean
    importAlias?: string
    needsWindowObject?: boolean
  }
}

export interface WebManifest {
  short_name?: string
  name?: string
  icons?: Array<{ src: string; type: string; sizes: string }>
  start_url?: string
  background_color?: string
  display?: string
  orientation?: string
  scope?: string
  theme_color?: string
}

export interface Mapping {
  elements?: Record<string, UIDLElement>
  events?: Record<string, string>
  attributes?: Record<string, string>
  illegalClassNames?: string[]
  illegalPropNames?: string[]
}

export type UIDLReferencedStyles = Record<string, UIDLElementNodeReferenceStyles>

export type UIDLElementNodeReferenceStyles =
  | UIDLElementNodeProjectReferencedStyle
  | UIDLElementNodeInlineReferencedStyle
  | UIDLElementNodeCompReferencedStyle

export type UIDLProjectReferencedStyleID = string

export interface UIDLElementNodeCompReferencedStyle {
  type: 'style-map'
  content: {
    mapType: 'component-referenced'
    content: UIDLStaticValue | UIDLCompDynamicReference
  }
}
export interface UIDLElementNodeProjectReferencedStyle {
  type: 'style-map'
  content: {
    mapType: 'project-referenced'
    referenceId: UIDLProjectReferencedStyleID
    condition?: UIDLDynamicCondition
  }
}
export interface UIDLElementNodeInlineReferencedStyle {
  type: 'style-map'
  content: {
    mapType: 'inlined'
    conditions: UIDLStyleConditions[]
    styles: Record<string, UIDLStyleValue>
  }
}

export type UIDLCompDynamicReference = {
  type: 'dynamic'
  content: {
    referenceType: 'prop' | 'comp'
    refPath?: string[]
    id: string
  }
}

export type UIDLStyleConditions = UIDLStyleMediaQueryScreenSizeCondition | UIDLStyleStateCondition

export interface UIDLStyleMediaQueryScreenSizeCondition {
  conditionType: 'screen-size'
  minHeight?: number
  maxHeight?: number
  minWidth?: number
  maxWidth?: number
}

export interface UIDLStyleStateCondition {
  conditionType: 'element-state'
  content: UIDLElementStyleStates
}

export type UIDLElementStyleStates =
  | 'hover'
  | 'active'
  | 'focus'
  | 'focus-within'
  | 'focus-visible'
  | 'disabled'
  | 'visited'
  | 'checked'
  | 'link'

export interface UIDLStyleSetDefinition {
  type:
    | 'reusable-project-style-map'
    | 'reusable-component-style-map'
    | 'reusable-component-style-override'
  conditions?: UIDLStyleSetConditions[]
  content: Record<string, UIDLStyleSheetContent>
  /**
   * A string representing the style set's root name
   * e.g. for .container button > span, container would be the className
   *
   * For the sake of backwards compatibility, this is an optional parameter. It can be made
   * mandatory in the future, but all existing UIDL will need updating.
   */
  className?: string
  /**
   * Optional string containing all the subselectors of this style set.
   * e.g. for .container button > span, ' button > span' will be the subselector.
   *
   * Attention! Subselectors do not have a starting space by default.
   */
  subselectors?: string
}

export type UIDLStyleSheetContent = UIDLStaticValue | UIDLStyleSetTokenReference

export interface UIDLStyleSetTokenReference {
  type: 'dynamic'
  content: {
    referenceType: 'token'
    id: string
  }
}

export type UIDLStyleSetConditions = UIDLStyleSetMediaCondition | UIDLStyleSetStateCondition

export interface UIDLStyleSetMediaCondition {
  type: 'screen-size'
  content: Record<string, UIDLStaticValue | UIDLStyleSetTokenReference>
  meta: {
    maxWidth: number
    minWidth?: number
    maxHeight?: number
    minHeight?: number
  }
}

export interface UIDLStyleSetStateCondition {
  type: 'element-state'
  meta: {
    state: UIDLElementStyleStates
  }
  content: Record<string, UIDLStaticValue | UIDLStyleSetTokenReference>
}

export interface UIDLForms {
  // Forms indexed by form ID for easy lookup
  items: Record<string, UIDLFormDefinition>

  // Optional: Global form configuration that applies to all forms
  globalConfig?: {
    // Default captcha provider if used across multiple forms
    captchaProvider?: 'recaptcha' | 'hcaptcha' | 'turnstile'
    // Default email service configuration reference
    emailServiceRef?: string
    // Default captcha public key (can be overridden per form)
    defaultCaptchaPublicKey?: UIDLStaticValue | UIDLENVValue
  }

  // Server URL for form submissions (overrides NEXT_PUBLIC_FORMS_API_URL)
  formsServerUrl?: UIDLStaticValue | UIDLENVValue
}

export interface UIDLFormDefinition {
  // Core identification
  id: UIDLStaticValue
  name: UIDLStaticValue
  formNodeId: UIDLStaticValue // Links to the actual form element in the component tree

  // Context - which page/component contains this form
  context?: {
    type: 'page' | 'component'
    id: UIDLStaticValue
  }

  // Form fields structure
  fields: Record<string, UIDLFormField>

  // Behavior configurations
  behaviors: {
    onSuccess: UIDLFormBehavior
    onError: UIDLFormBehavior
    onLimit?: UIDLFormBehavior
  }

  // Email notifications
  notifications?: {
    sendToSubscriber: UIDLStaticValue // boolean
    sendToEmails: UIDLStaticValue[] // string[]
  }

  // Security & validation
  security?: {
    captchaPublicKey?: UIDLStaticValue | UIDLENVValue
    honeypotField?: UIDLStaticValue
    /** `false` turns the captcha off for this form; absent means on. */
    captchaEnabled?: UIDLStaticValue
  }

  // Limits & constraints
  constraints?: {
    expirationDate?: UIDLStaticValue // ISO date string
    submissionsLimit?: UIDLStaticValue // number
  }

  // Alert messages for different states
  messages?: {
    success?: UIDLStaticValue
    error?: UIDLStaticValue
    limit?: UIDLStaticValue
    // On an internationalized project, the key of each message in
    // `locales/<lang>.json`; the text above is the main-language fallback.
    translationKeys?: {
      success?: string
      error?: string
      limit?: string
    }
  }

  // Metadata
  meta?: {
    createdAt: UIDLStaticValue
    updatedAt: UIDLStaticValue
  }
}

export interface UIDLFormField {
  id: UIDLStaticValue
  name: UIDLStaticValue
  nodeId: UIDLStaticValue // Links to the input element node
  type: 'textinput' | 'textarea' | 'select' | 'checkbox' | 'radiobutton' | 'button'
  required?: UIDLStaticValue // boolean

  // Future extensibility for validation rules
  validation?: {
    pattern?: UIDLStaticValue
    minLength?: UIDLStaticValue
    maxLength?: UIDLStaticValue
    min?: UIDLStaticValue
    max?: UIDLStaticValue
    customValidation?: UIDLExpressionValue
  }
}

export type UIDLFormBehaviorAction =
  | 'message'
  | 'redirect-page'
  | 'redirect-url'
  | 'clear-form'
  | 'clear-form-and-alert'

export interface UIDLFormBehavior {
  action: UIDLFormBehaviorAction

  // Action-specific details
  details?: {
    // For redirect-page: reference to page state value
    pageId?: UIDLStaticValue

    // For redirect-url: external URL
    url?: UIDLStaticValue

    // For message: can be either a static message or a component reference
    message?:
      | UIDLStaticValue
      | {
          type: 'component-ref'
          componentId: UIDLStaticValue
        }
  }
}

export interface UIDLEcommerceDeliveryConfig {
  deliveryPrice: number
  freeDeliveryEnabled: boolean
  freeDeliveryThreshold: number
  estimatedDeliveryDays: number | null
  allowDeliveryNotes: boolean
}

export interface UIDLEcommerceStockManagementConfig {
  allowBackorders: boolean
  lowStockThreshold: number
  lowStockAlerts: boolean
  outOfStockVisibility: 'visible' | 'hidden'
  maxQuantityPerProduct: number | null
  // Same shape as orderNotificationConfig — surfaced from the GUI so
  // the generated /api/ecommerce/low-stock-alert endpoint knows where
  // to send the alert and what subject/body templates to render. When
  // omitted (or when lowStockAlerts === false), the alert endpoint
  // is not emitted at all.
  lowStockAlertConfig?: UIDLEcommerceLowStockAlertConfig | null
}

// Mirrors UIDLEcommerceOrderNotificationConfig so the same email
// provider + template grammar applies to both flows. Kept separate
// (instead of a shared type) because the canonical token set differs:
// low-stock alerts resolve {{productsList}}, {{productsCount}},
// {{threshold}}, {{productName}}, {{sku}}, {{currentStock}},
// {{companyName}} — order notifications resolve order-shaped tokens.
export interface UIDLEcommerceLowStockAlertConfig {
  provider: string | null
  fromEmail: string
  fromName: string
  notificationEmails: string[]
  replyTo?: string
  subject?: string
  body?: string
}

export interface UIDLEcommerceOrderNotificationConfig {
  provider: string | null
  fromEmail: string
  fromName: string
  notificationEmails: string[]
  // Optional reply-to address surfaced as the email's Reply-To
  // header. Empty string means "no reply-to header" — recipients
  // reply to fromEmail.
  replyTo?: string
  // Subject + body templates with `{{token}}` placeholders. The
  // canonical tokens (orderNumber, customerName, customerEmail,
  // totalAmount, currency, paymentMethod, fulfillmentMethod,
  // itemsCount, orderDate, shippingAddress) are resolved by the
  // generated /api/ecommerce/order-notification handler from the
  // request payload. Unknown tokens render as empty string.
  subject?: string
  body?: string
}

export interface UIDLEcommercePaymentProvider {
  type: string
  name: string
  // Whether this provider can bill a recurring product. A recurring cart is
  // offered only the providers that can; absent reads as "cannot".
  supportsSubscriptions?: boolean
  // The NAMES (never the values) of the secrets the merchant saved for this
  // provider, by the provider form's field key. Each is declared in `.env` as
  // `<PROVIDER>_<FIELD>=teleporthq.secrets.<name>` for the deploy to resolve.
  credentials?: Record<string, string>
  // Which one-time carts this provider may be paid with; absent (an older
  // export) reads as every kind.
  sells?: UIDLEcommercePaymentProviderSells
  // Which recurring carts it can bill; absent reads as `supportsSubscriptions`
  // for both kinds.
  recurring?: { physical: boolean; digital: boolean }
  // The currencies it charges in; absent reads as any.
  currencies?: string[]
}

export interface UIDLPaymentSettings {
  paymentProviders: UIDLEcommercePaymentProvider[]
}

export interface UIDLEcommercePaymentProviderSells {
  physical: boolean
  digital: boolean
  giftCard: boolean
}

// A node in the nested category tree baked into the generated store. The GUI
// stores a flat adjacency list (`doc.ecommerceCategories`); it is baked as a
// nested tree so the storefront category-filter array mapper iterates roots and
// a nested mapper binds `item.children`. Exposed at runtime as
// `useEcommerce().ecommerceCategories` (the `E-Commerce Categories` global).
/** Per-language override for a category's `name`/`description`, keyed by language short (e.g. `fr`). */
export interface UIDLEcommerceCategoryTranslation {
  name?: string
  description?: string
}

export interface UIDLEcommerceCategory {
  id: string
  name: string
  slug: string
  parentId: string | null
  order: number
  image?: string | null
  /** Resolved public image URL (asset ids resolved at bake time). */
  imageUrl?: string | null
  icon?: string | null
  description?: string | null
  /** Per-language overrides for `name`/`description`; missing fields fall back to the main-language values above. */
  translations?: Record<string, UIDLEcommerceCategoryTranslation>
  /**
   * Live count of the active products filed under this category — its own and
   * its descendants', since a product's `category_filter_ids` carries the
   * ancestors too. Never baked: the generated store fills it at runtime from
   * `/api/ecommerce/category-counts`, so it is `undefined` until that answers.
   */
  productCount?: number
  /**
   * The bookings' twin: how many bookable items the category holds (its own
   * and its descendants'), counted live by the generated site from
   * `/api/bookings/category-counts` — so `undefined` until that answers.
   */
  itemCount?: number
  children: UIDLEcommerceCategory[]
}

export interface UIDLEcommerceSettings {
  cashOnDelivery: boolean
  deliveryEnabled: boolean
  storePickupEnabled: boolean
  guestCheckout: boolean
  stockManagement: boolean
  orderNotifications: boolean
  deliveryConfig: UIDLEcommerceDeliveryConfig | null
  stockManagementConfig: UIDLEcommerceStockManagementConfig | null
  orderNotificationConfig: UIDLEcommerceOrderNotificationConfig | null
  paymentProviders: UIDLEcommercePaymentProvider[]
  allowFavourites?: boolean
  // Discount vouchers. Gates the checkout voucher input and the discount row at
  // runtime, so a storefront exported before the feature (where this is absent)
  // reads as "off" and behaves exactly as it did.
  vouchersEnabled?: boolean
  // Nested category tree for the storefront category filter (see above).
  categories?: UIDLEcommerceCategory[]
  // Shipping zones + tax jurisdictions. Present only when the merchant turned
  // regional pricing on AND the checkout page can charge it; absent, the
  // storefront prices with the single flat fee and default rate as before.
  regionalPricing?: UIDLEcommerceRegionalPricing
  // The discount engine (vouchers with conditions, stacking, automatic
  // code-less rules). Present only when the checkout page was built with it;
  // absent, the storefront prices vouchers with the flat rule its baked
  // place-order workflow charges.
  discountEngine?: UIDLEcommerceDiscountEngine
  // Gift cards redeemed at checkout as a tender. Present only when the merchant
  // turned them on AND the checkout page carries the gift-card block.
  giftCards?: UIDLEcommerceGiftCards
  // Recurring products billed by the provider. Present only when the checkout
  // page was built with subscriptions; absent, a recurring product is sold as
  // a one-time purchase by an older checkout, so the storefront hides it.
  subscriptions?: UIDLEcommerceSubscriptions
  // Digital products delivered from the order page. Present only when the
  // checkout and order pages were built with digital delivery.
  digitalProducts?: UIDLEcommerceDigitalProducts
  // Where each product page lives, so a product's canonical address can be
  // built. Present only when the store has a custom product page; absent, no
  // product carries a page of its own and nothing about product links changes.
  productPages?: UIDLEcommerceProductPages
}

/** A product page's static base (`/products`) and the column its address ends with (`slug`). */
export interface UIDLEcommerceProductPageRoute {
  route: string
  attribute: string
}

/**
 * The standard product page and every custom product page by key. A product
 * opens on the custom page its `product_page` column names when that key is
 * listed here, on the standard page otherwise.
 */
export interface UIDLEcommerceProductPages {
  standard: UIDLEcommerceProductPageRoute | null
  pages: Record<string, UIDLEcommerceProductPageRoute & { name: string }>
}

/**
 * What the storefront needs baked in to sell subscriptions. The subscriptions
 * themselves are rows in the store's own database, written by the place-order
 * workflow and the provider's webhooks.
 */
export interface UIDLEcommerceSubscriptions {
  enabled: boolean
  // The enabled providers that can bill a recurring product (`stripe`,
  // `paypal`); a recurring cart offers exactly these.
  providers: string[]
  currency: string
}

/**
 * What the storefront needs baked in to deliver digital products: the download
 * route's contract and the merchant's two policies.
 */
export interface UIDLEcommerceDigitalProducts {
  enabled: boolean
  // The EU withdrawal page leaves digital lines out of a request.
  withdrawalExemption: boolean
  // A refunded order's links stop working.
  revokeOnRefund: boolean
}

/**
 * What the storefront needs baked in to run the discount engine. The rules
 * themselves are rows in the store's own database (`teleport_discounts`,
 * `teleport_vouchers`), read at runtime.
 */
export interface UIDLEcommerceDiscountEngine {
  enabled: boolean
  // Whether automatic (code-less) rules are loaded and applied; vouchers price
  // through the engine either way.
  automaticDiscounts: boolean
  currency: string
}

/**
 * What the storefront needs baked in to take gift cards. Balances are rows in
 * the store's own database and are only ever read by server-side workflow
 * nodes — the provider displays what the Apply Gift Card workflow returned.
 */
export interface UIDLEcommerceGiftCards {
  enabled: boolean
  currency: string
  // Whether a card may pay part of a subscription's FIRST charge: only a
  // checkout whose place-order workflow hands the provider the reduced charge.
  recurringTender?: boolean
}

/**
 * What the storefront needs baked in to price by destination. The zones, rates
 * and tax rows themselves are rows in the store's own database, read at runtime,
 * so a merchant edits them from the generated admin without republishing.
 */
export interface UIDLEcommerceRegionalPricing {
  enabled: boolean
  // Store currency — decides whether regional amounts round to cents or to the
  // whole unit.
  currency: string
  // Lower-cased country NAME (what the checkout country field holds) → ISO
  // 3166-1 alpha-2 code, which is what zones and tax rows are keyed by.
  countryCodes: Record<string, string>
  // The store's own country, used to estimate shipping before the buyer has
  // entered an address. Null when the company address has no known country.
  storeCountryCode: string | null
}

/**
 * Everything the BLOG needs baked into the generated project that is not a
 * database row. Today that is only the post-category taxonomy: it lives in the
 * project document, never in a table, so the generated blog listing's category
 * filter and the post-details breadcrumbs would have nothing to read without it.
 *
 * Present only for a project that activated the blog. The nodes are the SAME
 * shape as `UIDLEcommerceCategory` (one taxonomy model, one set of helpers), and
 * the tree is exposed at runtime as the `Blog Categories` global.
 */
export interface UIDLBlogSettings {
  categories?: UIDLEcommerceCategory[]
  /** Post content headings carry ids and `#` links to themselves. */
  headingAnchors?: boolean
  /**
   * The post pages carry a Contents list: the content's headings carry ids (the
   * `#` links only with `headingAnchors`) and a post page's post its `sections`.
   */
  contents?: boolean
  /** A post page carries the post's approved comments. */
  comments?: boolean
  /** The blog's RSS feed. Absent: the site serves none. */
  rssFeed?: UIDLBlogRssFeed
  /** The preset's category pages (`/help/category/[slug]`). Absent: the site has none. */
  categoryPages?: UIDLContentCategoryPages
  /**
   * `manual`: the author arranged the posts of each category (`sort_order`,
   * a post's place among its primary category's posts): the category pages
   * list them so and Previous / Next walk them so. Absent: newest first.
   */
  order?: 'manual'
  /**
   * The preset's posts in the site's live index: its own sitemap
   * (`ContentTables.contentSitemapPath`) and, when the project carries `llms`,
   * its section of `/llms.txt` and its articles in `/llms-full.txt`. Absent:
   * the site lists none of them live.
   */
  siteIndex?: UIDLContentSiteIndex
}

/** One newsletter email's copy: the main language's, and the other languages' copies. */
export interface UIDLNewsletterEmailTemplate {
  subject: string
  body: string
  localized?: Record<string, { subject: string; body: string }>
}

/**
 * The newsletter (teleport-plugin-next-workflows `NextNewsletterProjectPlugin`):
 * a subscriber is a person of the `users` table whose `newsletter_status` is
 * `subscribed`. The site adds people (`/api/newsletter/subscribe`, the
 * `newsletter-subscribe` node), confirms them (double opt-in) and lets them
 * leave, on its own server, with the emails below. The TeleportHQ database only.
 */
export interface UIDLNewsletterSettings {
  dataSourceId: string
  dataSourceType: 'teleport'
  /** Double opt-in: a sign-up is `pending` until the emailed link is opened. */
  confirmation: boolean
  /** A welcome email when someone joins. */
  welcome: boolean
  /** `''` when unset (the site's `EMAIL_FROM` then). */
  sender: { name: string; email: string }
  email: {
    provider: 'resend' | 'sendgrid' | 'postmark' | 'mailgun' | 'mailersend' | null
    /** The env var holding the provider credential. */
    apiKeyEnv: string | null
    /** Mailgun: the env var holding the sending domain. */
    domainEnv?: string | null
  }
  templates: {
    confirmation: UIDLNewsletterEmailTemplate
    welcome?: UIDLNewsletterEmailTemplate
  }
  /** The site paths of the confirm and unsubscribe pages, e.g. `/newsletter/confirm`. */
  pages: { confirm: string; unsubscribe: string }
  /** The sign-up form's "Email me news and offers" box also subscribes. */
  signUp: { signupCheckbox: boolean }
  /** The project has an admin panel. The newsletter send route is not emitted. */
  adminRoutes: boolean
}

/** Where a preset's live sitemap and llms sections read the posts from, and where they link them. */
export interface UIDLContentSiteIndex {
  /** The data source holding the preset's posts table. */
  dataSourceId: string
  /** The post page's address before the post's own segment: `/help` for `/help/[slug]`. */
  postPath: string
  /** The post field that segment is — the post page's URL differentiator, e.g. `slug`. */
  postUrlField: string
  /** What the site calls the preset: the heading of its llms.txt section. */
  title: string
}

/**
 * The files the site offers language models when content presets list their
 * posts live: `/llms-full.txt` always, and `/llms.txt` when `index` is set.
 */
export interface UIDLLlmsFiles {
  /**
   * `/llms.txt` up to the presets' sections — the site's pages as the editor
   * wrote them at publish; the route appends each preset's posts. Absent: the
   * owner wrote their own llms.txt, which stays a static file.
   */
  index?: string
}

/**
 * Where a preset's generated category pages read their posts from, and where
 * they link them. The page itself is an ordinary dynamic page in the UIDL;
 * this is what its `getStaticProps` helper needs beyond the baked taxonomy.
 */
export interface UIDLContentCategoryPages {
  /** The data source holding the preset's posts table. */
  dataSourceId: string
  /** The post page's address before the post's own segment: `/help` for `/help/[slug]`. */
  postPath: string
  /** The post field that segment is — the post page's URL differentiator, e.g. `slug`. */
  postUrlField: string
  /** The category page's address before the category's own segment: `/help/category`. */
  categoryPath: string
}

/**
 * What the BOOKING pages need baked into the generated project that is not a
 * database row: the booking items' category taxonomy, which lives in the
 * project document only — the booking page's category filter reads it. The
 * nodes are `UIDLEcommerceCategory`s (one taxonomy model); the tree is exposed
 * at runtime as the `Booking Categories` global.
 */
export interface UIDLBookingSettings {
  categories?: UIDLEcommerceCategory[]
  /**
   * The data source the booking items table (`teleport_booking_items`) lives
   * in — what the live `itemCount` route reads. Absent when the project has
   * none: the categories are then baked without counts.
   */
  dataSourceId?: string
}

/** Where the generated `/rss.xml` route reads the posts from, and where it links them. */
export interface UIDLBlogRssFeed {
  /** The data source holding `teleport_blog_posts`. */
  dataSourceId: string
  /** The post page's address before the post's own segment: `/blog` for `/blog/[slug]`. */
  postPath: string
  /** The post field that segment is — the post page's URL differentiator, e.g. `slug`. */
  postUrlField: string
  /** The blog listing's address, the feed's own link. `/` when the blog has none. */
  listingPath: string
}

export interface UIDLInvoiceSettings {
  enabled: boolean
  autoGenerateOnPayment: boolean
  invoicePrefix: string
  nextInvoiceNumber: number
  defaultTaxRate: number
  taxIncludedInPrice: boolean
  /**
   * Read only when `taxIncludedInPrice` is false: prices are shown before tax
   * and the checkout adds the tax as its own row. Absent or false keeps prices
   * shown with their tax (the store tax mode `shown`).
   */
  taxAddedAtCheckout?: boolean
  /** The delivery fee is taxed at the store rate, in the store's mode. Absent = untaxed. */
  taxDeliveryFee?: boolean
  showDiscount: boolean
  companyDetails: UIDLCompanyDetails
  template: { document: UIDLInvoiceLayoutNode }
  templateComponentId: string | null
  tables: { invoicesTable: string; invoiceItemsTable: string }
  dynamicFields: UIDLInvoiceDynamicField[]
  emailDelivery: UIDLInvoiceEmailDelivery
}

export interface UIDLCompanyDetails {
  companyName: string
  companyAddress: string
  companyCity: string
  companyState: string
  companyZip: string
  companyCountry: string
  companyVat: string
  companyRegNumber: string
  companyEmail: string
  companyPhone: string
  companyLogoAssetId: string | null
  companyWebsite: string
}

export interface UIDLInvoiceDynamicField {
  id: string
  label: string
  path: string
  type: 'string' | 'number' | 'date' | 'currency' | 'array'
  category: string
}

/**
 * One language's copy of an email template, serialized at generation time.
 * `body` is the full HTML with its `{{token}}` merge fields preserved; `subject`
 * is omitted when the language has no subject line of its own, in which case
 * the sender keeps the configured (main-language) subject.
 */
export interface UIDLLocalizedEmailTemplate {
  body: string
  subject?: string
}

/**
 * Per-language copies of an email template keyed by locale short code, for
 * every project language other than the main one. The main-language copy is
 * always the plain `subject` / `body` of its owner; a locale absent from this
 * map (or a project with one language) falls back to it.
 */
export type UIDLLocalizedEmailTemplates = Record<string, UIDLLocalizedEmailTemplate>

export interface UIDLInvoiceEmailDelivery {
  enabled: boolean
  provider: 'sendgrid' | 'resend' | 'mailgun' | 'postmark' | 'mailersend' | null
  fromEmail: string
  fromName: string
  subject: string
  body: string
  secretKeys: Record<string, string>
  localizedTemplates?: UIDLLocalizedEmailTemplates
}

export interface UIDLInvoiceLayoutNode {
  id: string
  type:
    | 'document'
    | 'row'
    | 'column'
    | 'text'
    | 'image'
    | 'table'
    | 'divider'
    | 'spacer'
    | 'repeat'
    | 'conditional'
  label?: string
  enabled?: boolean
  styles?: Record<string, string | number>
  children?: UIDLInvoiceLayoutNode[]
  pageSettings?: {
    size: 'A4' | 'Letter' | 'Legal'
    orientation: 'portrait' | 'landscape'
    margins: { top: number; right: number; bottom: number; left: number }
  }
  defaultStyles?: {
    fontFamily: string
    fontSize: number
    color: string
    lineHeight: number
  }
  content?: UIDLInvoiceTextSpan[]
  source?: {
    type: 'static' | 'dynamic' | 'asset'
    value: string
    dynamicPropertyId?: string
  }
  alt?: string
  objectFit?: 'contain' | 'cover' | 'fill'
  columns?: UIDLInvoiceTableColumn[]
  showHeader?: boolean
  alternateRowBackground?: string
  dataSource?: string
  headerStyles?: Record<string, string | number>
  cellStyles?: Record<string, string | number>
  thickness?: number
  color?: string
  dashPattern?: number[]
  height?: number
  itemVariable?: string
  condition?: {
    propertyId: string
    operator: 'exists' | 'notExists' | 'equals' | 'notEquals' | 'greaterThan' | 'lessThan'
    value?: string | number
  }
}

export interface UIDLInvoiceTextSpan {
  id: string
  type: 'static' | 'dynamic'
  value: string
  dynamicPropertyId?: string
  format?: {
    dateFormat?: string
    currencyFormat?: boolean
    numberDecimals?: number
    thousandsSeparator?: string
    prefix?: string
    suffix?: string
  }
  styles?: Record<string, string | number>
}

export interface UIDLInvoiceTableColumn {
  id: string
  header: UIDLInvoiceTextSpan[]
  width?: string
  align?: 'left' | 'center' | 'right'
  cellContent: UIDLInvoiceTextSpan[]
  headerStyles?: Record<string, string | number>
  cellStyles?: Record<string, string | number>
}
