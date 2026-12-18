import { UIDLInvoiceSettings } from '@teleporthq/teleport-types'
import { ProductOptions, StoreTax } from '@teleporthq/teleport-shared'
import { REGIONAL_INVOICE_TAX_CODE } from './regional-invoice-tax-code'
import { CONFIGURED_NEXTAUTH_URL_EXPRESSION } from '../configured-nextauth-url'
import { generateSelfCallHeadersCode } from '../self-call-headers'

/**
 * How long the invoice link in an invoice email, or on its order, opens the
 * PDF without a sign-in: a year, so a buyer who checked out as a guest can
 * still open their invoice long after the purchase.
 */
export const INVOICE_LINK_VALID_DAYS = 365

/**
 * `invoiceLinkSignature(invoiceId, expires, secret)` as ES5 source, shared by
 * the code that signs an invoice link (`signedInvoicePath`) and the PDF route
 * that checks it. The key is derived from the app secret under its own label,
 * so the signature means nothing anywhere else the secret signs; the message
 * is the invoice id and the expiry (whole seconds since the epoch), so a link
 * opens one invoice until that time and no other.
 */
export const INVOICE_LINK_SIGNATURE_CODE = `
var INVOICE_LINK_KEY_LABEL = 'teleport-invoice-link:v1';
var INVOICE_LINK_VALID_SECONDS = ${INVOICE_LINK_VALID_DAYS} * 24 * 3600;

function invoiceLinkSignature(invoiceId, expires, secret) {
  var crypto = require('crypto');
  var key = crypto.createHmac('sha256', String(secret)).update(INVOICE_LINK_KEY_LABEL).digest();
  return crypto.createHmac('sha256', key).update(String(invoiceId) + '|' + String(expires)).digest('base64')
    .replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
}`

/**
 * `utils/invoices/invoice-assembly.js` — turns an order, and whatever a caller
 * states over it, into the invoice the PDF is rendered from.
 *
 * Shared by `/api/invoices/generate` (the invoice issued when an order is paid)
 * and `/api/invoices/[id]/regenerate` (the same invoice rebuilt from the admin
 * panel), so a regenerated invoice is computed by exactly the code that issued
 * the original. Neither route prices, taxes or discounts anything itself.
 */
