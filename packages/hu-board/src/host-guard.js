// HU-5204: loopback is trusted without a token, so the board answers only requests addressed
// to it. A page that rebinds its domain to 127.0.0.1 still sends its own name in Host.
// Under /api a browser-marked foreign request is refused on any method; elsewhere only unsafe ones.
import { hostname } from 'node:os';
import { isTailscalePeer } from './tailscale-peer.js';

const LOCAL_NAMES = ['localhost', '127.0.0.1', '::1'];
const WILDCARDS = new Set(['0.0.0.0', '::']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const parseUrl = (value) => { try { return new URL(value); } catch { return null; } };
const bare = (name) => name.toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:(?=[\d.]+$)/, '');

/** The hostname of a Host header, or null when it is not a plain host[:port]. */
function hostnameOf(header) {
  if (!/^[\w.\-:[\]]+$/.test(header ?? '')) return null;
  const url = parseUrl(`http://${header}`);
  return url && bare(url.hostname);
}

/** HU_BOARD_ALLOWED_HOSTS as bare hostnames; a bare IPv6 address is accepted too. */
const listedHosts = (raw = '') => raw.split(',').map((e) => e.trim()).filter(Boolean)
  .map((e) => hostnameOf(e) ?? bare(e));

/** Whether a Host header names this board, for a request that arrived as `arrival` describes. */
export function isHostAllowed(header, { remoteAddress, localAddress, bindHost, allowed } = {}) {
  const name = hostnameOf(header);
  if (!name) return false;
  if (name.endsWith('.localhost')) return true;
  if (name.endsWith('.ts.net') && isTailscalePeer(remoteAddress, localAddress)) return true;
  const machine = hostname().replace(/\.local$/i, '');
  const own = [...LOCAL_NAMES, machine, `${machine}.local`, localAddress ?? ''];
  if (bindHost && !WILDCARDS.has(bare(bindHost))) own.push(bindHost);
  return [...own.map(bare), ...listedHosts(allowed)].includes(name);
}

const requestHostAllowed = (req) => isHostAllowed(req.headers.host, {
  remoteAddress: req.socket.remoteAddress,
  localAddress: req.socket.localAddress,
  bindHost: process.env.BIND_HOST,
  allowed: process.env.HU_BOARD_ALLOWED_HOSTS,
});

/** Whether Origin names the same host[:port] as Host; "null" and malformed values do not. */
function isSameOrigin(origin, host) {
  const from = parseUrl(origin);
  return Boolean(from?.host) && from.host === parseUrl(`${from.protocol}//${host}`)?.host;
}

// Case-insensitive like Express routing (the app sets neither `case sensitive routing` nor `strict routing`).
const isApiPath = (req) => /^\/api(?:[/?]|$)/i.test(req.originalUrl ?? req.url ?? '');

function refusalFor(req) {
  if (!requestHostAllowed(req)) {
    return [421, 'Misdirected request: this host is not the HU Board. Add it to HU_BOARD_ALLOWED_HOSTS to allow it.'];
  }
  const { origin, host, 'sec-fetch-site': site } = req.headers;
  if (isApiPath(req)) {
    const marked = site !== undefined && site !== 'same-origin' && site !== 'none';
    const foreignOrigin = origin !== undefined && !isSameOrigin(origin, host);
    return marked || foreignOrigin ? [403, 'Forbidden: cross-origin request.'] : null;
  }
  const foreign = site === 'cross-site' || (origin !== undefined && !isSameOrigin(origin, host));
  return foreign && !SAFE_METHODS.has(req.method) ? [403, 'Forbidden: cross-origin request.'] : null;
}

/** Express middleware: mounted before auth and every route. */
export const hostGuard = () => (req, res, next) => {
  const refusal = refusalFor(req);
  if (!refusal) return next();
  return res.status(refusal[0]).type('text').send(refusal[1]);
};

/** A browser always sends Origin on a WebSocket upgrade, so here it is required. */
export const isUpgradeAllowed = (req) => requestHostAllowed(req)
  && isSameOrigin(req.headers.origin, req.headers.host);
