import dns from 'node:dns/promises';
import net from 'node:net';
import { env } from '../config/environment.js';
import { safeUrlOrigin } from '../utils/helpers.js';

const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

export class UrlValidationError extends Error {
  constructor(message, code = 'INVALID_URL', statusCode = 400) {
    super(message);
    this.name = 'UrlValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Parses an IPv4 dotted-quad string into a 32-bit unsigned integer, or null if invalid.
 * @param {string} ip
 * @returns {number | null}
 */
function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    result = ((result << 8) | num) >>> 0;
  }
  return result;
}

/**
 * Extracts embedded IPv4 from an IPv4-mapped IPv6 address (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1).
 * @param {string} ip
 * @returns {string | null}
 */
function extractMappedIpv4(ip) {
  const lower = ip.toLowerCase();
  if (!lower.startsWith('::ffff:')) {
    return null;
  }
  const rest = lower.slice(7);
  if (net.isIPv4(rest)) {
    return rest;
  }
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest);
  if (!hexMatch) return null;
  const high = Number.parseInt(hexMatch[1], 16);
  const low = Number.parseInt(hexMatch[2], 16);
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

/**
 * Expands an IPv6 address into 8 16-bit numeric hextets, or null if invalid.
 * @param {string} ip
 * @returns {number[] | null}
 */
function parseIpv6Hextets(ip) {
  const clean = ip.split('%')[0].toLowerCase();
  const mapped = extractMappedIpv4(clean);
  if (mapped) {
    const intVal = ipv4ToInt(mapped);
    if (intVal === null) return null;
    return [0, 0, 0, 0, 0, 0xffff, (intVal >>> 16) & 0xffff, intVal & 0xffff];
  }

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];

  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const groups = [
    ...left,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => '0'),
    ...right,
  ];
  if (groups.length !== 8) return null;

  const nums = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    nums.push(Number.parseInt(g, 16));
  }
  return nums;
}

/**
 * Checks whether an IPv4/IPv6 address is loopback.
 * @param {string} ip
 * @returns {boolean}
 */
export function isLoopbackIp(ip) {
  const clean = String(ip || '').split('%')[0].trim().toLowerCase();
  if (!clean) return false;

  if (net.isIPv4(clean)) {
    const num = ipv4ToInt(clean);
    return num !== null && (num >>> 24) === 127;
  }

  const mapped = extractMappedIpv4(clean);
  if (mapped) {
    return isLoopbackIp(mapped);
  }

  const hextets = parseIpv6Hextets(clean);
  if (!hextets) return false;
  return (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0 &&
    hextets[6] === 0 &&
    hextets[7] === 1
  );
}

/**
 * Checks whether an IP address belongs to loopback, private, link-local, metadata, or unspecified ranges.
 * @param {string} ip
 * @returns {boolean}
 */
