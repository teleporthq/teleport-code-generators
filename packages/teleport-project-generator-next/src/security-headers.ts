import { ProjectPlugin, ProjectPluginStructure } from '@teleporthq/teleport-types'
import { addNextConfigHeaderRules, NextHeaderRule } from './next-config-headers'

/**
 * The response headers every page, asset and API route of a generated site
 * carries.
 *
 * No site-wide framing header (X-Frame-Options, CSP `frame-ancestors`): the
 * editor's live preview shows the generated app in an iframe from another
 * origin, the template gallery frames published templates, and customers
 * embed their sites. Only the admin panel pages refuse other sites' frames.
 * No other CSP — inline scripts, styled-jsx and third-party embeds would
 * stop working.
 */

/**
 * The editor's own origins: one per deployed editor (CLIENT_URL and
 * WORKFLOWS_CLIENT_URL in teleport-services-worker's `deploy/cloud-run-*.yaml`,
 * the beta and cms-stage aliases in teleport-gui's `.gitlab-ci.yml`) and the
 * local editor. The editor's Preview page (`/projects/<slug>/preview`,
 * teleport-gui `preview-page/sandbox-preview-frame.tsx`) shows the preview copy
 * of the site in an iframe on the editor's origin, admin panel pages included.
 * The editor the copy is generated in is allowed as well (see
 * `generatingEditorOrigin`), so an editor on a host not listed here keeps its
 * Preview.
 */
export const EDITOR_ORIGINS = [
  'https://play.teleporthq.io',
  'https://cms.teleporthq.io',
  'https://teleport-gui-git-stage-teleport-team.vercel.app',
  'https://teleport-gui-git-development-teleport-team.vercel.app',
  'https://teleport-gui-git-workflows-teleport-team.vercel.app',
  'https://beta-playground-beta.teleport-team.vercel.app',
  'https://cms-stage-playground-cms.teleport-team.vercel.app',
  'http://localhost:3000',
]

const ADMIN_PAGES = '/admin/:path*'

const adminFramingRule = (origins: string[]): NextHeaderRule => ({
  source: ADMIN_PAGES,
  headers: [
    { key: 'Content-Security-Policy', value: `frame-ancestors 'self' ${origins.join(' ')}` },
  ],
})

/**
 * The origin of the editor this copy of the site is generated in: the
 * generator runs inside the editor (its packer worker), whose Preview then
 * frames the copy from that origin, whichever deployment of the editor it is.
 * Null where it runs outside a browser (a server, a test) or the origin is not
 * a plain http(s) one.
 */
export const generatingEditorOrigin = (): string | null => {
  const location = (globalThis as { location?: { origin?: unknown } }).location
  const origin = location && typeof location.origin === 'string' ? location.origin : ''
  return /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin) ? origin.toLowerCase() : null
}

/** The rules below, the admin pages also framable by `editorOrigin`. */
export const securityHeaderRules = (editorOrigin: string | null): NextHeaderRule[] =>
  !editorOrigin || EDITOR_ORIGINS.indexOf(editorOrigin) !== -1
    ? SECURITY_HEADER_RULES
    : SECURITY_HEADER_RULES.map((rule) =>
        rule.source === ADMIN_PAGES ? adminFramingRule([...EDITOR_ORIGINS, editorOrigin]) : rule
      )

export const SECURITY_HEADER_RULES: NextHeaderRule[] = [
  {
    source: '/:path*',
    headers: [
      // A response is read only as the type it declares: a file served back
      // cannot run as a script or a page.
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      // Another site learns a visitor's origin, never the path and query they
      // came from (order ids, reset tokens, searches).
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      // Camera, microphone and location stay with the site itself, whose
      // workflows ask for them (speech input, media devices, the visitor's
      // location); no embedded frame can be handed them. Payment is left
      // alone: the provider frames on the store's own pages may ask for the
      // wallets.
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
      // Once seen over HTTPS, the host is HTTPS-only for two years. Browsers
      // ignore it over plain HTTP (a local `next dev`). Not `includeSubDomains`:
      // on a merchant's apex custom domain it would force every subdomain they
      // run elsewhere (a mail, a blog, a legacy shop) to HTTPS for two years.
      { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
    ],
  },
  // A member back from signing in with Google, GitHub or Facebook lands
  // through this callback's redirect, which would hand on the provider's
  // origin as the referrer and open a new visit credited to the provider.
  // After the rule above: Next.js applies every matching rule in order, so
  // this one has the last word on this route.
  {
    source: '/api/auth/callback/:path*',
    headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
  },
  // The admin panel (`/admin` and every page below it, under each locale
  // too) opens only in the site's own frames and the editor's Preview:
  // another site cannot frame it under a decoy and lead a signed-in admin into
  // clicks there. `frame-ancestors`, not X-Frame-Options, which cannot name the
  // editor; the policy limits framing and nothing else.
  adminFramingRule(EDITOR_ORIGINS),
]

export class NextSecurityHeadersProjectPlugin implements ProjectPlugin {
  async runBefore(structure: ProjectPluginStructure): Promise<ProjectPluginStructure> {
    return structure
  }

  async runAfter(structure: ProjectPluginStructure): Promise<ProjectPluginStructure> {
    addNextConfigHeaderRules(structure, securityHeaderRules(generatingEditorOrigin()))
    return structure
  }
}
