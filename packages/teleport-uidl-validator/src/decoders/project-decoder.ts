import {
  Decoder,
  object,
  optional,
  string,
  dict,
  array,
  lazy,
  withDefault,
  number,
  union,
  boolean,
  anyJson,
  constant,
} from '@mojotech/json-type-validation'
import {
  VUIDLGlobalProjectValues,
  WebManifest,
  VProjectUIDL,
  UIDLResources,
  UIDLForms,
} from '@teleporthq/teleport-types'
import {
  globalAssetsDecoder,
  resourceItemDecoder,
  resourceMapperDecoder,
  dependencyDecoder,
  elementNodeDecoder,
  staticValueDecoder,
  formsDecoder,
  dataSourcesDecoder,
} from './utils'
import { componentUIDLDecoder, rootComponentUIDLDecoder } from './component-decoder'
import { progressiveWebAppDecoder, webPushDecoder } from './web-app-decoder'
import { popupConfigDecoder } from './popups-decoder'

export const webManifestDecoder: Decoder<WebManifest> = object({
  short_name: optional(string()),
  name: optional(string()),
  icons: optional(array(object({ src: string(), type: string(), sizes: string() }))),
  start_url: optional(string()),
  background_color: optional(string()),
  display: optional(string()),
  orientation: optional(string()),
  scope: optional(string()),
  theme_color: optional(string()),
})

export const globalProjectValuesDecoder: Decoder<VUIDLGlobalProjectValues> = object({
  // ⛔ THIS DECODER IS THE SCHEMA. `object()` drops every key it does not name,
  // and the validated result REPLACES the input UIDL (see the project
  // generator's `cleanedUIDL = projectUIDL`) — so a field added to the type and
  // written by the editor but missed here reaches the generator as `undefined`,
  // with nothing logged and nothing failing.
  settings: object({
    title: string(),
    language: string(),
    // Writing direction for a single-language project, and the right-to-left
    // subset of an internationalized one's locales. Both absent for the
    // overwhelming majority of projects — see `text-direction.ts` in the editor.
    dir: optional(union(constant('ltr' as const), constant('rtl' as const))),
    rtlLocales: optional(array(string())),
    // The site-wide route transition, resolved by the editor (see the Motion
    // section of project settings). Absent = pages switch instantly.
    pageTransition: optional(
      object({
        // Any name passes here; the generator ignores presets it does not know,
        // so an older generator never fails a newer editor's export.
        preset: string(),
        duration: number(),
        easing: string(),
        skipRoutes: optional(array(string())),
        options: optional(dict(string())),
        custom: optional(
          object({
            arrive: dict(number()),
            leave: dict(number()),
          })
        ),
        // Sent only as false, when the author turned the flying pictures off.
        flyingPictures: optional(boolean()),
      })
    ),
    // The password page's logo, set by a paying workspace; absent = TeleportHQ's.
    passwordWall: optional(
      object({
        logo: optional(string()),
      })
    ),
  }),
  customCode: optional(
    object({
      head: optional(string()),
      body: optional(string()),
    })
  ),
  env: optional(dict(string())),
  meta: array(dict(string())),
  assets: array(globalAssetsDecoder),
  manifest: optional(webManifestDecoder),
  variables: optional(dict(string())),
})

export const resourcesDecoder: Decoder<UIDLResources> = object({
  resourceMappers: optional(dict(lazy(() => resourceMapperDecoder))),
  items: optional(dict(lazy(() => resourceItemDecoder))),
  cache: withDefault(
    {
      revalidate: 60,
      webhook: null,
    },
    object({
      revalidate: optional(number()),
      webhook: optional(
        object({
          name: string(),
          dependency: lazy(() => dependencyDecoder),
        })
      ),
    })
  ),
})

