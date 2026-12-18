import { env } from '../config/environment.js';
import { safeUrlOrigin } from '../utils/helpers.js';
import { matchesAuthorizedEntry, validateTargetUrl } from './urlValidator.js';

const SUBRESOURCE_SAFE_SCHEMES = new Set(['data:', 'blob:', 'about:']);

/**
 * Evaluates execution policy (demo vs authorized vs passive external) for a validated target URL.
 * @param {{
 *   normalizedUrl: string,
 *   origin: string,
 *   hostname: string,
 *   host: string,
 *   port: number,
 *   isDemoTarget?: boolean
 * }} validatedTarget
 * @param {object} [options]
 * @returns {{
 *   targetUrl: string,
 *   origin: string,
 *   hostname: string,
 *   isDemoTarget: boolean,
 *   isAuthorizedDomain: boolean,
 *   isPassiveExternal: boolean,
 *   allowInteractiveTesting: boolean
 * }}
 */
export function evaluateTargetPolicy(validatedTarget, options = {}) {
  const authorizedDomains = options.authorizedDomains ?? env.AUTHORIZED_DOMAINS;
  const demoStoreUrl = options.demoStoreUrl ?? env.DEMO_STORE_URL;
  const allowLocalDemo = options.allowLocalDemo ?? env.ALLOW_LOCAL_DEMO;
  const passiveExternalMode = options.passiveExternalMode ?? env.PASSIVE_EXTERNAL_MODE;
  const demoPort = options.demoPort ?? env.DEMO_PORT;

  const parsed = new URL(validatedTarget.normalizedUrl);
  const demoOrigin = safeUrlOrigin(demoStoreUrl);

  const isDemoTarget = Boolean(
    allowLocalDemo &&
      (validatedTarget.isDemoTarget ||
        (demoOrigin && parsed.origin.toLowerCase() === demoOrigin.toLowerCase()) ||
        ((validatedTarget.hostname === 'localhost' || validatedTarget.hostname === '127.0.0.1') &&
          validatedTarget.port === demoPort))
  );

  const matchesAuthorized = authorizedDomains.some((entry) =>
    matchesAuthorizedEntry(parsed, validatedTarget.hostname, entry)
  );

  const isLocalHost =
    validatedTarget.hostname === 'localhost' ||
    validatedTarget.hostname === '127.0.0.1' ||
    validatedTarget.hostname === '::1';

  const isAuthorizedDomain = Boolean(
    isDemoTarget || (matchesAuthorized && (!isLocalHost || allowLocalDemo))
  );

  const isPassiveExternal = Boolean(!isAuthorizedDomain && passiveExternalMode);
  const allowInteractiveTesting = !isPassiveExternal;

  return {
    targetUrl: validatedTarget.normalizedUrl,
    origin: validatedTarget.origin,
    hostname: validatedTarget.hostname,
    isDemoTarget,
    isAuthorizedDomain,
    isPassiveExternal,
    allowInteractiveTesting,
  };
}

/**
 * Validates an outbound URL from a browser request or link checker against SSRF rules.
 * @param {string} rawUrl
 * @param {object} [options]
 * @returns {Promise<{ allowed: boolean, reason?: string, code?: string }>}
 */
export async function validateOutboundUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { allowed: false, reason: 'Empty URL', code: 'EMPTY_URL' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: 'Malformed URL', code: 'MALFORMED_URL' };
  }

  const allowSubresourceSchemes = options.allowSubresourceSchemes ?? false;
  if (allowSubresourceSchemes && SUBRESOURCE_SAFE_SCHEMES.has(parsed.protocol)) {
    return { allowed: true };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      reason: `Blocked protocol ${parsed.protocol}`,
      code: 'UNSUPPORTED_PROTOCOL',
    };
  }

  try {
    await validateTargetUrl(rawUrl, options);
    return { allowed: true };
  } catch (err) {
    return {
      allowed: false,
      reason: err.message,
      code: err.code || 'SSRF_BLOCKED',
    };
  }
}

/**
 * Creates a cached outbound request guard for Playwright route interception & link checking.
 * Prevents SSRF to private networks, metadata services, or FixPilot's own port during page execution.
 * @param {object} [options]
 */
export function createBrowserRequestGuard(options = {}) {
  const hostCache = new Map();

  return async function checkBrowserRequest(rawUrl, resourceType = 'other') {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return { allowed: false, reason: 'Empty URL', code: 'EMPTY_URL' };
    }

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: 'Malformed URL', code: 'MALFORMED_URL' };
    }

    if (SUBRESOURCE_SAFE_SCHEMES.has(parsed.protocol)) {
      if (resourceType === 'document' && parsed.protocol !== 'about:') {
        return { allowed: false, reason: `Blocked document scheme ${parsed.protocol}` };
      }
      return { allowed: true };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { allowed: false, reason: `Blocked scheme ${parsed.protocol}`, code: 'UNSUPPORTED_PROTOCOL' };
    }

    const cacheKey = `${parsed.protocol}//${parsed.host.toLowerCase()}`;
    if (hostCache.has(cacheKey)) {
      return hostCache.get(cacheKey);
    }

    const verdict = await validateOutboundUrl(rawUrl, {
      ...options,
      allowSubresourceSchemes: false,
    });
    hostCache.set(cacheKey, verdict);
    return verdict;
  };
}
