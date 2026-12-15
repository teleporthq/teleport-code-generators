/**
 * The sanitizer a generated site runs on every BOUND HTML value before it
 * reaches `dangerouslySetInnerHTML` (a record field, a prop, page state, an
 * expression). Such a value can be a site visitor's words (a review, a forum
 * post, a form entry), and it renders on the server too, so the sanitizer
 * needs no DOM and no package: it is emitted into the component as a
 * module-level constant.
 *
 * It never passes markup through. It reads the value as tags and text and
 * writes a NEW string: text with `<` and `>` escaped, and only allowed tags,
 * rebuilt with allowed attributes whose values are decoded, checked and
 * escaped again inside double quotes. So whatever the browser makes of the
 * input, the output holds no tag, attribute or URL the lists below do not
 * allow. Scripts, styles, forms, SVG and event handlers go; formatting,
 * tables, images, media and `https:` embeds stay, as on the editor canvas.
 * HTML the team typed (a static value) never comes here.
 */
export const BOUND_HTML_SANITIZER_NAME = '__sanitizeBoundHtml'

/** The `options` a bound markdown-to-jsx `<Markdown>` gets: its elements go through the same lists. */
export const BOUND_MARKDOWN_OPTIONS_NAME = '__boundMarkdownOptions'

/** The local name React's `createElement` is imported under for the markdown options. */
export const BOUND_MARKDOWN_CREATE_ELEMENT_NAME = '__createBoundMarkdownElement'