export const projectUIDLDecoder: Decoder<VProjectUIDL> = object({
  name: string(),
  globals: globalProjectValuesDecoder,
  root: rootComponentUIDLDecoder,
  components: optional(dict(componentUIDLDecoder)),
  resources: optional(resourcesDecoder),
  dataSources: optional(dataSourcesDecoder),
  forms: optional(formsDecoder) as Decoder<UIDLForms | undefined>,
  authentication: optional(anyJson()),
  internationalization: optional(
    object({
      main: object({
        name: string(),
        locale: string(),
      }),
      ignoreBrowserLanguage: optional(boolean()),
      languages: dict(string()),
      translations: dict(dict(union(elementNodeDecoder, staticValueDecoder))),
      // Read by the Next.js language switcher; an older generator drops it unread.
      languageDetails: optional(
        dict(
          object({
            nativeName: optional(string()),
            names: optional(dict(string())),
            flag: optional(string()),
          })
        )
      ),
    })
  ),
  workflows: optional(anyJson()),
  // These top-level project-level settings are consumed by downstream generator
  // plugins (NextEcommerceProjectPlugin, NextAIChatProjectPlugin, the invoice
  // sub-plugin of the workflows project plugin, NextGlobalStateProjectPlugin).
  // They were previously dropped here because they were not declared — which
  // silently disabled e-commerce API routes, the AI chat library/routes, the
  // invoice templates, and the global-state store. Passing them through as
  // anyJson keeps validation permissive while letting the plugins see them.
  globalStateDefinitions: optional(anyJson()),
  // Company details from Project settings. The `company` global is baked from
  // this even when invoicing is off. Undeclared, the decoder strips it and a
  // published `company.companyName` binding reads an empty object.
  companyDetails: optional(anyJson()),
  invoiceSettings: optional(anyJson()),
  ecommerceSettings: optional(anyJson()),
  // The payment providers of a site that takes online payments without a
  // store (its bookings): consumed by the payment drivers and routes.
  paymentSettings: optional(anyJson()),
  blogSettings: optional(anyJson()),
  // The booking items' category taxonomy — consumed by NextBookingProjectPlugin.
  bookingSettings: optional(anyJson()),
  // The Help Center's settings slot (the second content preset): its baked
  // taxonomy and category pages. Undeclared, it was stripped here and the
  // generated help pages baked an empty category tree.
  helpCenterSettings: optional(anyJson()),
  // The newsletter (sign-up, confirm and unsubscribe routes, their emails) —
  // consumed by NextNewsletterProjectPlugin.
  newsletterSettings: optional(anyJson()),
  // The live llms files (`/llms.txt`, `/llms-full.txt`); the blog project plugin
  // emits their routes, and nothing would if this were stripped here.
  llms: optional(anyJson()),
  aiAssistantChat: optional(anyJson()),
  // Growth visitor analytics flag (`{ enabled: true }`). Consumed by
  // NextAnalyticsProjectPlugin to inject the first-party tracker; must be
  // declared here or the decoder strips it and the tracker is never injected.
  analytics: optional(anyJson()),
  // The owner's ad pixels (Meta, Google Ads, TikTok, …) — consumed by
  // NextAnalyticsProjectPlugin, which re-checks every id before it ships
  // `lib/teleport-ad-pixels.js`. Absent on a site without pixels.
  adTracking: optional(anyJson()),
  // The popups switched on and their rules — consumed by NextPopupsProjectPlugin.
  popups: optional(popupConfigDecoder),
  // The editor's registry plugins that are on (the age gate & geo block, …),
  // each with its settings — consumed by its own project plugin.
  plugins: optional(anyJson()),
  // The installable app (manifest, icons, service worker) and Web Push —
  // consumed by NextPwaProjectPlugin and NextWebPushProjectPlugin.
  pwa: optional(progressiveWebAppDecoder),
  webPush: optional(webPushDecoder),
  // The statement behind the bookings' calendar feeds — consumed by
  // NextWorkflowProjectPlugin, which emits /api/bookings/ical/[file].js.
  bookingCalendars: optional(object({ feedStatement: string() })),
  // The data source the automations' tables live in — consumed by the
  // automations' event bus (NextWorkflowProjectPlugin), which opens it.
  // The TeleportHQ database only (v1).
  automations: optional(
    object({
      dataSourceId: string(),
      dataSourceType: constant('teleport' as const),
    })
  ),
}) as Decoder<VProjectUIDL>