export const generateInvoiceAssemblyCode = (settings: UIDLInvoiceSettings): string => {
  // The store's tax as Settings → Taxes holds it: the rate whatever the mode
  // (an order the record does not cover was taxed at it), and whether stored
  // prices include it.
  const storeTax = StoreTax.resolveStoreTax(settings)
  const defaultTaxRate = storeTax.rate
  const taxIncludedInPrice = storeTax.mode === 'included'
  const templateDocumentJson = settings.template?.document
    ? JSON.stringify(settings.template.document)
    : 'null'

  return `/**
 * Invoice assembly — the order-to-invoice arithmetic and the PDF storage
 * helpers shared by the generate and regenerate routes.
 */

var dataAccess = require('./data-access');
var pdfGenerator = require('./pdf-generator');

var DEFAULT_TAX_RATE = ${defaultTaxRate};
var DEFAULT_CURRENCY = "USD";
var TAX_INCLUDED_IN_PRICE = ${taxIncludedInPrice};
var TEMPLATE_DOCUMENT = ${templateDocumentJson};
${REGIONAL_INVOICE_TAX_CODE}
${StoreTax.generateStoreTaxHelperCode()}
${ProductOptions.generateProductOptionsHelperCode()}

// The invoice details an order's metadata (JSON text) carries beside its
// billing columns — the keys \`ORDER_BILLING_METADATA_KEYS\` (teleport-gui)
// writes: the address in its parts, the company and the buyer's tax or VAT
// number. Every part is '' when the order has none or its metadata is no JSON
// object.
function readOrderBillingMetadata(raw) {
  var parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      parsed = null;
    }
  }
  var meta = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  function part(key) {
    var value = meta[key];
    return value === null || value === undefined ? '' : String(value).trim();
  }
  return {
    taxId: part('billingTaxId'),
    company: part('billingCompany'),
    street: part('billingStreet'),
    city: part('billingCity'),
    postalCode: part('billingPostalCode'),
    region: part('billingRegion'),
    country: part('billingCountry'),
  };
}

// The product options an order line was bought with: the short one-line label
// (after the name) and every answer in full, one per line (the description).
// Same rule as the order emails: a current snapshot names its options, while
// the compact form older checkouts wrote names none, so its stored label reads
// better than its keys. Both '' for a line without options.
function invoiceLineOptions(row) {
  var snapshot = __poParseSnapshot(row.configuration);
  var storedLabel = String(row.configuration_label || '');
  var fromSnapshot =
    snapshot !== null && snapshot.entries.length > 0 && (snapshot.version === 1 || !storedLabel);
  return {
    label: storedLabel || (fromSnapshot ? __poLabel(snapshot.entries) : ''),
    description: fromSnapshot ? __poDetails(snapshot.entries) : storedLabel,
  };
}

var CURRENCY_SYMBOLS = {
  'USD': '$', 'EUR': '\\u20AC', 'GBP': '\\u00A3', 'JPY': '\\u00A5',
  'CAD': 'C$', 'AUD': 'A$', 'CHF': 'CHF ', 'CNY': '\\u00A5',
  'INR': '\\u20B9', 'BRL': 'R$', 'KRW': '\\u20A9', 'MXN': 'MX$',
  'SEK': 'kr', 'NOK': 'kr', 'DKK': 'kr', 'PLN': 'z\\u0142',
  'CZK': 'K\\u010D', 'HUF': 'Ft', 'RON': 'lei', 'BGN': 'лв',
  'HRK': 'kn', 'TRY': '\\u20BA', 'ZAR': 'R', 'SGD': 'S$',
  'HKD': 'HK$', 'NZD': 'NZ$', 'THB': '\\u0E3F', 'MYR': 'RM',
  'PHP': '\\u20B1', 'IDR': 'Rp', 'TWD': 'NT$', 'AED': 'AED',
  'SAR': 'SAR', 'ILS': '\\u20AA', 'EGP': 'E\\u00A3', 'NGN': '\\u20A6',
  'KES': 'KSh', 'GHS': 'GH\\u20B5', 'COP': 'COL$', 'ARS': 'AR$',
  'CLP': 'CLP$', 'PEN': 'S/.', 'VND': '\\u20AB', 'UAH': '\\u20B4',
};

// \`teleport_orders.payment_status\` values that mean the order's money was
// collected — the editor's PAID_PAYMENT_STATUS_VALUES (teleport-gui
// e-commerce/constants/order-statuses.ts), provider spellings included.
var PAID_ORDER_PAYMENT_STATUSES = ['paid', 'partially_refunded', 'succeeded', 'success', 'completed', 'captured'];

function isPaidOrder(order) {
  var paymentStatus = String((order && order.payment_status) || '').trim().toLowerCase();
  return PAID_ORDER_PAYMENT_STATUSES.indexOf(paymentStatus) !== -1;
}

function isLoopbackHost(host) {
  var name = String(host || '').replace(/:[0-9]+$/, '').toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]';
}

// The origin this deployment calls its own routes on. A server-side self-call
// — the runtime-storage upload below — needs an absolute URL (Node's undici
// fetch rejects relative ones), and it carries the app secret, so it must
// never go to a host the request named: outside Vercel the Host header is
// whatever the caller sent. The rule of the server runtime's
// \`trustedBaseUrl\` (server-runtime-code.ts), inlined because this module must
// not depend on it: on Vercel the request's host (the domain Vercel routed to
// this deployment); elsewhere NEXTAUTH_URL's origin when it is set — except
// that a local server on another port than a local NEXTAUTH_URL keeps its own
// loopback address. NEXTAUTH_URL is read as configured, never as the auth
// route rewrote it from a request (configured-nextauth-url.ts).
function requestBaseUrl(req) {
  var headers = (req && req.headers) || {};
  var host = headers.host || '';
  var proto = headers['x-forwarded-proto'] || (isLoopbackHost(host) ? 'http' : 'https');
  var requestOrigin = String(proto).split(',')[0].trim() + '://' + host;
  if (process.env.VERCEL) return requestOrigin;
  var configured = String(${CONFIGURED_NEXTAUTH_URL_EXPRESSION} || '').trim();
  if (!configured) return requestOrigin;
  var origin;
  try { origin = new URL(configured).origin; } catch (e) { return requestOrigin; }
  if (isLoopbackHost(host) && isLoopbackHost(new URL(origin).host)) return requestOrigin;
  return origin;
}

// Runtime storage configuration. When all three are set, the generated PDF
// is also kept as a PRIVATE file there: an invoice names its buyer, their
// address and what they bought, so its copy has no public address. The invoice
// and its order link /api/invoices/[id]/pdf, which serves the PDF kept in the
// database to the buyer, an admin or the store's server code only. Missing or
// invalid config skips the upload; the database copy is always there.
// Uploads the rendered invoice PDF through THIS project's own
// \`/api/runtime-storage/upload\` route — the exact same path that the
// admin-panel asset uploader uses (client-side \`file-storage-upload\`
// workflow node → the same proxy). Centralising on that one route means:
//
//   1. The storage service URL + api key + project id live in one place
//      (the proxy), so invoice and admin uploads can never drift.
//   2. When runtime storage is not configured, the proxy returns
//      HTTP 500 with \`{ error: 'Runtime storage is not configured' }\`.
//      We surface that as the upload failure reason; no storage file id is
//      recorded then.
//
// Resolves to \`{ fileId }\`: the storage file holding the copy (empty when
// the upload failed), which the invoice row remembers. Never a storage
// address: nothing may link the copy.
//
// \`baseUrl\` is the live request origin (see \`requestBaseUrl\`). The
// self-fetch pattern is necessary because the routes run server-side, where
// Node's undici fetch rejects relative URLs.
${generateSelfCallHeadersCode()}

async function uploadInvoicePdfToRuntimeStorage(pdfBuffer, fileName, baseUrl) {
  if (!baseUrl) {
    console.error('[invoice] Runtime storage: cannot compute proxy URL (baseUrl missing). Skipping upload.');
    return { fileId: '', error: 'baseUrl missing' };
  }
  if (typeof Blob === 'undefined' || typeof FormData === 'undefined' || typeof fetch === 'undefined') {
    console.error('[invoice] Runtime storage: Node runtime missing Blob/FormData/fetch (requires Node >= 18). Skipping upload.');
    return { fileId: '', error: 'node runtime too old' };
  }
  try {
    var proxyUrl = String(baseUrl).replace(/\\/+$/, '') + '/api/runtime-storage/upload';
    console.info('[invoice] Runtime storage: POST ' + proxyUrl + ' (' + pdfBuffer.length + ' bytes, fileName=' + fileName + ', folder=invoices, private)');
    var blob = new Blob([pdfBuffer], { type: 'application/pdf' });
    var form = new FormData();
    form.append('file', blob, fileName);
    form.append('folder', 'invoices');
    form.append('private', 'true');
    // The upload route serves the store's own server code without the limits
    // it puts on a visitor's upload, private files included; only server code
    // can present the secret.
    var res = await fetch(proxyUrl, {
      method: 'POST',
      headers: __selfCallHeaders({}),
      body: form,
    });
    var data = {};
    try { data = await res.json(); } catch (_parseErr) { data = {}; }
    if (!res.ok) {
      var reason = (data && (data.error || data.message)) || ('HTTP ' + res.status);
      console.error('[invoice] Runtime storage: upload FAILED via proxy — ' + reason +
        ' (this is expected in dev when RUNTIME_STORAGE_URL / RUNTIME_STORAGE_API_KEY / RUNTIME_STORAGE_PROJECT_ID are unset in .env)');
      return { fileId: '', error: reason };
    }
    var files = Array.isArray(data.files) ? data.files : [];
    var first = files.length > 0 ? files[0] : null;
    var resolvedId = first && first.id ? String(first.id) : (data.id ? String(data.id) : '');
    if (resolvedId) {
      console.info('[invoice] Runtime storage: private copy stored — fileId=' + resolvedId);
    } else {
      console.error('[invoice] Runtime storage: proxy returned 2xx but no file id in its answer');
    }
    return { fileId: resolvedId };
  } catch (err) {
    console.error('[invoice] Runtime storage: upload threw — ' + (err && err.message));
    return { fileId: '', error: (err && err.message) || 'upload threw' };
  }
}

${INVOICE_LINK_SIGNATURE_CODE}

// The invoice's route with a signed key that opens it without a sign-in until
// the key expires (INVOICE_LINK_VALID_SECONDS): the link the invoice email and
// the order carry, so a buyer who checked out as a guest can open their
// invoice. It opens this one invoice only. Empty without the app secret; the
// plain route then asks for a sign-in.
function signedInvoicePath(invoiceId) {
  var secret = process.env.NEXTAUTH_SECRET || '';
  if (!invoiceId || !secret || secret.indexOf('teleporthq.secrets.') === 0) return '';
  var expires = Math.floor(Date.now() / 1000) + INVOICE_LINK_VALID_SECONDS;
  return '/api/invoices/' + invoiceId + '/pdf?access=' + expires + '.' + invoiceLinkSignature(invoiceId, expires, secret);
}

// Remembers which runtime-storage file holds the invoice's latest PDF. A
// regeneration keeps the copy it supersedes: an older invoice's copy is public
// and its address is in emails already sent. A write of its own: a table
// without the column must never cost the invoice its PDF.
async function recordStoredInvoicePdfKey(invoiceId, fileId) {
  try {
    await dataAccess.updateInvoice(invoiceId, { pdf_storage_key: fileId || null });
  } catch (err) {
    console.warn('[invoice] Could not record the PDF storage key for invoice ' + invoiceId + ': ' + (err && err.message));
  }
}

// Deletes a copy of an invoice PDF from runtime storage, by the file id its
// upload returned: only the copy a regeneration has just uploaded and could not
// link to its order. Best effort: with storage unconfigured, or the file
// already gone, there is nothing left to do — nothing points at it either way.
async function deleteStoredInvoicePdf(fileId) {
  var storageUrl = process.env.RUNTIME_STORAGE_URL;
  var apiKey = process.env.RUNTIME_STORAGE_API_KEY;
  var projectId = process.env.RUNTIME_STORAGE_PROJECT_ID;
  if (!fileId || !storageUrl || !apiKey || !projectId || typeof fetch === 'undefined') {
    return false;
  }
  try {
    var target = String(storageUrl).replace(/\\/+$/, '') + '/project/' + projectId + '/files/' + encodeURIComponent(String(fileId));
    var res = await fetch(target, { method: 'DELETE', headers: { Authorization: 'Bearer ' + apiKey } });
    if (!res.ok && res.status !== 404) {
      console.warn('[invoice] Runtime storage: could not delete the superseded PDF ' + fileId + ' (HTTP ' + res.status + ')');
      return false;
    }
    console.info('[invoice] Runtime storage: deleted the superseded PDF ' + fileId);
    return true;
  } catch (err) {
    console.warn('[invoice] Runtime storage: deleting the superseded PDF ' + fileId + ' threw — ' + (err && err.message));
    return false;
  }
}

// The price mode checkout recorded on an order (\`teleport_orders.tax_mode\`);
// '' for an order placed before the record existed.
function recordedTaxMode(value) {
  var mode = String(value == null ? '' : value).trim().toLowerCase();
  return mode === 'included' || mode === 'shown' || mode === 'checkout' ? mode : '';
}

// A recorded figure, or null where the column is absent or NULL: never
// recorded, which is not the same as 0.
function recordedAmount(value) {
  if (value == null || value === '') return null;
  var n = Number(value);
  return isFinite(n) ? n : null;
}

// The line of an order's regional record a line was charged by: the first one
// not yet claimed with its product and variant.
function claimBreakdownLine(breakdown, claimed, item) {
  for (var l = 0; l < breakdown.lines.length; l++) {
    var line = breakdown.lines[l];
    if (!line || claimed.indexOf(l) !== -1) continue;
    if (
      String(line.productId || '') === String(item.productId || '') &&
      String(line.variantId || '') === String(item.variantId || '')
    ) {
      claimed.push(l);
      return line;
    }
  }
  return null;
}

// The invoice's tax and summary rows, in NET terms whatever the store's price
// mode, worked out AFTER discounts (Settings → Taxes):
//
//   subtotal − discount = subtotalAfterDiscount
//   subtotalAfterDiscount + taxAmount + shippingNet = total
//
// The rows add up by construction: every one is taken in whole cents (units of
// the currency's decimals) and the discount is the difference of the two
// subtotals — \`discount_net = subtotal_net − Σ bucket(taxable − tax)\`.
//
// A line's shown price is what the buyer saw and what a discount came off:
// with tax in the \`included\` and \`shown\` modes, before tax in
// \`checkout\` (except a regional line whose own prices include it). It is the
// price the line recorded it was paid (\`total_price_paid\`), else derived from
// the stored price the way checkout showed it.
//
// An order that RECORDED its tax (\`input.recorded\`: it has a \`tax_mode\`) is
// printed from that record — \`tax_total\` (goods and delivery, after
// discounts), the delivery's part \`shipping_tax_amount\`, each line's tax after
// its \`order_discount_share\` — so the invoice says what was charged. An older
// order is settled here with the store rule (\`__txSettle\`): the discount it
// stored is in shown terms, its delivery was charged untaxed and on top.
//
// input: { items, records (the hydrated rows, one per item; none for lines a
// caller stated), mode, recorded, rate, callerRate, breakdown, discount,
// shipping, order }.
function settleInvoiceTax(input) {
  var decimals = input.breakdown && input.breakdown.taxDecimals === 0 ? 0 : 2;
  var factor = decimals === 0 ? 1 : 100;
  var toUnits = function (amount) { return Math.round((Number(amount) || 0) * factor); };
  var claimed = [];
  var lines = [];
  var lineRates = [];
  var storedIncluded = [];
  var recordedShares = input.recorded;
  var recordedLineTaxes = [];
  for (var i = 0; i < input.items.length; i++) {
    var item = input.items[i];
    var record = input.callerRate ? null : input.records[i] || null;
    var match = input.breakdown ? claimBreakdownLine(input.breakdown, claimed, item) : null;
    var recordedRate = record ? recordedAmount(record.tax_rate) : null;
    var rate = input.callerRate
      ? input.rate
      : recordedRate !== null && recordedRate >= 0
      ? recordedRate
      : match
      ? Number(match.taxRate)
      : input.breakdown
      ? Number(input.breakdown.taxRate)
      : input.rate;
    if (!isFinite(rate) || rate < 0) rate = 0;
    var included = match
      ? match.taxIncluded === true
      : input.breakdown
      ? input.breakdown.taxIncluded === true
      : input.mode === 'included';
    var paidTotal = record ? recordedAmount(record.total_price_paid) : null;
    var shown = paidTotal;
    if (shown === null) {
      shown = !included && input.mode === 'shown' && rate > 0
        ? Math.round(__txShownUnit(item.unitPrice, rate, false, 'shown', decimals).unit * item.quantity * factor) / factor
        : item.totalPrice;
    }
    var share = record ? recordedAmount(record.order_discount_share) : null;
    if (share === null) recordedShares = false;
    recordedLineTaxes.push(record ? recordedAmount(record.tax_amount) : null);
    lineRates.push(rate);
    storedIncluded.push(included);
    lines.push({
      shown: shown,
      rate: rate,
      // Whether the price the buyer saw holds this tax.
      included: input.mode === 'checkout' ? included : true,
      discount: share || 0,
    });
  }

  var goodsShownUnits = 0;
  for (var g = 0; g < lines.length; g++) goodsShownUnits += toUnits(lines[g].shown);
  var discountUnits = Math.max(0, toUnits(input.discount));
  var goodsDiscountUnits = Math.min(discountUnits, goodsShownUnits);
  // A discount larger than the goods takes the rest off the delivery.
  var shippingUnits = Math.max(0, toUnits(input.shipping) - (discountUnits - goodsDiscountUnits));
  if (!recordedShares) {
    for (var s = 0; s < lines.length; s++) lines[s].discount = 0;
  }
  var settled = __txSettle({
    lines: lines,
    goodsDiscount: goodsDiscountUnits / factor,
    shipping: null,
    decimals: decimals,
  });

  var lineTaxUnits = settled.lineTaxes.map(toUnits);
  if (input.recorded && recordedLineTaxes.every(function (tax) { return tax !== null; })) {
    lineTaxUnits = recordedLineTaxes.map(toUnits);
  }
  var shippingTaxUnits = input.recorded
    ? Math.min(shippingUnits, Math.max(0, toUnits(recordedAmount(input.order.shipping_tax_amount))))
    : 0;
  var recordedTaxTotal = input.recorded ? recordedAmount(input.order.tax_total) : null;
  var taxUnits = 0;
  if (recordedTaxTotal !== null) {
    taxUnits = Math.max(0, toUnits(recordedTaxTotal));
  } else {
    for (var t = 0; t < lineTaxUnits.length; t++) taxUnits += lineTaxUnits[t];
    taxUnits += shippingTaxUnits;
  }
  // The tax already inside the shown goods prices: all of the goods tax in
  // the \`included\` and \`shown\` modes, the regional included lines' only in
  // \`checkout\`.
  var includedGoodsTaxUnits = 0;
  if (input.mode === 'checkout') {
    for (var c = 0; c < lines.length; c++) {
      if (lines[c].included) includedGoodsTaxUnits += lineTaxUnits[c];
    }
  } else {
    includedGoodsTaxUnits = Math.max(0, taxUnits - shippingTaxUnits);
  }
  var afterUnits = Math.max(0, toUnits(settled.goodsAfterDiscount) - includedGoodsTaxUnits);
  var subtotalUnits = goodsDiscountUnits > 0 ? Math.max(toUnits(settled.goodsNet), afterUnits) : afterUnits;
  // Delivery prints net: in \`checkout\` it was charged before its tax, in the
  // other modes its tax is inside it (none on an order placed before delivery
  // could be taxed).
  var shippingNetUnits = input.mode === 'checkout' ? shippingUnits : shippingUnits - shippingTaxUnits;

  var uniformRate = lineRates.length > 0 && lineRates.every(function (r) { return r === lineRates[0]; })
    ? lineRates[0]
    : null;
  return {
    subtotal: subtotalUnits / factor,
    discount: (subtotalUnits - afterUnits) / factor,
    subtotalAfterDiscount: afterUnits / factor,
    taxAmount: taxUnits / factor,
    shippingNet: shippingNetUnits / factor,
    total: (afterUnits + taxUnits + shippingNetUnits) / factor,
    lineTaxes: lineTaxUnits.map(function (units) { return units / factor; }),
    lineRates: lineRates,
    lineIncluded: storedIncluded,
    uniformRate: uniformRate,
  };
}

// Everything an invoice is made of: the order it bills, and whatever the
// caller states over it — any body.* field the caller provides wins, the
// hydrated order fills the gaps. Returns null when there is not a single line
// to bill.
function assembleInvoiceData(body, hydratedOrder, hydratedItems) {
  var callerSuppliedItems = Array.isArray(body.items) && body.items.length > 0;

  var items = callerSuppliedItems
    ? body.items
    : hydratedItems.map(function (row) {
        var options = invoiceLineOptions(row);
        return {
          productId: row.product_id || row.productId || null,
          // Paired with \`productId\` to find the rate a line was charged at
          // on an order priced by region (see resolveRegionalInvoiceTax).
          variantId: row.variant_id || row.variantId || null,
          name: row.product_name || row.name || 'Item',
          variantLabel: row.variant_label || row.variantLabel || null,
          variantSwatches: row.variant_swatches || row.variantSwatches || null,
          configurationLabel: options.label,
          description: options.description,
          quantity: Number(row.quantity) || 1,
          unitPrice: Number(row.unit_price || row.unitPrice || row.price) || 0,
          totalPrice: Number(row.total_price || row.totalPrice) || 0,
          currency: row.currency || null,
        };
      });
  if (items.length === 0) {
    return null;
  }

  var currency = String(
    body.currency || (hydratedOrder && hydratedOrder.currency) || DEFAULT_CURRENCY
  ).toUpperCase();
  var currencySymbol = body.currencySymbol || CURRENCY_SYMBOLS[currency] || currency + ' ';

  var grossLineSum = 0;
  for (var i = 0; i < items.length; i++) {
    var qty = Number(items[i].quantity) || 1;
    var price = Number(items[i].unitPrice || items[i].unit_price || items[i].price) || 0;
    var itemTotal = Number(items[i].totalPrice || items[i].total_price) || (qty * price);
    items[i].totalPrice = itemTotal;
    items[i].unitPrice = price;
    items[i].quantity = qty;
    // An invoice bills in ONE currency, the order's: a stored line's own
    // column is never written by the checkout and holds its USD default.
    items[i].currency = currency;
    grossLineSum += itemTotal;
  }

  // Hydrated order row (or \`{}\` for a fully body-driven call), read before the
  // totals below need it. \`orderRow\` further down is the same object under a
  // name the customer/payment fallbacks use.
  var orderShippingSource = hydratedOrder || {};

  // Discounts.
  //
  // A discount STORED ON THE ORDER is money the buyer was not charged, so it
  // is always subtracted and always exposed to the template — hiding it would
  // print a total larger than the card was debited. A caller that assembled
  // the invoice itself (the manual/admin path) states its own figure and wins.
  //
  // The payment webhook calls this route with just an \`orderId\`, so the
  // order row — not the body — is the usual source.
  var discountAmount = 0;
  if (body.discountAmount != null && body.discountAmount !== '') {
    discountAmount = Number(body.discountAmount) || 0;
  } else if (orderShippingSource.discount_amount != null) {
    discountAmount = Number(orderShippingSource.discount_amount) || 0;
  }
  if (!(discountAmount > 0)) { discountAmount = 0; }

  // How the discount splits: the automatic rules' share is recorded beside
  // it, and the voucher's own share is recorded too since the discount
  // engine started splitting them (\`voucher_discount_amount\`) — derived as
  // the remainder on an order that predates that column.
  var automaticDiscountAmount = Number(
    body.automaticDiscountAmount != null
      ? body.automaticDiscountAmount
      : orderShippingSource.automatic_discount_amount
  );
  if (!(automaticDiscountAmount > 0)) { automaticDiscountAmount = 0; }
  if (automaticDiscountAmount > discountAmount) { automaticDiscountAmount = discountAmount; }
  var voucherDiscountSource = body.voucherDiscountAmount != null
    ? body.voucherDiscountAmount
    : orderShippingSource.voucher_discount_amount;
  var voucherDiscountAmount = voucherDiscountSource != null && voucherDiscountSource !== ''
    ? Number(voucherDiscountSource)
    : discountAmount - automaticDiscountAmount;
  if (!(voucherDiscountAmount > 0)) { voucherDiscountAmount = 0; }
  var voucherCode = String(body.voucherCode || orderShippingSource.voucher_code || '').trim();

  // Delivery fee the buyer was charged. Read from the order (or handed in by
  // a caller that assembled the invoice itself) rather than re-derived from
  // the merchant's CURRENT delivery settings — the order is a historical
  // record and its settings may have changed since. 0 for pickup orders,
  // free-delivery orders, and orders placed before the column existed.
  var shippingAmount = Number(
    body.shippingAmount != null ? body.shippingAmount : (orderShippingSource.shipping_amount || 0)
  );
  if (!isFinite(shippingAmount) || shippingAmount < 0) {
    shippingAmount = 0;
  }

  // Tax, after discounts, and the rows that print it — always in NET terms:
  // Subtotal (before discounts), Discount, Subtotal after discounts, Tax,
  // Delivery (net of any tax inside it), Total. See settleInvoiceTax.
  //
  // A caller that states its own \`taxRate\` keeps the single-rate rule. An
  // order that recorded how it was taxed (\`tax_mode\`) is printed from the
  // record. An order priced by region before that record existed is computed
  // from the rates it was charged at (\`tax_breakdown\`), as it always was.
  var taxRate = body.taxRate != null ? Number(body.taxRate) : DEFAULT_TAX_RATE;
  if (!isFinite(taxRate) || taxRate < 0) { taxRate = 0; }
  var taxIncludedInPrice = TAX_INCLUDED_IN_PRICE;
  var orderTaxMode = body.taxRate == null ? recordedTaxMode(orderShippingSource.tax_mode) : '';
  var regionalTaxBreakdown = body.taxRate == null
    ? parseOrderTaxBreakdown(orderShippingSource.tax_breakdown)
    : null;
  var invoiceTax;
  if (regionalTaxBreakdown && !orderTaxMode) {
    var regionalTax = resolveRegionalInvoiceTax(regionalTaxBreakdown, items, discountAmount, shippingAmount);
    taxRate = regionalTax.taxRate;
    taxIncludedInPrice = regionalTax.taxIncluded;
    // The goods net after the discount is what this order's invoice always
    // printed as its Subtotal; the Subtotal row is now the net BEFORE it.
    var regionalAfter = Math.round(regionalTax.subtotal * 100) / 100;
    var regionalBefore = discountAmount > 0
      ? Math.max(Math.round(regionalTax.goodsNet * 100) / 100, regionalAfter)
      : regionalAfter;
    invoiceTax = {
      subtotal: regionalBefore,
      discount: Math.round((regionalBefore - regionalAfter) * 100) / 100,
      subtotalAfterDiscount: regionalAfter,
      taxAmount: regionalTax.taxAmount,
      shippingNet: regionalTax.shippingNet,
      total: regionalTax.total,
    };
    for (var ti = 0; ti < items.length; ti++) {
      items[ti].taxRate = regionalTax.itemTax[ti].rate;
      items[ti].taxIncluded = regionalTax.itemTax[ti].included;
      items[ti].taxAmount = regionalTax.itemTax[ti].amount;
    }
  } else {
    invoiceTax = settleInvoiceTax({
      items: items,
      records: callerSuppliedItems ? [] : hydratedItems,
      mode: orderTaxMode || (TAX_INCLUDED_IN_PRICE ? 'included' : 'shown'),
      recorded: !!orderTaxMode,
      rate: taxRate,
      callerRate: body.taxRate != null,
      breakdown: regionalTaxBreakdown,
      discount: discountAmount,
      shipping: shippingAmount,
      order: orderShippingSource,
    });
    if (orderTaxMode) {
      taxIncludedInPrice = orderTaxMode === 'included';
    }
    if (body.taxRate == null && invoiceTax.uniformRate !== null) {
      taxRate = invoiceTax.uniformRate;
    }
    for (var li = 0; li < items.length; li++) {
      // The rate the line was charged at, whether its stored price holds it,
      // and its tax after its share of the discounts: the VAT column, which
      // adds up to the Tax row.
      items[li].taxRate = invoiceTax.lineRates[li];
      items[li].taxIncluded = invoiceTax.lineIncluded[li];
      items[li].taxAmount = invoiceTax.lineTaxes[li];
    }
  }
  var subtotal = invoiceTax.subtotal;
  var subtotalAfterDiscount = invoiceTax.subtotalAfterDiscount;
  var taxAmount = invoiceTax.taxAmount;
  shippingAmount = invoiceTax.shippingNet;
  var total = invoiceTax.total;

  // The discount in the same net terms as the rows around it, split the way
  // the order split it (the voucher under its code, the automatic rules on
  // their own line).
  var discountNetScale = discountAmount > 0 ? invoiceTax.discount / discountAmount : 0;
  var voucherDiscountNet = Math.round(voucherDiscountAmount * discountNetScale * 100) / 100;
  var automaticDiscountNet = Math.abs(voucherDiscountAmount + automaticDiscountAmount - discountAmount) < 0.005
    ? Math.round((invoiceTax.discount - voucherDiscountNet) * 100) / 100
    : Math.round(automaticDiscountAmount * discountNetScale * 100) / 100;

  // Cross-check against the amount the order was actually placed for. The
  // invoice is built from line items, the order carries the charged total,
  // and the two must agree — when they don't, the invoice is being written
  // from an incomplete set of lines (exactly what a lost race against
  // checkout's item loop looks like). Log-only: a mismatch must never stop
  // the merchant getting an invoice, but it has to be visible in the
  // function logs instead of silently shipping a short bill.
  var orderTotalAmount = Number(orderShippingSource.total_amount);
  if (isFinite(orderTotalAmount) && orderTotalAmount > 0 && Math.abs(orderTotalAmount - total) > 0.02) {
    console.warn('[invoice] Total mismatch for order ' + (body.orderId || '(none)') +
      ' — invoice total ' + (Math.round(total * 100) / 100) +
      ' vs teleport_orders.total_amount ' + orderTotalAmount +
      ' across ' + items.length + ' line item(s). The invoice may be missing lines.');
  }

  // The gift-card TENDER: the part of the total the buyer settled from a
  // card, so the provider (or the courier) collected the rest. Never a
  // discount — the total stays what the order was worth; only the amount
  // due moves, and it reaches 0.00 when the card covered everything.
  var giftCardAmount = Number(
    body.giftCardAmount != null ? body.giftCardAmount : (orderShippingSource.gift_card_amount || 0)
  );
  if (!isFinite(giftCardAmount) || giftCardAmount < 0) { giftCardAmount = 0; }
  var giftCardLast4 = String(body.giftCardLast4 || orderShippingSource.gift_card_last4 || '').trim();
  var roundedTotal = Math.round(total * 100) / 100;
  var roundedGiftCardAmount = Math.round(giftCardAmount * 100) / 100;
  var amountDue = Math.max(0, Math.round((roundedTotal - roundedGiftCardAmount) * 100) / 100);

  var issueDate = body.issueDate || new Date().toISOString().split('T')[0];
  var parsedIssueDate = new Date(issueDate);
  if (isNaN(parsedIssueDate.getTime())) {
    issueDate = new Date().toISOString().split('T')[0];
    parsedIssueDate = new Date(issueDate);
  }
  // \`dueDate\` defaults to issueDate + 30 days (industry-standard
  // Net 30 terms) when the caller doesn't pass one. Without this
  // default, every invoice generated from the order-notification /
  // payment-webhook paths shipped with an empty \`{{dueDate}}\` slot
  // in the buyer email + PDF — the merchant template literally
  // rendered "Due Date: " with no date — because none of those
  // callers know what payment terms the merchant uses.
  //
  // We compute it from \`parsedIssueDate\` (already validated above)
  // so a bad caller-provided \`issueDate\` doesn't propagate into a
  // bad \`dueDate\`. ISO yyyy-mm-dd is the same format the issueDate
  // path produces, so downstream date formatters get a single shape.
  var DEFAULT_DUE_DATE_OFFSET_DAYS = 30;
  var dueDate = body.dueDate || '';
  if (dueDate) {
    var parsedDue = new Date(dueDate);
    if (isNaN(parsedDue.getTime())) dueDate = '';
  }
  if (!dueDate) {
    var __defaultDue = new Date(parsedIssueDate.getTime());
    __defaultDue.setUTCDate(__defaultDue.getUTCDate() + DEFAULT_DUE_DATE_OFFSET_DAYS);
    dueDate = __defaultDue.toISOString().split('T')[0];
  }

  // Order-derived fallbacks. When the caller didn't pass a customer
  // field but the order has one, use it. Kept permissive on field
  // names (billing_* wins, falls back to shipping_*) because a buyer
  // who checked "bill to a different address" has both on the order.
  //
  // An order whose buyer gave invoice details of their own (a booking's
  // "Add invoice details", a store checkout's "Billing Details") carries them
  // in its metadata as well: the address in its parts, the company and the tax
  // or VAT number. Those parts are the invoice's address — never mixed with a
  // shipping address — the company is printed under the buyer's name, and the
  // number is the buyer's VAT.
  var orderRow = orderShippingSource;
  var orderBilling = readOrderBillingMetadata(orderRow.metadata);
  var billedApart = !!(orderBilling.street || orderBilling.city || orderBilling.country);
  var fallbackCustomerName =
    orderRow.billing_name || orderRow.shipping_name || orderRow.customer_name || '';
  var fallbackCustomerEmail = orderRow.billing_email || orderRow.customer_email || '';
  var fallbackCustomerAddress = billedApart
    ? orderBilling.street
    : orderRow.billing_address || orderRow.shipping_address || '';
  var fallbackCustomerCity = billedApart ? orderBilling.city : orderRow.shipping_city || '';
  var fallbackCustomerState = billedApart ? orderBilling.region : orderRow.shipping_state || '';
  var fallbackCustomerZip = billedApart ? orderBilling.postalCode : orderRow.shipping_zip || '';
  var fallbackCustomerCountry = billedApart
    ? orderBilling.country
    : orderRow.shipping_country || '';
  var fallbackPaymentMethod = orderRow.payment_method || '';
  var fallbackPaymentProvider = orderRow.payment_provider || '';
  var fallbackPaymentIntentId = orderRow.payment_intent_id || '';
  var fallbackNotes = orderRow.notes || '';

  // Paid or not, when the caller does not say: the order's money state. The
  // payment webhook marks an order paid and then asks for its invoice with just
  // the order id; a cash-on-delivery order is invoiced unpaid when it is placed.
  // The orders table keeps no payment time of its own — the mark-paid write
  // stamps \`updated_at\`, just before the webhook asks.
  var paidByOrder = !body.status && isPaidOrder(orderRow);

  var invoiceData = {
    id: body.id || require('crypto').randomUUID(),
    // Numbered by the route: an invoice issued at payment takes the next
    // number, a regenerated one keeps its own.
    invoiceNumber: '',
    status: body.status || (paidByOrder ? 'paid' : 'issued'),
    issueDate: issueDate,
    dueDate: dueDate,
    paidAt: body.paidAt || (paidByOrder ? orderRow.updated_at || new Date().toISOString() : null),
    customerName: body.customerName || fallbackCustomerName || '',
    customerEmail: body.customerEmail || fallbackCustomerEmail || '',
    customerAddress: body.customerAddress || fallbackCustomerAddress || '',
    customerCity: body.customerCity || fallbackCustomerCity || '',
    customerState: body.customerState || fallbackCustomerState || '',
    customerZip: body.customerZip || fallbackCustomerZip || '',
    customerCountry: body.customerCountry || fallbackCustomerCountry || '',
    customerVat: body.customerVat || orderBilling.taxId || '',
    customerCompany: body.customerCompany || orderBilling.company || '',
    companyName: pdfGenerator.COMPANY_DETAILS.companyName || '',
    companyAddress: pdfGenerator.COMPANY_DETAILS.companyAddress || '',
    companyCity: pdfGenerator.COMPANY_DETAILS.companyCity || '',
    companyState: pdfGenerator.COMPANY_DETAILS.companyState || '',
    companyZip: pdfGenerator.COMPANY_DETAILS.companyZip || '',
    companyCountry: pdfGenerator.COMPANY_DETAILS.companyCountry || '',
    companyVat: pdfGenerator.COMPANY_DETAILS.companyVat || '',
    companyRegNumber: pdfGenerator.COMPANY_DETAILS.companyRegNumber || '',
    companyEmail: pdfGenerator.COMPANY_DETAILS.companyEmail || '',
    companyPhone: pdfGenerator.COMPANY_DETAILS.companyPhone || '',
    companyLogoUrl: body.companyLogoUrl || '',
    companyWebsite: pdfGenerator.COMPANY_DETAILS.companyWebsite || '',
    subtotal: Math.round(subtotal * 100) / 100,
    taxRate: taxRate,
    taxAmount: Math.round(taxAmount * 100) / 100,
    // Surfacing the inclusion mode so the PDF builder can apply the SAME
    // formulas the GUI uses (invoice-vat-formulas.ts) when it derives
    // per-line unitPriceNet / lineVatAmount / lineTotalGross. Without
    // this flag the builder can't tell whether the stored unitPrice is
    // a net (added on top) or a gross (included in price) value, and
    // the line-item table renders blank cells.
    taxIncludedInPrice: taxIncludedInPrice,
    // The whole discount (vouchers and automatic rules) in net terms, already
    // subtracted from \`total\`, plus how it splits and the code it came from —
    // so the template can print "Discount (SAVE20)" and gate the row on
    // \`hasDiscount\`.
    discountAmount: Math.round(invoiceTax.discount * 100) / 100,
    voucherCode: voucherCode,
    voucherDiscountAmount: voucherDiscountNet,
    automaticDiscountAmount: automaticDiscountNet,
    hasDiscount: discountAmount > 0,
    // The goods net after the discounts: \`subtotal\` − \`discountAmount\`, the
    // row printed between the discount and the tax when there is a discount.
    subtotalAfterDiscount: Math.round(subtotalAfterDiscount * 100) / 100,
    hasSubtotalAfterDiscount: discountAmount > 0,
    // Delivery fee, net of any tax inside it (that tax is in \`taxAmount\`),
    // surfaced so the PDF/HTML renderer can print its own line and the
    // merchant's template can bind \`invoice.shippingAmount\`.
    shippingAmount: Math.round(shippingAmount * 100) / 100,
    total: roundedTotal,
    // The gift-card tender and what is left to pay after it.
    giftCardAmount: roundedGiftCardAmount,
    giftCardLast4: giftCardLast4,
    hasGiftCard: roundedGiftCardAmount > 0,
    amountDue: amountDue,
    currency: currency,
    currencySymbol: currencySymbol,
    paymentMethod: body.paymentMethod || fallbackPaymentMethod || '',
    paymentProvider: body.paymentProvider || fallbackPaymentProvider || '',
    paymentIntentId: body.paymentIntentId || fallbackPaymentIntentId || '',
    orderId: body.orderId || '',
    // The subscription this order belongs to, for templates that say so.
    subscriptionId: body.subscriptionId || orderShippingSource.subscription_id || '',
    billingReason: body.billingReason || orderShippingSource.billing_reason || '',
    notes: body.notes || fallbackNotes || '',
    items: items,
    templateSnapshot: TEMPLATE_DOCUMENT ? JSON.stringify(TEMPLATE_DOCUMENT) : null,
  };

  return invoiceData;
}

module.exports = {
  requestBaseUrl: requestBaseUrl,
  signedInvoicePath: signedInvoicePath,
  uploadInvoicePdfToRuntimeStorage: uploadInvoicePdfToRuntimeStorage,
  recordStoredInvoicePdfKey: recordStoredInvoicePdfKey,
  deleteStoredInvoicePdf: deleteStoredInvoicePdf,
  assembleInvoiceData: assembleInvoiceData,
};
`
}
