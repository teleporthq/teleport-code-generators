import { UIDLInvoiceSettings } from '@teleporthq/teleport-types'

/**
 * How the store's prices relate to tax (Settings → Taxes):
 *
 *   - `included`: the price entered is what shoppers pay; the tax is inside it.
 *   - `shown`:    prices are entered before tax and shown with the tax added
 *                 (the invoice panel's former "Added on top").
 *   - `checkout`: prices are entered and shown before tax; the checkout adds
 *                 the tax as its own row.
 */
export type StoreTaxMode = 'included' | 'shown' | 'checkout'

export interface StoreTaxSettings {
  /** The store rate, in percent; never negative. */
  rate: number
  mode: StoreTaxMode
  /** The delivery fee is taxed at the store rate, in the store's mode. */
  taxDelivery: boolean
}

type StoreTaxFields = Partial<
  Pick<
    UIDLInvoiceSettings,
    'defaultTaxRate' | 'taxIncludedInPrice' | 'taxAddedAtCheckout' | 'taxDeliveryFee'
  >
>

/**
 * The store's tax settings, read from where they are stored (`invoiceSettings`).
 * Every reader goes through here rather than the raw fields.
 *
 * Fields absent on older documents read as today's behaviour: no
 * `taxIncludedInPrice` is "added on top" (`shown`), no `taxAddedAtCheckout`
 * keeps prices shown with their tax, no `taxDeliveryFee` leaves delivery
 * untaxed.
 *
 * Mirrors teleport-gui `features/e-commerce/utils/store-tax/store-tax-settings.ts`.
 */
export const resolveStoreTax = (settings?: StoreTaxFields | null): StoreTaxSettings => {
  const rate = Number(settings?.defaultTaxRate)
  return {
    rate: Number.isFinite(rate) && rate > 0 ? rate : 0,
    mode:
      settings?.taxIncludedInPrice === true
        ? 'included'
        : settings?.taxAddedAtCheckout === true
        ? 'checkout'
        : 'shown',
    taxDelivery: settings?.taxDeliveryFee === true,
  }
}

/**
 * The rate added to a stored price for DISPLAY: only `shown` prices carry
 * their tax; `included` prices already do, and `checkout` prices are shown
 * before tax.
 */
export const displayTaxRate = (tax: StoreTaxSettings): number =>
  tax.mode === 'shown' && tax.rate > 0 ? tax.rate : 0

/**
 * The store tax rule — shown prices, tax per `(rate, included)` bucket after
 * discounts, totals — as ES5 source for embedding into generated runtime code
 * (the storefront provider, `cart-get-total`, `cart-price-order`, the invoice)
 * that cannot import from this package.
 *
 * ⚠️ THIRD MIRROR. The same arithmetic exists in teleport-gui as
 * `features/e-commerce/utils/store-tax/tax-settlement.ts` (the editor/canvas
 * copy) and `features/e-commerce/utils/store-tax/store-tax-script.ts`
 * (`STORE_TAX_HELPERS`, the copy baked into workflow scripts, whose text this
 * function returns byte for byte, sentinel lines included).
 * `__tests__/utils/store-tax.ts` runs this copy over a fixture table that is
 * byte-identical with the GUI's parity spec.
 *
 * Exposes `__txShownUnit(storedUnit, rate, enteredWithTax, mode, decimals)`
 * and `__txSettle(input)`. Everything is prefixed `__tx` and declared as
 * `var … = function` EXPRESSIONS so the block can be spliced INTO a serialized
 * handler body.
 */
