/**
 * Where a visitor lands once signed in or signed up: back on the page they
 * were sent to sign in from, else the home page — in the language of the run.
 *
 * The middleware sends a visitor who opens a protected page to the sign-in
 * page with `callbackUrl=<that page>`, and "Sign in to comment" style links do
 * the same. Only a path on this site is honoured: following any other address
 * would turn the sign-in page into an open redirect (`//evil.example`,
 * `/\evil.example` and `javascript:` all resolve to another origin). The path
 * the callback resolves to is checked again on its own, because a callback on
 * this site can still resolve to a path the browser reads as another site's
 * address: `/.//evil.example` and `https://<site>//evil.example` both resolve
 * to the path `//evil.example`. A callback that already names its language
 * keeps it (see `localizeHref`).
 *
 * Inlined into `runtime-utils.js` after the locale helpers, whose
 * `localizeHref` it uses. Browser only: anywhere else it answers the
 * localized home page.
 */
export const generateSignedInDestinationCode = (): string => `
// A path of this site: one leading slash (never "//" or "/\\\\", which a browser
// reads as another host), and it resolves to this origin once more.
function isSameSitePath(path, origin) {
  if (typeof path !== 'string' || path.charAt(0) !== '/') return false;
  if (path.charAt(1) === '/' || path.charAt(1) === '\\\\') return false;
  return new URL(path, origin).origin === origin;
}

function signedInDestination(locale) {
  var destination = '/';
  try {
    var requested = new URLSearchParams(window.location.search).get('callbackUrl');
    if (requested) {
      var origin = window.location.origin;
      var target = new URL(requested, origin);
      var path = target.pathname + target.search + target.hash;
      if (target.origin === origin && isSameSitePath(path, origin)) {
        destination = path;
      }
    }
  } catch (e) {
    // No browser, or an address that does not parse: the home page.
  }
  return localizeHref(destination, locale);
}
`
