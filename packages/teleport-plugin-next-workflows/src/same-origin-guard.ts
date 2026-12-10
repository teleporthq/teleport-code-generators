import { CONFIGURED_NEXTAUTH_URL_EXPRESSION } from './configured-nextauth-url'

/**
 * `__tqIsSameOriginRequest(req)`, as generated JS: whether a request that
 * changes something came from one of this site's own pages.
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
 * A request with neither header is no browser's (this deployment's own server
 * calls, a script): it carries no visitor's cookie unasked, so it passes and
 * the route's own checks decide.
 *
 * Every generated route a visitor's session cookie can make change something
 * runs it first. Routes that answer other servers (a signed webhook, a cron
 * call with its secret) have their own check and do not use it.
 */
export const SAME_ORIGIN_GUARD_SOURCE = `// Whether this request came from one of this site's own pages: a sibling site
// on the shared hosting domain also gets the session cookie sent along, so the
// cookie alone proves nothing (see same-origin-guard.ts).
function __tqIsSameOriginRequest(req) {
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
    own.push(new URL(String(${CONFIGURED_NEXTAUTH_URL_EXPRESSION} || '')).host.toLowerCase());
  } catch (e) {
    // No configured site address.
  }
  for (var i = 0; i < own.length; i++) {
    if (own[i] && withoutDefaultPort(own[i]) === from) return true;
  }
  return false;
}
`
