/**
 * `__tqIsSameOriginRequest(req)`: whether a request comes from one of the
 * site's own pages. Every generated route that changes something for a
 * signed-in browser, or acts with a visitor's own cookie (a workflow step, a
 * data write, an account, sign-up and password, an upload, a realtime message,
 * an invoice, the cart, the AI chat, the forum, a push subscription), answers
 * 403 to any other page. Every package emits this one source.
 *
 * Published sites share a parent domain that is not a public suffix, so a
 * sibling site counts as the same site: the browser sends this site's
 * `SameSite=Lax` session cookie with a form the sibling posts here, and the
 * cookie alone proves nothing about who asked.
 *
 * The browser's `Sec-Fetch-Site` decides first: no page can set it, and it
 * holds behind a proxy that rewrites `Host` (a self-hosted copy behind nginx,
 * the editor's Preview). `same-origin` passes; `cross-site` is refused.
 *
 * `same-site` (a sibling site, or another host of the same domain), `none`, or
 * a browser that sends no `Sec-Fetch-Site`: the page's `Origin` decides. It
 * must be this site: the request's `Host`, its `X-Forwarded-Host` behind a
 * proxy, or the configured `NEXTAUTH_URL`. A sibling's page names its own
 * host, never one of these. Generated pages call their own routes by relative
 * address and no route answers another origin's preflight, so no page of the
 * site calls it from another of its hosts.
 *
 * A request with neither header is no browser's: the site's own server calling
 * its routes (workflow steps, self-calls, jobs), a scheduler or a provider. It
 * carries no visitor's cookie unasked, so it passes and the route's own checks
 * decide (the session, the app secret, a signature).
 *
 * The configured `NEXTAUTH_URL` is read as teleport-plugin-next-workflows
 * `configured-nextauth-url.ts` reads it (CONFIGURED_NEXTAUTH_URL_EXPRESSION),
 * never the live variable a forged header on `/api/auth` could rewrite.
 *
 * One emitted function, inlined into each route that calls it, so no route
 * needs another module to exist.
 */
export const SAME_ORIGIN_REQUEST_FUNCTION = '__tqIsSameOriginRequest'

/** ⛔ PAIRED with CONFIGURED_NEXTAUTH_URL_EXPRESSION in teleport-plugin-next-workflows `configured-nextauth-url.ts`. */
const CONFIGURED_NEXTAUTH_URL =
  "(typeof globalThis.__tqConfiguredNextAuthUrl === 'string' ? globalThis.__tqConfiguredNextAuthUrl : process.env.NEXTAUTH_URL)"

export const SAME_ORIGIN_REQUEST_SOURCE = `// Whether one of this site's own pages sent the request: a sibling site on the
// shared hosting domain also gets the session cookie sent along, so the cookie
// alone proves nothing; a request from no page at all is a server's (see
// same-origin-request.ts in the code generators).
function ${SAME_ORIGIN_REQUEST_FUNCTION}(req) {
  var headers = (req && req.headers) || {};
  var first = function (value) {
    return String(Array.isArray(value) ? value[0] : value || '').split(',')[0].trim().toLowerCase();
  };
  var withoutDefaultPort = function (host) {
    return host.replace(/:(?:80|443)$/, '');
  };
  // Set by the browser, never by a page: it holds whatever Host a proxy writes.
  var site = first(headers['sec-fetch-site']);
  if (site === 'same-origin') return true;
  if (site === 'cross-site') return false;
  var origin = first(headers.origin);
  // No Origin: refused when the browser still names where it came from; with
  // neither header it is a server call and passes.
  if (!origin) return !site;
  var from;
  try {
    from = withoutDefaultPort(new URL(origin).host.toLowerCase());
  } catch (e) {
    return false;
  }
  var own = [first(headers['x-forwarded-host']), first(headers.host)];
  try {
    own.push(new URL(String(${CONFIGURED_NEXTAUTH_URL} || '')).host.toLowerCase());
  } catch (e) {
    // No configured site address.
  }
  for (var i = 0; i < own.length; i++) {
    if (own[i] && withoutDefaultPort(own[i]) === from) return true;
  }
  return false;
}
`