export function isBlockedIp(ip) {
  const clean = String(ip || '').split('%')[0].trim().toLowerCase();
  if (!clean) return true;

  if (net.isIPv4(clean)) {
    const num = ipv4ToInt(clean);
    if (num === null) return true;
    const o1 = (num >>> 24) & 0xff;
    const o2 = (num >>> 16) & 0xff;

    if (o1 === 0) return true; // 0.0.0.0/8
    if (o1 === 10) return true; // 10.0.0.0/8
    if (o1 === 127) return true; // 127.0.0.0/8
    if (o1 === 169 && o2 === 254) return true; // 169.254.0.0/16 (link-local & metadata)
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return true; // 172.16.0.0/12
    if (o1 === 192 && o2 === 168) return true; // 192.168.0.0/16
    if (o1 >= 224) return true; // Multicast & reserved (224.0.0.0/4+)
    return false;
  }

  const mapped = extractMappedIpv4(clean);
  if (mapped) {
    return isBlockedIp(mapped);
  }

  const hextets = parseIpv6Hextets(clean);
  if (!hextets) return true;

  // :: (unspecified) or ::1 (loopback)
  const allZeroPrefix = hextets.slice(0, 7).every((h) => h === 0);
  if (allZeroPrefix && (hextets[7] === 0 || hextets[7] === 1)) {
    return true;
  }

  const first = hextets[0];
  // fc00::/7 (Unique Local Addresses)
  if ((first & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-local)
  if ((first & 0xffc0) === 0xfe80) return true;
  // ff00::/8 (Multicast)
  if ((first & 0xff00) === 0xff00) return true;

  return false;
}

function getEffectivePort(parsedUrl) {
  if (parsedUrl.port) {
    return Number.parseInt(parsedUrl.port, 10);
  }
  return parsedUrl.protocol === 'https:' ? 443 : 80;
}

function stripIpv6Brackets(hostname) {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

export function matchesAuthorizedEntry(parsedUrl, hostname, entry) {
  const normalized = String(entry || '').trim().toLowerCase();
  if (!normalized) return false;

  if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
    const entryOrigin = safeUrlOrigin(normalized);
    return Boolean(entryOrigin && parsedUrl.origin.toLowerCase() === entryOrigin.toLowerCase());
  }

  if (normalized.includes(':')) {
    return parsedUrl.host.toLowerCase() === normalized;
  }

  return hostname.toLowerCase() === normalized;
}

/**
 * Validates a scan target URL against protocol, syntax, SSRF, and DNS policies.
 * @param {string} rawUrl
 * @param {object} [options]
 * @returns {Promise<{
 *   normalizedUrl: string,
 *   origin: string,
 *   hostname: string,
 *   host: string,
 *   port: number,
 *   protocol: string,
 *   resolvedIps: string[],
 *   isAuthorizedLocal: boolean,
 *   isDemoTarget: boolean
 * }>}
 */
export async function validateTargetUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new UrlValidationError('A target URL is required.', 'MISSING_URL', 400);
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    throw new UrlValidationError('Target URL exceeds maximum allowed length.', 'URL_TOO_LONG', 400);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UrlValidationError('Target URL is malformed.', 'MALFORMED_URL', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlValidationError(
      `Unsupported URL scheme "${parsed.protocol}". Only http and https are allowed.`,
      'UNSUPPORTED_PROTOCOL',
      400
    );
  }

  if (parsed.username || parsed.password) {
    throw new UrlValidationError(
      'URLs containing embedded credentials are not allowed.',
      'CREDENTIALS_IN_URL',
      400
    );
  }

  const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());
  if (!hostname) {
    throw new UrlValidationError('Target URL must include a valid hostname.', 'INVALID_HOST', 400);
  }

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new UrlValidationError(
      `Access to restricted host "${hostname}" is blocked.`,
      'SSRF_BLOCKED',
      403
    );
  }

  const port = getEffectivePort(parsed);
  const selfPort = options.selfPort ?? env.PORT;
  const demoStoreUrl = options.demoStoreUrl ?? env.DEMO_STORE_URL;
  const allowLocalDemo = options.allowLocalDemo ?? env.ALLOW_LOCAL_DEMO;
  const authorizedDomains = options.authorizedDomains ?? env.AUTHORIZED_DOMAINS;
  const dnsLookup = options.dnsLookup ?? dns.lookup;

  const demoOrigin = safeUrlOrigin(demoStoreUrl);
  const matchesDemoUrl = Boolean(demoOrigin && parsed.origin.toLowerCase() === demoOrigin.toLowerCase());
  const matchesDemoAlias =
    (hostname === 'localhost' || hostname === '127.0.0.1') && port === (options.demoPort ?? env.DEMO_PORT);
  const isDemoTarget = Boolean(allowLocalDemo && (matchesDemoUrl || matchesDemoAlias));

  const matchesAuthorizedList = authorizedDomains.some((entry) =>
    matchesAuthorizedEntry(parsed, hostname, entry)
  );
  const isAuthorizedLocal = Boolean(allowLocalDemo && (isDemoTarget || matchesAuthorizedList));

  // Always block SSRF targeting FixPilot's own server port on local hosts
  const isExplicitLocalHost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '0.0.0.0';
  if (isExplicitLocalHost && port === selfPort) {
    throw new UrlValidationError(
      `Target URL cannot target FixPilot's own port (${selfPort}).`,
      'SSRF_SELF_TARGET',
      403
    );
  }

  const ipType = net.isIP(hostname);
  if (
    ipType === 0 &&
    !isAuthorizedLocal &&
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,63}$/.test(hostname)
  ) {
    throw new UrlValidationError(
      'Please enter a valid URL (e.g., https://example.com).',
      'INVALID_DOMAIN',
      400
    );
  }
  let resolvedIps = [];

  if (ipType !== 0) {
    resolvedIps = [hostname];
    const blocked = isBlockedIp(hostname);
    if (blocked) {
      const allowedLoopbackDemo = isAuthorizedLocal && isLoopbackIp(hostname) && port !== selfPort;
      if (!allowedLoopbackDemo) {
        throw new UrlValidationError(
          `Target IP "${hostname}" is in a blocked private, loopback, or link-local range.`,
          'SSRF_BLOCKED',
          403
        );
      }
    }
  } else {
    let records;
    try {
      records = await dnsLookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new UrlValidationError(
        `Unable to resolve hostname "${hostname}".`,
        'DNS_RESOLUTION_FAILED',
        400
      );
    }

    if (!Array.isArray(records) || records.length === 0) {
      throw new UrlValidationError(
        `Hostname "${hostname}" did not resolve to any IP address.`,
        'DNS_RESOLUTION_FAILED',
        400
      );
    }

    resolvedIps = records.map((r) => r.address).filter(Boolean);
    for (const ip of resolvedIps) {
      if ((isLoopbackIp(ip) || ip === '0.0.0.0') && port === selfPort) {
        throw new UrlValidationError(
          `Target URL resolves to FixPilot's own server port (${selfPort}).`,
          'SSRF_SELF_TARGET',
          403
        );
      }

      if (isBlockedIp(ip)) {
        const allowedLoopbackDemo = isAuthorizedLocal && isLoopbackIp(ip) && port !== selfPort;
        if (!allowedLoopbackDemo) {
          throw new UrlValidationError(
            `Target hostname "${hostname}" resolves to blocked IP "${ip}".`,
            'SSRF_BLOCKED',
            403
          );
        }
      }
    }
  }

  return {
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
    hostname,
    host: parsed.host.toLowerCase(),
    port,
    protocol: parsed.protocol,
    resolvedIps,
    isAuthorizedLocal,
    isDemoTarget,
  };
}
