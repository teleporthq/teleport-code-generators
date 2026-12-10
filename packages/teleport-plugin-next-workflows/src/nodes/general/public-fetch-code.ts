/**
 * `__tqPublicFetch(url, options)`: a GET for the server nodes that read a URL
 * the visitor may have given (scrape a website, extract links, read a PDF,
 * transform an image, pick an image's colours). It applies the address rules
 * of `general-http-request`:
 *
 * - http and https only, no user name or password in the URL;
 * - `localhost`, `*.internal` and `metadata.*` names are refused, and every
 *   address a name resolves to must be public (loopback, private, link-local
 *   with the 169.254.169.254 metadata service, CGNAT, unique-local, multicast
 *   and reserved ranges are refused). The check runs in the connection's own
 *   DNS lookup, so the address checked is the address connected to;
 * - redirects are followed by hand, at most 5, each hop checked the same way;
 *   `Authorization` and `Cookie` are not carried to another origin;
 * - a time limit for the whole call and a body size limit (decompressed).
 *
 * It answers with the part of a fetch Response the nodes read (`ok`,
 * `status`, `statusText`, `url`, `headers.get`, `text`, `arrayBuffer`,
 * `json`). A refused address throws an error with code `ERR_URL_NOT_ALLOWED`;
 * a time-out throws an `AbortError`, as fetch with an abort signal does.
 *
 * Emitted as text (never `fn.toString()`), after the handler that calls it,
 * and guarded so that several nodes in one route file share one copy.
 */
export const PUBLIC_FETCH_NAME = '__tqPublicFetch'