export const generateStoreTaxHelperCode = (): string =>
  [
    '// store-tax helpers v1 (begin)',
    'var __txNum = function (v) {',
    '  if (typeof v === "number" && isFinite(v)) { return v; }',
    '  var n = Number(v);',
    '  return isFinite(n) ? n : 0;',
    '};',
    'var __txNonNegative = function (v) { var n = __txNum(v); return n > 0 ? n : 0; };',
    'var __txFactor = function (decimals) { return decimals === 0 ? 1 : 100; };',
    'var __txUnits = function (amount, factor) { return Math.round(amount * factor); };',
    'var __txRawTaxUnits = function (units, rate, included, factor) {',
    '  if (!(rate > 0) || units <= 0) { return 0; }',
    '  var amount = units / factor;',
    '  var tax = included ? amount - amount / (1 + rate / 100) : (amount * rate) / 100;',
    '  return tax * factor;',
    '};',
    'var __txShownUnit = function (storedUnit, rate, enteredWithTax, mode, decimals) {',
    '  var base = __txNum(storedUnit);',
    '  if (enteredWithTax) { return { unit: base, included: true }; }',
    '  if (mode === "checkout") { return { unit: base, included: false }; }',
    '  var r = __txNonNegative(rate);',
    '  if (r === 0) { return { unit: base, included: true }; }',
    '  var factor = __txFactor(decimals === 0 ? 0 : 2);',
    '  return { unit: __txUnits(base * (1 + r / 100), factor) / factor, included: true };',
    '};',
    'var __txOrderByRemainder = function (remainders) {',
    '  var order = [];',
    '  for (var i = 0; i < remainders.length; i++) { order.push(i); }',
    '  order.sort(function (a, b) { return remainders[b] - remainders[a] || a - b; });',
    '  return order;',
    '};',
    'var __txAllocate = function (total, weights, caps) {',
    '  var parts = [];',
    '  var i;',
    '  for (i = 0; i < caps.length; i++) { parts.push(0); }',
    '  var weightSum = 0;',
    '  for (i = 0; i < weights.length; i++) { weightSum += weights[i]; }',
    '  if (total <= 0 || weightSum <= 0) { return parts; }',
    '  var remainders = [];',
    '  var left = total;',
    '  for (i = 0; i < weights.length; i++) {',
    '    var exact = (total * weights[i]) / weightSum;',
    '    var floored = Math.floor(exact + 1e-9);',
    '    parts[i] = Math.min(floored, caps[i]);',
    '    remainders.push(exact - floored);',
    '    left -= parts[i];',
    '  }',
    '  var order = __txOrderByRemainder(remainders);',
    '  var moved = true;',
    '  while (left > 0 && moved) {',
    '    moved = false;',
    '    for (var o = 0; o < order.length; o++) {',
    '      if (left === 0) { break; }',
    '      var index = order[o];',
    '      if (parts[index] < caps[index]) { parts[index] += 1; left -= 1; moved = true; }',
    '    }',
    '  }',
    '  return parts;',
    '};',
    'var __txSpread = function (bucketTax, exact) {',
    '  var parts = [];',
    '  var remainders = [];',
    '  var i;',
    '  for (i = 0; i < exact.length; i++) {',
    '    parts.push(Math.floor(exact[i] + 1e-9));',
    '    remainders.push(exact[i] - parts[i]);',
    '  }',
    '  var left = bucketTax;',
    '  for (i = 0; i < parts.length; i++) { left -= parts[i]; }',
    '  var order = __txOrderByRemainder(remainders);',
    '  var o;',
    '  while (left > 0 && order.length > 0) {',
    '    for (o = 0; o < order.length; o++) {',
    '      if (left === 0) { break; }',
    '      parts[order[o]] += 1;',
    '      left -= 1;',
    '    }',
    '  }',
    '  while (left < 0) {',
    '    var taken = false;',
    '    for (o = order.length - 1; o >= 0; o--) {',
    '      if (left === 0) { break; }',
    '      if (parts[order[o]] > 0) { parts[order[o]] -= 1; left += 1; taken = true; }',
    '    }',
    '    if (!taken) { break; }',
    '  }',
    '  return parts;',
    '};',
    'var __txSettle = function (input) {',
    '  var source = input || {};',
    '  var decimals = source.decimals === 0 ? 0 : 2;',
    '  var factor = __txFactor(decimals);',
    '  var lines = Object.prototype.toString.call(source.lines) === "[object Array]" ? source.lines : [];',
    '  var shown = [];',
    '  var rates = [];',
    '  var included = [];',
    '  var rawShares = [];',
    '  var i;',
    '  for (i = 0; i < lines.length; i++) {',
    '    var line = lines[i] || {};',
    '    shown.push(__txUnits(__txNonNegative(line.shown), factor));',
    '    rates.push(__txNonNegative(line.rate));',
    '    included.push(line.included === true);',
    '    rawShares.push(__txNonNegative(line.discount));',
    '  }',
    '  var goodsShownUnits = 0;',
    '  for (i = 0; i < shown.length; i++) { goodsShownUnits += shown[i]; }',
    '  var discountUnits = Math.min(__txUnits(__txNonNegative(source.goodsDiscount), factor), goodsShownUnits);',
    '  var rawShareSum = 0;',
    '  for (i = 0; i < rawShares.length; i++) { rawShareSum += rawShares[i]; }',
    '  var shares = __txAllocate(discountUnits, rawShareSum > 0 ? rawShares : shown, shown);',
    '  var goodsDiscountUnits = 0;',
    '  for (i = 0; i < shares.length; i++) { goodsDiscountUnits += shares[i]; }',
    '  var taxable = [];',
    '  for (i = 0; i < shown.length; i++) { taxable.push(shown[i] - shares[i]); }',
    '  var bucketKeys = [];',
    '  var bucketLines = [];',
    '  for (i = 0; i < lines.length; i++) {',
    '    var key = rates[i] + "|" + (included[i] ? 1 : 0);',
    '    var position = bucketKeys.indexOf(key);',
    '    if (position === -1) { position = bucketKeys.length; bucketKeys.push(key); bucketLines.push([]); }',
    '    bucketLines[position].push(i);',
    '  }',
    '  var lineTaxes = [];',
    '  for (i = 0; i < lines.length; i++) { lineTaxes.push(0); }',
    '  var buckets = [];',
    '  var goodsTaxUnits = 0;',
    '  var includedTaxUnits = 0;',
    '  var addedTaxUnits = 0;',
    '  var goodsNetUnits = 0;',
    '  var goodsNetAfterUnits = 0;',
    '  var taxedRates = [];',
    '  for (var b = 0; b < bucketLines.length; b++) {',
    '    var members = bucketLines[b];',
    '    var rate = rates[members[0]];',
    '    var isIncluded = included[members[0]];',
    '    var base = 0;',
    '    var baseBefore = 0;',
    '    var m;',
    '    for (m = 0; m < members.length; m++) { base += taxable[members[m]]; baseBefore += shown[members[m]]; }',
    '    var tax = Math.round(__txRawTaxUnits(base, rate, isIncluded, factor));',
    '    var taxBefore = Math.round(__txRawTaxUnits(baseBefore, rate, isIncluded, factor));',
    '    var exact = [];',
    '    for (m = 0; m < members.length; m++) { exact.push(__txRawTaxUnits(taxable[members[m]], rate, isIncluded, factor)); }',
    '    var spread = __txSpread(tax, exact);',
    '    for (m = 0; m < members.length; m++) { lineTaxes[members[m]] = spread[m]; }',
    '    goodsTaxUnits += tax;',
    '    if (isIncluded) {',
    '      includedTaxUnits += tax;',
    '      goodsNetUnits += baseBefore - taxBefore;',
    '      goodsNetAfterUnits += base - tax;',
    '    } else {',
    '      addedTaxUnits += tax;',
    '      goodsNetUnits += baseBefore;',
    '      goodsNetAfterUnits += base;',
    '    }',
    '    if (rate > 0 && baseBefore > 0 && taxedRates.indexOf(rate) === -1) { taxedRates.push(rate); }',
    '    buckets.push({ rate: rate, included: isIncluded, base: base / factor, tax: tax / factor });',
    '  }',
    '  var shipping = source.shipping || null;',
    '  var shippingShownUnits = shipping ? __txUnits(__txNonNegative(shipping.shown), factor) : 0;',
    '  var shippingRate = shipping ? __txNonNegative(shipping.rate) : 0;',
    '  var shippingIncluded = shipping ? shipping.included === true : false;',
    '  var shippingTaxUnits = Math.round(__txRawTaxUnits(shippingShownUnits, shippingRate, shippingIncluded, factor));',
    '  if (shippingIncluded) { includedTaxUnits += shippingTaxUnits; } else { addedTaxUnits += shippingTaxUnits; }',
    '  if (shippingRate > 0 && shippingShownUnits > 0 && taxedRates.indexOf(shippingRate) === -1) { taxedRates.push(shippingRate); }',
    '  var goodsAfterUnits = goodsShownUnits - goodsDiscountUnits;',
    '  var totalUnits = Math.max(0, goodsAfterUnits + shippingShownUnits + addedTaxUnits);',
    '  var lineDiscounts = [];',
    '  var lineTaxAmounts = [];',
    '  for (i = 0; i < shares.length; i++) { lineDiscounts.push(shares[i] / factor); lineTaxAmounts.push(lineTaxes[i] / factor); }',
    '  return {',
    '    goodsShown: goodsShownUnits / factor,',
    '    goodsDiscount: goodsDiscountUnits / factor,',
    '    goodsAfterDiscount: goodsAfterUnits / factor,',
    '    goodsNet: goodsNetUnits / factor,',
    '    goodsNetAfterDiscount: goodsNetAfterUnits / factor,',
    '    discountNet: (goodsNetUnits - goodsNetAfterUnits) / factor,',
    '    shippingShown: shippingShownUnits / factor,',
    '    shippingNet: (shippingShownUnits - (shippingIncluded ? shippingTaxUnits : 0)) / factor,',
    '    shippingTax: shippingTaxUnits / factor,',
    '    goodsTax: goodsTaxUnits / factor,',
    '    taxIncluded: includedTaxUnits / factor,',
    '    taxAdded: addedTaxUnits / factor,',
    '    taxTotal: (includedTaxUnits + addedTaxUnits) / factor,',
    '    total: totalUnits / factor,',
    '    lineDiscounts: lineDiscounts,',
    '    lineTaxes: lineTaxAmounts,',
    '    buckets: buckets,',
    '    rateLabel: taxedRates.length === 1 ? (Math.round(taxedRates[0] * 1000) / 1000) + "%" : ""',
    '  };',
    '};',
    '// store-tax helpers (end)',
  ].join('\n')