const SANITIZER_SOURCE = String.raw`(function () {
  var words = function (list) {
    var set = {};
    list.split(' ').forEach(function (word) { set[word] = true; });
    return set;
  };
  var TAGS = words('a abbr address article aside audio b bdi bdo big blockquote br caption center cite code col colgroup data dd del details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hgroup hr i iframe img ins kbd li main mark nav ol p picture pre q rp rt ruby s samp section small source span strike strong sub summary sup table tbody td tfoot th thead time tr track tt u ul var video wbr');
  var VOID = words('br col hr img source track wbr');
  // Dropped with everything inside them. Any other tag not in TAGS is left out
  // and its content kept as text.
  var DROP = words('script style template textarea title xmp noscript noembed noframes plaintext object embed applet frame frameset svg math head');
  var GLOBAL_ATTRS = words('class id title lang dir style role hidden translate');
  var CELL = 'colspan rowspan headers scope align valign width';
  var TAG_ATTRS = {
    a: words('href target rel hreflang'),
    img: words('src srcset sizes alt width height loading decoding'),
    source: words('src srcset sizes type media'),
    video: words('src poster controls autoplay muted loop playsinline preload width height'),
    audio: words('src controls autoplay muted loop preload'),
    track: words('src kind srclang label default'),
    iframe: words('src width height allow allowfullscreen frameborder scrolling loading referrerpolicy sandbox'),
    td: words(CELL),
    th: words(CELL),
    col: words('span width'),
    colgroup: words('span width'),
    table: words('border cellpadding cellspacing width align summary'),
    ol: words('start reversed type'),
    ul: words('type'),
    li: words('value'),
    time: words('datetime'),
    del: words('datetime cite'),
    ins: words('datetime cite'),
    q: words('cite'),
    blockquote: words('cite'),
    p: words('align'),
    div: words('align'),
    font: words('color face size'),
    details: words('open'),
    data: words('value')
  };
  var URL_ATTRS = words('href src poster cite');
  var FRAME_FEATURES = words('autoplay encrypted-media picture-in-picture fullscreen clipboard-write accelerometer gyroscope web-share');
  var NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: String.fromCharCode(160), colon: ':', tab: String.fromCharCode(9), newline: String.fromCharCode(10), sol: '/', lpar: '(', rpar: ')', period: '.', comma: ',' };
  var TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/y;

  // An attribute value as the browser reads it. Unknown named entities stay as
  // text; the value is written back with every & escaped, so the browser then
  // reads exactly this string.
  var decode = function (value) {
    return String(value).replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);?/g, function (match, code) {
      if (code.charAt(0) === '#') {
        var hex = code.charAt(1) === 'x' || code.charAt(1) === 'X';
        var point = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
        return point > 0 && point <= 1114111 ? String.fromCodePoint(point) : '';
      }
      return Object.prototype.hasOwnProperty.call(NAMED, code) ? NAMED[code] : match;
    });
  };
  var escapeAttr = function (value) {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };
  var escapeText = function (value) {
    return value.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };
  // Without spaces and control characters, as a URL parser reads a scheme.
  var squeeze = function (value) {
    var out = '';
    for (var k = 0; k < value.length; k++) {
      var code = value.charCodeAt(k);
      if (code > 32 && (code < 127 || code > 159)) out += value.charAt(k);
    }
    return out;
  };
  var safeUrl = function (value, tag, attr) {
    var url = squeeze(value);
    if (tag === 'iframe') return /^https:\/\//i.test(url);
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
    if (!scheme) return true;
    var name = scheme[1].toLowerCase();
    if (name === 'http' || name === 'https') return true;
    if (attr === 'href') return name === 'mailto' || name === 'tel';
    return (tag === 'img' || tag === 'source') && /^data:image\/(png|gif|jpe?g|webp|avif|bmp);/i.test(url);
  };
  var safeSrcset = function (value, tag) {
    return value.split(',').every(function (candidate) {
      var url = candidate.trim().split(/\s+/)[0];
      return !url || safeUrl(url, tag, 'src');
    });
  };
  var safeStyle = function (value) {
    return !/[\\<]|expression|javascript|vbscript|behavior|binding|@import/i.test(value);
  };
  var allowedAttr = function (tag, name) {
    if (name === 'data-tq-embed-sandbox') return false;
    if (/^(data|aria)-[a-z0-9_.:-]+$/.test(name)) return true;
    return !!GLOBAL_ATTRS[name] || !!(TAG_ATTRS[tag] && TAG_ATTRS[tag][name]);
  };
  // The value to write for one attribute, or null to leave it out.
  var attrValue = function (tag, name, value) {
    if (!allowedAttr(tag, name)) return null;
    if (URL_ATTRS[name]) return safeUrl(value, tag, name) ? value.trim() : null;
    if (name === 'srcset') return safeSrcset(value, tag) ? value : null;
    if (name === 'style') return safeStyle(value) ? value : null;
    if (name === 'id') return /^[A-Za-z][A-Za-z0-9_:.-]*$/.test(value) ? value : null;
    if (name === 'allow') {
      var kept = value.split(';').map(function (part) { return part.trim(); }).filter(function (part) {
        return FRAME_FEATURES[part.split(/\s+/)[0].toLowerCase()];
      });
      return kept.length ? kept.join('; ') : null;
    }
    return value;
  };

  var readAttrs = function (html, start) {
    var attrs = [];
    var j = start;
    while (j < html.length) {
      while (j < html.length && /[\s\/]/.test(html.charAt(j))) j++;
      if (j >= html.length) break;
      if (html.charAt(j) === '>') return { attrs: attrs, end: j + 1 };
      var nameStart = j;
      j++;
      while (j < html.length && !/[\s\/>=]/.test(html.charAt(j))) j++;
      var name = html.slice(nameStart, j).toLowerCase();
      var value = null;
      var k = j;
      while (k < html.length && /\s/.test(html.charAt(k))) k++;
      if (html.charAt(k) === '=') {
        k++;
        while (k < html.length && /\s/.test(html.charAt(k))) k++;
        var quote = html.charAt(k);
        if (quote === '"' || quote === "'") {
          var close = html.indexOf(quote, k + 1);
          if (close === -1) return null;
          value = html.slice(k + 1, close);
          j = close + 1;
        } else {
          var valueStart = k;
          while (k < html.length && !/[\s>]/.test(html.charAt(k))) k++;
          value = html.slice(valueStart, k);
          j = k;
        }
      }
      attrs.push([name, value]);
    }
    return null;
  };

  var sanitize = function (input) {
    if (input === null || input === undefined) return '';
    var html = String(input);
    var out = '';
    var i = 0;
    while (i < html.length) {
      var lt = html.indexOf('<', i);
      if (lt === -1) {
        out += escapeText(html.slice(i));
        break;
      }
      out += escapeText(html.slice(i, lt));
      i = lt;
      if (html.slice(i, i + 4) === '<!--') {
        var commentEnd = html.indexOf('-->', i + 2);
        i = commentEnd === -1 ? html.length : commentEnd + 3;
        continue;
      }
      if (/^<[!?]/.test(html.slice(i, i + 2))) {
        var declEnd = html.indexOf('>', i);
        i = declEnd === -1 ? html.length : declEnd + 1;
        continue;
      }
      TAG.lastIndex = i;
      var match = TAG.exec(html);
      if (!match) {
        out += '&lt;';
        i++;
        continue;
      }
      var parsed = readAttrs(html, i + match[0].length);
      if (!parsed) break;
      i = parsed.end;
      var tag = match[2].toLowerCase();
      var closing = match[1] === '/';
      if (DROP[tag]) {
        if (!closing) {
          var endTag = html.toLowerCase().indexOf('</' + tag, i);
          var endClose = endTag === -1 ? -1 : html.indexOf('>', endTag);
          i = endClose === -1 ? html.length : endClose + 1;
        }
        continue;
      }
      if (!TAGS[tag]) continue;
      if (closing) {
        if (!VOID[tag]) out += '</' + tag + '>';
        continue;
      }
      var written = '';
      var seen = {};
      var hasSrc = false;
      parsed.attrs.forEach(function (attr) {
        if (seen[attr[0]]) return;
        seen[attr[0]] = true;
        var value = attrValue(tag, attr[0], attr[1] === null ? '' : decode(attr[1]));
        if (value === null) return;
        if (attr[0] === 'src') hasSrc = true;
        written += attr[1] === null ? ' ' + attr[0] : ' ' + attr[0] + '="' + escapeAttr(value) + '"';
      });
      // A frame shows only an https page.
      if (tag === 'iframe' && !hasSrc) continue;
      out += '<' + tag + written + '>';
    }
    return out;
  };
  sanitize.tagRule = function (tag) {
    return DROP[tag] ? 'drop' : TAGS[tag] ? 'keep' : 'unwrap';
  };
  sanitize.attrValue = attrValue;
  return sanitize;
})()`

