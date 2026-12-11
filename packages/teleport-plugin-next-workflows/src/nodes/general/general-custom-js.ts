import { NodeHandlerGenerator, handlerToString } from '../types'

// The handler below ships verbatim into both the server and client runtimes
// (executionEnv: 'universal'), so it must:
//   - run unchanged in Node and the browser
//   - produce the params / innerParams arrays the workflow editor advertises
//     (see workflow-utils.ts in teleport-gui and the CLAUDE.md non-negotiables)
//   - stay backwards compatible for top-level custom-js, which historically
//     received a flat `params` of every preceding node output in step order
//
// Argument-binding contract enforced here, derived from the workflow editor:
//   top-level, no loop:           customHandler(params)
//   inside custom node:           customHandler(previousContext, params)
//   inside N loops:               customHandler(params, innerParams[, innerParams2 ...])
//   custom node + N loops:        customHandler(previousContext, params, innerParams[, ...])
//
// `params` always means "workflow-level predecessors" — at top level that is
// every preceding context entry; inside a loop body that is only the entries
// outside every active loop scope. Loop-body predecessors land in
// `innerParams` (innermost first). The handler discovers active loops via
// `context.__loopScopeStack`, which the runtime pushes/pops around every
// loop body.
async function general_custom_js(config: any, context: Record<string, unknown>) {
  const code = config.code

  // A server-classified custom-js node's config is redacted to the client-safe
  // whitelist ({} here) before it ships to the browser. If such a node ever
  // reaches a client handler (defense-in-depth — the runtime filters them),
  // no-op cleanly instead of crashing the whole workflow on `code.length`.
  if (typeof code !== 'string' || code.length === 0) {
    return {}
  }

  // Reserved context keys that must never leak into params / innerParams.
  // Anything starting with "__" is internal scaffolding; these named entries
  // are existing well-known runtime keys.
  const RESERVED: Record<string, true> = {
    triggerElement: true,
    __stateValues: true,
    __previousNodeResult: true,
    __isInsideCustomNode: true,
    __customNodeIds: true,
    __customParams: true,
    __baseUrl: true,
    __skippedNodes: true,
    __loopBodyNodeIds: true,
    __loopScopeStack: true,
    __loopNodeIds: true,
    __request: true,
    __loopItem: true,
    __loopIndex: true,
    __nodeId: true,
  }

  const isReservedKey = (k: string): boolean => {
    if (RESERVED[k]) {
      return true
    }
    if (k.length >= 2 && k.charAt(0) === '_' && k.charAt(1) === '_') {
      return true
    }
    // executor-generator (client runtime) stashes per-iteration loop state
    // under "<loopId>_iter". Skip it so it never appears as a param.
    if (k.length > 5 && k.lastIndexOf('_iter') === k.length - 5) {
      return true
    }
    return false
  }

  const isInsideCustomNode = !!(context as any).__isInsideCustomNode
  const customNodeIds: string[] = (context as any).__customNodeIds || []
  const loopScopeStack: Array<{
    loopNodeId: string
    bodyNodeIds: Record<string, true>
  }> = (context as any).__loopScopeStack || []

  const currentNodeId: string | undefined = config && config.__nodeId

  // Sets of node ids that are part of any active loop scope. We need both
  // the loop scaffold ids (the loop node itself) and the body ids so they
  // can be filtered out of `params`. We also seed allLoopScaffoldIds with
  // every loop id the runtime has ever entered (context.__loopNodeIds), so
  // a sibling node sitting outside an already-completed inner loop doesn't
  // suddenly see that inner loop's scaffold value in its innerParams.
  const allLoopScaffoldIds: Record<string, true> = {}
  const allLoopBodyIds: Record<string, true> = {}
  const knownLoopNodeIds: Record<string, true> = (context as any).__loopNodeIds || {}
  const knownKeys = Object.keys(knownLoopNodeIds)
  for (let kk = 0; kk < knownKeys.length; kk++) {
    if (knownLoopNodeIds[knownKeys[kk]]) {
      allLoopScaffoldIds[knownKeys[kk]] = true
    }
  }
  for (let si = 0; si < loopScopeStack.length; si++) {
    const scope = loopScopeStack[si]
    if (scope && scope.loopNodeId) {
      allLoopScaffoldIds[scope.loopNodeId] = true
    }
    if (scope && scope.bodyNodeIds) {
      const bIds = scope.bodyNodeIds
      const bKeys = Object.keys(bIds)
      for (let bk = 0; bk < bKeys.length; bk++) {
        if (bIds[bKeys[bk]]) {
          allLoopBodyIds[bKeys[bk]] = true
        }
      }
    }
  }

  // ---- previousContext ----
  // Inside a custom node we always honour __previousNodeResult so the parent
  // workflow's previous output is available. At top level we mirror the
  // legacy fallback: previousNodeResult if present, else the first non-
  // reserved context entry (typically the trigger).
  const prevResult = (context as any).__previousNodeResult
  let previousContext: unknown
  if (isInsideCustomNode) {
    previousContext = prevResult !== null && prevResult !== undefined ? prevResult : {}
  } else if (prevResult !== null && prevResult !== undefined) {
    previousContext = prevResult
  } else {
    const ctxKeys = Object.keys(context).filter((k) => !isReservedKey(k))
    previousContext =
      ctxKeys.length > 0
        ? (context as any)[ctxKeys[0]]
        : { element: (context as any).triggerElement }
  }

  // ---- params ----
  // Inside a custom node, params are the custom node's internal nodes by
  // their position. We also overlay __customParams onto the array so user
  // code can read `params.productId` etc. For nested loops inside the custom
  // node, body-scoped ids drop out of params (they belong to innerParams).
  // At top level, params iterates the live context in insertion order, which
  // matches the workflow's predecessor order because nodes are executed in
  // step order.
  let params: any
  if (isInsideCustomNode) {
    const list: any[] = []
    for (let i = 0; i < customNodeIds.length; i++) {
      const id = customNodeIds[i]
      if (allLoopScaffoldIds[id]) {
        continue
      }
      if (allLoopBodyIds[id]) {
        continue
      }
      if (id === currentNodeId) {
        continue
      }
      list.push((context as any)[id])
    }
    // The call's parameters are names. A key that is a position (`"0"`,
    // `"12"`), the array's `length` or its prototype is never written, so the
    // step results stay exactly the ones the steps produced.
    const isParameterName = (key: unknown): boolean =>
      typeof key === 'string' && !/^\d+$/.test(key) && key !== 'length' && key !== '__proto__'
    const customParams = (context as any).__customParams
    if (customParams) {
      if (Array.isArray(customParams)) {
        for (let cp = 0; cp < customParams.length; cp++) {
          const entry = customParams[cp]
          if (entry && isParameterName(entry.key)) {
            ;(list as any)[entry.key] = entry.value
          }
        }
      } else if (typeof customParams === 'object') {
        const cpKeys = Object.keys(customParams)
        for (let cp = 0; cp < cpKeys.length; cp++) {
          if (isParameterName(cpKeys[cp])) {
            ;(list as any)[cpKeys[cp]] = customParams[cpKeys[cp]]
          }
        }
      }
    }
    params = list
  } else {
    const list: any[] = []
    const keys = Object.keys(context)
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]
      if (isReservedKey(k)) {
        continue
      }
      if (allLoopScaffoldIds[k]) {
        continue
      }
      if (allLoopBodyIds[k]) {
        continue
      }
      if (k === currentNodeId) {
        continue
      }
      list.push((context as any)[k])
    }
    const resolvedNamedParams = (config as any).params
    if (
      resolvedNamedParams &&
      typeof resolvedNamedParams === 'object' &&
      !Array.isArray(resolvedNamedParams) &&
      Object.keys(resolvedNamedParams).length > 0
    ) {
      list.push(resolvedNamedParams)
      // The named inputs are also readable as `params.<name>`, the way the
      // custom-node path overlays `__customParams`: generated functions
      // reach for `params.activeStep` as often as `params.slice(-1)[0]`, and
      // an undefined there silently saved `{}` to storage.
      const namedKeys = Object.keys(resolvedNamedParams)
      for (let nk = 0; nk < namedKeys.length; nk++) {
        if (!(namedKeys[nk] in list)) {
          ;(list as any)[namedKeys[nk]] = resolvedNamedParams[namedKeys[nk]]
        }
      }
    }
    params = list
  }

  // ---- innerParams[i] ----
  // For each active loop scope (innermost first), collect the context entries
  // that belong to that scope's body but NOT to any deeper-nested scope's
  // body. This gives clean per-level separation matching the workflow editor
  // semantics (`innerParams` = direct enclosing loop, `innerParams2` = next
  // outer, ...). The current node is excluded so a loop body's last node
  // doesn't see itself.
  const innerParamsList: any[][] = []
  const seenBody: Record<string, true> = {}
  for (let i = loopScopeStack.length - 1; i >= 0; i--) {
    const scope = loopScopeStack[i]
    const arr: any[] = []
    if (scope && scope.bodyNodeIds) {
      const ckeys = Object.keys(context)
      for (let ki = 0; ki < ckeys.length; ki++) {
        const k = ckeys[ki]
        if (!scope.bodyNodeIds[k]) {
          continue
        }
        if (seenBody[k]) {
          continue
        }
        if (k === currentNodeId) {
          continue
        }
        if (isReservedKey(k)) {
          continue
        }
        // Loop scaffolding nodes (the loops themselves) are technically
        // members of their parent loop's body, but the workflow editor
        // treats them as structural — never as "previous nodes" the user
        // can read. Drop them so innerParams stays a clean per-level slice.
        if (allLoopScaffoldIds[k]) {
          continue
        }
        arr.push((context as any)[k])
      }
      const bKeys = Object.keys(scope.bodyNodeIds)
      for (let bk = 0; bk < bKeys.length; bk++) {
        if (scope.bodyNodeIds[bKeys[bk]]) {
          seenBody[bKeys[bk]] = true
        }
      }
    }
    innerParamsList.push(arr)
  }

  // ---- bind to user-declared signature ----
  // Map declared arg names to their values so signatures with any subset /
  // ordering work. `argValues` keys mirror the names the workflow editor
  // generates: previousContext, params, innerParams, innerParams2, ...
  const argValues: Record<string, unknown> = {
    previousContext,
    params,
    // The workflow editor + AI generator advertise the top-level regular
    // signature as `customHandler(params, inputs, workflowContext)` (see
    // teleport-services-worker custom-js-contract.ts) where `workflowContext`
    // is documented as "prior node results by node index" and `inputs` is a
    // reserved positional. At top level that array IS `params` (built above in
    // execution order: params[0] = trigger, params[1] = first node after the
    // trigger). Without these aliases a handler that follows the advertised
    // contract and reads `workflowContext[1]` gets `undefined[1]` → TypeError
    // at runtime (the 2026-06-19 Sugarpost homepage "Something went wrong"
    // page-load crash). Aliasing both to `params` honours the documented
    // contract; the legacy `(params)` form is unaffected since it never names
    // them, and inside a loop the still-distinct `innerParams*` win below.
    inputs: params,
    workflowContext: params,
    // The request origin of the server segment this node runs in, so a script
    // that builds an absolute link (an email button, a webhook payload) never
    // reads `process.env` for it — the publish scanner flags every env read,
    // and nothing a node returns may be sensitive. Declared by NAME:
    // `customHandler(previousContext, params, runtime)` inside a custom node,
    // `customHandler(params, inputs, workflowContext, runtime)` at top level.
    // Empty on the client and in a segment with no request behind it.
    runtime: {
      baseUrl: typeof (context as any).__baseUrl === 'string' ? (context as any).__baseUrl : '',
    },
  }
  for (let i = 0; i < innerParamsList.length; i++) {
    const name = i === 0 ? 'innerParams' : 'innerParams' + (i + 1)
    argValues[name] = innerParamsList[i]
  }

  try {
    // Skip leading whitespace, line comments (`// …`) and block comments
    // (`/* … */`) before testing whether the user wrote a `function …`
    // declaration. Rewritten customHandlers prepend a `/* teleport:… */`
    // marker so detectors can find them without parsing; without this
    // step the original regex would miss the declaration and fall into
    // the script-body path, which never CALLS the declared function and
    // returns undefined.
    let codeStart = 0
    while (codeStart < code.length) {
      const ch = code.charCodeAt(codeStart)
      // whitespace: space(32) tab(9) lf(10) cr(13) vt(11) ff(12)
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 11 || ch === 12) {
        codeStart++
        continue
      }
      if (code[codeStart] === '/' && code[codeStart + 1] === '/') {
        codeStart += 2
        while (codeStart < code.length && code[codeStart] !== '\n') {
          codeStart++
        }
        continue
      }
      if (code[codeStart] === '/' && code[codeStart + 1] === '*') {
        codeStart += 2
        while (
          codeStart < code.length - 1 &&
          !(code[codeStart] === '*' && code[codeStart + 1] === '/')
        ) {
          codeStart++
        }
        codeStart += 2
        continue
      }
      break
    }
    // Prefer the documented entry point `function customHandler(...)` over
    // whatever declaration happens to appear first. The workflow editor
    // always emits the user's code as `function customHandler(...)`, but
    // helpers may be declared at the top level (e.g. `function helper(){…}
    // function customHandler(){…}`). Without this preference the runtime
    // would invoke the helper with the wrong arguments and crash.
    // Runtime preamble that shadows `process` for the duration of the
    // user-supplied JS execution. Protected platform secrets — the
    // names a deployed Teleport project may not leak — resolve to
    // `undefined` through this shadow even when the user goes through
    // `globalThis.process` or `Object.keys(process.env)`. This is a
    // defence-in-depth layer; static analysis at publish time already
    // rejects code that does any of this.
    //
    // The user code is wrapped in an IIFE that takes `process` and
    // `globalThis` as parameters. Doing it that way (instead of `var process
    // = ...` in the outer scope) avoids JS hoisting: a top-level `var
    // process` declaration would shadow the global at the FIRST line of
    // the function body, causing `typeof process !== "undefined"` to read
    // the hoisted `undefined` local instead of the real global.
    // `process` appears below only inside JS-source string fragments that are
    // concatenated and `new Function(...)`'d at runtime in the generated
    // project, where `process` is a real Node global. These are NOT bare
    // identifiers in this handler's compiled code, but the webpack-fragile-
    // token scan cannot tell strings apart, so the word is built from a
    // fragment constant to keep the scan clean. The emitted runtime string is
    // byte-identical to writing "process" directly.
    const PROC = 'pro' + 'cess'
    // Same for `global`, which the scan also treats as fragile.
    const GLOB = 'glo' + 'bal'
    const SECURITY_PREAMBLE =
      'var __TQ_PROTECTED = {' +
      '"TELEPORT_DB_CONNECTION_STRING":1,' +
      '"RUNTIME_STORAGE_API_KEY":1,' +
      '"RUNTIME_STORAGE_PROJECT_ID":1,' +
      '"TELEPORT_PROJECT_TOKEN":1,' +
      '"REALTIME_SERVER_API_KEY":1,' +
      '"REALTIME_SERVER_URL":1,' +
      '"PDF_SERVICE_URL":1,' +
      '"PDF_SERVICE_API_KEY":1,' +
      '"TELEPORT_CRON_SECRET":1,' +
      '"TELEPORT_CRON_SECRET_PREVIOUS":1,' +
      '"NEXTAUTH_SECRET":1,' +
      '"NEXTAUTH_SECRET_PREVIOUS":1,' +
      '"AUTH_PEPPER_SECRET":1,' +
      '"AUTH_PEPPER_SECRET_PREVIOUS":1,' +
      '"VERCEL_AUTOMATION_BYPASS_SECRET":1,' +
      '"TQ_CACHE_SECRET":1,' +
      '"NEWSLETTER_SERVICE_TOKEN":1,' +
      '"NEWSLETTER_SERVICE_URL":1,' +
      '"TELEPORT_WALL_SECRET":1' +
      '};\n' +
      // The merchant's payment credentials (see PROTECTED_ENV_NAME_PATTERN in
      // security-scanner.ts), whatever number a second save gave them.
      'var __TQ_PROTECTED_RE = /^(?:CONFIGURATION_)?(?:STRIPE|PAYPAL|MOLLIE|RAZORPAY|SQUARE|PADDLE|COINGATE)_[A-Z0-9_]+$/;\n' +
      // Every TELEPORT_DB_ name (see PLATFORM_ENV_NAME_PATTERN in security-scanner.ts).
      'var __TQ_PROTECTED_PLATFORM_RE = /^TELEPORT_DB_[A-Z0-9_]+$/;\n' +
      // Every __ name: an integration's own sign-in (see INTEGRATION_ENV_NAME_PATTERN
      // in security-scanner.ts), which builds published before 2026-10-26 carry.
      'var __TQ_PROTECTED_INTEGRATION_RE = /^__[A-Za-z0-9_]+$/;\n' +
      'function __TQ_isProtected(k){ return !!__TQ_PROTECTED[k] || (typeof k === "string" && (__TQ_PROTECTED_RE.test(k) || __TQ_PROTECTED_PLATFORM_RE.test(k) || __TQ_PROTECTED_INTEGRATION_RE.test(k))); }\n' +
      'var __TQ_origProcess = (typeof globalThis !== "undefined" && globalThis.process) ? globalThis.process : ((typeof ' +
      PROC +
      ' !== "undefined") ? ' +
      PROC +
      ' : undefined);\n' +
      'var __TQ_origGlobalThis = (typeof globalThis !== "undefined") ? globalThis : ((typeof self !== "undefined") ? self : ((typeof window !== "undefined") ? window : undefined));\n' +
      'var __TQ_safeEnv = (__TQ_origProcess && __TQ_origProcess.env && typeof Proxy !== "undefined")' +
      ' ? new Proxy(__TQ_origProcess.env, {' +
      '  get: function(t,k){ return __TQ_isProtected(k) ? undefined : t[k]; },' +
      '  has: function(t,k){ return !__TQ_isProtected(k) && (k in t); },' +
      '  ownKeys: function(t){ return Object.keys(t).filter(function(k){ return !__TQ_isProtected(k); }); },' +
      '  getOwnPropertyDescriptor: function(t,k){ return __TQ_isProtected(k) ? undefined : Object.getOwnPropertyDescriptor(t,k); }' +
      '}) : (__TQ_origProcess ? __TQ_origProcess.env : undefined);\n' +
      // The members of process that reach Node itself: a built-in module, native
      // bindings, the diagnostic report (it lists every variable). Same list as
      // PROCESS_INTERNAL_MEMBERS in security-scanner.ts.
      'var __TQ_PROCESS_INTERNALS = {"getBuiltinModule":1,"mainModule":1,"binding":1,"_linkedBinding":1,"dlopen":1,"report":1};\n' +
      // A descriptor is only rewritten for a configurable property: a Proxy may
      // not misreport a non-configurable one.
      'var __TQ_safeProcess = __TQ_origProcess && typeof Proxy !== "undefined"' +
      ' ? new Proxy(__TQ_origProcess, {' +
      '  get: function(t,k){ return k === "env" ? __TQ_safeEnv : (__TQ_PROCESS_INTERNALS[k] === 1 ? undefined : t[k]); },' +
      '  getOwnPropertyDescriptor: function(t,k){ var d = Object.getOwnPropertyDescriptor(t,k); if (!d || !d.configurable) return d; if (k === "env") return { value: __TQ_safeEnv, writable: true, enumerable: d.enumerable, configurable: true }; return __TQ_PROCESS_INTERNALS[k] === 1 ? undefined : d; }' +
      '})' +
      ' : __TQ_origProcess;\n' +
      // The global object reached through itself (`globalThis.globalThis`,
      // `globalThis.global`, a descriptor of `process`) is this same shadow.
      'var __TQ_hasGlobal = typeof ' +
      GLOB +
      ' !== "undefined";\n' +
      'function __TQ_isGlobalName(t,k){ return (k === "globalThis" || k === "' +
      GLOB +
      '") && (k in t); }\n' +
      'var __TQ_safeGlobalThis = __TQ_origGlobalThis && typeof Proxy !== "undefined"' +
      ' ? new Proxy(__TQ_origGlobalThis, {' +
      '  get: function(t,k){ return k === "' +
      PROC +
      '" ? __TQ_safeProcess : (__TQ_isGlobalName(t,k) ? __TQ_safeGlobalThis : t[k]); },' +
      '  getOwnPropertyDescriptor: function(t,k){ var d = Object.getOwnPropertyDescriptor(t,k); if (!d || !d.configurable) return d; if (k === "' +
      PROC +
      '") return { value: __TQ_safeProcess, writable: true, enumerable: d.enumerable, configurable: true }; if (__TQ_isGlobalName(t,k)) return { value: __TQ_safeGlobalThis, writable: true, enumerable: d.enumerable, configurable: true }; return d; }' +
      '})' +
      ' : __TQ_origGlobalThis;\n'

    // On the server the user code runs in strict mode: there a function called
    // plainly gets `this === undefined`, never the real global object, so
    // `(function(){ return this })().process` cannot step around the shadow
    // above. (The editor, codegen and publish scanners refuse the other ways
    // to reach the global — see SANDBOX_ESCAPE_PATTERNS in security-scanner.ts.)
    // The directive sits in a parameterless function wrapped around the user
    // code, never in a function with the user's parameter list: a directive
    // there is a SyntaxError for any non-simple list (`params = {}`), and
    // strictness is inherited by everything the wrapper contains.
    const STRICT_OPEN =
      typeof window === 'undefined'
        ? "(function() {\n'use strict';\nreturn "
        : '(function() {\nreturn '
    const STRICT_CLOSE = '\n})()'

    const slice = code.slice(codeStart)
    const customHandlerMatch = slice.match(/function\s+customHandler\s*\(([^)]*)\)/)
    const fnMatch = customHandlerMatch
      ? (['', 'customHandler', customHandlerMatch[1]] as unknown as RegExpMatchArray)
      : slice.match(/^function\s+(\w+)\s*\(([^)]*)\)/)
    if (fnMatch) {
      const fnName = fnMatch[1]
      const declaredArgs: string[] = fnMatch[2]
        .split(',')
        .map((a: string) => a.trim())
        .filter(Boolean)
      // If the user declared no args, fall back to passing `params` so
      // legacy code that ignores arguments keeps working. A parameter with a
      // default (`params = {}`) is forwarded by its name: the user's own
      // signature applies the default.
      const argNames = (declaredArgs.length > 0 ? declaredArgs : ['params']).map((arg: string) => {
        const named = /^([A-Za-z_$][\w$]*)\s*=/.exec(arg)
        return named ? named[1] : arg
      })
      // User code runs inside an IIFE so the safe `process` / `globalThis`
      // shadow are visible as locals without var-hoisting hazards. The
      // IIFE forwards the outer argument names through its own parameter
      // list so the user function still receives params / innerParamsN
      // exactly as before. We use TQ-prefixed param names then reassign
      // `process` / `globalThis` via `var` inside the IIFE so the user
      // can still safely declare a parameter named `process` in their
      // own customHandler signature without colliding with the wrapper.
      const iifeParams = ['__TQ_p', '__TQ_g'].concat(argNames).join(', ')
      const iifeArgs = ['__TQ_safeProcess', '__TQ_safeGlobalThis'].concat(argNames).join(', ')
      const execCode =
        SECURITY_PREAMBLE +
        'return ' +
        STRICT_OPEN +
        '(function(' +
        iifeParams +
        ') {\n' +
        'var ' +
        PROC +
        ' = __TQ_p;\n' +
        'var globalThis = __TQ_g;\n' +
        'var ' +
        GLOB +
        ' = __TQ_hasGlobal ? __TQ_g : undefined;\n' +
        code +
        '\nreturn ' +
        fnName +
        '(' +
        argNames.join(', ') +
        ');\n})(' +
        iifeArgs +
        ');' +
        STRICT_CLOSE +
        ';'
      // The legacy Function(parameterList, body) form takes a comma-separated
      // string of formal parameter names. We use it here so the handler's
      // compiled output stays free of helper-dependent spread syntax — the
      // generated runtime ships into both the server segment and the browser
      // bundle, where ts-jest's __spreadArray helper isn't available.
      const compiledUserFn = new Function(argNames.join(', '), execCode)
      const callValues: unknown[] = []
      for (let ai = 0; ai < argNames.length; ai++) {
        const name = argNames[ai]
        let value = argValues[name]
        // If the user declared `innerParams` (or innerParams2, ...) but the
        // node isn't actually inside enough loops to populate that level,
        // hand them `[]` instead of `undefined` so `innerParams[0]?.x`
        // gracefully resolves to undefined instead of throwing TypeError.
        if (value === undefined && name.indexOf('innerParams') === 0) {
          value = []
        }
        callValues.push(value)
      }
      let result = compiledUserFn.apply(null, callValues)
      if (result && typeof result.then === 'function') {
        result = await result
      }
      return result
    }

    // No function declaration: treat the code as a script body. Expose
    // params + previousContext as the documented top-level entry points.
    // User code runs inside an IIFE that captures the safe `process` /
    // `globalThis` shadow via local var reassignment (see SECURITY_PREAMBLE).
    const scriptBody =
      SECURITY_PREAMBLE +
      'return ' +
      STRICT_OPEN +
      '(function(__TQ_p, __TQ_g, params, previousContext) {\n' +
      'var ' +
      PROC +
      ' = __TQ_p;\n' +
      'var globalThis = __TQ_g;\n' +
      'var ' +
      GLOB +
      ' = __TQ_hasGlobal ? __TQ_g : undefined;\n' +
      code +
      '\n})(__TQ_safeProcess, __TQ_safeGlobalThis, params, previousContext);' +
      STRICT_CLOSE +
      ';'
    const scriptBodyFn = new Function('params', 'previousContext', scriptBody)
    let scriptResult = scriptBodyFn(argValues.params, argValues.previousContext)
    if (scriptResult && typeof scriptResult.then === 'function') {
      scriptResult = await scriptResult
    }
    return scriptResult
  } catch (err: unknown) {
    return { error: (err as Error).message }
  }
}

export const generalCustomJs: NodeHandlerGenerator = {
  nodeType: 'general-custom-js',
  executionEnv: 'universal',
  generateHandler(): string {
    return handlerToString(general_custom_js)
  },
}