const PUBLIC_FETCH_SOURCE = String.raw`(function () {
  // Node modules are loaded on the first call, never when the file loads.
  var net, dns, http, https, zlib;
  var loadModules = function () {
    if (net) return;
    var nodeRequire = typeof __non_webpack_require__ !== 'undefined' ? __non_webpack_require__ : require;
    net = nodeRequire('net');
    dns = nodeRequire('dns');
    http = nodeRequire('http');
    https = nodeRequire('https');
    zlib = nodeRequire('zlib');
  };
  var BufferClass = globalThis.Buffer;
  var MAX_REDIRECTS = 5;
  var DEFAULT_TIMEOUT_MS = 15000;
  var DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

  var failure = function (code, message) {
    var error = new Error(message || code);
    error.code = code;
    if (code === 'ETIMEDOUT') error.name = 'AbortError';
    return error;
  };
  var isBlockedIPv4 = function (ip) {
    var o = ip.split('.').map(Number);
    return o[0] === 0 || o[0] === 10 || o[0] === 127 ||
      (o[0] === 100 && o[1] >= 64 && o[1] <= 127) ||
      (o[0] === 169 && o[1] === 254) ||
      (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
      (o[0] === 192 && o[1] === 168) ||
      (o[0] === 192 && o[1] === 0 && (o[2] === 0 || o[2] === 2)) ||
      (o[0] === 192 && o[1] === 88 && o[2] === 99) ||
      (o[0] === 198 && (o[1] === 18 || o[1] === 19)) ||
      (o[0] === 198 && o[1] === 51 && o[2] === 100) ||
      (o[0] === 203 && o[1] === 0 && o[2] === 113) ||
      o[0] >= 224;
  };
  // The eight 16-bit groups of an IPv6 address (a trailing dotted IPv4 part
  // included), or null when it is not one.
  var ipv6Groups = function (ip) {
    var text = ip;
    var dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    var tailGroups = null;
    if (dotted) {
      if (!net.isIPv4(dotted[1])) return null;
      var o = dotted[1].split('.').map(Number);
      text = text.slice(0, text.length - dotted[1].length) + '0:0';
      tailGroups = [o[0] * 256 + o[1], o[2] * 256 + o[3]];
    }
    var halves = text.split('::');
    if (halves.length > 2) return null;
    var head = halves[0] ? halves[0].split(':') : [];
    var tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    var missing = 8 - head.length - tail.length;
    if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
    var all = head.concat(new Array(missing).fill('0'), tail).map(function (group) { return parseInt(group, 16); });
    if (all.some(isNaN)) return null;
    if (tailGroups) {
      all[6] = tailGroups[0];
      all[7] = tailGroups[1];
    }
    return all;
  };
  var isBlockedIPv6 = function (ip) {
    var g = ipv6Groups(ip);
    if (!g) return true;
    var embedded = [Math.floor(g[6] / 256), g[6] % 256, Math.floor(g[7] / 256), g[7] % 256].join('.');
    var zeroUpTo = function (n) { return g.slice(0, n).every(function (group) { return group === 0; }); };
    // IPv4-mapped, SIIT and NAT64: the IPv4 address decides.
    if (zeroUpTo(5) && g[5] === 0xffff) return isBlockedIPv4(embedded);
    if (zeroUpTo(4) && g[4] === 0xffff && g[5] === 0) return isBlockedIPv4(embedded);
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return isBlockedIPv4(embedded);
    return zeroUpTo(6) ||
      (g[0] === 0x64 && g[1] === 0xff9b) ||
      (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) ||
      (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) ||
      g[0] === 0x2002 ||
      (g[0] >= 0xfc00 && g[0] <= 0xfdff) ||
      (g[0] >= 0xfe80 && g[0] <= 0xfebf) ||
      (g[0] >= 0xfec0 && g[0] <= 0xfeff) ||
      g[0] >= 0xff00;
  };
  var isBlockedAddress = function (address) {
    var ip = String(address || '').split('%')[0];
    var version = net.isIP(ip);
    if (version === 4) return isBlockedIPv4(ip);
    if (version === 6) return isBlockedIPv6(ip.toLowerCase());
    return true;
  };
  var isBlockedName = function (hostname) {
    var name = hostname.replace(/\.$/, '').toLowerCase();
    return !name || name === 'localhost' || /\.localhost$/.test(name) || name === 'internal' ||
      /\.internal$/.test(name) || /^metadata(\.|$)/.test(name);
  };
  var assertAllowed = function (target) {
    var host = target.hostname.replace(/^\[|\]$/g, '');
    if ((target.protocol !== 'http:' && target.protocol !== 'https:') || target.username || target.password ||
      (net.isIP(host) ? isBlockedAddress(host) : isBlockedName(host))) {
      throw failure('ERR_URL_NOT_ALLOWED', 'The request URL is not allowed');
    }
  };
  // The connection's DNS lookup: every address the name has must be public,
  // and the one returned is the one the socket connects to.
  var publicLookup = function (hostname, options, callback) {
    dns.lookup(hostname, { all: true, verbatim: true }, function (err, addresses) {
      if (err) return callback(err);
      var list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0 || list.some(function (entry) { return isBlockedAddress(entry.address); })) {
        return callback(failure('ERR_URL_NOT_ALLOWED', 'The request URL is not allowed'));
      }
      var family = options && typeof options === 'object' ? options.family : options;
      var usable = family === 4 || family === 6 ? list.filter(function (entry) { return entry.family === family; }) : list;
      if (usable.length === 0) return callback(failure('ENOTFOUND'));
      if (options && options.all) return callback(null, usable);
      callback(null, usable[0].address, usable[0].family);
    });
  };
  var send = function (target, headers, deadline, maxBytes) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var request = null;
      var decoder = null;
      var timer = null;
      var finish = function (err, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          if (decoder) decoder.destroy();
          if (request) request.destroy();
          reject(err);
        } else {
          resolve(value);
        }
      };
      timer = setTimeout(function () { finish(failure('ETIMEDOUT', 'The request timed out')); }, Math.max(1, deadline - Date.now()));
      try {
        request = (target.protocol === 'https:' ? https : http).request({
          protocol: target.protocol,
          hostname: target.hostname.replace(/^\[|\]$/g, ''),
          port: target.port || undefined,
          path: target.pathname + target.search,
          method: 'GET',
          headers: headers,
          lookup: publicLookup,
          agent: false
        }, function (response) {
          var status = response.statusCode || 0;
          var location = response.headers.location;
          if ([301, 302, 303, 307, 308].indexOf(status) !== -1 && location) {
            response.resume();
            return finish(null, { status: status, location: location });
          }
          var encoding = String(response.headers['content-encoding'] || '').trim().toLowerCase();
          var stream = response;
          if (encoding === 'gzip' || encoding === 'x-gzip') stream = response.pipe(zlib.createGunzip());
          else if (encoding === 'deflate') stream = response.pipe(zlib.createInflate());
          else if (encoding === 'br') stream = response.pipe(zlib.createBrotliDecompress());
          decoder = stream === response ? null : stream;
          var chunks = [];
          var size = 0;
          stream.on('data', function (chunk) {
            size += chunk.length;
            if (size > maxBytes) return finish(failure('ERR_RESPONSE_TOO_LARGE', 'The response is larger than ' + Math.round(maxBytes / 1048576) + ' MB'));
            chunks.push(chunk);
          });
          stream.on('error', function (err) {
            if (size === 0) return finish(null, { status: status, response: response, buffer: BufferClass.alloc(0) });
            finish(err);
          });
          stream.on('end', function () {
            finish(null, { status: status, response: response, buffer: BufferClass.concat(chunks) });
          });
        });
        request.on('error', function (err) { finish(err); });
        request.end();
      } catch (err) {
        finish(err);
      }
    });
  };

  return async function (url, options) {
    loadModules();
    var opts = options || {};
    var timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
    var maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : DEFAULT_MAX_BYTES;
    var deadline = Date.now() + timeoutMs;
    var headers = Object.assign({ 'Accept-Encoding': 'gzip, deflate, br' }, opts.headers || {});
    var target = new URL(String(url));
    var result = null;
    for (var hop = 0; ; hop++) {
      assertAllowed(target);
      result = await send(target, headers, deadline, maxBytes);
      if (!result.location) break;
      if (hop >= MAX_REDIRECTS) throw failure('ERR_TOO_MANY_REDIRECTS', 'The request was redirected more than ' + MAX_REDIRECTS + ' times');
      var next = new URL(result.location, target);
      if (next.origin !== target.origin) {
        headers = Object.keys(headers).reduce(function (kept, key) {
          if (['authorization', 'cookie'].indexOf(key.toLowerCase()) === -1) kept[key] = headers[key];
          return kept;
        }, {});
      }
      target = next;
    }
    var done = result;
    var body = done.buffer;
    return {
      ok: done.status >= 200 && done.status < 300,
      status: done.status,
      statusText: done.response.statusMessage || '',
      url: target.href,
      headers: {
        get: function (name) {
          var value = done.response.headers[String(name).toLowerCase()];
          return value === undefined ? null : Array.isArray(value) ? value.join(', ') : String(value);
        }
      },
      text: async function () { return body.toString('utf8'); },
      json: async function () { return JSON.parse(body.toString('utf8')); },
      arrayBuffer: async function () { return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength); }
    };
  };
})()`

/** The helper's definition, guarded so a route file that inlines several nodes keeps one copy. */
export const publicFetchCode = (): string =>
  `var ${PUBLIC_FETCH_NAME} = typeof ${PUBLIC_FETCH_NAME} !== 'undefined' ? ${PUBLIC_FETCH_NAME} : ${PUBLIC_FETCH_SOURCE};`

/** A node handler that reads URLs through the helper: the handler first, the helper after it. */
export const withPublicFetch = (handlerSource: string): string =>
  `${handlerSource}\n${publicFetchCode()}`
