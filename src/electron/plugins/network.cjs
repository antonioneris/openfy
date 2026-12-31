// Every request a plugin causes goes through here: its own, its audio, packages and covers.
const net = require('net');

const MAX_REDIRECTS = 5;
const MAX_BODY = 1024 * 1024;
const MAX_TEXT = 16 * 1024 * 1024;
const TIMEOUT = 30_000;
const REDIRECTS = [301, 302, 303, 307, 308];
// The runtime's pattern, which only covers what goes wrong inside the plugin.
const ADDRESSES = /[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const DROPPED = /^(cookie|host|content-length|connection|transfer-encoding|origin-trial|proxy-.*|sec-.*)$/i;

/** Addresses carry keys and signatures: none goes into a log or to the interface. */
const scrub = value => String(value).replace(ADDRESSES, '<url>');

/** An error that keeps its code and facts on the way to the interface. */
function fail(code, detail, data) {
  const safe = detail === undefined ? detail : scrub(detail);
  return Object.assign(new Error(safe || code), { code, data: { detail: safe, ...data } });
}

function hostAllowed(hostname, hosts) {
  return hosts.some(host => (host.startsWith('*.') ? hostname.endsWith(host.slice(1)) : hostname === host));
}

/** A server with a public name: no address, localhost or local network name. */
function isPublicName(hostname) {
  return hostname.includes('.') && !hostname.endsWith('.') && !net.isIP(hostname) && !hostname.startsWith('[') &&
    !/(^|\.)(localhost|local|internal)$/.test(hostname);
}

/** The URL when it may be reached, or null. Without `hosts`, any public server. */
function parseAddress(address, hosts) {
  let url;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  return (hosts ? hostAllowed(url.hostname, hosts) : isPublicName(url.hostname)) ? url : null;
}

function filterHeaders(headers) {
  const kept = {};
  Object.entries(headers && typeof headers === 'object' ? headers : {}).forEach(([name, value]) => {
    if (!/^[A-Za-z0-9-]{1,40}$/.test(name) || DROPPED.test(name)) return;
    // No line breaks, and nothing a header cannot carry.
    if (typeof value === 'string' && /^[\t\x20-\x7e\x80-\xff]*$/.test(value)) kept[name] = value;
  });
  return kept;
}

function transportError(error, signal, code) {
  if (signal.aborted) return fail('INTERRUPTED', signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
  return fail(code, String(error?.cause?.code || error?.message || error).slice(0, 200));
}

/**
 * Sends a request following redirects one at a time, so every hop is checked.
 * Resolves with the last response and a `read` that limits the size of its body.
 */
async function follow(address, { method = 'GET', headers = {}, body = null, hosts = null, fetch: send = fetch, signal, timeout = TIMEOUT }) {
  const limit = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
  let target = address;
  let sent = headers;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = parseAddress(target, hosts);
    if (!url) {
      let name = '';
      try { name = new URL(target).hostname; } catch { /* not an address */ }
      throw fail('INVALID_INPUT', `host not allowed: ${name}`);
    }
    // Past the deadline nothing new goes out.
    if (limit.aborted) throw transportError(null, limit, 'INTERRUPTED');
    let response;
    try {
      response = await send(url.href, { method, headers: sent, body, redirect: 'manual', credentials: 'omit', signal: limit });
    } catch (error) {
      throw transportError(error, limit, 'OFFLINE');
    }
    if (!REDIRECTS.includes(response.status)) {
      return { response, url: url.href, read: max => readBody(response, max, limit) };
    }
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (!location) throw fail('INTERRUPTED', 'redirect without location', { httpStatus: response.status });
    const next = new URL(location, url);
    if (response.status < 307 && method === 'POST') {
      method = 'GET';
      body = null;
      sent = Object.fromEntries(Object.entries(sent).filter(([key]) => key.toLowerCase() !== 'content-type'));
    }
    if (next.origin !== url.origin) {
      sent = Object.fromEntries(Object.entries(sent).filter(([key]) => key.toLowerCase() !== 'authorization'));
    }
    target = next.href;
  }
  throw fail('INTERRUPTED', 'too many redirects');
}

async function readBody(response, max, signal) {
  const parts = [];
  let size = 0;
  try {
    for await (const part of response.body || []) {
      size += part.length;
      if (size > max) break;
      parts.push(part);
    }
  } catch (error) {
    throw transportError(error, signal, 'INTERRUPTED');
  }
  if (size > max) throw fail('INTERRUPTED', 'response too large');
  return Buffer.concat(parts);
}

/** One request of a plugin, answered in the shape __openfy.deliver() expects. */
async function performRequest(request, hosts, options = {}) {
  const id = request?.id;
  try {
    const { url, method, body, headers } = request || {};
    if (method !== 'GET' && method !== 'POST') throw fail('INVALID_INPUT', 'method not allowed');
    if (body !== null && body !== undefined && (typeof body !== 'string' || method === 'GET' || Buffer.byteLength(body) > MAX_BODY)) {
      throw fail('INVALID_INPUT', 'body not allowed');
    }
    const sent = await follow(String(url), { ...options, method, body: body ?? null, headers: filterHeaders(headers), hosts });
    const text = new TextDecoder().decode(await sent.read(MAX_TEXT));
    const received = Object.fromEntries(sent.response.headers);
    delete received['set-cookie'];
    return { id, response: { status: sent.response.status, url: sent.url, headers: received, text } };
  } catch (error) {
    return { id, error: { code: error.code || 'INTERRUPTED', detail: scrub(error.message).slice(0, 300) } };
  }
}

module.exports = { scrub, fail, hostAllowed, parseAddress, filterHeaders, follow, performRequest };
