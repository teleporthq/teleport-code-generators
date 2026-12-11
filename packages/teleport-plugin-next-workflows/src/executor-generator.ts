import {
  EmailLocaleConfig,
  generateEmailLocaleHelpersCode,
  generateWorkflowLocaleHelpersCode,
} from './email-locale'
import { generateSignedInDestinationCode } from './auth-return/signed-in-destination-code'
import {
  PRODUCTS_LIST_PARAM,
  PRODUCTS_ROWS_PARAM,
  TRUSTED_HTML_RUNTIME_CODE,
} from './nodes/email/trusted-html-code'
import { escapeHtmlTextJs, escapeHtmlValueJs } from './nodes/email/html-escape-code'
import { generateProtectionBypassHeaderStatements } from './self-call-headers'
import { generateCredentialColumnsCode } from './credential-columns-code'
import { generateCredentialResultsCode } from './credential-results'
import { AuthorCodeShadow } from '@teleporthq/teleport-shared'
import { SEALED_FOR_RUN_KEY } from './sealed-results'

export interface SharedRuntimeUtilsOptions {
  /**
   * The project's locales, baked in so the runtime can validate the locale a
   * request or the browser reports and pick the matching copy of a localized
   * email. Absent (a project without internationalization): no locale is ever
   * recognised and every email keeps its single template.
   */
  emailLocales?: EmailLocaleConfig
}

const NO_EMAIL_LOCALES: EmailLocaleConfig = { locales: [], defaultLocale: '' }

