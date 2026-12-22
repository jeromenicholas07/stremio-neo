// Downloads: fetching over HTTP.
//
// Two kinds of address reach the engine and they are kept apart:
//   - public ones (direct links, subtitles, pictures) come from add-ons, so
//     they may only lead to public addresses, at every redirect;
//   - the streaming server's own, which this program builds itself.
//
// Direct links often contain the person's debrid key. Nothing here puts an
// address into an error message: failures carry a short code instead.

const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');

const MAX_REDIRECTS = 8;

class NetError extends Error {
    constructor(code, details) {
        super(code);
        this.code = code;
        Object.assign(this, details);
    }
}

function ipv4Parts(address) {
    return address.split('.').map(Number);
}

function isPublicIPv4(address) {
    const [a, b, c] = ipv4Parts(address);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
}

// The eight 16-bit groups of an IPv6 address, or null.
function ipv6Groups(address) {
    let text = address.split('%')[0];
    const v4 = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (v4) {
        const [a, b, c, d] = ipv4Parts(v4[2]);
        text = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const [head, tail] = text.split('::');
    const groups = (part) => (part ? part.split(':').map((group) => parseInt(group, 16)) : []);
    const left = groups(head);
    if (tail === undefined) return left.length === 8 ? left : null;
    const right = groups(tail);
    const gap = 8 - left.length - right.length;
    return gap < 0 ? null : [...left, ...new Array(gap).fill(0), ...right];
}

/** Whether an IP address is on the public internet (not this PC or its network). */
function isPublicAddress(address) {
    const family = net.isIP(address);
    if (family === 4) return isPublicIPv4(address);
    if (family !== 6) return false;
    const groups = ipv6Groups(address);
    if (!groups || groups.some((group) => !Number.isFinite(group))) return false;
    const [a, b] = groups;
    // Only global unicast, minus the ranges that wrap an IPv4 address or are
    // for documentation.
    if (a < 0x2000 || a > 0x3fff) return false;
    if (a === 0x2002) return false;
    if (a === 0x2001 && (b === 0 || b === 0xdb8)) return false;
    return true;
}

// dns.lookup that only ever hands back public addresses, IPv4 first (debrid
// links are tied to the address that asked for them, and the player uses
// IPv4). Checking here, not before the request, means the address checked is
// the one connected to.
function publicLookup(hostname, options, callback) {
    dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
        if (error) return callback(new NetError('dns'));
        const usable = addresses
            .filter(({ address }) => isPublicAddress(address))
            .sort((a, b) => a.family - b.family);
        if (usable.length === 0) return callback(new NetError('not-public'));
        if (options && options.all) return callback(null, usable);
        return callback(null, usable[0].address, usable[0].family);
    });
}

function parsePublicUrl(value, base) {
    let url;
    try { url = new URL(value, base); } catch { throw new NetError('bad-address'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new NetError('bad-address');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !isPublicAddress(host)) throw new NetError('not-public');
    return url;
}

const HOP_HEADERS = ['host', 'connection', 'content-length', 'transfer-encoding', 'range', 'accept-encoding', 'upgrade', 'te', 'trailer', 'proxy-authorization'];

// Request headers an add-on asked for, without the ones this program sets.
function cleanHeaders(headers) {
    const result = {};
    Object.entries(headers && typeof headers === 'object' ? headers : {}).slice(0, 30).forEach(([name, value]) => {
        if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name) || HOP_HEADERS.includes(name.toLowerCase())) return;
        if (typeof value !== 'string' || /[\r\n\0]/.test(value)) return;
        result[name.toLowerCase()] = value;
    });
    return result;
}

function requestOnce(url, { method, headers, body, timeoutMs, signal, lookup }) {
    return new Promise((resolve, reject) => {
        const client = url.protocol === 'https:' ? https : http;
        const request = client.request(url, { method: method || 'GET', headers, lookup, agent: false });
        const fail = (error) => {
            request.destroy();
            reject(error instanceof NetError ? error : new NetError('connection', { cause: error && error.code }));
        };
        const onAbort = () => fail(new NetError('aborted'));
        // Before anything can fail: an error nobody listens for ends the program.
        request.on('error', fail);
        if (signal) {
            if (signal.aborted) return fail(new NetError('aborted'));
            signal.addEventListener('abort', onAbort, { once: true });
        }
        request.setTimeout(timeoutMs, () => fail(new NetError('timeout')));
        request.on('response', (response) => {
            // From here a stall or an abort ends the body, which its reader
            // sees. It may come before anyone reads, hence the listener.
            response.on('error', () => { /* seen by the reader */ });
            request.removeAllListeners('timeout');
            request.setTimeout(timeoutMs, () => response.destroy(new NetError('timeout')));
            if (signal) {
                signal.removeEventListener('abort', onAbort);
                signal.addEventListener('abort', () => response.destroy(new NetError('aborted')), { once: true });
            }
            resolve(response);
        });
        request.end(body);
    });
}

/**
 * GET a public address, following redirects.
 *
 * @returns the response, with `finalUrl` (a URL, for the file's name only:
 *   never log or store it).
 */
async function openPublic(address, { headers, offset, timeoutMs = 60000, signal, lookup = publicLookup, parse = parsePublicUrl } = {}) {
    let url = parse(address);
    let sent = { 'user-agent': 'Stremio', ...cleanHeaders(headers) };
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const requestHeaders = { ...sent, 'accept-encoding': 'identity' };
        if (offset > 0) requestHeaders.range = `bytes=${offset}-`;
        const response = await requestOnce(url, { headers: requestHeaders, timeoutMs, signal, lookup });
        const { location } = response.headers;
        if (response.statusCode >= 300 && response.statusCode < 400 && location) {
            response.resume();
            response.destroy();
            const next = parse(location, url);
            if (next.origin !== url.origin) {
                // eslint-disable-next-line no-unused-vars
                const { authorization, cookie, ...rest } = sent;
                sent = rest;
            }
            url = next;
            continue;
        }
        response.finalUrl = url;
        return response;
    }
    throw new NetError('redirects');
}

/** Read a small public file whole. */
async function readPublic(address, { maxBytes, ...options }) {
    const response = await openPublic(address, { timeoutMs: 20000, ...options });
    if (response.statusCode !== 200) {
        response.destroy();
        throw new NetError('status', { status: response.statusCode });
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response) {
        total += chunk.length;
        if (total > maxBytes) {
            response.destroy();
            throw new NetError('too-big');
        }
        chunks.push(chunk);
    }
    return { body: Buffer.concat(chunks), contentType: String(response.headers['content-type'] || '') };
}

/** Request an address this program built itself (the streaming server). */
function openLocal(address, { method, headers, json, offset, timeoutMs = 60000, signal } = {}) {
    const requestHeaders = { ...headers };
    let body;
    if (json !== undefined) {
        body = Buffer.from(JSON.stringify(json));
        requestHeaders['content-type'] = 'application/json';
        requestHeaders['content-length'] = body.length;
    }
    if (offset > 0) requestHeaders.range = `bytes=${offset}-`;
    return requestOnce(new URL(address), { method, headers: requestHeaders, body, timeoutMs, signal });
}

async function readLocalJson(address, options) {
    const response = await openLocal(address, options);
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    if (response.statusCode !== 200) throw new NetError('status', { status: response.statusCode });
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new NetError('bad-answer');
    }
}

module.exports = {
    NetError,
    isPublicAddress,
    parsePublicUrl,
    publicLookup,
    cleanHeaders,
    openPublic,
    readPublic,
    openLocal,
    readLocalJson,
};
