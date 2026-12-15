/**
 * The runtime shadow for the author's own text that a generated project
 * compiles with `Function(...)` and runs on the server: workflow conditions
 * and expressions (the executor), transform-array steps, JavaScript data
 * sources, invoice template expressions.
 *
 * `generateAuthorCodeShadowSource()` emits `__tqAuthorShadow(taken)`. It
 * returns `{ names, values }`: the names `process`, `globalThis` and `global`
 * (less any in `taken`, the compiled function's own parameters) and what to
 * bind them to. A caller compiles the author's text with those names as extra
 * parameters and calls it with the values, so the text reads them instead of
 * the real ones. The rules are the custom-JS step's (teleport-plugin-next-workflows
 * `nodes/general/general-custom-js.ts`): a protected name in `process.env`
 * reads as undefined and is left out of every listing, the members of
 * `process` that reach Node itself are hidden, and the global object reached
 * through itself (`globalThis.global`, a descriptor of `process`) is this
 * same shadow. Code that touches none of that computes what it did before.
 *
 * COPY of the lists in teleport-plugin-next-workflows `src/security-scanner.ts`
 * (this package cannot depend on that one); `security-lists-parity.test.ts`
 * there fails when they drift.
 *
 * The emitted source names `process` and `global` only as strings built from
 * fragments: a workflow handler that embeds it goes through the editor's
 * browser webpack, which rewrites those bare words (`webpack-safe-handlers.test.ts`).
 */

export const AUTHOR_CODE_PROTECTED_ENV_NAMES = [
  'TELEPORT_DB_CONNECTION_STRING',
  'RUNTIME_STORAGE_API_KEY',
  'RUNTIME_STORAGE_PROJECT_ID',
  'TELEPORT_PROJECT_TOKEN',
  'REALTIME_SERVER_API_KEY',
  'REALTIME_SERVER_URL',
  'PDF_SERVICE_URL',
  'PDF_SERVICE_API_KEY',
  'TELEPORT_CRON_SECRET',
  'TELEPORT_CRON_SECRET_PREVIOUS',
  'NEXTAUTH_SECRET',
  'NEXTAUTH_SECRET_PREVIOUS',
  'AUTH_PEPPER_SECRET',
  'AUTH_PEPPER_SECRET_PREVIOUS',
  'VERCEL_AUTOMATION_BYPASS_SECRET',
  'TQ_CACHE_SECRET',
  'NEWSLETTER_SERVICE_TOKEN',
  'NEWSLETTER_SERVICE_URL',
  'TELEPORT_WALL_SECRET',
]

/** The merchant's payment credentials, deployed or stored. */
export const AUTHOR_CODE_PROTECTED_ENV_NAME_PATTERN =
  /^(?:CONFIGURATION_)?(?:STRIPE|PAYPAL|MOLLIE|RAZORPAY|SQUARE|PADDLE|COINGATE)_[A-Z0-9_]+$/

/** Every `TELEPORT_DB_` name. */
export const AUTHOR_CODE_PLATFORM_ENV_NAME_PATTERN = /^TELEPORT_DB_[A-Z0-9_]+$/

/** Every `__` name: an integration's own sign-in. */
export const AUTHOR_CODE_INTEGRATION_ENV_NAME_PATTERN = /^__[A-Za-z0-9_]+$/

/** The members of `process` that reach Node itself. */
export const AUTHOR_CODE_PROCESS_INTERNAL_MEMBERS = [
  'getBuiltinModule',
  'mainModule',
  'binding',
  '_linkedBinding',
  'dlopen',
  'report',
]

const asLookup = (names: string[]): string =>
  JSON.stringify(
    names.reduce((lookup: Record<string, number>, name) => {
      lookup[name] = 1
      return lookup
    }, {})
  )

/**
 * The source of `__tqAuthorShadow`, a `var` that a second copy in the same
 * scope leaves as it is. Built once per module, on first use.
 */
export const generateAuthorCodeShadowSource = (): string =>
  `var __tqAuthorShadow = typeof __tqAuthorShadow !== 'undefined' ? __tqAuthorShadow : (function () {
  var shadow = null;
  var build = function __tqAuthorShadowBuild() {
    var root = typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : undefined;
    var procName = 'pro' + 'cess';
    var globName = 'glo' + 'bal';
    var proc = root ? root[procName] : undefined;
    var names = ${asLookup(AUTHOR_CODE_PROTECTED_ENV_NAMES)};
    var credential = /${AUTHOR_CODE_PROTECTED_ENV_NAME_PATTERN.source}/;
    var platform = /${AUTHOR_CODE_PLATFORM_ENV_NAME_PATTERN.source}/;
    var integration = /${AUTHOR_CODE_INTEGRATION_ENV_NAME_PATTERN.source}/;
    var internals = ${asLookup(AUTHOR_CODE_PROCESS_INTERNAL_MEMBERS)};
    var isProtected = function (k) { return names[k] === 1 || (typeof k === 'string' && (credential.test(k) || platform.test(k) || integration.test(k))); };
    var canProxy = typeof Proxy !== 'undefined';
    // A descriptor is only rewritten for a configurable property: a Proxy may
    // not misreport a non-configurable one.
    var described = function (d, value) { return { value: value, writable: true, enumerable: d.enumerable, configurable: true }; };
    var env = proc ? proc.env : undefined;
    var safeEnv = env && canProxy ? new Proxy(env, {
      get: function (t, k) { return isProtected(k) ? undefined : t[k]; },
      has: function (t, k) { return !isProtected(k) && (k in t); },
      ownKeys: function (t) { return Object.keys(t).filter(function (k) { return !isProtected(k); }); },
      getOwnPropertyDescriptor: function (t, k) { return isProtected(k) ? undefined : Object.getOwnPropertyDescriptor(t, k); }
    }) : env;
    var safeProc = proc && canProxy ? new Proxy(proc, {
      get: function (t, k) { return k === 'env' ? safeEnv : (internals[k] === 1 ? undefined : t[k]); },
      getOwnPropertyDescriptor: function (t, k) { var d = Object.getOwnPropertyDescriptor(t, k); if (!d || !d.configurable) return d; if (k === 'env') return described(d, safeEnv); return internals[k] === 1 ? undefined : d; }
    }) : proc;
    var isGlobalName = function (t, k) { return (k === 'globalThis' || k === globName) && (k in t); };
    var safeRoot = root;
    if (root && canProxy) {
      safeRoot = new Proxy(root, {
        get: function (t, k) { return k === procName ? safeProc : (isGlobalName(t, k) ? safeRoot : t[k]); },
        getOwnPropertyDescriptor: function (t, k) { var d = Object.getOwnPropertyDescriptor(t, k); if (!d || !d.configurable) return d; if (k === procName) return described(d, safeProc); return isGlobalName(t, k) ? described(d, safeRoot) : d; }
      });
    }
    var hasGlobal = !!root && Object.prototype.hasOwnProperty.call(root, globName);
    return { names: [procName, 'globalThis', globName], values: [safeProc, safeRoot, hasGlobal ? safeRoot : undefined] };
  };
  return function __tqAuthorShadowOf(taken) {
    if (!shadow) shadow = build();
    if (!taken || !taken.length) return shadow;
    var out = { names: [], values: [] };
    for (var i = 0; i < shadow.names.length; i++) {
      if (taken.indexOf(shadow.names[i]) === -1) {
        out.names.push(shadow.names[i]);
        out.values.push(shadow.values[i]);
      }
    }
    return out;
  };
})();`