export const generateSharedRuntimeUtilsCode = (options: SharedRuntimeUtilsOptions = {}): string => {
  return `/**
 * Workflow Runtime Utilities
 * 
 * This module provides core utilities for executing workflow nodes:
 * - resolveValue: Resolves values from workflow context
 * - resolveConfig: Resolves node configurations
 * - executeNodes: Executes a sequence of workflow nodes
 * - executeWorkflow: Main workflow execution entry point
 */
${generateEmailLocaleHelpersCode(options.emailLocales || NO_EMAIL_LOCALES)}
${generateWorkflowLocaleHelpersCode()}
${generateSignedInDestinationCode()}
function resolveValue(value, context) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map(function(item) {
      if (item && typeof item === 'object' && item.type === 'workflowContext') {
        return resolveContextRef(item, context);
      }
      if (item && typeof item === 'object' && item.type === 'ctx') {
        return resolveCtxRef(item, context);
      }
      return item;
    }).join('');
  }
  if (typeof value === 'object' && value.type === 'workflowContext') {
    return resolveContextRef(value, context);
  }
  if (typeof value === 'object' && value.type === 'ctx') {
    return resolveCtxRef(value, context);
  }
  return value;
}

function resolveContextRef(ref, context) {
  // On the server, a read of the page state's currentUser — at any depth, in
  // any copy of the bag the request carries — is a read of the SESSION's user
  // (see bindSessionIdentity in the server runtime).
  if (context && Object.prototype.hasOwnProperty.call(context, '__sessionUserId')) {
    var walk = [ref.nodeId].concat(ref.path || []);
    for (var wi = 0; wi < walk.length - 1; wi++) {
      if (walk[wi] === '__stateValues' && walk[wi + 1] === 'currentUser') {
        var sessionValue = context.__sessionUser || null;
        for (var wj = wi + 2; wj < walk.length; wj++) {
          if (sessionValue === undefined || sessionValue === null) return undefined;
          sessionValue = sessionValue[walk[wj]];
        }
        return sessionValue === null ? undefined : sessionValue;
      }
    }
  }
  const nodeOutput = context[ref.nodeId];
  if (nodeOutput === undefined || nodeOutput === null) return undefined;
  let result = nodeOutput;
  const startIdx = (ref.path.length > 0 && ref.path[0] === ref.nodeId) ? 1 : 0;
  for (let i = startIdx; i < ref.path.length; i++) {
    if (result === undefined || result === null) { result = undefined; break; }
    result = result[ref.path[i]];
  }
  // Fallback for form-submit trigger bindings authored without the formData
  // level: the trigger's runtime output nests submitted fields under formData
  // ({ formData: { field: value }, formId, ... }), but the editor/AI has
  // historically emitted paths that read the field directly off the trigger
  // ([triggerId, 'class']). When the direct walk misses AND the node output
  // carries a formData object that holds the first path segment, resolve
  // through it instead of returning undefined — otherwise data-create-item
  // INSERTs NULL for the column and violates not-null constraints. The
  // hasOwnProperty gate keeps this from inventing values for genuinely
  // missing keys.
  if (result === undefined && startIdx < ref.path.length) {
    const formDataBag = nodeOutput.formData;
    if (
      formDataBag &&
      typeof formDataBag === 'object' &&
      Object.prototype.hasOwnProperty.call(formDataBag, ref.path[startIdx])
    ) {
      let fallback = formDataBag;
      for (let j = startIdx; j < ref.path.length; j++) {
        if (fallback === undefined || fallback === null) return undefined;
        fallback = fallback[ref.path[j]];
      }
      return fallback;
    }
  }
  return result;
}

// Coerce a workflowContext-resolved value into an array suitable for loop
// iteration. Many helper-node schemas wrap a single primary array inside an
// envelope of metadata fields:
//   transform-array     -> { result, operation, originalLength }
//   integration-airtable -> { records, ... }
//   utility-semantic-search -> { matches, ... }
//   general-loop        -> { results, currentItem, ... }
// If the upstream binding targets the parent node (path = [nodeId]) instead
// of the inner field, the caller would otherwise see the envelope and treat
// it as a non-array. When the envelope contains exactly ONE array property,
// we unwrap to it — that's unambiguous and matches the schema convention.
// Multi-array envelopes (utility-extract-links, integration-google-sheets,
// utility-csv-parse) stay non-iterable so the user must drill explicitly.
function unwrapWorkflowCollection(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  const arrayKeys = [];
  for (const k in value) {
    if (Object.prototype.hasOwnProperty.call(value, k) && Array.isArray(value[k])) {
      arrayKeys.push(k);
      if (arrayKeys.length > 1) return [];
    }
  }
  return arrayKeys.length === 1 ? value[arrayKeys[0]] : [];
}

// What a loop publishes under its OWN node id while a body node runs — the
// shape the workflow editor's context schema advertises for "general-loop"
// (currentItem / index / isFirst / isLast), so a body node bound to
// [loopId, 'currentItem'] resolves in every runtime that executes a loop.
//
// ⛔ The client executor used to publish the iteration only under
// "<loopId>_iter" and never under the loop id itself, so that binding resolved
// to undefined in the browser while it worked in a server segment. A loop whose
// body is a custom-node call is exactly the kind the splitter keeps on the
// client: the buyer's subscription refresh called its node with no id.
function loopIterationContext(collection, index) {
  return {
    currentItem: collection[index],
    currentIndex: index,
    index: index,
    isFirst: index === 0,
    isLast: index === collection.length - 1,
    iterations: index + 1
  };
}

// How every loop type steps, for the client executor and for each server
// route alike. next(context) hands back what one pass publishes before its
// body runs ({ key, value }, stored as context[key]), or null once the loop is
// over. A collection is walked under the loop's own id; a counted or a
// conditional loop publishes its counter under "<loopId>_iter". A while / until
// condition is tested before every pass, against the context of that pass.
var DEFAULT_LOOP_MAX_ITERATIONS = 1000;

function createLoopSteps(loopNode, config, context, collection) {
  var loopType = config.loopType || 'forEach';
  var iterKey = loopNode.id + '_iter';
  var passes = 0;
  var next;
  if (loopType === 'forEach' || loopType === 'map') {
    next = function() {
      return passes < collection.length
        ? { key: loopNode.id, value: loopIterationContext(collection, passes) }
        : null;
    };
  } else if (loopType === 'for') {
    var cursor = Number(resolveValue(config.startIndex, context)) || 0;
    var end = Number(resolveValue(config.endIndex, context)) || 0;
    var step = Number(resolveValue(config.step, context)) || 1;
    next = function() {
      if (!(step > 0 ? cursor < end : cursor > end)) return null;
      var index = cursor;
      cursor += step;
      return { key: iterKey, value: { index: index } };
    };
  } else {
    var maxIterations = Number(resolveValue(config.maxIterations, context)) || DEFAULT_LOOP_MAX_ITERATIONS;
    var authoredCondition = loopNode.config && loopNode.config.condition;
    next = function(passContext) {
      if (passes >= maxIterations) return null;
      var scaffold = { iteration: passes };
      var testContext = Object.assign({}, passContext);
      testContext[iterKey] = scaffold;
      var condition = resolveValue(config.condition, testContext);
      // Only the authored condition is compiled (see runExpression).
      var holds = runExpression(authoredCondition, condition, ['context'], [testContext], testContext);
      if (loopType === 'until' ? holds : !holds) return null;
      return { key: iterKey, value: scaffold };
    };
  }
  return {
    next: function(passContext) {
      var pass = next(passContext || context);
      if (pass) passes++;
      return pass;
    },
    iterations: function() { return passes; }
  };
}

// The nodes of the branch an if-statement did NOT take: everything reachable
// from that branch's edge, never walking back through the if itself nor past
// stopAtId (the loop a body belongs to, whose loop-back edge leads out of it).
function nonTakenBranchNodeIds(edges, ifNodeId, conditionHeld, stopAtId) {
  var skipHandle = conditionHeld ? 'false' : 'true';
  var all = edges || [];
  var skipEdge = all.find(function(e) { return e.source === ifNodeId && e.sourceHandle === skipHandle; });
  var skipIds = {};
  if (!skipEdge) return skipIds;
  var queue = [skipEdge.target];
  while (queue.length > 0) {
    var id = queue.shift();
    if (skipIds[id] || id === ifNodeId || id === stopAtId) continue;
    skipIds[id] = true;
    all.forEach(function(e) {
      if (e.source === id && !skipIds[e.target]) queue.push(e.target);
    });
  }
  return skipIds;
}

function resolveCtxRef(ref, context) {
  var elem = context.triggerElement;
  if (!elem || typeof elem.getAttribute !== 'function') return undefined;
  if (!ref.refPath || ref.refPath.length === 0) return undefined;
  var attrName = 'data-item-' + ref.refPath[0].replace(/([A-Z])/g, function(m) { return '-' + m.toLowerCase(); });
  return elem.getAttribute(attrName);
}

function resolveSecret(value, context) {
  if (typeof value === 'string' && value.startsWith('WORKFLOW_SECRET_')) {
    return typeof process !== 'undefined' && process.env ? process.env[value] : value;
  }
  if (typeof value === 'string' && value.startsWith('teleporthq.secrets.')) {
    const envKey = value.replace('teleporthq.secrets.', '');
    return typeof process !== 'undefined' && process.env ? process.env[envKey] : value;
  }
  // Project-secret reference object emitted by the builder for node-config
  // credentials (SMS/AI/integration/email provider keys, etc.):
  //   { type: 'dynamic', content: { referenceType: 'secret', id: 'SMS_TWILIO_ACCOUNTSID' } }
  // The actual value lives in process.env under content.id (the project secret
  // store key), populated at deploy time. Without this the node handler would
  // receive the reference object instead of the credential string.
  if (
    value && typeof value === 'object' && value.type === 'dynamic' &&
    value.content && value.content.referenceType === 'secret' &&
    typeof value.content.id === 'string'
  ) {
    if (typeof process === 'undefined' || !process.env) {
      return '';
    }
    var secretVal = process.env[value.content.id];
    if (secretVal === undefined || secretVal === null) {
      return '';
    }
    // If the deploy step did not replace the placeholder (secret missing from
    // the store), do not leak the literal 'teleporthq.secrets.<KEY>' as a value.
    if (typeof secretVal === 'string' && secretVal.indexOf('teleporthq.secrets.') === 0) {
      return '';
    }
    return secretVal;
  }
  if (typeof value === 'object' && value && value.type === 'workflowContext') {
    return resolveContextRef(value, context);
  }
  return value;
}

// True when a value is a project-secret reference object (see resolveSecret).
function isSecretRef(value) {
  return !!(
    value && typeof value === 'object' && value.type === 'dynamic' &&
    value.content && value.content.referenceType === 'secret' &&
    typeof value.content.id === 'string'
  );
}

// Resolve the inline workflow-context placeholders the rich-text email-body
// editor embeds for every dynamic value:
//   <span class="context-value-inline" data-ctx-node-id="<id>"
//         data-ctx-path='["<id>","result"]'>Label</span>
// resolveConfig leaves plain strings untouched, so without this the literal
// placeholder label (e.g. "Reset URL") would be delivered in the email instead
// of the resolved value. Handles both the raw single-quoted attribute form and
// the Quill-serialized &quot;-escaped form, plus the nested inner <span> Quill
// wraps the label in.
// asText: the text is not HTML (a subject, an SMS or toast message): a value
// loses its line breaks and gets no HTML entities.
function resolveRichTextContext(html, context, asText) {
  if (typeof html !== 'string' || html.indexOf('context-value-inline') === -1) {
    return html;
  }
  return splitRichTextChips(html).map(function(part) {
    if (typeof part === 'string') return part;
    if (!part.chip) return '';
    var value = resolveContextRef(part.chip, context);
    if (value === undefined || value === null) return '';
    return asText ? plainTextValue(String(value)) : escapeHtmlText(String(value));
  }).join('');
}

// The rich text cut into its literal text (strings) and its inline context
// chips (\`{ chip: <workflowContext ref, or null when the chip names none> }\`),
// in order. An unrelated <span> stays text; a chip's nested inner spans are
// part of the chip.
function splitRichTextChips(html) {
  var parts = [];
  var text = '';
  var i = 0;
  while (i < html.length) {
    var spanStart = html.indexOf('<span', i);
    if (spanStart === -1) { text += html.slice(i); break; }
    var openEnd = html.indexOf('>', spanStart);
    if (openEnd === -1) { text += html.slice(i); break; }
    var openTag = html.slice(spanStart, openEnd + 1);
    if (openTag.indexOf('context-value-inline') === -1) {
      // Unrelated <span> — copy it through verbatim and keep scanning.
      text += html.slice(i, openEnd + 1);
      i = openEnd + 1;
      continue;
    }
    text += html.slice(i, spanStart);
    var depth = 1;
    var j = openEnd + 1;
    while (j < html.length && depth > 0) {
      var nextOpen = html.indexOf('<span', j);
      var nextClose = html.indexOf('</span>', j);
      if (nextClose === -1) { j = html.length; break; }
      if (nextOpen !== -1 && nextOpen < nextClose) {
        var innerEnd = html.indexOf('>', nextOpen);
        j = innerEnd === -1 ? html.length : innerEnd + 1;
        depth++;
      } else {
        j = nextClose + 7; // '</span>'.length
        depth--;
      }
    }
    parts.push(text);
    text = '';
    parts.push({ chip: richTextChipRef(openTag) });
    i = j;
  }
  parts.push(text);
  return parts;
}

// The context value a chip's opening tag names, as a workflowContext ref.
function richTextChipRef(openTag) {
  var nodeId = extractHtmlAttr(openTag, 'data-ctx-node-id');
  var pathRaw = extractHtmlAttr(openTag, 'data-ctx-path');
  var path = null;
  if (pathRaw) {
    var decoded = pathRaw.replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&amp;/g, '&');
    try { path = JSON.parse(decoded); } catch (e) { path = null; }
  }
  if (!Array.isArray(path) || path.length === 0) {
    path = nodeId ? [nodeId] : [];
  }
  if (!nodeId && path.length > 0) { nodeId = path[0]; }
  return nodeId ? { type: 'workflowContext', nodeId: nodeId, path: path } : null;
}

// Read a quoted HTML attribute value (double- or single-quoted) without a regex
// so the surrounding template literal needs no backslash escaping.
function extractHtmlAttr(tag, name) {
  var key = name + '=';
  var at = tag.indexOf(key);
  if (at === -1) { return ''; }
  var quote = tag.charAt(at + key.length);
  if (quote !== '"' && quote !== "'") { return ''; }
  var start = at + key.length + 1;
  var end = tag.indexOf(quote, start);
  if (end === -1) { return ''; }
  return tag.slice(start, end);
}

// A value that lands in HTML text (a rich-text placeholder, a list item).
// Idempotent: an & that already starts a character reference stays as it is,
// so a value that arrives escaped is not escaped twice.
function escapeHtmlText(value) {
  return ${escapeHtmlTextJs('value')};
}

// A value filled into an email HTML body, where it may sit inside an attribute
// (href="{{url}}"): quotes too. Idempotent like escapeHtmlText.
function escapeHtmlValue(value) {
  return ${escapeHtmlValueJs('value')};
}

// A value placed in text that is not HTML (a subject, an SMS or toast
// message): the character references it arrived with (the lifecycle token
// scripts escape theirs) are read back as characters, and line breaks are
// taken out — after the read-back, so an encoded line break goes too.
function plainTextValue(value) {
  return value.replace(/&(amp|lt|gt|quot|apos|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/g, function(m, ref) {
    if (ref === 'amp') return '&';
    if (ref === 'lt') return '<';
    if (ref === 'gt') return '>';
    if (ref === 'quot') return '"';
    if (ref === 'apos') return "'";
    var code = ref.charAt(1) === 'x' || ref.charAt(1) === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  }).replace(/[\\r\\n]+/g, ' ');
}

// Sentinel for a page-context template token ({{urlDifferentiator}} /
// {{Current Page Entity.id}}) that could not be resolved at execution time
// (no dynamic-route parameter reachable — e.g. the workflow fired on a
// non-details page). finalizeResolvedConfig turns this into a validation
// error on data-node filters and into null everywhere else, so the literal
// token text never reaches SQL.
var UNRESOLVED_ROUTE_PARAM = '__TQ_UNRESOLVED_ROUTE_PARAM__';

// Deployed node configs regularly carry literal {{...}} template tokens that
// only the page runtime can resolve: {{state.X}} (trigger-time state
// snapshot), {{urlDifferentiator}} / {{Current Page Entity.id}} /
// {{page.entityId}} (the details page's dynamic-route parameter) and
// {{Current User.id}} (the GlobalContext-bridged authenticated user). No
// other substitution site exists in the generated app, so without this the
// literal token string reaches SQL. Only whole-string tokens are resolved —
// JS-expression tokens ({{state.a === 'b' ? ...}}) are left untouched.
function resolveTemplateTokenString(value, context) {
  if (typeof value !== 'string') return { matched: false };
  var m = value.match(/^\\{\\{\\s*([^{}]+?)\\s*\\}\\}$/);
  if (!m) return { matched: false };
  var token = m[1];
  if (token.indexOf('state.') === 0) {
    var statePath = token.slice(6).split('.');
    for (var si = 0; si < statePath.length; si++) {
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(statePath[si])) return { matched: false };
    }
    var stateCursor = context && context.__stateValues;
    for (var sj = 0; sj < statePath.length && stateCursor !== null && stateCursor !== undefined; sj++) {
      stateCursor = stateCursor[statePath[sj]];
    }
    return { matched: true, value: stateCursor === undefined ? null : stateCursor };
  }
  if (token === 'urlDifferentiator' || token === 'Current Page Entity.id' || token === 'page.entityId') {
    var routeParams = context && context.__routeParams;
    // The page's declared dynamic-route attribute wins; 'id' is the fallback
    // for workflows attached to shared components (e.g. Navigation) rendered
    // on a details page, which have no __dynamicRouteParam of their own.
    var routeParamKey = (context && context.__dynamicRouteParam) || 'id';
    if (routeParams && routeParams[routeParamKey] !== undefined && routeParams[routeParamKey] !== null && routeParams[routeParamKey] !== '') {
      var paramValue = routeParams[routeParamKey];
      return { matched: true, value: Array.isArray(paramValue) ? paramValue[0] : paramValue };
    }
    return { matched: true, value: UNRESOLVED_ROUTE_PARAM };
  }
  var userField = currentUserTokenField(token);
  if (userField) {
    // On the server the visitor is the SESSION's user, never one the request
    // describes: a server route fills these reserved keys from the session
    // cookie (empty for a guest) before any node resolves — see
    // bindSessionIdentity in the server runtime.
    if (context && Object.prototype.hasOwnProperty.call(context, '__sessionUserId')) {
      return { matched: true, value: sessionUserField(context, userField) };
    }
    if (userField !== 'id') return { matched: false };
    var currentUser = context && context.__stateValues && context.__stateValues.currentUser;
    var userId = currentUser && typeof currentUser === 'object' ? currentUser.id : undefined;
    return { matched: true, value: userId === undefined ? null : userId };
  }
  return { matched: false };
}

// 'id' for {{Current User.id}} / {{currentUser.id}}, the field for any other
// {{Current User.<field>}}; null for every other token.
function currentUserTokenField(token) {
  var m = /^(?:Current User|currentUser)\\.([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(token);
  return m ? m[1] : null;
}

function sessionUserField(context, field) {
  var value;
  if (field === 'id') value = context.__sessionUserId;
  else if (field === 'role') value = context.__sessionRole;
  else {
    var user = context.__sessionUser;
    value = user && typeof user === 'object' && Object.prototype.hasOwnProperty.call(user, field) ? user[field] : undefined;
  }
  return value === undefined ? null : value;
}

// Fills flat {{key}} merge tokens in a component-bodied email node's body/subject
// from its (already-resolved) templateParams. Unknown tokens are left verbatim so
// unrelated {{...}} (e.g. a campaign CustomerData {{name}}) is never blanked.
// Every value is escaped where it is filled in (it may come from the visitor —
// a form field, page state — or from a record a visitor once wrote), so only
// the author's template is HTML; asText (a subject, a header) takes its line
// breaks out instead. A value that must be markup goes through a list block.
// Expands each \`<!--tq:each KEY-->…{{field}}…<!--/tq:each-->\` block (emitted by
// the email serializer for a builder array mapper) by repeating the inner body
// once per row of lists[KEY], substituting each row's {{field}} with the
// HTML-escaped item value. Unknown per-row tokens are left verbatim so the flat
// page-level fill can still resolve them (e.g. {{companyName}} inside a row). Runs
// BEFORE the flat token replace. No-op when there is no such block.
// PAIRED EDIT: GUI order-side-effects-helper.ts EXPAND_LIST_BLOCKS_JS + worker
// adapters/email/_bridge.ts. Keep in sync.
function expandListBlocks(text, lists) {
  if (typeof text !== 'string' || text.indexOf('<!--tq:each') === -1) return text;
  function escRow(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  return text.replace(/<!--tq:each\\s+([\\w.-]+)\\s*-->([\\s\\S]*?)<!--\\/tq:each-->/g, function(m, key, body) {
    var rows = lists && lists[key];
    if (!Array.isArray(rows)) return '';
    var out = '';
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r] || {};
      out += body.replace(/\\{\\{\\s*([\\w.-]+)\\s*\\}\\}/g, function(mm, field) {
        return (row && Object.prototype.hasOwnProperty.call(row, field) && row[field] != null) ? escRow(row[field]) : mm;
      });
    }
    return out;
  });
}

${TRUSTED_HTML_RUNTIME_CODE}
function applyTemplateParams(text, params, asText) {
  if (typeof text !== 'string' || !Array.isArray(params)) return text;
  var map = {};
  for (var i = 0; i < params.length; i++) {
    var p = params[i];
    if (p && typeof p.key === 'string') {
      // Keep the raw value type: array values feed expandListBlocks (loop rows);
      // scalars are stringified in the flat replace below.
      map[p.key] = p.value;
    }
  }
  // The products list is built here from its lines, never taken as handed over.
  if (Array.isArray(map.${PRODUCTS_ROWS_PARAM}) && Object.prototype.hasOwnProperty.call(map, '${PRODUCTS_LIST_PARAM}')) {
    map.${PRODUCTS_LIST_PARAM} = renderProductsListHtml(map.${PRODUCTS_ROWS_PARAM});
  }
  var expanded = expandListBlocks(text, map);
  return expanded.replace(/\\{\\{\\s*([\\w.-]+)\\s*\\}\\}/g, function(m, key) {
    if (!Object.prototype.hasOwnProperty.call(map, key)) return m;
    var v = map[key];
    if (v === null || v === undefined) return '';
    if (asText) return plainTextValue(String(v));
    return isTrustedHtml(v) ? String(v) : escapeHtmlValue(String(v));
  });
}

// Post-resolution pass over a node's resolved config. Data-node filters whose
// value is an unresolved route-param sentinel become a hard validation error
// (surfaced through the workflow error handler) — sending them on would query
// 'WHERE id = <literal token>'. Everywhere else the sentinel degrades to null
// (e.g. a columnMapping loses attribution but the write survives).
function finalizeResolvedConfig(nodeType, config) {
  var isDataNode = typeof nodeType === 'string' && nodeType.indexOf('data-') === 0;
  var error = null;
  // A config value may be a live element (a trigger's target handed to a
  // custom-js node) or an object that refers back to itself: walking into a
  // DOM node follows its React fibers forever (a page's every element-bound
  // behavior died with "Maximum call stack size exceeded"). Elements are
  // left as they are; an object is walked once.
  var seen = typeof WeakSet === 'function' ? new WeakSet() : null;
  function walk(obj, insideFilters) {
    if (!obj || typeof obj !== 'object') return;
    if (typeof obj.nodeType === 'number' && typeof obj.nodeName === 'string') return;
    if (seen) {
      if (seen.has(obj)) return;
      seen.add(obj);
    }
    if (Array.isArray(obj)) {
      for (var ai = 0; ai < obj.length; ai++) walk(obj[ai], insideFilters);
      return;
    }
    var keys = Object.keys(obj);
    for (var ki = 0; ki < keys.length; ki++) {
      var k = keys[ki];
      var v = obj[k];
      if (v === UNRESOLVED_ROUTE_PARAM) {
        if (isDataNode && insideFilters && !error) {
          var column = obj.column || obj.source || obj.field || k;
          error = 'Filter on "' + column + '" requires the page id ({{urlDifferentiator}}), which is not available in this context';
        }
        obj[k] = null;
      } else if (v && typeof v === 'object') {
        walk(v, insideFilters || k === 'filters');
      }
    }
  }
  walk(config, false);

  // BACKSTOP: a data-node FILTER value that STILL holds a literal {{…}} token
  // after resolution is an unresolvable template — a JS expression, an embedded
  // token, or an unknown root the runtime never substitutes (run d9a24741:
  // "{{state.filterDateEnd || '2099-12-31'}} 23:59:59" and
  // "{{Current Page Entity.guest_id}}"). Left alone it reaches SQL as literal
  // text and breaks the query. For a READ (data-select / data-count) DROP the
  // clause — the optional-filter idiom degrades to "no filter" (more rows, never
  // a crash). For a WRITE the filter scopes the mutation, so an unscoped/partial
  // filter is unsafe → surface a validation error (same posture as the
  // route-param sentinel above).
  if (isDataNode && config && Array.isArray(config.filters)) {
    var isReadNode = nodeType === 'data-select' || nodeType === 'data-count';
    var keptFilters = [];
    for (var fi = 0; fi < config.filters.length; fi++) {
      var filt = config.filters[fi];
      var fval = filt && typeof filt === 'object'
        ? (filt.value !== undefined ? filt.value : filt.destination)
        : undefined;
      if (typeof fval === 'string' && /\\{\\{[\\s\\S]*?\\}\\}/.test(fval)) {
        if (!isReadNode && !error) {
          var fcol = (filt && (filt.column || filt.field || filt.source)) || 'filter';
          error = 'Filter on "' + fcol + '" carries an unresolved template ({{…}}) and cannot safely scope this write';
        }
        continue; // drop the unresolvable clause
      }
      keptFilters.push(filt);
    }
    config.filters = keptFilters;
  }

  // BACKSTOP for WRITES: a columnMapping whose resolved value is STILL a whole
  // {{…}} token would insert the literal token text into the column. Run
  // 02783f65 declared state defaults of '{{url.character_id}}' and
  // '{{url.event_id}}' — a token vocabulary that does not exist — and both fed
  // event_responses.event_id / .character_id (both uuid) through a state-get,
  // so every Accept / Decline / Tentative died on Postgres 22P02.
  //
  // Deliberately stricter than the filters rule above: only a WHOLE-string
  // token counts. An embedded '{{' inside longer prose is text a user may have
  // legitimately typed into a form; a value that is nothing but a moustache is
  // unambiguously an unresolved token.
  //
  // Erroring (rather than nulling) matches the write posture above: the column
  // may be a NOT NULL foreign key, so dropping it trades 22P02 for a constraint
  // violation. The error surfaces through the workflow error handler with the
  // column named, instead of a driver-level failure nobody can attribute.
  if (isDataNode && config && Array.isArray(config.columnMappings)) {
    for (var ci = 0; ci < config.columnMappings.length; ci++) {
      var mapping = config.columnMappings[ci];
      if (!mapping || typeof mapping !== 'object') continue;
      var mval = mapping.value;
      if (typeof mval === 'string' && /^\\s*\\{\\{[\\s\\S]*\\}\\}\\s*$/.test(mval)) {
        if (!error) {
          error =
            'Column "' + (mapping.column || 'unknown') +
            '" would be written the unresolved template ' + mval.trim() +
            ' as literal text. That token resolves nowhere at runtime.';
        }
      }
    }
  }

  return error;
}

// Scalar config values are normally just secret-resolved. Rich-text strings
// (email bodies) additionally need their inline context placeholders resolved,
// and whole-string {{...}} template tokens resolve against the page context.
function resolveScalarValue(value, context, key) {
  var tokenResolution = resolveTemplateTokenString(value, context);
  if (tokenResolution.matched) {
    return tokenResolution.value;
  }
  if (typeof value === 'string' && value.indexOf('context-value-inline') !== -1) {
    return resolveRichTextContext(value, context, key === 'subject' || key === 'message');
  }
  return resolveSecret(value, context);
}

function resolveConfig(config, context) {
  if (!config || typeof config !== 'object') return config;
  const resolved = {};
  const keys = Object.keys(config);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const val = config[key];
    if (Array.isArray(val)) {
      let hasCtx = false;
      for (let j = 0; j < val.length; j++) {
        if (val[j] && typeof val[j] === 'object' && (val[j].type === 'workflowContext' || val[j].type === 'ctx')) {
          hasCtx = true;
          break;
        }
      }
      if (hasCtx) {
        resolved[key] = val.map(function(item) {
          if (item && typeof item === 'object' && item.type === 'workflowContext') {
            return resolveContextRef(item, context);
          }
          if (item && typeof item === 'object' && item.type === 'ctx') {
            return resolveCtxRef(item, context);
          }
          if (isSecretRef(item)) {
            return resolveSecret(item, context);
          }
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            return resolveConfig(item, context);
          }
          return resolveScalarValue(item, context);
        });
      } else {
        resolved[key] = val.map(function(item) {
          if (isSecretRef(item)) {
            return resolveSecret(item, context);
          }
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            return resolveConfig(item, context);
          }
          return resolveScalarValue(item, context);
        });
      }
    } else if (val && typeof val === 'object' && val.type === 'workflowContext') {
      resolved[key] = resolveContextRef(val, context);
    } else if (val && typeof val === 'object' && val.type === 'ctx') {
      resolved[key] = resolveCtxRef(val, context);
    } else if (isSecretRef(val)) {
      resolved[key] = resolveSecret(val, context);
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      resolved[key] = resolveConfig(val, context);
    } else {
      resolved[key] = resolveScalarValue(val, context, key);
    }
  }
  // Component-bodied email nodes carry their merge values as \`templateParams\`
  // and their body/subject as \`{{token}}\` templates. Filling them HERE — the one
  // function every execution path funnels a node config through — is what makes
  // the fill unmissable.
  //
  // It used to be pasted at the individual call sites instead, and it was only
  // ever pasted at three of the sixteen: the client executor, and the loop-body
  // + main loops of the cron/webhook route. The MAIN loop of
  // \`generateServerSegmentAPIRoute\` — which is where every ordinary page
  // workflow's email node actually executes — never had it, so withdrawal
  // confirmations, withdrawal owner notifications, review notifications,
  // order notifications and the password-reset email all shipped with their
  // tokens verbatim: literal "{{customerName}}" in the body, "{{orderNumber}}"
  // in the subject, and \`href="{{resetUrl}}"\` on the reset button (an invalid
  // relative URL, which mail clients drop — so the button had no link at all).
  // The abandoned-cart reminder was the only one that worked, because its send
  // node sits inside a loop body AND on a cron route: the two paths that had
  // the paste.
  //
  // Runs after resolution on purpose: \`templateParams[].value\` is itself a
  // workflow-context ref that the loop above has just resolved.
  //
  // The language is chosen first, for the same reason: a customer email carries
  // one copy per project language, and the copy has to be picked before its
  // tokens are filled.
  applyLocalizedEmailTemplate(resolved, context);
  if (Array.isArray(resolved.templateParams)) {
    if (typeof resolved.body === 'string') {
      resolved.body = applyTemplateParams(resolved.body, resolved.templateParams);
    }
    if (typeof resolved.subject === 'string') {
      resolved.subject = applyTemplateParams(resolved.subject, resolved.templateParams, true);
    }
  }
  return resolved;
}

// The config fields a node compiles as code, and the mode fields that decide
// whether an if / switch compiles its condition. Only the text the author
// wrote may be: a field bound to a value — a {{…}} token, a context value, a
// secret, an inserted chip — is dropped from the resolved config, so the node
// runs its default (transform-array hands the item on as it is, a custom-JS
// step runs nothing, a condition compares as it does by default) and no
// request, webhook body or stored value ever becomes code. Every path that
// runs a node resolves its config through resolveNodeConfig: the client
// executor and the custom nodes it runs (in the browser, or in process inside
// a cron, webhook or automation route), and every loop of the segment, cron,
// webhook and automation routes.
var AUTHORED_ONLY_FIELDS = {
  'general-custom-js': ['code'],
  'transform-array': ['expression', 'mapExpression', 'filterExpression', 'reduceExpression', 'findExpression', 'sortExpression', 'includesExpression'],
  'general-if-statement': ['conditionType'],
  'general-switch': ['comparisonMode']
};

// Text the author wrote, taken as it is: no inserted chip, not a whole {{…}}
// token, not a secret reference.
function isAuthoredText(value) {
  return typeof value === 'string' &&
    value.indexOf('context-value-inline') === -1 &&
    !/^\\s*\\{\\{[\\s\\S]*\\}\\}\\s*$/.test(value) &&
    value.indexOf('WORKFLOW_SECRET_') !== 0 &&
    value.indexOf('teleporthq.secrets.') !== 0;
}

// A node's config resolved for its handler (resolveConfig), with its code and
// mode fields only as the author wrote them.
function resolveNodeConfig(node, context) {
  var authored = node ? node.config : undefined;
  var resolved = resolveConfig(authored, context);
  var fields = node ? AUTHORED_ONLY_FIELDS[node.type] : null;
  if (!fields || !authored || typeof authored !== 'object' || !resolved || typeof resolved !== 'object') {
    return resolved;
  }
  for (var i = 0; i < fields.length; i++) {
    var field = fields[i];
    if (authored[field] === undefined) continue;
    if (isAuthoredText(authored[field])) {
      resolved[field] = authored[field];
    } else {
      delete resolved[field];
    }
  }
  return resolved;
}

// Only the expression the AUTHOR wrote is ever compiled, and only once. Every
// context chip in it (an inline chip of the rich-text input, a reference part
// of a parts array) is handed to the compiled function as a named argument —
// \`value > <chip max>\` runs as \`value > __tqv0\` with the chip's value passed
// in as \`__tqv0\` — so a value from the context is data, never code, and
// request text cannot run on the server (nor stored data in a visitor's
// browser). A chip the author wrote inside quotes (\`value === '<chip>'\`) is
// passed as a string. A condition that IS a reference, a whole {{…}} token or a
// secret has no code of the author's in it: its value is read as data, by its
// truth. \`authored\` is the node's config as written.
var WHOLE_TEMPLATE_TOKEN = /^\\{\\{\\s*[^{}]+?\\s*\\}\\}$/;

function authoredExpressionParts(authored) {
  if (typeof authored === 'string') {
    if (WHOLE_TEMPLATE_TOKEN.test(authored.trim())) return null;
    if (authored.indexOf('WORKFLOW_SECRET_') === 0 || authored.indexOf('teleporthq.secrets.') === 0) return null;
    return authored.indexOf('context-value-inline') === -1 ? [authored] : splitRichTextChips(authored);
  }
  if (Array.isArray(authored)) {
    return authored.map(function(item) {
      if (item && typeof item === 'object' && (item.type === 'workflowContext' || item.type === 'ctx')) {
        return { chip: item };
      }
      return item === null || item === undefined ? '' : String(item);
    });
  }
  return null;
}

// The compiled expression reads \`process\`, \`globalThis\` and \`global\` from
// this shadow (teleport-shared author-code-shadow.ts): no platform secret.
${AuthorCodeShadow.generateAuthorCodeShadowSource()}

var __compiledExpressions = new Map();

function compileExpression(parts, argNames) {
  var text = '';
  var chips = [];
  var pending = parts.slice();
  for (var i = 0; i < pending.length; i++) {
    var part = pending[i];
    if (typeof part === 'string') { text += part; continue; }
    var quote = text.charAt(text.length - 1);
    var next = pending[i + 1];
    var quoted = (quote === '"' || quote === "'" || quote === '\`') && typeof next === 'string' && next.charAt(0) === quote;
    if (quoted) {
      text = text.slice(0, -1);
      pending[i + 1] = next.slice(1);
    }
    text += '__tqv' + chips.length;
    chips.push({ ref: part.chip, quoted: quoted });
  }
  var names = argNames.slice();
  for (var c = 0; c < chips.length; c++) names.push('__tqv' + c);
  var shadow = __tqAuthorShadow(names);
  var key = names.join(',') + '\\n' + text;
  if (!__compiledExpressions.has(key)) {
    var fn = null;
    try { fn = Function.apply(null, names.concat(shadow.names, ['return (' + text + ')'])); } catch (e) { fn = null; }
    __compiledExpressions.set(key, fn);
  }
  return { fn: __compiledExpressions.get(key), chips: chips, shadow: shadow.values };
}

// The truth of a value read as data: a string reads as the word or number it
// spells ('false', '0', '' and 'null' are false), anything else by JS truth.
function truthOf(value) {
  if (typeof value === 'string') {
    var text = value.trim().toLowerCase();
    if (text === '' || text === 'false' || text === 'null' || text === 'undefined' || text === 'nan') return false;
    if (text === 'true') return true;
    var number = Number(text);
    return isNaN(number) ? true : number !== 0;
  }
  return !!value;
}

function chipValue(ref, context) {
  if (!ref) return undefined;
  return ref.type === 'ctx' ? resolveCtxRef(ref, context) : resolveContextRef(ref, context);
}

// The one chip a condition consists of, when the rest of it is only blank
// text or the editor's markup around it (\`<p>\`, \`&nbsp;\`); null otherwise.
function soleChip(parts) {
  var chip = null;
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (typeof part === 'string') {
      if (part.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() !== '') return null;
    } else if (chip) {
      return null;
    } else {
      chip = part;
    }
  }
  return chip;
}

function runExpression(authored, resolved, argNames, args, context) {
  var parts = authoredExpressionParts(authored);
  if (!parts) return truthOf(resolved);
  // A condition that is only a chip is a value, read by the word it spells
  // ('false', '0' and '' are false), as a whole {{…}} token is.
  var only = soleChip(parts);
  if (only) return truthOf(chipValue(only.chip, context));
  var compiled = compileExpression(parts, argNames);
  if (!compiled.fn) return false;
  var values = args.slice();
  for (var c = 0; c < compiled.chips.length; c++) {
    var chip = compiled.chips[c];
    var value = chipValue(chip.ref, context);
    values.push(chip.quoted ? (value === null || value === undefined ? '' : String(value)) : value);
  }
  try { return !!compiled.fn.apply(null, values.concat(compiled.shadow)); }
  catch (e) { return false; }
}

// The mode a condition runs in (an if's conditionType, a switch's
// comparisonMode), as the author wrote it. A mode bound to a value — a {{…}}
// token, a context value, a secret, an inserted chip — is no mode: request text
// can never switch a step into compiling its expression.
function authoredMode(value) {
  return isAuthoredText(value) ? value : '';
}

function evaluateCondition(config, context, authoredConfig) {
  const written = arguments.length > 2 ? (authoredConfig || {}) : config;
  const condType = authoredMode(written.conditionType) || 'simple-comparison';
  if (condType === 'expression') {
    const cond = resolveValue(config.condition, context);
    // Callers pass the node's config as written; a caller that has only one
    // config hands that one, whose condition is then its own text.
    const authored = arguments.length > 2 ? (authoredConfig || {}).condition : config.condition;
    return runExpression(authored, cond, ['context'], [context], context);
  }
  if (condType === 'multiple-conditions') {
    const conditions = config.conditions || [];
    const logic = config.logicOperator || 'AND';
    const results = conditions.map(function(c) { return evaluateSingleComparison(c, context); });
    return logic === 'AND' ? results.every(Boolean) : results.some(Boolean);
  }
  return evaluateSingleComparison(config, context);
}

// The id of the case a switch node takes, 'default' when none matches.
// \`authoredConfig\` is the node's config as written (see runExpression): in
// expression mode only an authored case condition is compiled, with the switch
// value handed in as \`value\`.
function matchSwitchCase(authoredConfig, resolvedConfig, context) {
  var switchVal = resolveValue(resolvedConfig.switchValue, context);
  var cases = resolvedConfig.cases || [];
  var authoredCases = authoredConfig && Array.isArray(authoredConfig.cases) ? authoredConfig.cases : [];
  for (var i = 0; i < cases.length; i++) {
    var caseVal = resolveValue(cases[i].condition, context);
    if (authoredMode((authoredConfig || resolvedConfig).comparisonMode) === 'expression') {
      var authored = authoredCases[i] && typeof authoredCases[i] === 'object' ? authoredCases[i].condition : undefined;
      if (runExpression(authored, caseVal, ['value', 'context'], [switchVal, context], context)) return cases[i].id;
    } else if (switchVal === caseVal) {
      return cases[i].id;
    }
  }
  return 'default';
}

function coerceForComparison(a, b) {
  if (typeof a === 'boolean' && typeof b === 'string') {
    if (b === 'true') return [a, true];
    if (b === 'false') return [a, false];
  }
  if (typeof b === 'boolean' && typeof a === 'string') {
    if (a === 'true') return [true, b];
    if (a === 'false') return [false, b];
  }
  if (typeof a === 'number' && typeof b === 'string') {
    var n = Number(b);
    if (!isNaN(n)) return [a, n];
  }
  if (typeof b === 'number' && typeof a === 'string') {
    var m = Number(a);
    if (!isNaN(m)) return [m, b];
  }
  return [a, b];
}

// Several producers cannot type their output and emit booleans as the strings
// "true"/"false": the evaluate-auth custom-js, text inputs in the inspector,
// form fields. coerceForComparison and is-true/is-false already read those as
// booleans, so truthiness must agree — under a plain double-negation the
// string "false" is TRUTHY, which let an is-truthy gate on isLoggedIn admit
// every visitor (see is-logged-in-gate.ts).
function isStringifiedBoolean(value) {
  return value === 'true' || value === 'false';
}

// The operator vocabulary is written by THREE producers that never agreed on
// a spelling: the worker canonicalizes to snake_case (is_not_empty,
// greater_than), the GUI editor emits camelCase named forms (startsWith,
// notContains), and this runtime historically implemented only the hyphenated
// forms. Unknown spellings used to fall through to the default 'left == right'
// branch, which INVERTS unary semantics (is_not_empty compared the value
// against undefined). Normalizing camelCase and snake_case to the canonical
// hyphenated form here makes every producer's config executable.
function normalizeComparisonOperator(op) {
  if (typeof op !== 'string' || op === '') return 'equals';
  return op
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
}

// The editor's templates write a comparison's sides as leftOperand /
// rightOperand; everything else writes leftValue / rightValue.
function comparisonSide(config, valueKey, operandKey) {
  return config[valueKey] !== undefined ? config[valueKey] : config[operandKey];
}

function evaluateSingleComparison(config, context) {
  var rawLeft = resolveValue(comparisonSide(config, 'leftValue', 'leftOperand'), context);
  var rawRight = resolveValue(comparisonSide(config, 'rightValue', 'rightOperand'), context);
  const op = normalizeComparisonOperator(config.operator || 'equals');
  var isUnary = op === 'is-empty' || op === 'is-not-empty' || op === 'is-truthy' || op === 'is-falsy' ||
    op === 'is-null' || op === 'is-not-null' || op === 'is-true' || op === 'is-false';
  var pair = isUnary ? [rawLeft, rawRight] : coerceForComparison(rawLeft, rawRight);
  var left = pair[0];
  var right = pair[1];
  switch (op) {
    case '===': return left === right;
    case '!==': return left !== right;
    case '=': case '==': case 'equals': return left == right;
    case '!=': case 'not-equals': return left != right;
    case '>': case 'greater-than': return left > right;
    case '<': case 'less-than': return left < right;
    case '>=': case 'greater-than-or-equal': return left >= right;
    case '<=': case 'less-than-or-equal': return left <= right;
    case 'contains': return String(left).includes(String(right));
    case 'not-contains': case 'does-not-contain': return !String(left).includes(String(right));
    case 'starts-with': return String(left).startsWith(String(right));
    case 'ends-with': return String(left).endsWith(String(right));
    case 'is-empty': return left === '' || left === null || left === undefined || (Array.isArray(left) && left.length === 0);
    case 'is-not-empty': return left !== '' && left !== null && left !== undefined && !(Array.isArray(left) && left.length === 0);
    case 'is-null': return left === null || left === undefined;
    case 'is-not-null': return left !== null && left !== undefined;
    case 'is-true': return left === true || left === 'true';
    case 'is-false': return left === false || left === 'false';
    case 'is-truthy': return isStringifiedBoolean(left) ? left === 'true' : !!left;
    case 'is-falsy': return isStringifiedBoolean(left) ? left === 'false' : !left;
    case 'matches-regex': try { return new RegExp(String(right)).test(String(left)); } catch(e) { return false; }
    default:
      console.warn('[workflow] Unknown comparison operator "' + config.operator + '" — falling back to loose equality');
      return left == right;
  }
}

async function executeWorkflow(workflowConfig, triggerContext, nodeHandlers, options) {
  options = options || {};
  const context = {};
  // See buildContext — one shared fire-and-forget queue for the whole run.
  context.__pendingNodePromises = [];
  const executionId = Date.now() + '_' + Math.random().toString(36).substr(2, 9);
  context[workflowConfig.triggerNodeId] = triggerContext;
  if (triggerContext && triggerContext.__stateValues) {
    context.__stateValues = triggerContext.__stateValues;
  }
  if (triggerContext && triggerContext.__routeParams) {
    context.__routeParams = triggerContext.__routeParams;
  }
  if (triggerContext && triggerContext.__dynamicRouteParam) {
    context.__dynamicRouteParam = triggerContext.__dynamicRouteParam;
  }
  if (triggerContext && triggerContext.__tpa) {
    context.__tpa = triggerContext.__tpa;
  }
  if (triggerContext && triggerContext.triggerElement) {
    context.triggerElement = triggerContext.triggerElement;
  }
  // The language of the page this run started on, carried to every server
  // segment (the context crosses whole) so a customer email can be sent in it.
  var runLocale = getClientLocale();
  if (runLocale) {
    context.__locale = runLocale;
  }

  const callServerSegment = options.callServerSegment;

  try {
    await executeNodes(workflowConfig.nodes, workflowConfig.edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
  } catch (error) {
    if (error.__skipErrorHandler) {
      return context;
    }
    if (workflowConfig.errorHandlerNodeId && workflowConfig.errorHandlerEdges) {
      const errorContext = {
        error: {
          message: error.message || String(error),
          stack: error.stack || '',
          nodeId: error.nodeId || '',
          nodeType: error.nodeType || '',
          stepNumber: error.stepNumber || 0
        }
      };
      context[workflowConfig.errorHandlerNodeId] = errorContext;
      try {
        await executeNodes(workflowConfig.errorHandlerNodes || [], workflowConfig.errorHandlerEdges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
      } catch (innerErr) {
        console.error('Workflow error handler failed:', innerErr);
      }
    } else {
      throw error;
    }
  }

  return context;
}

function markAllBranchNodes(branchEdges, nodes, edges, parentId, executed) {
  for (let i = 0; i < branchEdges.length; i++) {
    if (branchEdges[i].sourceHandle) {
      collectBranchNodes(branchEdges[i].target, nodes, edges, parentId)
        .forEach(function(bn) { executed[bn.id] = true; });
    }
  }
}

function topoSortNodes(nodes, edges) {
  var nodeMap = {};
  var inDegree = {};
  for (var i = 0; i < nodes.length; i++) {
    nodeMap[nodes[i].id] = nodes[i];
    inDegree[nodes[i].id] = 0;
  }
  for (var j = 0; j < edges.length; j++) {
    if (nodeMap[edges[j].target] && nodeMap[edges[j].source]) {
      inDegree[edges[j].target] = (inDegree[edges[j].target] || 0) + 1;
    }
  }
  var queue = [];
  for (var k = 0; k < nodes.length; k++) {
    if (inDegree[nodes[k].id] === 0) queue.push(nodes[k]);
  }
  queue.sort(function(a, b) { return (a.stepNumber || 0) - (b.stepNumber || 0); });
  var sorted = [];
  while (queue.length > 0) {
    var node = queue.shift();
    sorted.push(node);
    for (var e = 0; e < edges.length; e++) {
      if (edges[e].source === node.id && nodeMap[edges[e].target]) {
        inDegree[edges[e].target]--;
        if (inDegree[edges[e].target] === 0) {
          queue.push(nodeMap[edges[e].target]);
          queue.sort(function(a, b) { return (a.stepNumber || 0) - (b.stepNumber || 0); });
        }
      }
    }
  }
  if (sorted.length < nodes.length) {
    var remaining = nodes.filter(function(n) { return !sorted.some(function(s) { return s.id === n.id; }); });
    remaining.sort(function(a, b) { return (a.stepNumber || 0) - (b.stepNumber || 0); });
    sorted = sorted.concat(remaining);
  }
  return sorted;
}

// Data-category node types. Mirrors DATA_NODE_TYPES in await-result.ts (and in
// teleport-gui's workflow-schema) — PAIRED EDIT.
var __DATA_NODE_TYPES = {
  'data-select': true,
  'data-count': true,
  'data-raw-query': true,
  'data-create-item': true,
  'data-update-item': true,
  'data-delete-item': true
};

// Mirrors NOT_AWAITABLE_SERVER_NODE_TYPES in await-result.ts — PAIRED EDIT.
var __NOT_AWAITABLE_SERVER_NODE_TYPES = {
  'ecommerce-generate-invoice': true
};

// A data node (or a step listed above) the author opted out of awaiting. Only
// an explicit \`false\` opts out, so a config written before the option existed
// keeps awaiting.
function isFireAndForgetNode(node) {
  if (!node || !(__DATA_NODE_TYPES[node.type] || __NOT_AWAITABLE_SERVER_NODE_TYPES[node.type])) return false;
  return !!node.config && node.config.awaitResult === false;
}

// A node the author marked \`continueOnError\`: a failed RESULT ({ success:
// false } / { error }) is published under the node's id like any other result
// instead of aborting the workflow, so a later if-statement can read
// \`success\` and warn. Only an explicit \`true\` opts in. A handler that THROWS
// still aborts — every provider handler reports failure as a result.
function continuesOnError(node) {
  return !!(node && node.config && node.config.continueOnError === true);
}

// Starts a fire-and-forget node and returns a promise that ALWAYS resolves.
// The workflow has already moved on, so a failure here can neither abort it nor
// reach the error handler — it is reported to the console and swallowed, which
// is exactly what "do not await" means.
function startFireAndForgetNode(node, handler, resolvedConfig, context) {
  var label = (node && (node.label || node.type)) || 'node';
  var started;
  try {
    started = Promise.resolve(handler(resolvedConfig, context));
  } catch (syncErr) {
    started = Promise.reject(syncErr);
  }
  return started.then(function(result) {
    if (isFatalNodeResult(result)) {
      console.error('[workflow] "' + label + '" failed (not awaited): ' + fatalNodeResultMessage(result));
    }
  }).catch(function(err) {
    console.error('[workflow] "' + label + '" threw (not awaited):', err);
  });
}

// Keeps every in-flight fire-and-forget promise on the execution context so a
// server route can settle them BEFORE it responds. A serverless function may be
// frozen the moment its response is sent, which would silently drop an
// in-flight write; the visitor still never waits for it, because the client
// dispatches such a segment without awaiting the round trip.
function registerPendingNodePromise(context, promise) {
  if (!context || !promise) return promise;
  if (!context.__pendingNodePromises) context.__pendingNodePromises = [];
  context.__pendingNodePromises.push(promise);
  return promise;
}

async function settlePendingNodePromises(context) {
  if (!context) return;
  // Bounded drain: a settled promise can only enqueue more work through a
  // nested custom node, so a handful of passes is always enough and a runaway
  // producer can never hang the response.
  for (var pass = 0; pass < 5; pass++) {
    var pending = context.__pendingNodePromises;
    if (!pending || pending.length === 0) return;
    // Drained IN PLACE, never by swapping in a fresh array: a parallel branch
    // that is still running holds a reference to this very array (its context
    // is a shallow copy) and must keep landing on the queue the route drains.
    var batch = pending.splice(0, pending.length);
    // Every entry swallows its own rejection (see startFireAndForgetNode), so
    // this can never reject.
    await Promise.all(batch);
  }
}

// A node result signals failure either through the legacy string contract
// ({ error: '...' } / { success: false }) or through the AI-node contract
// ({ error: true, message, code } — provider/auth failures). Both must halt
// the workflow; treating error:true as success used to let the pipeline limp
// into downstream NOT NULL violations. A result that says success: true is
// the node's own verdict: an email node that reached some of its recipients
// reports success with the refused addresses under error, and goes on.
function isFatalNodeResult(result) {
  if (!result) return false;
  if (result.success === true) return false;
  return result.success === false ||
    (typeof result.error === 'string' && result.error) ||
    result.error === true;
}

function fatalNodeResultMessage(result) {
  if (typeof result.error === 'string' && result.error) return result.error;
  if (typeof result.message === 'string' && result.message) return result.message;
  return 'Node execution failed';
}

async function executeNodes(nodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId) {
  const executed = {};
  const sortedNodes = topoSortNodes(nodes, edges);

  for (let i = 0; i < sortedNodes.length; i++) {
    const node = sortedNodes[i];
    if (executed[node.id]) continue;
    // Skip nodes that were marked as belonging to a non-taken branch
    // by the segment executor after a cross-boundary if-statement
    if (context.__skippedNodes && context.__skippedNodes[node.id]) {
      executed[node.id] = true;
      continue;
    }

    const resolvedConfig = resolveNodeConfig(node, context);

    try {
      const configError = finalizeResolvedConfig(node.type, resolvedConfig);
      if (configError) {
        throw new Error(configError);
      }

      // NOTE: the component-bodied email fill used to live here. It now runs
      // inside resolveConfig itself, so every execution path gets it exactly
      // once — see the comment there.

      if (node.type === 'general-if-statement') {
        const condResult = evaluateCondition(resolvedConfig, context, node.config);
        context[node.id] = { result: condResult };
        executed[node.id] = true;

        const ifEdges = edges.filter(function(e) { return e.source === node.id; });
        const branchHandle = condResult ? 'true' : 'false';
        const branchEdge = ifEdges.find(function(e) { return e.sourceHandle === branchHandle; });
        if (branchEdge) {
          const branchNodes = collectBranchNodes(branchEdge.target, nodes, edges, node.id);
          await executeNodes(branchNodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
        }
        markAllBranchNodes(ifEdges, nodes, edges, node.id, executed);
        context.__previousNodeResult = context[node.id];
        continue;
      }

      if (node.type === 'general-switch') {
        const matchedCase = matchSwitchCase(node.config, resolvedConfig, context);
        context[node.id] = { matchedCase: matchedCase };
        executed[node.id] = true;

        const switchEdges = edges.filter(function(e) { return e.source === node.id; });
        const matchedEdge = switchEdges.find(function(e) {
          return (e.sourceHandle === 'switch' && e.data && e.data.caseId === matchedCase) ||
                 (matchedCase === 'default' && e.sourceHandle === 'default');
        });
        if (matchedEdge) {
          const caseBranchNodes = collectBranchNodes(matchedEdge.target, nodes, edges, node.id);
          await executeNodes(caseBranchNodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
        }
        markAllBranchNodes(switchEdges, nodes, edges, node.id, executed);
        context.__previousNodeResult = context[node.id];
        continue;
      }

      if (node.type === 'general-loop') {
        await executeLoop(node, resolvedConfig, nodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
        executed[node.id] = true;
        getLoopBodyNodeIds(node.id, edges).forEach(function(bid) { executed[bid] = true; });
        context.__previousNodeResult = context[node.id];
        continue;
      }

      if (node.type === 'general-parallel') {
        await executeParallel(node, resolvedConfig, nodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
        executed[node.id] = true;
        context.__previousNodeResult = context[node.id];
        continue;
      }

      if (isStreamingAINode(node, resolvedConfig)) {
        const streamEdges = edges.filter(function(e) { return e.source === node.id; });
        const onStreamEdge = streamEdges.find(function(e) { return e.sourceHandle === 'on-stream'; });
        const onEndEdge = streamEdges.find(function(e) { return e.sourceHandle === 'on-end'; });
        const onStreamNodes = onStreamEdge ? collectBranchNodes(onStreamEdge.target, nodes, edges, node.id) : [];
        const onEndNodes = onEndEdge ? collectBranchNodes(onEndEdge.target, nodes, edges, node.id) : [];

        const streamHandler = nodeHandlers[node.type];
        if (streamHandler) {
          const streamResult = await streamHandler(resolvedConfig, context, async function(chunkData) {
            context[node.id] = chunkData;
            if (onStreamNodes.length > 0) {
              await executeNodes(onStreamNodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
            }
          });
          if (isFatalNodeResult(streamResult) && !continuesOnError(node)) {
            throw new Error(fatalNodeResultMessage(streamResult));
          }
          context[node.id] = streamResult;

          if (onEndNodes.length > 0) {
            await executeNodes(onEndNodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId);
          }
        }

        executed[node.id] = true;
        markAllBranchNodes(streamEdges, nodes, edges, node.id, executed);
        context.__previousNodeResult = context[node.id];
        continue;
      }

      const handler = nodeHandlers[node.type];
      if (!handler) {
        console.warn('No handler for node type: ' + node.type);
        continue;
      }

      if (isFireAndForgetNode(node)) {
        registerPendingNodePromise(
          context,
          startFireAndForgetNode(node, handler, resolvedConfig, context)
        );
        // The workflow never waits for this query, so it has no value to
        // publish: downstream references resolve to null rather than to a
        // half-finished or stale result.
        context[node.id] = null;
        executed[node.id] = true;
        context.__previousNodeResult = null;
        continue;
      }

      let result = await handler(resolvedConfig, context);

      if (result && result.__customNode && result.customNodeId && workflowConfig.customNodes) {
        const customNodeFn = workflowConfig.customNodes[result.customNodeId];
        if (customNodeFn) {
          var savedCustomNodeIds = context.__customNodeIds;
          var savedIsInsideCustomNode = context.__isInsideCustomNode;
          var savedPreviousNodeResult = context.__previousNodeResult;
          result = await customNodeFn(context, result.parameters || {}, nodeHandlers);
          context.__customNodeIds = savedCustomNodeIds;
          context.__isInsideCustomNode = savedIsInsideCustomNode;
          context.__previousNodeResult = savedPreviousNodeResult;
        }
      }

      if (result && result.__earlyResponse) {
        context[node.id] = result;
        var earlyErr = new Error((result.__earlyResponse.body && result.__earlyResponse.body.message) || 'Early response');
        earlyErr.__earlyResponse = result.__earlyResponse;
        earlyErr.__skipErrorHandler = true;
        throw earlyErr;
      }

      if (isFatalNodeResult(result) && !continuesOnError(node)) {
        throw new Error(fatalNodeResultMessage(result));
      }

      context[node.id] = result;
      executed[node.id] = true;
      context.__previousNodeResult = result;

      if (result && result.__terminal) {
        return;
      }
    } catch (err) {
      if (err.__skipErrorHandler) throw err;
      const wfError = new Error(err.message || String(err));
      wfError.nodeId = node.id;
      wfError.nodeType = node.type;
      wfError.stepNumber = node.stepNumber;
      if (err.__earlyResponse) {
        wfError.__earlyResponse = err.__earlyResponse;
        wfError.__skipErrorHandler = true;
      }
      throw wfError;
    }
  }
}

async function executeLoop(loopNode, config, allNodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId) {
  const loopType = config.loopType || 'forEach';
  const bodyNodeIds = getLoopBodyNodeIds(loopNode.id, edges);
  const bodyNodes = allNodes.filter(function(n) { return bodyNodeIds.indexOf(n.id) >= 0; });
  const results = [];

  // Track this loop's body scope so general-custom-js (and any handler that
  // consults the scope stack) can build the params / innerParams arrays the
  // workflow editor advertises. Stored as { loopNodeId, bodyNodeIds: {id:true} }
  // so the consuming handler can use a simple membership check.
  const bodyNodeIdsMap = {};
  for (let bi = 0; bi < bodyNodeIds.length; bi++) {
    bodyNodeIdsMap[bodyNodeIds[bi]] = true;
  }
  if (!context.__loopScopeStack) context.__loopScopeStack = [];
  context.__loopScopeStack.push({ loopNodeId: loopNode.id, bodyNodeIds: bodyNodeIdsMap });
  // Persistent registry of every loop scaffold node id we've ever entered.
  // After an inner loop completes its scaffold value remains in context;
  // siblings need to recognise it as scaffolding (not data) when building
  // params / innerParams.
  if (!context.__loopNodeIds) context.__loopNodeIds = {};
  context.__loopNodeIds[loopNode.id] = true;

  try {
  if (loopType === 'forEach' || loopType === 'map') {
    // Helper-node outputs are commonly wrapped in metadata envelopes
    // (transform-* -> {result, ...}, integration-* -> {records, ...},
    // utility-search -> {matches, ...}). If the upstream binding targets
    // the parent node id without drilling, unwrap the single-array envelope
    // here so the loop iterates over the actual array instead of collapsing
    // to []. Mirrors the same guard in the server-segment runtime.
    // \`config\` is the RESOLVED config: a bound collection is already the
    // array it pointed at. \`resolveValue\` treats an array as the parts of one
    // text and JOINS it — so resolving it again turned every client-side loop's
    // rows into one string, and the loop ran zero times (the server route reads
    // its resolved collection straight, and always iterated). Only a value
    // that still is a reference is resolved here.
    const boundCollection = config.collection;
    const collection = unwrapWorkflowCollection(
      Array.isArray(boundCollection) ? boundCollection : resolveValue(boundCollection, context)
    );
    const iterator = config.iterator || 'item';
    const indexVar = config.indexVariable || 'index';
    const parallel = config.parallel || false;

    if (parallel && collection.length > 1) {
      const concurrency = config.concurrency || collection.length;
      var parallelErrors = [];
      for (let batchStart = 0; batchStart < collection.length; batchStart += concurrency) {
        const batchEnd = Math.min(batchStart + concurrency, collection.length);
        var batchPromises = [];
        for (let bi = batchStart; bi < batchEnd; bi++) {
          (function(idx) {
            var iterCtx = Object.assign({}, context);
            // Per-branch copy of the scope stack so nested loops in one
            // parallel iteration don't pollute another iteration's view
            // of which loop scopes are active. Object.assign would otherwise
            // share the array reference across branches and a nested
            // executeLoop in branch A would still appear pushed when
            // branch B resumes from an await.
            iterCtx.__loopScopeStack = (context.__loopScopeStack || []).slice();
            iterCtx.__loopItem = collection[idx];
            iterCtx.__loopIndex = idx;
            iterCtx[loopNode.id] = loopIterationContext(collection, idx);
            iterCtx[loopNode.id + '_iter'] = {};
            iterCtx[loopNode.id + '_iter'][iterator] = collection[idx];
            iterCtx[loopNode.id + '_iter'][indexVar] = idx;
            batchPromises.push(
              executeNodes(bodyNodes, edges, iterCtx, nodeHandlers, workflowConfig, callServerSegment, executionId)
                .then(function() { return { success: true, context: iterCtx }; })
                .catch(function(err) { return { success: false, error: err, context: iterCtx }; })
            );
          })(bi);
        }
        var batchResults = await Promise.all(batchPromises);
        for (var br = 0; br < batchResults.length; br++) {
          if (batchResults[br].success) {
            Object.assign(context, batchResults[br].context);
            if (loopType === 'map' && bodyNodes.length > 0) {
              var lastBodyNode = bodyNodes[bodyNodes.length - 1];
              results.push(batchResults[br].context[lastBodyNode.id]);
            }
          } else {
            parallelErrors.push(batchResults[br].error);
            if (loopType === 'map') {
              results.push(undefined);
            }
          }
        }
      }
      if (parallelErrors.length > 0 && parallelErrors.length === collection.length) {
        throw parallelErrors[0];
      }
    } else {
      for (let idx = 0; idx < collection.length; idx++) {
        const iterCtx = Object.assign({}, context);
        iterCtx.__loopItem = collection[idx];
        iterCtx.__loopIndex = idx;
        iterCtx[loopNode.id] = loopIterationContext(collection, idx);
        iterCtx[loopNode.id + '_iter'] = {};
        iterCtx[loopNode.id + '_iter'][iterator] = collection[idx];
        iterCtx[loopNode.id + '_iter'][indexVar] = idx;
        await executeNodes(bodyNodes, edges, iterCtx, nodeHandlers, workflowConfig, callServerSegment, executionId);
        Object.assign(context, iterCtx);
        if (loopType === 'map' && bodyNodes.length > 0) {
          const lastBodyNode = bodyNodes[bodyNodes.length - 1];
          results.push(iterCtx[lastBodyNode.id]);
        }
      }
    }
    context[loopNode.id] = loopType === 'map'
      ? { results: results, iterations: collection.length }
      : { completed: true, iterations: collection.length };
  } else {
    const steps = createLoopSteps(loopNode, config, context);
    for (let pass = steps.next(context); pass; pass = steps.next(context)) {
      const passCtx = Object.assign({}, context);
      passCtx[pass.key] = pass.value;
      await executeNodes(bodyNodes, edges, passCtx, nodeHandlers, workflowConfig, callServerSegment, executionId);
      Object.assign(context, passCtx);
    }
    context[loopNode.id] = { completed: true, iterations: steps.iterations() };
  }
  } finally {
    context.__loopScopeStack.pop();
  }
}

function getLoopBodyNodeIds(loopNodeId, edges) {
  const entryEdge = edges.find(function(e) { return e.source === loopNodeId && e.sourceHandle === 'loop'; });
  if (!entryEdge) return [];
  const bodyIds = [];
  const visited = {};
  const queue = [entryEdge.target];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited[cur] || cur === loopNodeId) continue;
    visited[cur] = true;
    bodyIds.push(cur);
    const outEdges = edges.filter(function(e) { return e.source === cur; });
    outEdges.forEach(function(e) {
      if (!(e.sourceHandle === 'loop-body-out' && e.targetHandle === 'loop-back') && e.target !== loopNodeId) {
        queue.push(e.target);
      }
    });
  }
  return bodyIds;
}

async function executeParallel(parallelNode, config, allNodes, edges, context, nodeHandlers, workflowConfig, callServerSegment, executionId) {
  const branchEdges = edges.filter(function(e) { return e.source === parallelNode.id && e.sourceHandle === 'parallel'; });
  const waitForAll = config.waitForAll !== false;
  const stopOnError = config.stopOnError || false;

  const promises = branchEdges.map(function(be) {
    const branchNodes = collectBranchNodes(be.target, allNodes, edges, parallelNode.id);
    const branchContext = Object.assign({}, context);
    return executeNodes(branchNodes, edges, branchContext, nodeHandlers, workflowConfig, callServerSegment, executionId)
      .then(function() {
        branchNodes.forEach(function(bn) { context[bn.id] = branchContext[bn.id]; });
        return { success: true };
      })
      .catch(function(err) { return { success: false, error: err }; });
  });

  let results;
  if (waitForAll) {
    results = await Promise.all(promises);
  } else {
    const continueAfter = config.continueAfter || 1;
    results = await new Promise(function(resolve) {
      const settled = [];
      let resolved = false;
      promises.forEach(function(p) {
        p.then(function(r) {
          settled.push(r);
          if (!resolved && settled.length >= continueAfter) {
            resolved = true;
            resolve(settled);
          }
        }).catch(function() {
          settled.push({ success: false });
          if (!resolved && settled.length >= promises.length) {
            resolved = true;
            resolve(settled);
          }
        });
      });
    });
  }

  const errors = results.filter(function(r) { return !r.success; }).map(function(r) { return r.error; });
  context[parallelNode.id] = {
    results: results,
    completedBranches: results.filter(function(r) { return r.success; }).length,
    errors: errors.length > 0 ? errors : undefined
  };

  if (stopOnError && errors.length > 0) {
    throw errors[0];
  }
}

const __AI_NODE_TYPES = ['ai-custom-prompt', 'ai-sentiment-analysis', 'ai-summarization', 'ai-text-classifier', 'ai-text-transform', 'ai-detect-language'];

function isStreamingAINode(node, config) {
  if (!config || !config.streaming) return false;
  return __AI_NODE_TYPES.indexOf(node.type) >= 0;
}

function collectBranchNodes(startId, allNodes, edges, excludeParentId) {
  const ids = [];
  const visited = {};
  const queue = [startId];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited[cur] || cur === excludeParentId) continue;
    visited[cur] = true;
    const n = allNodes.find(function(nd) { return nd.id === cur; });
    if (n) ids.push(n);
    const outEdges = edges.filter(function(e) { return e.source === cur; });
    outEdges.forEach(function(e) { if (e.target !== excludeParentId) queue.push(e.target); });
  }
  return ids;
}

/**
 * A server segment's nodes run in the route, so what the request says about
 * them is never taken on trust: a crafted POST could otherwise hand a later
 * node a forged result and mark the node that really produces it as skipped.
 *
 * - Every result the request carries for one of this segment's nodes is
 *   dropped; the route computes it. (The server runtime has already kept only
 *   the results of the steps that run before this segment.)
 * - The client may only skip a branch where it ENTERS the segment (a node with
 *   a predecessor outside it, or none at all), which is where a branch the
 *   client decided begins. The skip then covers everything that node reaches
 *   inside the segment, exactly as the client's own branch walk marks it; a
 *   skip mark on a node in the middle of the segment is ignored.
 * - Loop bodies are marked by the route's own loop handling: a request that
 *   names one of this segment's nodes as a loop body (which the route skips in
 *   its main pass) is ignored for that node.
 * - A custom node's segment reads its inner results by the ids baked here,
 *   never by a list the request supplies.
 */
function claimSegmentContext(segmentConfig, context) {
  var nodes = segmentConfig.nodes || [];
  var edges = segmentConfig.edges || [];
  var inSegment = {};
  for (var ni = 0; ni < nodes.length; ni++) {
    inSegment[nodes[ni].id] = true;
    delete context[nodes[ni].id];
  }
  if (context.__loopBodyNodeIds && typeof context.__loopBodyNodeIds === 'object') {
    var loopBodies = {};
    Object.keys(context.__loopBodyNodeIds).forEach(function(id) {
      if (!inSegment[id] && context.__loopBodyNodeIds[id]) loopBodies[id] = true;
    });
    context.__loopBodyNodeIds = loopBodies;
  }
  var incoming = context.__skippedNodes && typeof context.__skippedNodes === 'object' ? context.__skippedNodes : {};
  var skipped = {};
  Object.keys(incoming).forEach(function(id) {
    if (incoming[id] && !inSegment[id]) skipped[id] = true;
  });
  var queue = (segmentConfig.entryNodeIds || []).filter(function(id) { return inSegment[id] && incoming[id]; });
  while (queue.length > 0) {
    var cur = queue.shift();
    if (skipped[cur]) continue;
    skipped[cur] = true;
    for (var ei = 0; ei < edges.length; ei++) {
      if (edges[ei].source === cur && inSegment[edges[ei].target]) queue.push(edges[ei].target);
    }
  }
  context.__skippedNodes = skipped;
  if (segmentConfig.customNodeIds) {
    context.__customNodeIds = segmentConfig.customNodeIds.slice();
    context.__isInsideCustomNode = true;
  }
}

// The caller's context as it arrived — one JSON string per key, taken BEFORE
// the segment runs — so \`segmentReply\` can tell what the run produced or
// changed from what the caller already holds. A key that cannot be serialized
// here is always replied, never dropped.
function snapshotIncomingContext(incoming) {
  var snapshot = {};
  var keys = Object.keys(incoming || {});
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    try { snapshot[key] = JSON.stringify(incoming[key]); } catch (e) { snapshot[key] = null; }
  }
  return snapshot;
}

// Never replied: the caller's own page-state snapshot (the client never merges
// it back — see mergeServerResults) and the route's private state, the
// visitor's session identity included (the server reads it from the cookie on
// every request).
var SEGMENT_REPLY_PRIVATE_KEYS = {
  __stateValues: true,
  __internalHeaders: true,
  __request: true,
  __pendingNodePromises: true,
  __sessionUserId: true,
  __sessionRole: true,
  __sessionUser: true
};

// What a server segment replies with: the result of every node it ran itself
// — always, since a body node re-run inside a loop may produce the same value
// twice and the client still resets __previousNodeResult from it — plus every
// other key the run created or changed. The context the browser POSTed used to
// be echoed back wholesale (every earlier node's result, the trigger, the whole
// page state), so each round trip carried the page twice over and the network
// tab showed every node's data on every hop.
//
// A node marked \`keepResultOnServer\` is the exception: its result serves the
// nodes after it in the same segment and never leaves the server (a statement's
// rows read only to build what the browser may see, a sender's recipients).
// Nothing in a later segment can read it.
//
// A data node's rows are replied without the auth users table's credentials
// (see credential-columns-code.ts).
//
// A node whose result is a credential (a password hash) is left out here too,
// whatever its config says: the server runtime replies it sealed, readable by
// a later server segment only (see credential-results.ts).
//
// So is every result sealed for its run (\`sealResultOnServer\`), the segment's
// own and the ones it was handed: the server runtime replies its own sealed,
// and the caller still holds the sealed form of the others (see
// sealed-results.ts).
${generateCredentialColumnsCode()}
${generateCredentialResultsCode()}
function sealedResultNodeIds(segmentConfig) {
  var ids = {};
  var sealed = segmentConfig && Array.isArray(segmentConfig.sealedNodeIds) ? segmentConfig.sealedNodeIds : [];
  for (var i = 0; i < sealed.length; i++) ids[sealed[i]] = true;
  return ids;
}

// The nodes whose result the client branches on: never kept on the server.
function isBranchingNodeType(type) {
  return type === 'general-if-statement' || type === 'general-switch';
}

function segmentReply(segmentConfig, context, snapshot) {
  var reply = {};
  var own = {};
  var kept = Object.assign(credentialResultNodeIds(segmentConfig), sealedResultNodeIds(segmentConfig));
  var nodes = (segmentConfig && segmentConfig.nodes) || [];
  for (var ni = 0; ni < nodes.length; ni++) {
    own[nodes[ni].id] = nodes[ni];
    if (nodes[ni].config && nodes[ni].config.keepResultOnServer === true && !isBranchingNodeType(nodes[ni].type)) {
      kept[nodes[ni].id] = true;
    }
  }
  var keys = Object.keys(context);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (SEGMENT_REPLY_PRIVATE_KEYS[key] || kept[key]) continue;
    var value = context[key];
    if (value === undefined) continue;
    if (own[key]) {
      reply[key] = withoutCredentialColumns(own[key], value);
      continue;
    }
    if (!snapshot || !Object.prototype.hasOwnProperty.call(snapshot, key)) {
      reply[key] = value;
      continue;
    }
    var before = snapshot[key];
    if (before === null) { reply[key] = value; continue; }
    var after;
    try { after = JSON.stringify(value); } catch (e) { after = null; }
    if (after !== before) reply[key] = value;
  }
  return reply;
}

/**
 * Headers a server-side node must send when this deployment calls its OWN API
 * routes over HTTP (every data node does: \`fetch(__baseUrl + '/api/data/…')\`).
 *
 * ⛔ Without them, a deployment behind Vercel Deployment Protection answers its
 * own request with 401 "Protected deployment". The page renders — the visitor's
 * browser holds the bypass cookie — but every data node silently returns
 * \`{ rows: [] }\`, so the app looks alive while nothing reads or writes. On the
 * shipped AI-chat store this made the whole knowledge base invisible: the RAG
 * search returned zero rows for every question and the assistant answered "I
 * don't have enough information in my knowledge base" every single time.
 *
 * Two credentials, in order of what actually exists at the time:
 *  - the visitor's own cookies, which already carried them past the protection
 *    to reach this route. Forwarding them makes the self-call exactly as
 *    authorized as the page load was, and nothing more.
 *  - \`VERCEL_AUTOMATION_BYPASS_SECRET\`, the only thing that works when there is
 *    no browser behind the request (a cron trigger, an inbound webhook).
 *
 * Same-origin only: these go to \`__baseUrl\`, which is derived from this
 * request's own host, so no credential is forwarded anywhere else.
 */
function internalRequestHeaders(req) {
  const headers = {};
  if (req && req.headers && req.headers.cookie) {
    headers.cookie = req.headers.cookie;
  }
${generateProtectionBypassHeaderStatements('headers')}
  return headers;
}

module.exports = {
  internalRequestHeaders,
  normalizeEmailLocale,
  resolveRequestLocale,
  resolveWorkflowLocale,
  resolveEmailLocale,
  getClientLocale,
  localizeHref,
  signedInDestination,
  pickLocalizedTemplate,
  resolveValue,
  resolveSecret,
  resolveConfig,
  resolveNodeConfig,
  resolveContextRef,
  resolveRichTextContext,
  unwrapWorkflowCollection,
  loopIterationContext,
  createLoopSteps,
  nonTakenBranchNodeIds,
  snapshotIncomingContext,
  segmentReply,
  withoutCredentialColumns,
  credentialResultNodeIds,
  sealedResultNodeIds,
  evaluateCondition,
  matchSwitchCase,
  evaluateSingleComparison,
  normalizeComparisonOperator,
  resolveTemplateTokenString,
  applyTemplateParams,
  expandListBlocks,
  finalizeResolvedConfig,
  executeWorkflow,
  executeNodes,
  executeLoop,
  getLoopBodyNodeIds,
  executeParallel,
  collectBranchNodes,
  claimSegmentContext,
  markAllBranchNodes,
  isStreamingAINode,
  isFatalNodeResult,
  fatalNodeResultMessage,
  continuesOnError,
  isFireAndForgetNode,
  isBranchingNodeType,
  startFireAndForgetNode,
  registerPendingNodePromise,
  settlePendingNodePromises
};
`
}