/** The sanitizer as a JavaScript expression (a function of one value, returning HTML). */
export const boundHtmlSanitizerSource = (): string => SANITIZER_SOURCE

/**
 * markdown-to-jsx builds every element, raw HTML in the text included, through
 * `options.createElement`. This one passes them through the sanitizer's lists:
 * a dropped tag renders nothing, an unknown one renders as a `span` with its
 * children, and each prop is checked as the attribute it becomes. Task-list
 * checkboxes (a disabled checkbox `input`) are kept.
 */
export const boundMarkdownOptionsSource = (): string => String.raw`{
  createElement: function (type, props) {
    var rest = Array.prototype.slice.call(arguments, 2);
    var createElement = ${BOUND_MARKDOWN_CREATE_ELEMENT_NAME};
    if (typeof type !== 'string') {
      return createElement.apply(null, [type, props].concat(rest));
    }
    var source = props || {};
    var tag = type.toLowerCase();
    if (tag === 'input') {
      if (source.type !== 'checkbox') return null;
      return createElement('input', { key: source.key, type: 'checkbox', checked: !!source.checked, readOnly: true, disabled: true });
    }
    var rule = ${BOUND_HTML_SANITIZER_NAME}.tagRule(tag);
    if (rule === 'drop') return null;
    if (rule === 'unwrap') {
      return createElement.apply(null, ['span', { key: source.key }].concat(rest));
    }
    var clean = {};
    Object.keys(source).forEach(function (key) {
      var value = source[key];
      if (key === 'key' || key === 'children') {
        clean[key] = value;
        return;
      }
      var name = key === 'className' ? 'class' : key.toLowerCase();
      if (name === 'style' && value && typeof value === 'object') {
        var text = Object.keys(value).map(function (property) { return property + ':' + value[property]; }).join(';');
        if (${BOUND_HTML_SANITIZER_NAME}.attrValue(tag, 'style', text) !== null) clean.style = value;
        return;
      }
      if (typeof value === 'boolean') {
        if (${BOUND_HTML_SANITIZER_NAME}.attrValue(tag, name, '') !== null) clean[key] = value;
        return;
      }
      var checked = ${BOUND_HTML_SANITIZER_NAME}.attrValue(tag, name, String(value));
      if (checked !== null) clean[key] = checked;
    });
    if (tag === 'iframe' && !clean.src) return null;
    return createElement.apply(null, [type, clean].concat(rest));
  },
}`