export const generateClientRuntimeCode = (): string => {
  return `const utils = require('./runtime-utils');

// A live DOM element (the workflow trigger element) cannot cross the network
// to a server segment — JSON.stringify throws on its circular references, so it
// used to prune down to { __serializationError: true }. That dropped the
// element's dataset, which server nodes rely on (e.g. a cart "+" button whose
// data-select filters products by trigger.element.dataset.productId, or a
// cart-update node reading trigger.element.dataset.cartItemId). We replace any
// DOM node with a serializable snapshot carrying its dataset + form value, so
// those reads keep resolving on both sides of the round-trip.
function isDomNode(v) {
  return !!v && typeof v === 'object' && typeof v.nodeType === 'number' && v.nodeType === 1;
}

function snapshotDomNode(el) {
  var snap = { __domSnapshot: true, dataset: {} };
  try { snap.tagName = el.tagName || null; } catch (e) {}
  try { snap.id = el.id || ''; } catch (e) {}
  try { snap.name = el.name || ''; } catch (e) {}
  try { snap.type = el.type || ''; } catch (e) {}
  try { snap.className = typeof el.className === 'string' ? el.className : ''; } catch (e) {}
  try { if ('value' in el) snap.value = el.value; } catch (e) {}
  try { if ('checked' in el) snap.checked = el.checked; } catch (e) {}
  try {
    if (el.dataset) {
      for (var k in el.dataset) { snap.dataset[k] = el.dataset[k]; }
    }
  } catch (e) {}
  return snap;
}

function domSerializationReplacer(key, value) {
  return isDomNode(value) ? snapshotDomNode(value) : value;
}

// Ceiling (in serialized characters) for a single context entry that travels to
// a server segment. It exists so one oversized value — a picked file's base64
// dataURL, a scraped page's HTML — cannot blow up every server-segment request.
const PRUNE_MAX_SERIALIZED_LENGTH = 100000;

// How deep the pruner may descend while trying to salvage the small parts of an
// oversized container. Deep enough for the shapes workflow nodes actually
// produce ({ value: { image: <dataURL> } }, { files: [ { dataURL } ] }, the
// __stateValues bag) and shallow enough to stay cheap.
const PRUNE_MAX_DEPTH = 6;

function serializeForPrune(val) {
  try {
    // Replace DOM nodes with serializable snapshots as we stringify, then
    // re-parse so the request body itself (JSON.stringify(prunedContext) in
    // callServerSegment, which has no replacer) never sees a live DOM node.
    return JSON.stringify(val, domSerializationReplacer);
  } catch (e) {
    return null;
  }
}

// Prunes ONE value down to something that is safe to POST to a server segment,
// returning { value, size } where size is the serialized length actually kept.
//
// The whole-value replacement this used to do ("too big? send { __truncated }")
// was lossy in the one case that matters most: a small, needed field sitting
// NEXT TO a huge one. The account form's accountFormData state holds the user's
// name beside the freshly-picked photo's ~2 MB dataURL, so the server segment
// received { __truncated: true } for the entire state and resolved
// accountFormData.name to undefined — and data-update-item DROPS an undefined
// column mapping, so the profile saved the new picture while silently keeping
// the old name. Descending instead means only the oversized LEAF is replaced;
// every sibling still resolves on the server.
//
// Each container keeps at most PRUNE_MAX_SERIALIZED_LENGTH of children, so the
// total payload stays bounded by the same budget the whole-value rule enforced.
function prunedValue(val, depth) {
  const serialized = serializeForPrune(val);
  if (serialized === null) {
    return { value: { __serializationError: true }, size: 30 };
  }
  // undefined, functions and symbols stringify to undefined — the caller
  // decides whether to skip the key entirely.
  if (serialized === undefined) {
    return null;
  }
  if (serialized.length <= PRUNE_MAX_SERIALIZED_LENGTH) {
    return { value: JSON.parse(serialized), size: serialized.length };
  }
  if (depth >= PRUNE_MAX_DEPTH || !val || typeof val !== 'object') {
    return { value: { __truncated: true, type: typeof val }, size: 40 };
  }
  let used = 0;
  if (Array.isArray(val)) {
    const prunedArr = [];
    for (let i = 0; i < val.length; i++) {
      if (used >= PRUNE_MAX_SERIALIZED_LENGTH) {
        prunedArr.push({ __truncated: true, type: typeof val[i] });
        continue;
      }
      const child = prunedValue(val[i], depth + 1);
      // JSON.stringify turns an unserializable array slot into null, so keep a
      // placeholder rather than shifting every later index by one.
      prunedArr.push(child === null ? null : child.value);
      used += child === null ? 4 : child.size;
    }
    return { value: prunedArr, size: used };
  }
  const prunedObj = {};
  const keys = Object.keys(val);
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k];
    const child = used >= PRUNE_MAX_SERIALIZED_LENGTH
      ? { value: { __truncated: true, type: typeof val[key] }, size: 40 }
      : prunedValue(val[key], depth + 1);
    if (child === null) continue;
    prunedObj[key] = child.value;
    used += child.size;
  }
  return { value: prunedObj, size: used };
}

// The page state a server segment may read is decided when the app is
// generated: \`stateKeys\` on the segment names every state the segment's nodes
// (and the custom nodes they call) reference, or is '*' when an expression
// reads the whole bag. Only those entries travel. The rest — the country list a
// select was seeded with, the product grid, the order history — stays in the
// browser, where it was the bulk of every request a page made.
function pruneStateValues(stateValues, stateKeys) {
  if (!stateValues || typeof stateValues !== 'object' || !Array.isArray(stateKeys)) return stateValues;
  var kept = {};
  for (var i = 0; i < stateKeys.length; i++) {
    var key = stateKeys[i];
    if (Object.prototype.hasOwnProperty.call(stateValues, key)) kept[key] = stateValues[key];
  }
  return kept;
}

function pruneContext(context, stateKeys) {
  const pruned = {};
  const keys = Object.keys(context);
  const filterState = Array.isArray(stateKeys);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    let val = context[key];
    if (val === undefined || val === null) continue;
    if (typeof val === 'function') continue;
    // In-flight fire-and-forget promises are local to whichever runtime started
    // them; serializing them would ship a list of empty objects and let a
    // server response overwrite the client's live list.
    if (key === '__pendingNodePromises') continue;
    // Credentials for a server-side caller's own requests travel as HEADERS
    // (see segmentRequestHeaders), never in the body.
    if (key === '__internalHeaders') continue;
    // The visitor's identity is the server's to read from the session cookie;
    // a route ignores any it is sent.
    if (key === '__sessionUserId' || key === '__sessionRole' || key === '__sessionUser') continue;
    // The signatures of earlier server results, of the key order and of the
    // run they belong to must cross whole: a pruned signature no longer
    // matches, and the server then treats the result it covers as never produced.
    if (key === '__sig' || key === '__sigOrder' || key === '__sigRun') {
      pruned[key] = val;
      continue;
    }
    // So must a result sealed for its run (sealResultOnServer): sealing makes
    // it longer than the value it holds, and a pruned one no longer opens.
    if (typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length === 1 &&
      typeof val[${JSON.stringify(SEALED_FOR_RUN_KEY)}] === 'string') {
      pruned[key] = val;
      continue;
    }
    if (filterState) {
      if (key === '__stateValues') {
        val = pruneStateValues(val, stateKeys);
        if (Object.keys(val).length === 0) continue;
      } else if (val && typeof val === 'object' && !Array.isArray(val) && !isDomNode(val) &&
        val.__stateValues && typeof val.__stateValues === 'object') {
        // The trigger context carries the page's own copy of the bag.
        var bag = pruneStateValues(val.__stateValues, stateKeys);
        val = Object.assign({}, val);
        if (Object.keys(bag).length === 0) delete val.__stateValues; else val.__stateValues = bag;
      }
    }
    const entry = prunedValue(val, 0);
    if (entry === null) continue;
    pruned[key] = entry.value;
  }
  return pruned;
}

// Merge a server segment's returned context back into the live client context.
// Three rules protect client-only state that cannot survive the round-trip:
//   1. A server-side placeholder ({ __serializationError } / { __truncated })
//      must never overwrite a real client value.
//   2. The trigger element/node is authoritative on the client. The live DOM
//      element is sent to the server as a snapshot (see pruneContext) and
//      echoed back as that snapshot; keeping the client's real element means a
//      post-server client node (cart-update reading
//      trigger.element.dataset.cartItemId, or any node calling a DOM method)
//      still works against the genuine element rather than a frozen copy.
//   3. __stateValues is the CLIENT's snapshot of its own React state. The
//      server only ever reads it (template tokens, state-get-* handlers), and
//      what comes back is the PRUNED copy this runtime sent — an oversized
//      leaf inside it was replaced with a truncation marker. Merging that copy
//      back would poison the snapshot the remaining client nodes read from.
function mergeServerResults(context, serverResults, triggerNodeId) {
  if (!serverResults || typeof serverResults !== 'object') return;
  const keys = Object.keys(serverResults);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === '__stateValues') continue;
    const clientVal = context[key];
    // Keep the client's authoritative live DOM trigger element. The top-level
    // triggerElement holds the node directly; the trigger node's context holds
    // it under .element. The generic .element guard also covers the trigger
    // node id even when it is not passed in (e.g. inside a custom node).
    if (key === 'triggerElement' && isDomNode(clientVal)) continue;
    if (triggerNodeId && key === triggerNodeId && clientVal && isDomNode(clientVal.element)) continue;
    if (clientVal && typeof clientVal === 'object' && isDomNode(clientVal.element)) continue;
    const val = serverResults[key];
    // A server-side serialization placeholder must never clobber a real value.
    if (val && typeof val === 'object' && (val.__serializationError === true || val.__truncated === true)) continue;
    context[key] = val;
  }
}

// Absolutizes a workflow-segment URL for server-side execution.
//
// Custom nodes are generated once and shared between client and server
// runtimes: a user clicks "Toggle Favourite" in the browser (client path
// → same-origin fetch with a relative URL is fine), but Stripe also hits
// /api/webhooks/stripe-payment server-side, and THAT handler drives the
// same custom node. When the server-side path reaches its first server
// segment, the custom node calls \`callServerSegment\` with the same
// relative URL — but Node's undici fetch rejects relative URLs with
// "Failed to parse URL from /api/workflows/...".
//
// The api-route generator stashes the live request base URL on
// \`context.__baseUrl\` (e.g. "http://localhost:3000") before dispatching
// nodes; that context flows into every custom-node call, so we use it
// here to produce a fully-qualified URL. Browser callers never hit this
// branch because \`typeof window !== 'undefined'\` and the relative URL
// works natively via window.location.
function absolutizeSegmentUrl(segmentUrl, context) {
  if (!segmentUrl || typeof segmentUrl !== 'string') return segmentUrl;
  if (typeof window !== 'undefined') return segmentUrl;
  if (/^https?:\\/\\//i.test(segmentUrl)) return segmentUrl;
  var baseUrl = context && context.__baseUrl;
  if (!baseUrl) return segmentUrl;
  var trimmed = String(baseUrl).replace(/\\/+$/, '');
  return segmentUrl.charAt(0) === '/' ? trimmed + segmentUrl : trimmed + '/' + segmentUrl;
}

// A server-side caller (a webhook or cron route running a custom node) sends
// the credentials its route derived — the forwarded cookie, the deployment
// protection bypass and the internal-call token a server-only route requires.
// A browser has none, so it sends only the content type.
function segmentRequestHeaders(context) {
  var headers = { 'Content-Type': 'application/json' };
  if (typeof window === 'undefined' && context && context.__internalHeaders && typeof context.__internalHeaders === 'object') {
    Object.keys(context.__internalHeaders).forEach(function(name) {
      headers[name] = context.__internalHeaders[name];
    });
  }
  return headers;
}

async function callServerSegment(segmentUrl, context, stateKeys) {
  const prunedContext = pruneContext(context, stateKeys);
  const targetUrl = absolutizeSegmentUrl(segmentUrl, context);
  const response = await fetch(targetUrl, {
    method: 'POST',
    headers: segmentRequestHeaders(context),
    body: JSON.stringify({ context: prunedContext })
  });
  if (!response.ok) {
    let errorData;
    try { errorData = await response.json(); } catch(e) { errorData = { error: response.statusText }; }
    if (response.status === 429) {
      // The sentence the visitor reads. A rate-limiter step answers its
      // author's own \`message\` beside a generic \`error\` ("Too Many
      // Requests"), so \`message\` comes first; every other 429 (the shared
      // security runtime, a step's visitor limit, the route's abuse gate, the
      // site's AI budget) says only \`error\`. No 429 carries internal text.
      var rlErr = new Error(
        (errorData && typeof errorData.message === 'string' && errorData.message) ||
        (errorData && typeof errorData.error === 'string' && errorData.error) ||
        'Too many requests. Try again later.'
      );
      rlErr.__skipErrorHandler = true;
      rlErr.__rateLimited = true;
      rlErr.__earlyResponse = errorData;
      throw rlErr;
    }
    throw new Error(errorData.error || 'Server workflow segment failed');
  }
  const data = await response.json();
  if (!data.success) throw new Error(data.error || 'Server workflow segment failed');
  return data.results;
}

function buildContext(workflowConfig, triggerContext) {
  const context = {};
  // Created eagerly so every nested custom node (which shallow-copies this
  // object) pushes into the SAME fire-and-forget queue instead of its own.
  context.__pendingNodePromises = [];
  context[workflowConfig.triggerNodeId] = triggerContext;
  if (triggerContext) {
    if (triggerContext.__stateValues) context.__stateValues = triggerContext.__stateValues;
    if (triggerContext.__routeParams) context.__routeParams = triggerContext.__routeParams;
    if (triggerContext.__dynamicRouteParam) context.__dynamicRouteParam = triggerContext.__dynamicRouteParam;
    if (triggerContext.__tpa) context.__tpa = triggerContext.__tpa;
    if (triggerContext.triggerElement) context.triggerElement = triggerContext.triggerElement;
  }
  // See executeWorkflow: the page's language travels with the run.
  var runLocale = utils.getClientLocale();
  if (runLocale) {
    context.__locale = runLocale;
  }
  return context;
}

function findErrorHandlerNodes(workflowConfig) {
  const ehId = workflowConfig.errorHandlerNodeId;
  if (!ehId) return null;
  const allNodes = workflowConfig.nodes || [];
  const allEdges = workflowConfig.edges || [];
  const firstEdge = allEdges.filter(function(e) { return e.source === ehId; })[0];
  if (!firstEdge) return null;
  const errorNodes = utils.collectBranchNodes(firstEdge.target, allNodes, allEdges, ehId);
  return errorNodes.length > 0 ? { nodes: errorNodes, edges: allEdges } : null;
}

function findStreamingAINodes(allNodes, allEdges) {
  const map = {};
  const aiTypes = ['ai-custom-prompt', 'ai-sentiment-analysis', 'ai-summarization', 'ai-text-classifier', 'ai-text-transform', 'ai-detect-language'];
  for (let ni = 0; ni < allNodes.length; ni++) {
    const n = allNodes[ni];
    if (aiTypes.indexOf(n.type) >= 0 && n.config && n.config.streaming) {
      let onStreamEdge = null;
      for (let ei = 0; ei < allEdges.length; ei++) {
        if (allEdges[ei].source === n.id && allEdges[ei].sourceHandle === 'on-stream') onStreamEdge = allEdges[ei];
      }
      const onStreamNodes = onStreamEdge ? utils.collectBranchNodes(onStreamEdge.target, allNodes, allEdges, n.id) : [];
      map[n.id] = { node: n, onStreamNodes: onStreamNodes };
    }
  }
  return map;
}

// A streaming AI node's on-stream branch is collected from the FULL workflow
// node list, so it may contain server nodes. Those already execute inside their
// own server segments with full configs; the browser bundle only ships their
// config redacted down to the client-safe whitelist (segment-splitter's
// redactServerNodeConfig), so executing them here with CLIENT handlers both
// double-executes them and crashes on the missing config. Emitted nodes carry
// executionEnv for exactly this filter; nodes without the marker (older
// bundles) keep executing client-side as before.
function clientExecutableBranchNodes(branchNodes) {
  return branchNodes.filter(function(n) { return !n || n.executionEnv !== 'server'; });
}

async function callStreamingServerSegment(segmentUrl, context, streamingInfo, allNodes, allEdges, clientHandlers, workflowConfig, executionId, stateKeys) {
  const prunedContext = pruneContext(context, stateKeys);
  const handledNodeIds = {};
  // Same relative-URL problem as callServerSegment above — required even
  // for streaming segments because a server-side caller (e.g. an AI
  // chat webhook) would otherwise fail to parse the URL.
  const streamingTargetUrl = absolutizeSegmentUrl(segmentUrl, context);
  const response = await fetch(streamingTargetUrl, {
    method: 'POST',
    headers: segmentRequestHeaders(context),
    body: JSON.stringify({ context: prunedContext })
  });

  if (!response.ok) {
    let errorData;
    try { errorData = await response.json(); } catch(e) { errorData = { error: response.statusText }; }
    if (response.status === 429) {
      // The sentence the visitor reads. A rate-limiter step answers its
      // author's own \`message\` beside a generic \`error\` ("Too Many
      // Requests"), so \`message\` comes first; every other 429 (the shared
      // security runtime, a step's visitor limit, the route's abuse gate, the
      // site's AI budget) says only \`error\`. No 429 carries internal text.
      var rlErr = new Error(
        (errorData && typeof errorData.message === 'string' && errorData.message) ||
        (errorData && typeof errorData.error === 'string' && errorData.error) ||
        'Too many requests. Try again later.'
      );
      rlErr.__skipErrorHandler = true;
      rlErr.__rateLimited = true;
      rlErr.__earlyResponse = errorData;
      throw rlErr;
    }
    throw new Error(errorData.error || 'Streaming workflow segment failed');
  }
  if (!response.body) {
    throw new Error('Streaming response has no body');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const readResult = await reader.read();
    if (readResult.done) break;

    buffer += decoder.decode(readResult.value, { stream: true });
    const parts = buffer.split('\\n\\n');
    buffer = parts.pop() || '';

    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi].trim();
      if (!part || part.indexOf('data: ') !== 0) continue;
      const jsonStr = part.substring(6);
      let data;
      try { data = JSON.parse(jsonStr); } catch(e) { continue; }

      if (data.type === 'chunk' && data.nodeId) {
        context[data.nodeId] = { chunk: data.chunk, fullResponse: data.fullResponse };
        const info = streamingInfo[data.nodeId];
        if (info && info.onStreamNodes.length > 0) {
          const runnableStreamNodes = clientExecutableBranchNodes(info.onStreamNodes);
          if (runnableStreamNodes.length > 0) {
            await utils.executeNodes(runnableStreamNodes, allEdges, context, clientHandlers, workflowConfig, null, executionId);
          }
          for (let sni = 0; sni < info.onStreamNodes.length; sni++) {
            handledNodeIds[info.onStreamNodes[sni].id] = true;
          }
        }
      } else if (data.type === 'node-result' && data.nodeId) {
        context[data.nodeId] = data.result;
      } else if (data.type === 'done') {
        // The on-end branch is not run here: its steps sit in the segments after
        // this one, and the caller runs those in graph order, so a browser step
        // waits for the server steps before it (the chat's "Bump Conversation
        // After Reply" -> "Get Chat Messages for Final Update").
        if (data.results) {
          mergeServerResults(context, data.results, workflowConfig && workflowConfig.triggerNodeId);
        }
      } else if (data.type === 'error') {
        throw new Error(data.error || 'Streaming workflow segment failed');
      }
    }
  }

  return handledNodeIds;
}

async function executeWorkflowWithSegments(workflowConfig, triggerContext, clientHandlers, serverSegmentUrls) {
  const context = buildContext(workflowConfig, triggerContext);
  const segments = workflowConfig.segments || [];
  const executionId = Date.now().toString();
  const allNodes = workflowConfig.nodes || [];
  const allEdges = workflowConfig.edges || [];
  const streamingInfo = findStreamingAINodes(allNodes, allEdges);
  const handledNodeIds = {};

  try {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.env === 'client') {
        const clientNodes = seg.nodes.filter(function(n) { return !handledNodeIds[n.id] && !(context.__skippedNodes && context.__skippedNodes[n.id]); });
        if (clientNodes.length > 0) {
          await utils.executeNodes(clientNodes, seg.edges, context, clientHandlers, workflowConfig, null, executionId);
        }
        // After a client segment with if-statements, mark non-taken branch
        // nodes in subsequent segments as skipped (same logic as server segments).
        var cSegIfNodes = seg.nodes.filter(function(n) { return n.type === 'general-if-statement' && context[n.id]; });
        for (var ci = 0; ci < cSegIfNodes.length; ci++) {
          var cIfNode = cSegIfNodes[ci];
          var cIfRes = context[cIfNode.id];
          if (typeof cIfRes.result === 'boolean') {
            var cSkipHandle = cIfRes.result ? 'false' : 'true';
            var cSkipEdge = allEdges.find(function(e) { return e.source === cIfNode.id && e.sourceHandle === cSkipHandle; });
            if (cSkipEdge) {
              var cSkipBranch = utils.collectBranchNodes(cSkipEdge.target, allNodes, allEdges, cIfNode.id);
              if (!context.__skippedNodes) context.__skippedNodes = {};
              for (var csk = 0; csk < cSkipBranch.length; csk++) {
                context.__skippedNodes[cSkipBranch[csk].id] = true;
              }
            }
          }
        }
        // After a client segment with switch nodes, mark non-matched branches as skipped.
        var cSegSwNodes = seg.nodes.filter(function(n) { return n.type === 'general-switch' && context[n.id]; });
        for (var csi = 0; csi < cSegSwNodes.length; csi++) {
          var cSwNode = cSegSwNodes[csi];
          var cSwRes = context[cSwNode.id];
          if (cSwRes && cSwRes.matchedCase !== undefined) {
            var cSwEdges = allEdges.filter(function(e) { return e.source === cSwNode.id; });
            cSwEdges.forEach(function(be) {
              var isMatched = (be.sourceHandle === 'switch' && be.data && be.data.caseId === cSwRes.matchedCase) ||
                              (cSwRes.matchedCase === 'default' && be.sourceHandle === 'default');
              if (!isMatched) {
                var cSwSkipBranch = utils.collectBranchNodes(be.target, allNodes, allEdges, cSwNode.id);
                if (!context.__skippedNodes) context.__skippedNodes = {};
                cSwSkipBranch.forEach(function(n) { context.__skippedNodes[n.id] = true; });
              }
            });
          }
        }
      } else if (seg.env === 'server') {
        // Skip entire server segment if all its nodes are in __skippedNodes
        if (context.__skippedNodes && seg.nodes.length > 0) {
          var allSkipped = seg.nodes.every(function(n) { return context.__skippedNodes[n.id]; });
          if (allSkipped) continue;
        }
        // Every node in this segment is fire-and-forget, so nothing downstream
        // can read anything it produces — dispatch it and keep going instead of
        // making the visitor wait for the database round trip. The route itself
        // still awaits each query before it responds; we simply ignore the
        // response. Errors are logged, never routed to the error handler:
        // the workflow already moved past this point.
        //
        // seg.fireAndForget is computed STATICALLY (every node in the segment
        // is a fire-and-forget data node). A segment that MIXES fire-and-forget
        // and awaited nodes stays blocking statically — but when branch
        // skipping has already eliminated the awaited nodes at runtime, only
        // fire-and-forget work remains, so the same "nothing downstream can
        // read it" guarantee holds for the nodes that will actually run. The
        // dynamic check below upgrades exactly that case.
        var segLiveNodes = seg.nodes.filter(function(n) { return !(context.__skippedNodes && context.__skippedNodes[n.id]); });
        var segIsFireAndForget = seg.fireAndForget ||
          (segLiveNodes.length > 0 && segLiveNodes.every(utils.isFireAndForgetNode));
        if (segIsFireAndForget) {
          const ffUrl = serverSegmentUrls[seg.id];
          if (!ffUrl) throw new Error('No server URL for segment: ' + seg.id);
          utils.registerPendingNodePromise(
            context,
            callServerSegment(ffUrl, context, seg.stateKeys).catch(function(err) {
              console.error('[workflow] Segment "' + seg.id + '" failed (not awaited):', err);
            })
          );
          for (var ffi = 0; ffi < seg.nodes.length; ffi++) {
            // A node on a branch that was not taken must stay absent from the
            // context, exactly as it would if the segment had been awaited.
            if (context.__skippedNodes && context.__skippedNodes[seg.nodes[ffi].id]) continue;
            context[seg.nodes[ffi].id] = null;
          }
          context.__previousNodeResult = null;
          continue;
        }
        const hasStreaming = seg.hasStreamingAI || seg.nodes.some(function(n) {
          return streamingInfo[n.id];
        });

        if (hasStreaming) {
          const url = serverSegmentUrls[seg.id];
          if (!url) throw new Error('No server URL for segment: ' + seg.id);
          const newHandled = await callStreamingServerSegment(url, context, streamingInfo, allNodes, allEdges, clientHandlers, workflowConfig, executionId, seg.stateKeys);
          Object.assign(handledNodeIds, newHandled);
        } else {
          const url = serverSegmentUrls[seg.id];
          if (!url) throw new Error('No server URL for segment: ' + seg.id);
          const serverResults = await callServerSegment(url, context, seg.stateKeys);
          mergeServerResults(context, serverResults, workflowConfig.triggerNodeId);
          var segNodes = seg.nodes;
          if (segNodes && segNodes.length > 0 && serverResults) {
            var sortedSeg = segNodes.slice().sort(function(a, b) {
              return (a.stepNumber || 0) - (b.stepNumber || 0);
            });
            var lastSegNode = sortedSeg[sortedSeg.length - 1];
            if (lastSegNode && lastSegNode.id && serverResults[lastSegNode.id] !== undefined) {
              context.__previousNodeResult = serverResults[lastSegNode.id];
            }
            // Propagate non-taken if-statement branches from this server
            // segment into subsequent segments. We iterate every if-statement
            // in the segment (not just the last node), because mid-segment
            // if-statements followed by further nodes in the same segment
            // still affect downstream client/server segments. The BFS uses
            // workflow-wide edges so descendants in other segments are
            // marked too — the server's own BFS only sees segment-local
            // edges, so it cannot reach across segment boundaries.
            var segIfNodes = sortedSeg.filter(function(n) { return n.type === 'general-if-statement' && context[n.id]; });
            for (var sifi = 0; sifi < segIfNodes.length; sifi++) {
              var sifNode = segIfNodes[sifi];
              var sifRes = context[sifNode.id];
              if (sifRes && typeof sifRes.result === 'boolean') {
                var sifSkipHandle = sifRes.result ? 'false' : 'true';
                var sifSkipEdge = allEdges.find(function(e) { return e.source === sifNode.id && e.sourceHandle === sifSkipHandle; });
                if (sifSkipEdge) {
                  var sifSkipBranch = utils.collectBranchNodes(sifSkipEdge.target, allNodes, allEdges, sifNode.id);
                  if (!context.__skippedNodes) context.__skippedNodes = {};
                  for (var sifk = 0; sifk < sifSkipBranch.length; sifk++) {
                    context.__skippedNodes[sifSkipBranch[sifk].id] = true;
                  }
                }
              }
            }
            // When a server segment contains switch nodes, mark non-matched
            // branches as skipped so subsequent client segments honour them.
            var segSwitchNodes = sortedSeg.filter(function(n) { return n.type === 'general-switch' && serverResults && serverResults[n.id]; });
            for (var swsi = 0; swsi < segSwitchNodes.length; swsi++) {
              var swsNode = segSwitchNodes[swsi];
              var swsRes = context[swsNode.id];
              if (swsRes && swsRes.matchedCase !== undefined) {
                var swsEdges = allEdges.filter(function(e) { return e.source === swsNode.id; });
                swsEdges.forEach(function(be) {
                  var swsIsMatched = (be.sourceHandle === 'switch' && be.data && be.data.caseId === swsRes.matchedCase) ||
                                     (swsRes.matchedCase === 'default' && be.sourceHandle === 'default');
                  if (!swsIsMatched) {
                    var swsSkipBranch = utils.collectBranchNodes(be.target, allNodes, allEdges, swsNode.id);
                    if (!context.__skippedNodes) context.__skippedNodes = {};
                    swsSkipBranch.forEach(function(n) { context.__skippedNodes[n.id] = true; });
                  }
                });
              }
            }
          }
        }
      }
      // If ANY node in the current segment returned __terminal, stop processing.
      // The previous implementation only inspected __previousNodeResult, which
      // is the highest-stepNumber node's output. That breaks for workflows
      // that wire a payment-charge-user (terminal) at e.g. stepNumber 25 with
      // any downstream low-stock or email-template node at stepNumber 26-28 —
      // the terminal flag never reaches the runtime. The full sweep below
      // covers that case: payment-charge-user's __redirectUrl points the
      // buyer at the hosted Stripe/PayPal page even when the AI's UIDL
      // appended bookkeeping nodes after the charge step.
      var __terminalResult = null;
      if (context.__previousNodeResult && context.__previousNodeResult.__terminal) {
        __terminalResult = context.__previousNodeResult;
      } else {
        var __ctxKeys = Object.keys(context);
        for (var __ki = 0; __ki < __ctxKeys.length; __ki++) {
          var __v = context[__ctxKeys[__ki]];
          if (__v && typeof __v === 'object' && __v.__terminal === true) {
            __terminalResult = __v;
            break;
          }
        }
      }
      if (__terminalResult) {
        var __redirectUrl = __terminalResult.__redirectUrl;
        if (typeof __redirectUrl === 'string' && __redirectUrl.length > 0 && typeof window !== 'undefined' && window.location) {
          // A site-relative target keeps the visitor in the language of the
          // page the run started on (the provider's hosted page is absolute
          // and passes through untouched).
          window.location.href = utils.localizeHref(__redirectUrl, context.__locale);
        }
        break;
      }
    }
  } catch (error) {
    // A step the server refused for its rate limit (429) is a failure the
    // visitor must see: the workflow's error branch runs with the server's
    // public sentence and \`rateLimited: true\`, so a busy button is released
    // and a message shown. Only a workflow without an error branch ends quietly.
    const errorHandler = findErrorHandlerNodes(workflowConfig);
    if (error.__rateLimited ? !errorHandler : error.__skipErrorHandler) {
      return context;
    }
    if (errorHandler) {
      context[workflowConfig.errorHandlerNodeId] = {
        error: { message: error.message || String(error), stack: error.stack || '' },
        errorMessage: error.message || String(error),
        rateLimited: error.__rateLimited === true
      };
      try {
        await utils.executeNodes(errorHandler.nodes, errorHandler.edges, context, clientHandlers, workflowConfig, null, executionId);
      } catch (innerErr) {
        console.error('Workflow error handler failed:', innerErr);
      }
    } else {
      throw error;
    }
  }

  return context;
}

module.exports = { executeWorkflowWithSegments, callServerSegment, callStreamingServerSegment, mergeServerResults, findStreamingAINodes };
`
}
